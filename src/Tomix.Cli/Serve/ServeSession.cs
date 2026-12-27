using System.CommandLine;
using System.CommandLine.Parsing;
using System.Text.Json;
using System.Text.Json.Nodes;
using Tomix.App.Connect;
using Tomix.App.Format;
using Tomix.App.Models;
using Tomix.App.Mutations;
using Tomix.App.Query;
using Tomix.App.Refresh;
using Tomix.App.Session;
using Tomix.App.Vertipaq;
using Tomix.Cli.Commands;
using Tomix.Cli.Interactive;
using Tomix.Cli.Output;
using Tomix.Core.Dax;
using Tomix.Core.Diagnostics;
using Tomix.Core.Models;
using Tomix.Core.Paths;
using Tomix.Core.Properties;

namespace Tomix.Cli.Serve;

/// <summary>
/// One client's side of the shared session (docs/protocol.md): its name, its transaction and its
/// requests. Most methods run a command of the same command tree <c>tx interactive</c> uses, with
/// JSON output captured as the result; opening, closing, the snapshot and the tree act on the
/// session directly. Notifications reach every client through the <see cref="SessionHost"/>.
/// </summary>
internal sealed partial class ServeSession : IProtocolMethods
{
    private static readonly TimeSpan WorkspaceCheckTimeout = TimeSpan.FromSeconds(90);
    private readonly SessionHost _host;
    private Action<string, JsonNode?> _notify = (_, _) => { };
    private string _client = "client";
    private bool _joined;
    private ILiveModelSession? _bound;
    private SessionScope? _scope;
    private LiveSessionHandler? _handler;
    private RootCommand? _root;

    internal ServeSession(SessionHost host)
    {
        _host = host;
        if (host.Opener.Metrics is not null)
            Methods = [.. Methods, "model.metrics"];
    }

    public IReadOnlyList<string> Methods { get; } =
    [
        "session.open", "session.close", "session.status", "session.save", "session.snapshot", "session.history",
        "session.undo", "session.redo", "session.reload", "transaction.begin", "transaction.commit", "transaction.rollback",
        "model.summary", "model.tree", "object.get", "object.find", "deps.get", "object.add", "object.set",
        "object.remove", "object.move", "model.replace", "bpa.run", "bpa.fix", "dax.format", "dax.check", "query.run", "query.profile", "command.run",
        "workspace.configure", "workspace.deploy", "workspace.list", "workspace.models", "workspace.parameters", "expression.diagnose", "dax.vocabulary", "data.refresh", "model.refresh",
        "deploy.preview", "deploy.apply", "deploy.discard", "deploy.parameters"
    ];

    public IReadOnlyList<string> Notifications { get; } =
        ["model.changed", "session.state", "session.saved", "transaction.opened", "transaction.closed", "diagnostics.updated", "workspace.changed", "query.completed", "$/progress"];

    /// <summary>What this client asked to be kept up to date on (<c>capabilities.diagnostics</c>).</summary>
    internal DiagnosticsInterest Interest { get; private set; }

    internal bool WantsQueryResults { get; private set; }

    public string Attach(string clientName, JsonObject? capabilities, Action<string, JsonNode?> notify)
    {
        Interest = capabilities?["diagnostics"] switch
        {
            null => DiagnosticsInterest.None,
            JsonValue value when value.GetValueKind() is JsonValueKind.True => DiagnosticsInterest.Model,
            JsonValue value when value.GetValueKind() is JsonValueKind.False => DiagnosticsInterest.None,
            JsonObject options => Flag(options, "bpa") ? DiagnosticsInterest.WithBpa : DiagnosticsInterest.Model,
            _ => throw ProtocolException.InvalidParams("'capabilities.diagnostics' must be true, false or an object such as { \"bpa\": true }.")
        };
        WantsQueryResults = capabilities is not null && Flag(capabilities, "queryResults");
        _notify = notify;
        _client = _host.Reserve(clientName);
        _joined = true;
        _host.Join(this);
        return _client;
    }

    /// <summary>The client's ID once it has sent <c>initialize</c>.</summary>
    internal string? Id => _joined ? _client : null;

    internal void Notify(string method, JsonNode? parameters) => _notify(method, parameters);

