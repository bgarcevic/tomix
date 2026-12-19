using Tomix.App.Diagnostics;
using Tomix.Core.Authentication;
using Tomix.Core.Models;
using Tomix.Core.Results;

namespace Tomix.App.Connect;

/// <summary>
/// <c>tx connect &lt;server&gt; --list</c>: enumerates the semantic models (databases) on a remote
/// XMLA endpoint without connecting to one or touching the saved session — the non-interactive
/// counterpart of the model picker, for scripts and agents. The server may be a bare workspace
/// name; it is normalized to an endpoint the same way <c>tx connect</c> does.
/// </summary>
public sealed class ConnectRemoteListHandler
{
    private readonly IReadOnlyList<IModelProvider> _providers;

    public ConnectRemoteListHandler(IEnumerable<IModelProvider> providers)
        => _providers = providers.ToList();

    public async Task<TomixResult<ConnectRemoteListResult>> HandleAsync(
        string server,
        CancellationToken cancellationToken,
        IWorkspaceCatalog? workspaceCatalog = null,
        string? workspaceId = null,
        bool namesOnly = false)
    {
        var endpoint = ModelReference.NormalizeEndpoint(server.Trim());
        var reference = ModelReference.Remote(endpoint);
        var redacted = namesOnly ? RedactedServer(endpoint) : null;
        var displayServer = redacted ?? endpoint;
        if (!reference.IsRemote)
            return TomixResult<ConnectRemoteListResult>.Fail(
                "TOMIX_NO_PROVIDER",
                $"Not a remote endpoint: {redacted ?? server}",
                exitCode: 2,
                hint: "Pass a workspace name or an XMLA endpoint (powerbi://, asazure://, localhost:<port>).");

        var catalog = _providers.OfType<IServerCatalog>().FirstOrDefault(c => c.CanList(reference));
        try
        {
            if (namesOnly && workspaceId is null && workspaceCatalog is not null &&
                WorkspaceInfo.HomeWorkspaceName(server) is { } name)
            {
                var match = await FindWorkspaceAsync(name, workspaceCatalog, catalog is not null, cancellationToken).ConfigureAwait(false);
                if (match is not null)
                {
                    workspaceId = match.Id;
                    reference = ModelReference.Remote(match.XmlaEndpoint);
                    displayServer = match.XmlaEndpoint;
                }
            }
            if (catalog is null && (workspaceCatalog is null || string.IsNullOrWhiteSpace(workspaceId)))
                return TomixResult<ConnectRemoteListResult>.Fail(
                    "TOMIX_NO_PROVIDER", $"No provider can list models on '{displayServer}'.", exitCode: 2);
            var result = await ListModelsAsync(reference, catalog, workspaceCatalog, workspaceId, cancellationToken).ConfigureAwait(false);
            if (namesOnly)
                result = result with { Server = displayServer, Models = result.Models.Select(m => new ServerDatabaseInfo(m.Name)).ToList() };
            return TomixResult<ConnectRemoteListResult>.Ok(result);
        }
        catch (AuthenticationRequiredException ex)
        {
            return TomixResult<ConnectRemoteListResult>.Fail(
                "TOMIX_AUTH_REQUIRED",
                redacted is null ? ex.Message : "Authentication is required for the supplied connection.",
                exitCode: 1,
                hint: "Run 'tx auth login' to authenticate, or use --auth spn for service principal.");
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return TomixResult<ConnectRemoteListResult>.Fail(
                "TOMIX_REMOTE_LIST_FAILED",
                redacted is null ? RemoteConnectError.Describe(endpoint, ex) : $"Could not list models on '{displayServer}'.",
                exitCode: 1,
                hint: "Verify the workspace name or endpoint and that your account can access it.");
        }
    }

    // Keep connection properties, URI user info and query parameters out of picker responses and diagnostics.
    private static string? RedactedServer(string endpoint)
    {
        var dataSource = ModelReference.DataSourceOf(endpoint);
        if (Uri.TryCreate(dataSource, UriKind.Absolute, out var address) &&
            (address.UserInfo.Length > 0 || address.Query.Length > 0))
            return new UriBuilder(address) { UserName = "", Password = "", Query = "", Fragment = "" }.Uri.AbsoluteUri;
        if (dataSource != endpoint)
            return dataSource;
        return ModelReference.IsConnectionString(endpoint) ? "the supplied connection" : null;
    }

    private static async Task<WorkspaceInfo?> FindWorkspaceAsync(
        string name, IWorkspaceCatalog catalog, bool canFallBack, CancellationToken cancellationToken)
    {
        IReadOnlyList<WorkspaceInfo> workspaces;
        try
        {
            workspaces = await catalog.ListWorkspacesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not OperationCanceledException && canFallBack)
        {
            // A caller can have XMLA access even if tenant discovery is unavailable.
            return null;
        }
        var matches = workspaces.Where(w => string.Equals(w.Name, name, StringComparison.OrdinalIgnoreCase)).Take(2).ToList();
        if (matches.Count > 1)
            throw new InvalidOperationException($"Several workspaces are named '{name}'. Browse workspaces and select the intended workspace ID.");
        return matches.SingleOrDefault() is { IsOnDedicatedCapacity: true, Id.Length: > 0 } match ? match : null;
    }

    /// <summary>A resolved group ID uses the REST catalog with an XMLA fallback. Other endpoints use XMLA.</summary>
    public static async Task<ConnectRemoteListResult> ListModelsAsync(
        ModelReference endpoint, IServerCatalog? serverCatalog, IWorkspaceCatalog? workspaceCatalog,
        string? workspaceId, CancellationToken cancellationToken)
    {
        IReadOnlyList<ServerDatabaseInfo> databases;
        string? note = null;
        if (workspaceCatalog is not null && !string.IsNullOrWhiteSpace(workspaceId))
        {
            try
            {
                databases = await workspaceCatalog.ListDatasetsAsync(workspaceId, cancellationToken).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is not OperationCanceledException && serverCatalog is not null)
            {
                databases = await serverCatalog.ListDatabasesAsync(endpoint, cancellationToken).ConfigureAwait(false);
                note = $"Listed models over XMLA; the Power BI dataset API failed: {ex.Message}";
            }
        }
        else
        {
            if (serverCatalog is null)
                throw new InvalidOperationException($"No provider can list models on '{endpoint.Value}'.");
            databases = await serverCatalog.ListDatabasesAsync(endpoint, cancellationToken).ConfigureAwait(false);
        }
        return new(endpoint.Value, databases.OrderBy(d => d.Name, StringComparer.OrdinalIgnoreCase).ToList(), note);
    }
}

/// <param name="Server">The normalized XMLA endpoint that was listed; pass it to <c>tx connect</c>.</param>
/// <param name="Models">The databases on the endpoint, sorted by name.</param>
/// <param name="Note">Explains an XMLA fallback to an interactive caller.</param>
public sealed record ConnectRemoteListResult(string Server, IReadOnlyList<ServerDatabaseInfo> Models, string? Note = null);
