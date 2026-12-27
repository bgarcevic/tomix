using Tomix.Core.Models;

namespace Tomix.App.Connect;

/// <summary>Lists the Power BI workspaces visible to the signed-in identity.</summary>
public interface IWorkspaceCatalog
{
    Task<IReadOnlyList<WorkspaceInfo>> ListWorkspacesAsync(CancellationToken cancellationToken);

    /// <summary>
    /// Lists the semantic models in a workspace by its REST group id. This is the fast path for
    /// the interactive model picker: one REST call, versus the XMLA handshake an
    /// <see cref="IServerCatalog"/> pays to reach the same names.
    /// </summary>
    Task<IReadOnlyList<ServerDatabaseInfo>> ListDatasetsAsync(
        string workspaceId,
        CancellationToken cancellationToken);
}

/// <summary>A Power BI workspace as reported by the REST API.</summary>
public sealed record WorkspaceInfo(string Id, string Name, bool IsOnDedicatedCapacity)
{
    private const string MyOrg = "powerbi://api.powerbi.com/v1.0/myorg/";

    /// <summary>The workspace's XMLA endpoint (<c>powerbi://api.powerbi.com/v1.0/myorg/&lt;name&gt;</c>).</summary>
    public string XmlaEndpoint { get; init; } = MyOrg + Uri.EscapeDataString(Name);

    /// <summary>Extracts a literal workspace name only when this tenant's REST catalog describes the supplied server.</summary>
    public static string? HomeWorkspaceName(string server)
    {
        var input = server.Trim();
        if (input.StartsWith(MyOrg, StringComparison.OrdinalIgnoreCase))
        {
            var segment = input[MyOrg.Length..];
            // Only a single workspace path segment is part of the v1 myorg address.
            if (segment.Length == 0 || segment.IndexOfAny(['/', '\\', '?', '#', ';']) >= 0)
                return null;
            return Uri.UnescapeDataString(segment);
        }

        if (input.Length == 0 || ModelReference.IsRemoteEndpoint(input) ||
            input.Contains("://", StringComparison.Ordinal) || input.IndexOfAny(['/', '\\', ';']) >= 0)
            return null;
        return Uri.UnescapeDataString(input);
    }
}

public sealed record ConnectWorkspaceListResult(IReadOnlyList<WorkspaceInfo> Workspaces, int HiddenCount)
{
    public static async Task<ConnectWorkspaceListResult> ReadAsync(IWorkspaceCatalog catalog, CancellationToken cancellationToken)
    {
        var all = await catalog.ListWorkspacesAsync(cancellationToken).ConfigureAwait(false);
        // A legacy tenant may contain duplicate workspace names. XMLA accepts the group ID
        // as a suffix to disambiguate them, while the REST model listing uses the ID directly.
        var workspaces = all.GroupBy(w => w.Name, StringComparer.OrdinalIgnoreCase)
            .SelectMany(group => group.Count() > 1
                ? group.Select(w => w with { XmlaEndpoint = w.XmlaEndpoint + "%20-%20" + w.Id })
                : group)
            .Where(w => w.IsOnDedicatedCapacity)
            .OrderBy(w => w.Name, StringComparer.OrdinalIgnoreCase)
            .ThenBy(w => w.Id, StringComparer.Ordinal)
            .ToList();
        return new(workspaces, all.Count - workspaces.Count);
    }
}