    public async Task<JsonNode?> InvokeAsync(string method, JsonObject parameters, CancellationToken cancellationToken)
    {
        switch (method)
        {
            case "session.open":
                return await OpenAsync(parameters, cancellationToken);
            case "session.close":
                return await CloseAsync(parameters, cancellationToken);
            case "workspace.list":
            case "workspace.models":
                return await BrowseWorkspaceAsync(method, parameters, cancellationToken);
            case "deploy.discard":
                return await DiscardDeployAsync(parameters);
            case "expression.diagnose":
                Only(parameters, method, "expression", "lang");
                var expression = Text(parameters, "expression") ?? throw ProtocolException.InvalidParams("expression.diagnose needs 'expression'.");
                if (!FormatterLanguages.TryNormalize(Text(parameters, "lang"), out var language))
                    throw ProtocolException.InvalidParams("'lang' must be 'dax' or 'm'.");
                var issues = await ExpressionDiagnostics.AnalyzeAsync(expression, language, cancellationToken);
                return Envelope(new JsonObject
                {
                    ["diagnostics"] = JsonSerializer.SerializeToNode(issues, ProtocolJsonContext.Default.IReadOnlyListExpressionDiagnostic)
                }, Bind());
            case "dax.vocabulary":
                Only(parameters, method);
                return Envelope(new JsonObject
                {
                    ["functions"] = JsonSerializer.SerializeToNode(DaxLanguage.FunctionNames, ProtocolJsonContext.Default.IReadOnlyListString),
                    ["keywords"] = JsonSerializer.SerializeToNode(DaxLanguage.Keywords, ProtocolJsonContext.Default.IReadOnlyListString)
                }, Bind());
        }

        var scope = Bind() ?? throw ProtocolException.Tomix(
            "TOMIX_SESSION_NO_MODEL", $"No model is open for '{method}'.", "Send 'session.open' first.", exitCode: 2);
        await ResolveIdAsync(scope, method, parameters, cancellationToken);
        if (method is "workspace.parameters" or "deploy.parameters")
            return await DeploymentParametersAsync(scope, method, parameters, cancellationToken);
        if (method == "model.metrics" && _host.Opener.Metrics is { } metrics)
            return await StorageMetricsAsync(scope, parameters, metrics, cancellationToken);
        if (method is "query.run" or "query.profile")
            return await QueryAsync(scope, method, parameters, cancellationToken);
        if (method is "data.refresh" or "model.refresh")
            return await RefreshDataAsync(scope, method, parameters, cancellationToken);
        if (method is "workspace.configure" or "workspace.deploy" or "deploy.preview" or "deploy.apply" || (method == "session.save" && parameters.ContainsKey("expectedWorkspace")))
        {
            if (_handler!.InTransaction)
                throw ProtocolException.Tomix("TOMIX_SESSION_TRANSACTION_OPEN", "A model transaction is open.",
                    "Commit or roll back the transaction first.", 2);
            await _host.WorkspaceGate.WaitAsync(cancellationToken);
            try
            {
                if (method == "workspace.configure")
                    return await ConfigureWorkspaceAsync(scope, parameters, cancellationToken);
                if (method == "workspace.deploy")
                    return await DeployWorkspaceAsync(scope, parameters, cancellationToken);
                if (method is "deploy.preview" or "deploy.apply")
                    return await DirectDeployAsync(scope, method, parameters, cancellationToken);
                parameters.Remove("expectedWorkspace", out var expected);
                return await SaveReviewedAsync(scope, parameters, expected, cancellationToken);
            }
            finally
            {
                _host.WorkspaceGate.Release();
            }
        }
        if (method == "session.snapshot")
            return Envelope(await SnapshotAsync(scope, Flag(parameters, "includeMetadata"), cancellationToken), scope);
        if (method == "model.tree")
            return Envelope(await TreeAsync(scope, parameters, cancellationToken), scope);
        if (method == "command.run")
            return Envelope(await RunCommandAsync(parameters, cancellationToken), scope);

        if (method == "deps.get")
            Direction(parameters);
        // The CLI interprets an omitted expression as a model-wide format and "-" as stdin.
        // A protocol client's explicit draft must never select either operation.
        if (method == "dax.format" && parameters.ContainsKey("expression"))
        {
            var draft = Text(parameters, "expression");
            if (string.IsNullOrWhiteSpace(draft) || draft == "-")
                throw ProtocolException.InvalidParams("Pass DAX or M text in 'expression' to format a draft.");
        }
        var editable = method == "object.get" && Flag(parameters, "editable");
        if (method == "object.get")
            parameters.Remove("editable");
        var route = ProtocolRoutes.All[method];
        var arguments = ProtocolRoutes.Arguments(method, route, parameters, _root!);
        JsonObject result;
        if (method is "deps.get" or "dax.check" or "bpa.run" && !_handler!.InTransaction)
        {
            if (parameters.All(pair => pair.Key == "progressToken") && _host.Diagnostics.Answer(method, scope.Session) is { } recomputed)
                return recomputed;

            // Analysis reads the published snapshot: it waits for no other client's lease, and it
            // reuses what the host built for that version (ADR 0001 §3).
            var snapshot = await scope.Session.GetLiveSnapshotAsync(cancellationToken);
            scope.Source.Snapshot = snapshot;
            try
            {
                result = await RunAsync(method, arguments, cancellationToken);
            }
            finally
            {
                scope.Source.Snapshot = null;
            }

            result["version"] = snapshot.Version;
        }
        else
        {
            result = await RunAsync(method, arguments, cancellationToken);
        }

        if (method == "object.get")
            await AddObjectMetadataAsync(scope, result["data"], editable, cancellationToken);
        if (method == "session.status" && result["data"] is JsonObject status)
        {
            if (scope.Model.IsRemote)
                status["model"] = DisplayEndpoint(scope.Model.Value);
            var mirror = _host.Opener.WorkspaceMirror(scope.Model);
            if (mirror is not null)
                status["workspace"] = WorkspaceTarget(mirror);
            if (await DataTargetAsync(scope, mirror, cancellationToken) is { } target)
            {
                status["dataTarget"] = WorkspaceTarget(target);
                if (scope.Session.IsDirty)
                {
                    var snapshot = await scope.Session.GetLiveSnapshotAsync(cancellationToken);
                    var names = new JsonArray();
                    foreach (var table in snapshot.Snapshot.Objects)
                        if (table.Kind == ModelObjectKind.Table && !HasSavedName(scope.Session, table))
                            names.Add(table.Name);
                    if (names.Count > 0) status["unsavedTables"] = names;
                }
            }
            if (scope.Model.Database is { } database)
                status["database"] = database;
        }
        Announce(method, parameters, result);
        return result;
    }

    /// <summary>
    /// The client has gone: its open transaction is rolled back, and the session stays with the
    /// host for the other clients. The host decides when the session itself closes.
    /// </summary>
    public async ValueTask DetachAsync()
    {
        await DiscardDeployPreviewAsync();
        if (Bind() is not null && _handler!.InTransaction)
        {
            var transaction = _handler.Status().Data!.Transaction!.Id;
            _host.Log.WriteLine($"[tx serve] {_client} left with a transaction open; it is rolled back");
            await _handler.RollbackOpenTransactionAsync(CancellationToken.None);
            _host.Broadcast("transaction.closed", new JsonObject
            {
                ["transaction"] = transaction,
                ["client"] = _client,
                ["outcome"] = "rolledBack"
            });
        }

        if (_joined)
            _host.Leave(this);
    }

    /// <summary>
    /// The host's session as this client sees it: a command tree and session commands that act
    /// under this client's name, rebuilt when the host opens another model.
    /// </summary>
    private SessionScope? Bind()
    {
        var session = _host.Session;
        if (ReferenceEquals(session, _bound) && _root is not null)
            return _scope;

        _bound = session;
        _scope = session is null ? null : new SessionScope(new LiveSessionSource(session, new LiveLeaseOptions(_client)));
        _handler = session is null ? null : new LiveSessionHandler(session, _client);
        _root = _host.BuildRoot(_scope, _handler is null ? [] : SessionCommands.Build(_handler));
        return _scope;
    }

    // Older clients display these labels verbatim. Keep connection options private
    // to the host, including when a provider returns its full connection string.
    private static string DisplayEndpoint(string value)
    {
        var endpoint = ModelReference.DataSourceOf(value);
        return ModelReference.IsConnectionString(endpoint) ? "XMLA server" : endpoint;
    }

    private static JsonObject WorkspaceTarget(ModelReference mirror)
        => new() { ["server"] = DisplayEndpoint(mirror.Value), ["database"] = mirror.Database };

    private static async Task<ModelReference?> DataTargetAsync(SessionScope scope, ModelReference? mirror, CancellationToken cancellationToken)
    {
        if (!scope.Model.IsRemote)
            return mirror is { IsRemote: true } && !string.IsNullOrWhiteSpace(mirror.Database) ? mirror : null;
        if (!string.IsNullOrWhiteSpace(scope.Model.Database))
            return scope.Model;
        // A server connection opened without a catalog (e.g. Desktop) has already selected a database.
        var snapshot = await scope.Session.GetLiveSnapshotAsync(cancellationToken);
        return scope.Model with { Database = snapshot.Snapshot.Name };
    }

