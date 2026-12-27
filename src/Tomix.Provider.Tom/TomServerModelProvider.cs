using Tomix.Core.Authentication;
using Tomix.Core.Models;
using AsAccessToken = Microsoft.AnalysisServices.AccessToken;
using TabularDatabase = Microsoft.AnalysisServices.Tabular.Database;
using TabularServer = Microsoft.AnalysisServices.Tabular.Server;

namespace Tomix.Provider.Tom;

/// <summary>
/// Opens a live model over XMLA (<c>powerbi://</c>, <c>asazure://</c>, or a local
/// <c>localhost:&lt;port&gt;</c> Power BI Desktop instance). Remote endpoints acquire a token
/// from the injected <see cref="IAccessTokenProvider"/>; local instances connect without one.
/// Supports read operations (summary, snapshot), mutation (add/set/rm/replace), deploy, and export.
/// Mutations are persisted to the server via <c>Model.SaveChanges()</c> on save.
/// </summary>
public sealed class TomServerModelProvider : IModelProvider, ILiveModelProvider, IServerCatalog, IQueryOnlyModelProvider
{
    private readonly IAccessTokenProvider? _tokenProvider;

    public TomServerModelProvider(IAccessTokenProvider? tokenProvider) => _tokenProvider = tokenProvider;

    // A server name is recognized lexically, so a model folder that happens to look like a host
    // name (Sales.v2) belongs to the file providers when it exists on disk.
    public bool CanOpen(ModelReference reference)
        => reference.IsRemote
            && !(ModelReference.IsAnalysisServicesServer(reference.Value)
                && (Directory.Exists(reference.Value) || File.Exists(reference.Value)));

    public async Task<IModelSession> OpenAsync(ModelReference reference, CancellationToken cancellationToken)
    {
        var server = await ConnectServerAsync(reference, cancellationToken).ConfigureAwait(false);
        TabularDatabase? database;
        try
        {
            database = ResolveDatabase(server, reference.Database);
            if (database is not null)
                return new TomServerModelSession(server, database, reference, _tokenProvider);
        }
        catch
        {
            // The session owns the server once constructed; until then a failed database
            // resolution must not leak the live connection.
            Close(server);
            throw;
        }

        Close(server);
        throw await NotListedAsync(reference, cancellationToken).ConfigureAwait(false);
    }

    public async Task<ILiveModelSession> OpenLiveAsync(ModelReference reference, CancellationToken cancellationToken)
    {
        var server = await ConnectServerAsync(reference, cancellationToken).ConfigureAwait(false);
        TabularDatabase? database;
        try
        {
            database = ResolveDatabase(server, reference.Database);
            if (database is not null)
                return new TomLiveModelSession(new TomServerModelSource(server, database, reference, _tokenProvider));
        }
        catch
        {
            // Same ownership rule as OpenAsync: until the session exists, the connection is ours.
            Close(server);
            throw;
        }

        Close(server);
        throw await NotListedAsync(reference, cancellationToken).ConfigureAwait(false);
    }

    public IModelQuerySession OpenQueryOnly(ModelReference reference)
        => new TomQueryOnlySession(reference, _tokenProvider);

    /// <summary>
    /// Why a named database is not listed: a wrong name, or a caller with read (Build) permission
    /// only, who can query the model but not read its metadata.
    /// </summary>
    private async Task<ModelConnectionException> NotListedAsync(ModelReference reference, CancellationToken cancellationToken)
        => await TomModelQueryExecutor.CanQueryAsync(BuildConnectionString(reference), reference, _tokenProvider, cancellationToken).ConfigureAwait(false)
            ? MetadataUnavailable(reference.Database!)
            : DatabaseNotFound(reference.Database!);

    private static void Close(TabularServer server)
    {
        if (server.Connected)
            server.Disconnect();
        server.Dispose();
    }

    private static ModelConnectionException DatabaseNotFound(string database)
        => new(ModelConnectionFailureKind.DatabaseNotFound, $"Database not found on endpoint: {database}");

    private static ModelConnectionException MetadataUnavailable(string database)
        => new(
            ModelConnectionFailureKind.MetadataUnavailable,
            $"'{database}' can be queried, but its metadata cannot be read with read (Build) permission only.");

    public bool CanList(ModelReference endpoint) => endpoint.IsRemote;