    private async Task<JsonNode> StorageMetricsAsync(SessionScope scope, JsonObject parameters, VertipaqHandler metrics,
        CancellationToken cancellationToken)
    {
        Only(parameters, "model.metrics", "expectedTarget");
        if (parameters["expectedTarget"] is not JsonObject expected)
            throw ProtocolException.InvalidParams("model.metrics needs the reviewed 'expectedTarget'.");
        var target = await DataTargetAsync(scope, _host.Opener.WorkspaceMirror(scope.Model), cancellationToken)
            ?? throw ProtocolException.Tomix("TOMIX_VERTIPAQ_UNSUPPORTED_SOURCE", "Storage metrics require a live model.",
                "Open a server model or enable a workspace mirror.", 2);
        var destination = WorkspaceTarget(target);
        if (!JsonNode.DeepEquals(expected, destination))
            throw ProtocolException.Tomix("TOMIX_CONFIRMATION_REQUIRED", "The model destination changed.",
                "Review the server and database before requesting metrics again.", 1);

        // The analyzer uses a separate read connection to the captured target.
        // Never take a path, connection string, export or mutation option from the client.
        var request = new VertipaqRequest(target, RemoteSyncTarget: null, TableFilter: null, ImportPath: null,
            ExportPath: null, Obfuscate: false, Annotate: false, Save: false);
        var result = await metrics.HandleAsync(request, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        if (!result.Success || result.Data is null)
        {
            var diagnostic = result.Diagnostics.First();
            throw ProtocolException.Tomix(diagnostic.Code, diagnostic.Message, diagnostic.Hint, result.ExitCode);
        }

        var stats = result.Data.Stats with { ServerName = null };
        return Envelope(new JsonObject
        {
            ["target"] = destination,
            ["stats"] = JsonSerializer.SerializeToNode(stats, ProtocolJsonContext.Default.VertipaqModelStats)
        }, scope);
    }

    private static bool HasSavedName(ILiveModelSession session, ModelObject table)
        => session.SavedTableNames is { } saved
            ? table.Id is { } id && saved.TryGetValue(id, out var name) && name == table.Name
            : !session.IsDirty;

    private async Task<JsonNode> RefreshDataAsync(SessionScope scope, string method, JsonObject parameters, CancellationToken cancellationToken)
    {
        var token = ProgressToken(parameters);
        IReadOnlyList<string>? tables = null;
        if (method == "data.refresh")
        {
            Only(parameters, method, "table", "expectedTarget", "expectedTableId");
            var table = Text(parameters, "table");
            if (string.IsNullOrWhiteSpace(table))
                throw ProtocolException.InvalidParams("data.refresh needs a table name.");
            tables = [table];
        }
        else
        {
            Only(parameters, method, "expectedTarget");
        }
        if (parameters["expectedTarget"] is not JsonObject expected)
            throw ProtocolException.InvalidParams($"{method} needs the reviewed 'expectedTarget'.");
        var target = await DataTargetAsync(scope, _host.Opener.WorkspaceMirror(scope.Model), cancellationToken)
            ?? throw ProtocolException.Tomix("TOMIX_REFRESH_NO_REMOTE_TARGET", "This model has no server refresh target.",
                "Open a server model or enable a workspace mirror.", 2);
        if (!JsonNode.DeepEquals(expected, WorkspaceTarget(target)))
            throw ProtocolException.Tomix("TOMIX_CONFIRMATION_REQUIRED", "The refresh destination has changed.",
                "Review the current server and database and confirm the refresh again.", 1);

        // Keep a save or a second rename from changing the identity between
        // confirmation and dispatch. A primary refresh joins this same lease.
        var snapshot = tables is null ? null : await scope.Session.GetLiveSnapshotAsync(cancellationToken);
        await using var guard = tables is null ? null :
            await scope.Session.LeaseAsync(new LiveLeaseOptions(_client, method), cancellationToken);
        if (tables is not null && snapshot is not null)
        {
            var table = snapshot.Snapshot.Objects.FirstOrDefault(t => t.Kind == ModelObjectKind.Table && t.Name == tables[0]);
            if (snapshot.Version != guard?.BaseVersion || table is null || !HasSavedName(scope.Session, table) ||
                (Text(parameters, "expectedTableId") is { } id && id != table.Id?.ToString()))
                throw ProtocolException.Tomix("TOMIX_CONFIRMATION_REQUIRED", "The selected table does not match the saved table.",
                    "Save and sync table changes, then review the table again.", 1);
        }

        using var progress = token is null ? null : new RefreshProgressReporter(token, _host.Time,
            notification => Notify("$/progress", notification));
        scope.Source.Options = new LiveLeaseOptions(_client, method);
        var request = new ModelRefreshRequest(target.Database, "full", tables, Partitions: null);
        var result = scope.Model.IsRemote
            ? await RefreshModelHandler.RefreshSavedDataAsync(scope.Source, scope.Model, request, progress, cancellationToken)
            : await RefreshModelHandler.RefreshSavedDataAsync(_host.Opener.SavedModels, target, request, progress, cancellationToken);
        if (!result.Success || result.Data is null)
        {
            var diagnostic = result.Diagnostics.First();
            throw ProtocolException.Tomix(diagnostic.Code, diagnostic.Message, diagnostic.Hint, result.ExitCode);
        }
        if (guard is not null) await guard.CommitAsync(cancellationToken);
        return Envelope(JsonNode.Parse(JsonOutput.Serialize(result.Data))!.AsObject(), scope);
    }

    private async Task<JsonNode> DeployWorkspaceAsync(SessionScope scope, JsonObject parameters, CancellationToken cancellationToken)
    {
        const string method = "workspace.deploy";
        Only(parameters, method, "expectedWorkspace");
        if (!scope.Model.IsLocalPath || parameters["expectedWorkspace"] is not JsonObject expected)
            throw ProtocolException.InvalidParams($"{method} needs a local primary and a reviewed 'expectedWorkspace'.");
        var token = ProgressToken(parameters);
        using var progress = token is null ? null : MutationProgress.Use(message =>
            Notify("$/progress", new JsonObject { ["token"] = token.DeepClone(), ["message"] = message }));
        // Hold the live lease so a save cannot rewrite the TMDL while the one-shot source
        // reads it, or push a newer model before this deployment finishes.
        await using var lease = await scope.Session.LeaseAsync(new LiveLeaseOptions(_client, method), cancellationToken);
        var mirror = _host.Opener.WorkspaceMirror(scope.Model, out var remoteWorkspace);
        CheckWorkspace(expected, mirror);
        using var deployment = remoteWorkspace ? _host.Opener.MirrorParameters.AcquireDeployment(scope.Model, mirror!) : null;
        var overrides = remoteWorkspace ? _host.Opener.MirrorParameters.Read(scope.Model, mirror!).Values : null;
        var result = await ConnectWorkspaceHandler.DeployMirrorAsync(_host.Opener.SavedModels, scope.Model,
            mirror!, overwrite: true, cancellationToken, parameterOverrides: overrides);
        if (!result.Success || result.Data is null)
        {
            var diagnostic = result.Diagnostics.First();
            throw ProtocolException.Tomix(diagnostic.Code, diagnostic.Message, diagnostic.Hint, result.ExitCode);
        }
        await lease.CommitAsync(CancellationToken.None);
        var envelope = JsonNode.Parse(JsonOutput.Serialize(new CommandEnvelope<ModelDeployResult>(result.Data, result.Diagnostics)))!.AsObject();
        if (result.Diagnostics.Count > 0)
            envelope["data"]!["warning"] = string.Join(" ", result.Diagnostics.Select(d => d.Message));
        envelope["version"] = scope.Session.Version;
        return envelope;
    }

    private void CheckWorkspace(JsonNode? expected, ModelReference? mirror)
    {
        var current = mirror is null ? null : WorkspaceTarget(mirror);
        if (JsonNode.DeepEquals(expected, current))
            return;
        Notify("workspace.changed", new JsonObject { ["enabled"] = mirror is not null, ["workspace"] = current });
        throw ProtocolException.Tomix("TOMIX_WORKSPACE_CHANGED", "The workspace mirror has changed.",
            "Review the current target and try again.", 1);
    }

    private async Task<JsonNode> SaveReviewedAsync(SessionScope scope, JsonObject parameters, JsonNode? expected, CancellationToken cancellationToken)
    {
        var mirror = _host.Opener.WorkspaceMirror(scope.Model, out var remoteWorkspace);
        CheckWorkspace(expected, mirror);
        scope.ReviewedMirror = mirror;
        scope.ReviewedRemoteWorkspace = remoteWorkspace;
        if (mirror is null)
            parameters["noSync"] = true;
        try
        {
            const string method = "session.save";
            var args = ProtocolRoutes.Arguments(method, ProtocolRoutes.All[method], parameters, _root!);
            var result = await RunAsync(method, args, cancellationToken);
            Announce(method, parameters, result);
            return result;
        }
        finally
        {
            scope.ReviewedMirror = null;
            scope.ReviewedRemoteWorkspace = false;
        }
    }

    private async Task<JsonObject> BrowseWorkspaceAsync(string method, JsonObject parameters, CancellationToken cancellationToken)
    {
        var args = new List<string> { "connect", "--list" };
        if (method == "workspace.list")
        {
            Only(parameters, method);
            args.Add("--remote");
        }
        else
        {
            Only(parameters, method, "server", "workspaceId");
            var server = Text(parameters, "server");
            if (string.IsNullOrWhiteSpace(server))
                throw ProtocolException.InvalidParams("workspace.models needs a workspace name or XMLA server.");
            if (Text(parameters, "workspaceId") is { } id)
                args.Add($"--workspace-id={id}");
            args.AddRange(["--names-only", "--", server.Trim()]);
        }

        var scope = Bind();
        var envelope = await RunJsonAsync(_root!, method, args, _host.Log, cancellationToken);
        envelope["version"] = scope?.Session.Version ?? 0;
        return envelope;
    }

    private async Task<JsonNode> ConfigureWorkspaceAsync(SessionScope scope, JsonObject parameters, CancellationToken cancellationToken)
    {
        Only(parameters, "workspace.configure", "enabled", "server", "database", "overwrite", "deploy", "expectedWorkspace",
            "parameterOverrides", "expectedParameterRevision");
        if (parameters["enabled"] is null || !scope.Model.IsLocalPath)
            throw ProtocolException.InvalidParams("workspace.configure needs a local model and an explicit enabled flag.");

        var enable = Flag(parameters, "enabled");
        var deploy = Flag(parameters, "deploy");
        var overrides = ParameterOverrides(parameters, deploy);
        if (deploy && (!enable || !parameters.ContainsKey("expectedWorkspace")))
            throw ProtocolException.InvalidParams("Initial deployment requires enabled:true and the reviewed expectedWorkspace (null if none).");
        if (parameters.ContainsKey("expectedWorkspace"))
            CheckWorkspace(parameters["expectedWorkspace"], _host.Opener.WorkspaceMirror(scope.Model));
        var progressToken = ProgressToken(parameters);
        using var progress = progressToken is null ? null : MutationProgress.Use(message =>
            Notify("$/progress", new JsonObject { ["token"] = progressToken.DeepClone(), ["message"] = message }));
        var arguments = new List<string> { "connect" };
        if (enable)
        {
            var server = ModelReference.NormalizeEndpoint(Text(parameters, "server")?.Trim());
            var database = Text(parameters, "database")?.Trim();
            if (!ModelReference.IsRemoteEndpoint(server) || string.IsNullOrWhiteSpace(database))
                throw ProtocolException.InvalidParams("Specify the workspace or XMLA server and the mirror database.");
            if (deploy)
                return await DeployAndEnableWorkspaceAsync(scope, server!, database, Flag(parameters, "overwrite"),
                    parameters["expectedWorkspace"], progressToken, overrides, Text(parameters, "expectedParameterRevision"), cancellationToken);
            arguments.Add($"--workspace={server}");
            if (Flag(parameters, "overwrite"))
                arguments.Add("--overwrite");
            arguments.AddRange(["--", scope.Model.Value, database]);
        }
        else
        {
            // Disabling an already inactive mirror must leave other models' connections alone.
            if (_host.Opener.WorkspaceMirror(scope.Model) is null)
                return Envelope(new JsonObject { ["enabled"] = false }, scope);
            arguments.AddRange(["--", scope.Model.Value]);
        }

        if (enable)
            await CheckConnectionAsync(token => RunAsync("workspace.configure", arguments, token), cancellationToken);
        else
            await RunAsync("workspace.configure", arguments, cancellationToken);
        var target = _host.Opener.WorkspaceMirror(scope.Model);
        var data = new JsonObject { ["enabled"] = target is not null, ["workspace"] = target is null ? null : WorkspaceTarget(target) };
        _host.Broadcast("workspace.changed", data.DeepClone().AsObject());
        return Envelope(data, scope);
    }

    private async Task<T> CheckConnectionAsync<T>(Func<CancellationToken, Task<T>> check, CancellationToken cancellationToken)
    {
        using var deadline = new CancellationTokenSource(WorkspaceCheckTimeout, _host.Time);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, deadline.Token);
        try
        {
            return await check(linked.Token);
        }
        catch (OperationCanceledException) when (deadline.IsCancellationRequested && !cancellationToken.IsCancellationRequested)
        {
            throw ProtocolException.Tomix("TOMIX_WORKSPACE_UNREACHABLE",
                $"The mirror connection check timed out after {WorkspaceCheckTimeout.TotalSeconds:0} seconds.",
                "Check the server address and your XMLA access, then try again.", 1);
        }
    }

    private async Task<JsonNode> DeployAndEnableWorkspaceAsync(SessionScope scope, string server, string database,
        bool overwrite, JsonNode? expected, JsonNode? progressToken, Dictionary<string, string>? overrides,
        string? expectedRevision, CancellationToken cancellationToken)
    {
        var reviewedConnection = _host.Opener.ActiveConnection;
        MutationProgress.Report("Checking the mirror on the XMLA server…");
        // Only a read can outlive cancellation. Some XMLA drivers block inside ListDatabasesAsync.
        var probe = await CheckConnectionAsync(token =>
            Task.Run(() => _host.Opener.Workspaces.ProbeAsync(new(server, database), token), token).WaitAsync(token), cancellationToken);
        if (probe.Status == ConnectWorkspaceProbeStatus.Unreachable)
            throw ProtocolException.Tomix("TOMIX_WORKSPACE_UNREACHABLE",
                ConnectRenderer.WorkspaceConnectMessage(server, probe.Diagnostics[0].Message), probe.Diagnostics[0].Hint, 1);
        if (probe.Status == ConnectWorkspaceProbeStatus.Exists && !overwrite)
            throw ProtocolException.Tomix("TOMIX_CONFIRMATION_REQUIRED",
                $"The mirror database '{database}' already exists on {ModelReference.DataSourceOf(server)}.",
                "Confirm replacement of the destination definition to enable this mirror.", 1);

        var target = ModelReference.Remote(server, probe.ResolvedDatabase ?? database);
        // A live save cannot rewrite the primary files while the deployer reads their saved definition.
        await using var lease = await scope.Session.LeaseAsync(new LiveLeaseOptions(_client, "workspace.configure"), cancellationToken);
        CheckWorkspace(expected, _host.Opener.WorkspaceMirror(scope.Model));
        if (reviewedConnection != _host.Opener.ActiveConnection)
            throw ProtocolException.Tomix("TOMIX_WORKSPACE_CHANGED", "The active connection changed during the mirror check.",
                "Review the connection before deploying.", 1);
        using var deployment = _host.Opener.MirrorParameters.AcquireDeployment(scope.Model, target);
        var settings = _host.Opener.MirrorParameters.Read(scope.Model, target);
        if (overrides is not null || settings.Values.Count > 0)
            CheckMirrorParameterTarget(scope, target);
        if (overrides is not null && expectedRevision != settings.Revision)
            throw ProtocolException.Tomix("TOMIX_WORKSPACE_CHANGED", "The mirror or its parameter settings changed.",
                "Reload the mirror parameters before deploying.", 1);
        cancellationToken.ThrowIfCancellationRequested();
        void ReportDeployment()
        {
            if (progressToken is not null)
                Notify("$/progress", new JsonObject
                {
                    ["token"] = progressToken.DeepClone(),
                    ["stage"] = "deploying",
                    ["message"] = "Deploying the saved primary to the mirror…"
                });
        }
        var deploy = await ConnectWorkspaceHandler.DeployMirrorAsync(_host.Opener.SavedModels, scope.Model, target,
            overwrite, cancellationToken, ReportDeployment, overrides ?? settings.Values);
        if (!deploy.Success)
        {
            var error = deploy.Diagnostics.First(d => d.Severity == DiagnosticSeverity.Error);
            throw ProtocolException.Tomix(error.Code, $"{error.Message} Workspace settings were not changed.", error.Hint, deploy.ExitCode);
        }

        // Complete the local handoff on a successful XMLA response even if the caller just disconnected.
        MutationProgress.Report("Saving workspace settings…");
        try
        {
            if (reviewedConnection != _host.Opener.ActiveConnection)
                throw ProtocolException.Tomix("TOMIX_WORKSPACE_CHANGED",
                    $"Deployed the saved primary to '{target.Database}' on {ModelReference.DataSourceOf(server)}. The active connection changed during deployment.",
                    "Review the current connection before enabling workspace mode.", 1);
            if (overrides is not null)
                _host.Opener.MirrorParameters.Write(scope.Model, target, overrides);
            _host.Opener.SetWorkspaceMirror(scope.Model, target);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            throw ProtocolException.Tomix("TOMIX_WORKSPACE_SETTINGS_FAILED",
                $"Deployed the saved primary to '{target.Database}' on {ModelReference.DataSourceOf(server)}, but could not finish saving workspace settings: {ex.Message}",
                "Check the active connection and write access to the Tomix configuration directory.", 1);
        }
        await lease.CommitAsync(CancellationToken.None);
        var data = new JsonObject { ["enabled"] = true, ["deployed"] = true, ["workspace"] = WorkspaceTarget(target) };
        if (deploy.Diagnostics.Count > 0)
            data["warning"] = string.Join(" ", deploy.Diagnostics.Select(d => d.Message));
        _host.Broadcast("workspace.changed", data.DeepClone().AsObject());
        var response = Envelope(data, scope);
        if (deploy.Diagnostics.Count > 0)
            response["diagnostics"] = JsonNode.Parse(JsonOutput.Serialize(deploy.Diagnostics));
        return response;
    }