    public async Task<IReadOnlyList<ServerDatabaseInfo>> ListDatabasesAsync(
        ModelReference endpoint,
        CancellationToken cancellationToken)
    {
        var server = await ConnectServerAsync(endpoint with { Database = null }, cancellationToken).ConfigureAwait(false);
        try
        {
            var databases = new List<ServerDatabaseInfo>(server.Databases.Count);
            foreach (TabularDatabase database in server.Databases)
            {
                databases.Add(new ServerDatabaseInfo(
                    string.IsNullOrWhiteSpace(database.Name) ? database.ID : database.Name,
                    database.CompatibilityLevel,
                    database.LastUpdate == default
                        ? null
                        : new DateTimeOffset(DateTime.SpecifyKind(database.LastUpdate, DateTimeKind.Utc))));
            }

            return databases;
        }
        finally
        {
            if (server.Connected)
                server.Disconnect();
            server.Dispose();
        }
    }

    private async Task<TabularServer> ConnectServerAsync(ModelReference reference, CancellationToken cancellationToken)
    {
        try
        {
            return await ConnectEndpointAsync(reference, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex) when (!string.IsNullOrWhiteSpace(reference.Database)
            && ex is not (OperationCanceledException or AuthenticationRequiredException or ModelConnectionException))
        {
            // Power BI rejects a connection to a model that does not exist (HTTP 404) before
            // anything is looked up. If the endpoint answers without the model, the name is wrong.
            if (!await EndpointAnswersAsync(reference, cancellationToken).ConfigureAwait(false))
                throw;
            throw await NotListedAsync(reference, cancellationToken).ConfigureAwait(false);
        }
    }

    private async Task<bool> EndpointAnswersAsync(ModelReference reference, CancellationToken cancellationToken)
    {
        try
        {
            Close(await ConnectEndpointAsync(reference with { Database = null }, cancellationToken).ConfigureAwait(false));
            return true;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return false;
        }
    }

    private async Task<TabularServer> ConnectEndpointAsync(ModelReference reference, CancellationToken cancellationToken)
    {
        // A closed Desktop leaves a refused port, which AMO takes seconds to report as a raw
        // socket error; nothing listening is known up front.
        if (TomServerModelSource.LocalInstanceGone(reference.Value, TomServerModelSource.IsPortListening))
            throw new ModelConnectionException(
                ModelConnectionFailureKind.LocalInstanceGone,
                $"Power BI Desktop is not running on {reference.Value}: the report was closed, or Desktop restarted on another port.");

        var server = new TabularServer();
        try
        {
            if (reference.RequiresAccessToken)
            {
                if (_tokenProvider is null)
                    throw new AuthenticationRequiredException("Not authenticated. Run 'tx auth login'.");

                var token = await _tokenProvider.GetTokenAsync(ModelReference.DataSourceOf(reference.Value), cancellationToken).ConfigureAwait(false);
                server.AccessToken = new AsAccessToken(token.Token, token.ExpiresOn.UtcDateTime);
                server.OnAccessTokenExpired = _ =>
                {
                    // AMO can renew credentials on a later command, including the temporary
                    // connection used to cancel a refresh. Its opener's token may be canceled.
                    var refreshed = _tokenProvider.GetTokenAsync(ModelReference.DataSourceOf(reference.Value), CancellationToken.None)
                        .ConfigureAwait(false).GetAwaiter().GetResult();
                    return new AsAccessToken(refreshed.Token, refreshed.ExpiresOn.UtcDateTime);
                };
            }

            server.Connect(BuildConnectionString(reference));
            return server;
        }
        catch
        {
            server.Dispose();
            throw;
        }
    }

    internal static string BuildConnectionString(ModelReference reference)
        => XmlaConnectionString.Build(reference);

    /// <summary>
    /// The named database, or the only one on the endpoint. Null when the named database is not
    /// listed: the server lists only databases the caller can write to.
    /// </summary>
    private static TabularDatabase? ResolveDatabase(TabularServer server, string? database)
    {
        if (!string.IsNullOrWhiteSpace(database))
            return server.Databases.FindByName(database);

        return server.Databases.Count switch
        {
            1 => server.Databases[0],
            0 => throw new InvalidOperationException("No databases are available on the endpoint."),
            var count => throw new ModelConnectionException(
                ModelConnectionFailureKind.DatabaseRequired,
                $"Multiple databases on the endpoint ({count}); specify one with --database.")
        };
    }
}

internal sealed class TomServerModelSession : IModelSession, IModelExportSession, IModelMutationSession,
    IExpressionRewriteSession, IObjectMoveSession, IRefreshPolicyMutationSession, IModelDeploySession, IModelRefreshSession, IRefreshPolicyApplySession, IModelQuerySession, IObjectScriptSession
{
    private readonly TabularServer _server;
    private readonly TabularDatabase _database;
    private readonly ModelReference _reference;
    private readonly IAccessTokenProvider? _tokenProvider;

    public TomServerModelSession(TabularServer server, TabularDatabase database, ModelReference reference, IAccessTokenProvider? tokenProvider)
    {
        _server = server;
        _database = database;
        _reference = reference;
        _tokenProvider = tokenProvider;
    }

    public string SourcePath => "";

    public Task<ModelSummary> GetSummaryAsync(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var name = ModelName();
        return Task.FromResult(TomModelSummarizer.Summarize(_database, name)
            with
        { DatabaseName = string.IsNullOrWhiteSpace(_database.Name) ? null : _database.Name });
    }

    public Task<ModelSnapshot> GetSnapshotAsync(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        return Task.FromResult(TomModelSummarizer.Snapshot(_database, ModelName()));
    }

    public ValueTask DisposeAsync()
    {
        if (_server.Connected)
            _server.Disconnect();

        _server.Dispose();
        return ValueTask.CompletedTask;
    }

    public string ScriptObject(string path, ModelObjectKind kind, ObjectScriptFormat format)
        => TomObjectScripter.Script(_database, path, kind, format);

    public Task<ModelExportResult> ExportAsync(
        ModelExportRequest request,
        CancellationToken cancellationToken)
        => TomModelExporter.ExportAsync(_database, request, cancellationToken);

    public ModelObjectMutationResult AddObject(ModelObjectAddRequest request)
        => new TomModelMutator(_database).AddObject(request);

    public ModelObjectMutationResult SetProperty(ModelObjectSetRequest request)
        => new TomModelMutator(_database).SetProperty(request);

    public ModelObjectMutationResult RemoveObject(ModelObjectRemoveRequest request)
        => new TomModelMutator(_database).RemoveObject(request);

    public ModelObjectMutationResult MoveObject(ModelObjectMoveRequest request)
        => new TomModelMutator(_database).MoveObject(request);

    public ModelReplaceResult ReplaceText(ModelReplaceRequest request)
        => new TomModelMutator(_database).ReplaceText(request);

    public ModelExpressionRewriteResult RewriteExpressions(IReadOnlyList<ModelExpressionEdit> edits)
        => new TomModelMutator(_database).RewriteExpressions(edits);

    public RefreshPolicyInfo? GetRefreshPolicy(string table)
        => new TomRefreshPolicyManager(_database).Get(table);

    public RefreshPolicySetResult SetRefreshPolicy(RefreshPolicySetRequest request)
        => new TomRefreshPolicyManager(_database).Set(request);

    public ModelObjectMutationResult RemoveRefreshPolicy(string table, bool ifExists = false)
        => new TomRefreshPolicyManager(_database).Remove(table, ifExists);

    public Task<ModelExportResult> SaveAsync(
        string? outputPath,
        string serialization,
        bool overwrite,
        CancellationToken cancellationToken)
        => SaveAsync(_database, ModelName(), outputPath, serialization, overwrite, cancellationToken);

    /// <summary>Sends the model's local edits to the server; shared with live sessions.</summary>
    internal static Task<ModelExportResult> SaveAsync(
        TabularDatabase database,
        string modelName,
        string? outputPath,
        string serialization,
        bool overwrite,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();

        // Database.Update() without options alters only the database object itself; model-tree
        // changes (measures, properties, annotations) silently vanish. SaveChanges() sends the
        // incremental model edits, and its result can carry XMLA errors without throwing.
        var result = database.Model.SaveChanges();
        if (result.XmlaResults is { } xmlaResults)
        {
            var serverErrors = new List<string>();
            XmlaResultHelper.ExtractMessages(xmlaResults, serverErrors);
            if (serverErrors.Count > 0)
                throw new InvalidOperationException(
                    $"The server rejected the save: {string.Join("; ", serverErrors)}");
        }

        if (string.IsNullOrWhiteSpace(outputPath))
            return Task.FromResult(new ModelExportResult(modelName, "remote"));

        return TomModelExporter.ExportAsync(
            database,
            new ModelExportRequest(outputPath, string.IsNullOrWhiteSpace(serialization) ? "tmdl" : serialization, overwrite, SupportingFiles: false),
            cancellationToken);
    }

    public Task<ModelDeployResult> DeployAsync(
        ModelDeployRequest request,
        CancellationToken cancellationToken)
        => TomModelDeployer.DeployAsync(_database, request, _tokenProvider, cancellationToken);

    public Task<string> GenerateScriptAsync(ModelDeployRequest request, CancellationToken cancellationToken)
        => TomModelDeployer.GenerateScriptAsync(_database, request, _tokenProvider, cancellationToken);

    public Task<ModelDeployPlan> GeneratePlanAsync(ModelDeployRequest request, CancellationToken cancellationToken)
        => TomModelDeployer.GeneratePlanAsync(_database, request, _tokenProvider, cancellationToken);

    public Task<ModelRefreshResult> RefreshAsync(
        ModelRefreshRequest request,
        IProgress<RefreshProgress>? progress,
        TextWriter? traceWriter,
        CancellationToken cancellationToken)
        => TomModelRefresher.RefreshAsync(_server, _database, request, progress, traceWriter, cancellationToken);

    public string GenerateRefreshScript(ModelRefreshRequest request)
        => TomModelRefresher.GenerateRefreshScript(_database, request);

    public Task<RefreshPolicyApplyResult> ApplyRefreshPolicyAsync(
        RefreshPolicyApplyRequest request,
        CancellationToken cancellationToken)
        => TomRefreshPolicyApplier.ApplyAsync(_server, _database, request, cancellationToken);

    public Task<ModelQueryResult> ExecuteQueryAsync(
        ModelQueryRequest request,
        TextWriter? traceWriter,
        CancellationToken cancellationToken)
        => ExecuteQueryAsync(_reference, _database, ModelName(), _tokenProvider, request, traceWriter, cancellationToken);

    /// <summary>Runs a DAX query against the session's database; shared with live sessions.</summary>
    internal static Task<ModelQueryResult> ExecuteQueryAsync(
        ModelReference reference,
        TabularDatabase database,
        string modelName,
        IAccessTokenProvider? tokenProvider,
        ModelQueryRequest request,
        TextWriter? traceWriter,
        CancellationToken cancellationToken)
        // Rebuild the connection string with the *resolved* database so single-database
        // endpoints opened without --database still target the right catalog over ADOMD.
        => TomModelQueryExecutor.ExecuteAsync(
            TomServerModelProvider.BuildConnectionString(reference with { Database = modelName }),
            reference,
            modelName,
            // ClearCache needs the database *ID* (DaxStudio prefers ID, falls back to Name).
            string.IsNullOrWhiteSpace(database.ID) ? modelName : database.ID,
            tokenProvider,
            request,
            traceWriter,
            cancellationToken);

    // Same resolution chain as the local sessions, so server-backed banners (test/query) name
    // the database, fall back to its ID, and never yield the unnamed sentinel.
    private string ModelName()
        => ModelDisplayName.Resolve(_database.Name, sourcePath: null, fallback: _database.ID);
}

/// <summary>
/// Queries a database the caller can query but not read the metadata of: read (Build)
/// permission only. It holds no connection; each query opens its own over ADOMD.
/// </summary>
internal sealed class TomQueryOnlySession : IModelQuerySession
{
    private readonly ModelReference _reference;
    private readonly IAccessTokenProvider? _tokenProvider;

    public TomQueryOnlySession(ModelReference reference, IAccessTokenProvider? tokenProvider)
    {
        _reference = reference;
        _tokenProvider = tokenProvider;
    }

    public Task<ModelQueryResult> ExecuteQueryAsync(
        ModelQueryRequest request,
        TextWriter? traceWriter,
        CancellationToken cancellationToken)
        => TomModelQueryExecutor.ExecuteAsync(
            TomServerModelProvider.BuildConnectionString(_reference),
            _reference,
            _reference.Database!,
            // Without metadata the ID is unknown; ClearCache accepts the name too.
            _reference.Database!,
            _tokenProvider,
            request,
            traceWriter,
            cancellationToken);
}