    private async Task<JsonNode> QueryAsync(SessionScope scope, string method, JsonObject parameters, CancellationToken cancellationToken)
    {
        var mirror = _host.Opener.WorkspaceMirror(scope.Model);
        var profile = method == "query.profile";
        if (profile)
        {
            Only(parameters, method, "query", "maxRows", "progressToken", "expectedTarget");
            if (parameters["expectedTarget"] is not JsonObject expected)
                throw ProtocolException.InvalidParams("query.profile needs the reviewed 'expectedTarget'.");
            var target = await DataTargetAsync(scope, mirror, cancellationToken);
            if (target is null || !JsonNode.DeepEquals(expected, WorkspaceTarget(target)))
                throw ProtocolException.Tomix("TOMIX_CONFIRMATION_REQUIRED", "The model destination changed.",
                    "Review the server and database before requesting timings again.", 1);
        }
        else
        {
            if (parameters.Remove("expectedWorkspace", out var expected))
                CheckWorkspace(expected, mirror);
            Only(parameters, method, "query", "maxRows", "progressToken");
        }
        var query = Text(parameters, "query") ?? throw ProtocolException.InvalidParams($"{method} needs 'query'.");
        var maxRows = 1000;
        if (parameters.ContainsKey("maxRows") &&
            (parameters["maxRows"] is not JsonValue value || !value.TryGetValue(out maxRows) || maxRows < 1))
            throw ProtocolException.InvalidParams("'maxRows' must be a positive integer.");

        scope.Source.Options = new LiveLeaseOptions(_client, method);
        var result = !scope.Model.IsRemote && mirror is not null
            ? await _host.Opener.Queries.HandleAsync(new QueryModelRequest(
                mirror.Value, null, mirror.Database, null, query, null, maxRows, NoValidate: false, Trace: profile), null, cancellationToken)
            : await QueryModelHandler.HandleSessionAsync(scope.Source, scope.Model, query, maxRows, profile, cancellationToken);
        if (!result.Success || result.Data is null)
        {
            var diagnostic = result.Diagnostics.First();
            throw ProtocolException.Tomix(diagnostic.Code, diagnostic.Message, diagnostic.Hint, result.ExitCode);
        }

        var grid = result.Data with { Server = DisplayEndpoint(result.Data.Server) };
        var envelope = JsonNode.Parse(JsonOutput.Serialize(new CommandEnvelope<QueryModelResult>(grid, result.Diagnostics)))!.AsObject();
        envelope["version"] = scope.Session.Version;
        _host.AnnounceQuery(this, query, grid);
        return envelope;
    }

    private async Task<JsonNode> OpenAsync(JsonObject parameters, CancellationToken cancellationToken)
    {
        var model = Text(parameters, "model");
        var server = Text(parameters, "server");
        var database = Text(parameters, "database");
        var discard = Flag(parameters, "discard");
        Only(parameters, "session.open", "model", "server", "database", "discard");
        if (model is null && server is null)
            throw ProtocolException.InvalidParams("session.open needs 'model', or 'server' and 'database'.");

        Bind();
        if (_host.Session is not null && _host.HasOthers(this))
            throw InUse("open another model");
        if (_handler is { HasUnsavedWork: true } && !discard)
            throw Dirty("open another model");

        var reference = _host.Opener.Resolve(model, server, database);
        var (session, failure) = await OpenOrFailAsync(reference, cancellationToken);
        if (failure is not null)
            throw ProtocolException.Tomix(failure.Code, failure.Message, failure.Hint, exitCode: 2);

        await DiscardDeployPreviewAsync();
        await _host.ReplaceAsync(session);
        var scope = Bind()!;
        return Envelope(StatusData(), scope);
    }

    private async Task<(ILiveModelSession?, TomixDiagnostic?)> OpenOrFailAsync(ModelReference reference, CancellationToken cancellationToken)
    {
        try
        {
            return await _host.Opener.TryOpenAsync(reference, showSpinner: false, cancellationToken);
        }
        catch (ModelLoadException ex)
        {
            return (null, new TomixDiagnostic(
                "TOMIX_MODEL_LOAD_FAILED",
                DiagnosticSeverity.Error,
                ex.Message,
                "Fix the model source and retry; the message lists what could not be loaded."));
        }
    }

    private async Task<JsonNode> CloseAsync(JsonObject parameters, CancellationToken cancellationToken)
    {
        var save = Flag(parameters, "save");
        var discard = Flag(parameters, "discard");
        Only(parameters, "session.close", "save", "discard");
        var scope = Bind() ?? throw ProtocolException.Tomix(
            "TOMIX_SESSION_NO_MODEL", "No model is open to close.", "Send 'session.open' first.", exitCode: 2);
        if (save && discard)
            throw ProtocolException.InvalidParams("session.close takes 'save' or 'discard', not both.");
        if (_host.HasOthers(this))
            throw InUse("close the session");

        if (save)
        {
            if (_handler!.InTransaction)
                throw ProtocolException.Tomix(
                    "TOMIX_SESSION_TRANSACTION_OPEN",
                    "A transaction is open; closing would save part of it.",
                    "Send 'transaction.commit' or 'transaction.rollback' first.",
                    exitCode: 2);
            var saved = await RunAsync("session.save", ["save"], cancellationToken);
            Announce("session.save", [], saved);
        }
        else if (_handler!.HasUnsavedWork && !discard)
        {
            throw Dirty("close the session");
        }

        var version = scope.Session.Version;
        await _handler!.RollbackOpenTransactionAsync(cancellationToken);
        await DiscardDeployPreviewAsync();
        await _host.ReplaceAsync(null);
        return new JsonObject
        {
            ["data"] = new JsonObject { ["closed"] = true, ["saved"] = save },
            ["diagnostics"] = new JsonArray(),
            ["version"] = version
        };
    }

    private ProtocolException Dirty(string action)
        => ProtocolException.Tomix(
            "TOMIX_SESSION_DIRTY",
            $"The session has unsaved changes{(_handler!.InTransaction ? " or an open transaction" : "")}; '{action}' would discard them.",
            "Send 'session.save' first, or pass \"discard\": true.",
            exitCode: 1);

    private ProtocolException InUse(string action)
        => ProtocolException.Tomix(
            "TOMIX_SESSION_IN_USE",
            $"Other clients are working in this session; '{action}' would take it from them.",
            "Disconnect the other clients first, or start another 'tx ui' or 'tx serve' for the other model.",
            exitCode: 1);

    /// <summary>
    /// Runs one command on the session with JSON output and returns its envelope plus the session
    /// version. A command that prints a result is answered with it even when its exit code is not 0
    /// (<c>dax.check</c> on an invalid model); one that prints only an error fails with that error.
    /// </summary>
    private async Task<JsonObject> RunAsync(string method, IReadOnlyList<string> arguments, CancellationToken cancellationToken)
    {
        var scope = _scope!;
        scope.Source.Options = new LiveLeaseOptions(_client, method);
        var envelope = await RunJsonAsync(_root!, method, arguments, _host.Log, cancellationToken);
        if (method == "session.save" && envelope["data"]?["savedTo"] is JsonValue savedTo &&
            savedTo.TryGetValue<string>(out var path) && ModelReference.IsConnectionString(path))
            envelope["data"]!["savedTo"] = DisplayEndpoint(path);
        envelope["version"] = scope.Session.Version;
        return envelope;
    }

    /// <summary>
    /// Runs one command of <paramref name="root"/> with JSON output and returns its envelope; the
    /// host's diagnostics recompute runs its commands this way too.
    /// </summary>
    internal static async Task<JsonObject> RunJsonAsync(RootCommand root, string method, IReadOnlyList<string> arguments, TextWriter log, CancellationToken cancellationToken)
    {
        string[] args = [.. arguments.TakeWhile(arg => arg != "--"), "--output-format", "json", "--error-format", "json", "--quiet", "--non-interactive", .. arguments.SkipWhile(arg => arg != "--")];
        var parseResult = root.Parse(args, new ParserConfiguration { ResponseFileTokenReplacer = null });
        if (parseResult.Errors.Count > 0)
            throw ProtocolException.InvalidParams(string.Join(" ", parseResult.Errors.Select(error => error.Message)));

        var stdout = new StringWriter();
        var stderr = new StringWriter();
        var exitCode = await ConsoleRouting.CaptureAsync(stdout, stderr, async () =>
        {
            try
            {
                return await parseResult.InvokeAsync(
                    new InvocationConfiguration { EnableDefaultExceptionHandler = false, ProcessTerminationTimeout = null },
                    cancellationToken);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                return Program.ReportFailure(ex, parseResult);
            }
        });
        cancellationToken.ThrowIfCancellationRequested();

        if (stderr.ToString() is { Length: > 0 } commentary && Json(commentary) is not JsonObject)
            log.Write(commentary);
        if (Json(stdout.ToString()) is JsonObject { } envelope && envelope.ContainsKey("data"))
            return envelope;

        if (Json(stderr.ToString()) is JsonObject error)
            throw ProtocolException.Tomix(
                (string?)error["code"] ?? "TOMIX_UNEXPECTED",
                (string?)error["error"] ?? $"{method} failed.",
                (string?)error["hint"],
                exitCode == 0 ? 1 : exitCode);

        throw new ProtocolException(
            ProtocolErrors.InternalError,
            $"{method} produced no result (exit code {exitCode}).",
            new JsonObject { ["code"] = "TOMIX_UNEXPECTED", ["output"] = stdout + stderr.ToString() });
    }

    /// <summary>
    /// <c>command.run</c>: a one-shot command a caller routed to this session (#400), run as it would
    /// run in <c>tx interactive</c>, with its output and exit code as the result. Only the commands
    /// <see cref="LiveCommandRoute.Commands"/> lists run, so a caller cannot reopen the session.
    /// </summary>
    private async Task<JsonObject> RunCommandAsync(JsonObject parameters, CancellationToken cancellationToken)
    {
        Only(parameters, "command.run", "args", "stdin", "colorSystem", "width");
        if (parameters["args"] is not JsonArray items || items.Count == 0)
            throw ProtocolException.InvalidParams("command.run needs 'args': the command line, for example [\"set\", \"Sales/Margin\", \"--set\", \"FormatString=0%\"].");
        var args = items.Select(item => item is JsonValue value && value.GetValueKind() == JsonValueKind.String
            ? value.GetValue<string>()
            : throw ProtocolException.InvalidParams("'args' must be an array of strings.")).ToArray();
        var stdin = Text(parameters, "stdin");
        var colors = Text(parameters, "colorSystem") is { } name
            ? Enum.TryParse<Spectre.Console.ColorSystem>(name, ignoreCase: true, out var parsed) && Enum.IsDefined(parsed)
                ? parsed
                : throw ProtocolException.InvalidParams($"'colorSystem' must be NoColors, Legacy, Standard, EightBit or TrueColor, not '{name}'.")
            : Spectre.Console.ColorSystem.NoColors;
        int? width = parameters["width"] switch
        {
            null => null,
            JsonValue value when value.TryGetValue<int>(out var columns) && columns > 0 => columns,
            _ => throw ProtocolException.InvalidParams("'width' must be a positive whole number.")
        };

        // Nothing in the session can ask the person anything: a command that would prompt fails instead.
        var parseResult = _root!.Parse(["--non-interactive", .. args], new ParserConfiguration { ResponseFileTokenReplacer = null });
        var command = LiveCommandRoute.CommandPath(parseResult.CommandResult);
        if (!LiveCommandRoute.Commands.Contains(command))
            throw ProtocolException.InvalidParams(
                $"'{(command.Length == 0 ? string.Join(' ', args) : command)}' cannot run through command.run; it runs {string.Join(", ", LiveCommandRoute.Commands)}.");
        if (parseResult.Errors.Count > 0)
            throw ProtocolException.InvalidParams(string.Join(" ", parseResult.Errors.Select(error => error.Message)));

        var session = _scope!.Session;
        var wasDirty = session.IsDirty;
        _scope.Source.Options = new LiveLeaseOptions(_client, command);
        var stdout = new StringWriter();
        var stderr = new StringWriter();
        var exitCode = await ConsoleRouting.CaptureAsync(stdout, stderr, async () =>
        {
            InputValueResolver.Stdin.Value = stdin is null ? null : new StringReader(stdin);
            try
            {
                return await parseResult.InvokeAsync(
                    new InvocationConfiguration { EnableDefaultExceptionHandler = false, ProcessTerminationTimeout = null },
                    cancellationToken);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                return Program.ReportFailure(ex, parseResult);
            }
        }, new CapturedTerminal(colors, width));
        cancellationToken.ThrowIfCancellationRequested();

        // 'save', or an edit with --save, wrote the session back to its source.
        if (wasDirty && !session.IsDirty)
            _host.Broadcast("session.saved", new JsonObject
            {
                ["version"] = session.Version,
                ["savedTo"] = DisplayEndpoint(session.Reference.Value),
                ["persistence"] = "file"
            });

        return new JsonObject
        {
            ["exitCode"] = exitCode,
            ["stdout"] = stdout.ToString(),
            ["stderr"] = stderr.ToString()
        };
    }

    private static JsonNode? Json(string text)
    {
        try
        {
            return text.Length == 0 ? null : JsonNode.Parse(text);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>The events a successful request implies beyond <c>model.changed</c> and <c>session.state</c>.</summary>
    private void Announce(string method, JsonObject parameters, JsonObject result)
    {
        var data = result["data"];
        switch (method)
        {
            case "session.save" when !parameters.ContainsKey("outputFile"):
                _host.Broadcast("session.saved", new JsonObject
                {
                    ["version"] = result["version"]?.DeepClone(),
                    ["savedTo"] = data?["savedTo"]?.DeepClone(),
                    ["persistence"] = data?["persistence"]?.DeepClone()
                });
                break;
            case "transaction.begin":
                _host.Broadcast("transaction.opened", new JsonObject
                {
                    ["transaction"] = data?["transaction"]?.DeepClone(),
                    ["client"] = _client,
                    ["label"] = data?["label"]?.DeepClone()
                });
                break;
            case "transaction.commit" or "transaction.rollback":
                _host.Broadcast("transaction.closed", new JsonObject
                {
                    ["transaction"] = data?["transaction"]?.DeepClone(),
                    ["client"] = _client,
                    ["outcome"] = method == "transaction.commit" ? "committed" : "rolledBack"
                });
                break;
        }
    }

    /// <summary>Replaces an <c>id</c> parameter with the path it names (docs/protocol.md, Addressing objects).</summary>
    private static async Task ResolveIdAsync(SessionScope scope, string method, JsonObject parameters, CancellationToken cancellationToken)
    {
        if (!parameters.ContainsKey("id"))
            return;
        if (parameters.ContainsKey("path"))
            throw ProtocolException.InvalidParams($"{method} takes 'path' or 'id', not both.");

        var text = Text(parameters, "id");
        if (!ObjectId.TryParse(text, out var id))
            throw ProtocolException.InvalidParams($"'{text}' is not an object ID; IDs look like \"o1k3\".");

        var snapshot = await scope.Session.GetLiveSnapshotAsync(cancellationToken);
        if (!snapshot.Index.TryGetObject(id, out var obj))
            throw ProtocolException.Tomix(
                "TOMIX_OBJECT_NOT_FOUND",
                $"No object has ID {text} in this session.",
                "IDs last only for the session; call 'session.snapshot' for the current ones.",
                exitCode: 1);

        // A measure and a partition can share a path. Keep the requested identity when
        // translating to commands that disambiguate by object kind.
        if (obj.Kind == ModelObjectKind.Model)
        {
            if (method is not ("object.get" or "object.set"))
                throw ProtocolException.InvalidParams($"{method} requires a child object of the model.");
            if (Text(parameters, "type") is { } rootType && !rootType.Equals("Model", StringComparison.OrdinalIgnoreCase))
                throw ProtocolException.InvalidParams($"'{text}' identifies the model, not a {rootType}.");
            // The CLI addresses the model by "."; its --type selectors are for child objects.
            parameters.Remove("type");
        }
        else if (method is "object.get" or "object.set" or "object.remove" or "object.move" or "deps.get")
        {
            if (Text(parameters, "type") is { } requested &&
                (!ModelObjectTypeCatalog.TryParse(requested, out var kind) || !obj.Kind.Matches(kind)))
                throw ProtocolException.InvalidParams($"'{text}' identifies a {obj.Kind}, not a {requested}.");
            parameters["type"] = obj.Kind.ToString();
        }

        parameters.Remove("id");
        parameters["path"] = obj.Path;
    }

    /// <summary><c>direction</c> of <c>deps.get</c> as the flags of <c>tx deps</c>.</summary>
    private static void Direction(JsonObject parameters)
    {
        if (!parameters.ContainsKey("direction"))
            return;

        var direction = Text(parameters, "direction");
        parameters.Remove("direction");
        switch (direction)
        {
            case "upstream":
                parameters["upstream"] = true;
                break;
            case "downstream":
                parameters["downstream"] = true;
                break;
            case "both":
                break;
            default:
                throw ProtocolException.InvalidParams($"'direction' must be upstream, downstream or both, not '{direction}'.");
        }
    }

    private async Task<JsonObject> SnapshotAsync(SessionScope scope, bool includeMetadata, CancellationToken cancellationToken)
    {
        var snapshot = await scope.Session.GetLiveSnapshotAsync(cancellationToken);
        var objects = new JsonArray();
        var pending = new Stack<ModelObject>(snapshot.Snapshot.Objects.Reverse());
        while (pending.TryPop(out var node))
        {
            var item = Describe(node);
            if (includeMetadata)
            {
                // Keep this projection small even for large models. Expressions and
                // arbitrary property bags stay behind an explicit object.get.
                item["isHidden"] = node.Hidden;
                if (node.Property(PropertyBagKeys.DisplayFolder) is { Length: > 0 } folder)
                    item["displayFolder"] = folder;
                if (node.Property(PropertyBagKeys.DataType) is { Length: > 0 } dataType)
                    item["dataType"] = dataType;
            }
            objects.Add(item);
            for (var i = node.Children.Count - 1; i >= 0; i--)
                pending.Push(node.Children[i]);
        }

        var result = new JsonObject { ["name"] = snapshot.Snapshot.Name, ["objects"] = objects };
        if (snapshot.Snapshot.RootId.HasValue)
            result["root"] = Describe(snapshot.Snapshot.GetRoot());
        return result;
    }

    private async Task<JsonObject> TreeAsync(SessionScope scope, JsonObject parameters, CancellationToken cancellationToken)
    {
        var path = Text(parameters, "path");
        Only(parameters, "model.tree", "path");
        var snapshot = await scope.Session.GetLiveSnapshotAsync(cancellationToken);
        IReadOnlyList<ModelObject> children = snapshot.Snapshot.Objects;
        JsonNode? parent = null;
        if (path is not null)
        {
            if (!snapshot.Index.TryGetId(path.Trim('/'), out var id) || !snapshot.Index.TryGetObject(id, out var node))
                throw ProtocolException.Tomix(
                    "TOMIX_OBJECT_NOT_FOUND",
                    $"Object not found: {path}",
                    "Call 'model.tree' without a path for the top level, then walk down.",
                    exitCode: 1);
            children = node.Children;
            parent = new JsonObject { ["id"] = node.Id?.ToString(), ["path"] = node.Path };
        }

        var items = new JsonArray();
        foreach (var child in children)
        {
            var item = Describe(child);
            item["hasChildren"] = child.Children.Count > 0;
            items.Add(item);
        }

        return new JsonObject { ["parent"] = parent, ["children"] = items };
    }

    private static JsonObject Describe(ModelObject node)
        => new()
        {
            ["id"] = node.Id?.ToString(),
            ["type"] = node.Kind.ToString(),
            ["path"] = node.Path,
            ["name"] = node.Name
        };

    /// <summary>Adds session IDs and, when requested, editable properties to an <c>object.get</c> result.</summary>
    private static async Task AddObjectMetadataAsync(SessionScope scope, JsonNode? data, bool editable, CancellationToken cancellationToken)
    {
        var snapshot = await scope.Session.GetLiveSnapshotAsync(cancellationToken);
        var pending = new Stack<JsonNode?>([data]);
        while (pending.TryPop(out var node))
        {
            switch (node)
            {
                case JsonObject item:
                    if (!item.ContainsKey("id") && item["path"] is JsonValue path && path.TryGetValue<string>(out var text)
                        && Enum.TryParse<ModelObjectKind>((string?)item["type"], ignoreCase: true, out var kind)
                        && snapshot.Index.TryGetObject(text, kind, out var modelObject))
                    {
                        item.Insert(0, "id", modelObject.Id!.Value.ToString());
                        if (editable && item["properties"] is JsonObject properties)
                        {
                            var writable = ModelPropertyCatalog.WritableTokens(modelObject);
                            // XMLA only accepts a model locale change before any child objects exist.
                            if (kind == ModelObjectKind.Model && scope.Model.IsRemote && modelObject.Children.Count > 0)
                                writable = writable.Where(key => key is not ("culture" or "collation"));
                            if (kind == ModelObjectKind.Model && snapshot.RootPropertyChoices is { } choices)
                            {
                                writable = writable.Where(key => !choices.TryGetValue(key, out var values) || values.Count > 0);
                                var options = new JsonObject();
                                foreach (var (key, values) in choices.Where(entry => entry.Value.Count > 0))
                                    options[key] = new JsonArray([.. values.Select(value => (JsonNode)value)]);
                                item["propertyChoices"] = options;
                            }
                            var tokens = writable.Concat(properties
                                .Select(pair => pair.Key).Where(key => key.StartsWith("annotation:", StringComparison.Ordinal)
                                    || key.StartsWith("translation:", StringComparison.Ordinal)));
                            item["writableProperties"] = new JsonArray([.. tokens.Select(key => (JsonNode)key)]);
                            if (modelObject.Kind == ModelObjectKind.Relationship)
                                item["relationshipName"] = ObjectPath.Parse(modelObject.Path)[^1].Text;
                        }
                    }
                    foreach (var (_, child) in item)
                        pending.Push(child);
                    break;
                case JsonArray items:
                    foreach (var child in items)
                        pending.Push(child);
                    break;
            }
        }
    }

    private JsonObject StatusData()
    {
        var status = _handler!.Status().Data!;
        return new JsonObject
        {
            ["model"] = DisplayEndpoint(status.Model),
            ["source"] = status.Source,
            ["state"] = JsonSerializer.SerializeToNode(status.State, ProtocolJsonContext.Default.SessionState),
            ["dirty"] = status.Dirty,
            ["version"] = status.Version,
            ["undoSteps"] = status.UndoSteps,
            ["redoSteps"] = status.RedoSteps,
            ["transaction"] = null,
            ["canReload"] = status.CanReload,
            ["sourceUnavailable"] = status.SourceUnavailable
        };
    }

    private static JsonObject Envelope(JsonObject data, SessionScope? scope)
        => new() { ["data"] = data, ["diagnostics"] = new JsonArray(), ["version"] = scope?.Session.Version ?? 0 };

    private static string? Text(JsonObject parameters, string name)
        => parameters[name] switch
        {
            null => null,
            JsonValue value when value.GetValueKind() == JsonValueKind.String => value.GetValue<string>(),
            _ => throw ProtocolException.InvalidParams($"'{name}' must be a string.")
        };

    private static bool Flag(JsonObject parameters, string name)
        => parameters[name] switch
        {
            null => false,
            JsonValue value when value.GetValueKind() is JsonValueKind.True or JsonValueKind.False => value.GetValue<bool>(),
            _ => throw ProtocolException.InvalidParams($"'{name}' must be true or false.")
        };

    private static void Only(JsonObject parameters, string method, params string[] names)
    {
        if (parameters.Select(pair => pair.Key).FirstOrDefault(key => !names.Contains(key) && key != "progressToken") is { } unknown)
            throw ProtocolException.InvalidParams($"'{unknown}' is not a parameter of {method}.");
    }

    private static JsonNode? ProgressToken(JsonObject parameters)
    {
        var token = parameters["progressToken"];
        if (token is not null && (token is not JsonValue value ||
            !(value.TryGetValue<string>(out _) || value.TryGetValue<long>(out _) || value.TryGetValue<int>(out _))))
            throw ProtocolException.InvalidParams("'progressToken' must be a string or integer.");
        return token;
    }
}
