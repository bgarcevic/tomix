using System.Text.Json;
using Tomix.App.Connect;
using Tomix.Cli.Commands;
using Tomix.Core.Models;

namespace Tomix.Cli.Tests;

/// <summary>
/// <c>tx connect &lt;server&gt; --list</c> is the non-interactive way to enumerate the models on a
/// workspace that hosts several: it must work without a TTY, emit parseable JSON, and never
/// touch the saved session.
/// </summary>
[Collection(ConsoleStateCollection.Name)]
public sealed class ConnectRemoteListTests
{
    [Fact]
    public void RemoteList_ReturnsDistinctEndpointsForDuplicateNames_AndPreservesEscaping()
    {
        var services = TestServices.Create();
        var catalog = new FakeWorkspaceCatalog(
            new WorkspaceInfo("550e8400-e29b-41d4-a716-446655440000", "Sales #1", true),
            new WorkspaceInfo("550e8400-e29b-41d4-a716-446655440001", "Sales #1", true));
        var root = TestRoot.With(new ConnectCommand([], catalog, () => null, services.State).Build());
        var run = ConsoleCapture.InvokeThroughProgram(root.Parse(["connect", "--remote", "--list", "--output-format", "json"]));
        Assert.Equal(0, run.ExitCode);
        using var json = JsonDocument.Parse(run.Stdout);
        var workspaces = json.RootElement.GetProperty("data").GetProperty("workspaces").EnumerateArray().ToList();
        Assert.Equal(2, workspaces.Count);
        Assert.Equal(2, workspaces.Select(w => w.GetProperty("server").GetString()).Distinct().Count());
        Assert.All(workspaces, w => Assert.Equal("powerbi://api.powerbi.com/v1.0/myorg/Sales%20%231%20-%20" + w.GetProperty("id").GetString(), w.GetProperty("server").GetString()));
        Assert.Null(services.State.LoadCurrentSession());
    }

    [Theory]
    [InlineData("Workspace", false, "--list")]
    [InlineData("localhost:1234", true, "Power BI endpoint")]
    [InlineData("powerbi://api.powerbi.com/v1.0/partner/Sales", true, "Power BI endpoint")]
    public void WorkspaceId_RequiresListingOnPowerBi(string server, bool list, string expectedMessage)
    {
        var services = TestServices.Create();
        var root = TestRoot.With(new ConnectCommand([], FakeWorkspaceCatalog.Empty, () => null, services.State).Build());
        var args = new List<string> { "connect", server, "--workspace-id", "550e8400-e29b-41d4-a716-446655440000", "--error-format", "json" };
        if (list)
            args.Add("--list");
        var run = ConsoleCapture.InvokeThroughProgram(root.Parse(args.ToArray()));
        Assert.Equal(2, run.ExitCode);
        Assert.Contains(expectedMessage, run.Stderr);
        Assert.Null(services.State.LoadCurrentSession());
    }

    [Fact]
    public void Json_ListsModels_WithoutChangingTheSession()
    {
        var services = TestServices.Create();
        var catalog = new FakeWorkspaceCatalog(new WorkspaceInfo("id", "Workspace", true));
        var root = TestRoot.With(new ConnectCommand(
            [new CatalogProvider("Sales", "Finance")], catalog, () => null, services.State).Build());

        var captured = ConsoleCapture.InvokeThroughProgram(
            root.Parse(["connect", "Workspace", "--list", "--output-format", "json", "--non-interactive"]));

        Assert.Equal(0, captured.ExitCode);
        using var json = JsonDocument.Parse(captured.Stdout);
        var data = json.RootElement.GetProperty("data");
        Assert.Equal("powerbi://api.powerbi.com/v1.0/myorg/Workspace", data.GetProperty("server").GetString());
        Assert.Equal(
            ["Finance", "Sales"],
            data.GetProperty("models").EnumerateArray().Select(m => m.GetProperty("name").GetString()));
        Assert.Equal(0, catalog.WorkspaceRequests);
        Assert.Null(services.State.LoadCurrentSession());
    }

    [Theory]
    [InlineData("sales #1")]
    [InlineData("Sales%20%231")]
    [InlineData("powerbi://api.powerbi.com/v1.0/myorg/Sales%20%231")]
    public void NamesOnly_ResolvesTypedWorkspaceThroughRest(string server)
    {
        var catalog = new FakeWorkspaceCatalog(new WorkspaceInfo("id", "Sales #1", true))
        {
            Datasets = { ["id"] = ["FromRest"] }
        };
        var run = Browse(server, catalog);
        Assert.Equal(0, run.ExitCode);
        Assert.Contains("FromRest", run.Stdout);
        Assert.Contains("powerbi://api.powerbi.com/v1.0/myorg/Sales%20%231", run.Stdout);
        Assert.Equal(["id"], catalog.DatasetRequests);
    }

    [Theory]
    [InlineData("asazure://region.asazure.windows.net/server")]
    [InlineData("localhost:51111")]
    [InlineData("ssas.example.net")]
    [InlineData("powerbi://api.powerbi.com/v1.0/partner/Sales")]
    [InlineData("powerbi://api.powerbigov.us/v1.0/myorg/Sales")]
    [InlineData("powerbi://api.powerbi.com/v1.0/myorg/Sales/other")]
    [InlineData("powerbi://api.powerbi.com/v1.0/myorg/Sales?option=secret-marker")]
    [InlineData("powerbi://reader:secret-marker@api.powerbi.com/v1.0/myorg/Sales")]
    [InlineData("Data Source=powerbi://api.powerbi.com/v1.0/myorg/Sales;Password=secret-marker")]
    public void NamesOnly_ExplicitServersStayOnXmla(string server)
    {
        var catalog = new FakeWorkspaceCatalog(new WorkspaceInfo("id", "Sales", true));
        var run = Browse(server, catalog);
        Assert.Equal(0, run.ExitCode);
        Assert.Contains("FromXmla", run.Stdout);
        Assert.DoesNotContain("secret-marker", run.Stdout + run.Stderr);
        Assert.Equal(0, catalog.WorkspaceRequests);
        Assert.Empty(catalog.DatasetRequests);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void NamesOnly_UsesXmlaWhenWorkspaceIsUnknownOrCatalogIsUnavailable(bool unavailable)
    {
        var catalog = new FakeWorkspaceCatalog { WorkspaceFailure = unavailable ? new IOException("REST unavailable") : null };
        var run = Browse("Sales", catalog);
        Assert.Equal(0, run.ExitCode);
        Assert.Contains("FromXmla", run.Stdout);
        Assert.Equal(1, catalog.WorkspaceRequests);
        Assert.Empty(catalog.DatasetRequests);
    }

    [Fact]
    public void NamesOnly_DuplicateNamesRequireSelection()
    {
        var catalog = new FakeWorkspaceCatalog(new WorkspaceInfo("first", "Sales", true), new WorkspaceInfo("second", "Sales", true));
        var run = Browse("Sales", catalog);
        Assert.Equal(1, run.ExitCode);
        Assert.Contains("select the intended workspace ID", run.Stderr);
        Assert.Empty(catalog.DatasetRequests);
    }

    private static ConsoleCapture.Captured Browse(string server, FakeWorkspaceCatalog catalog)
    {
        var root = TestRoot.With(new ConnectCommand([new CatalogProvider("FromXmla")], catalog, () => null, TestServices.Create().State).Build());
        return ConsoleCapture.InvokeThroughProgram(root.Parse(["connect", "--list", "--names-only", "--output-format", "json", "--", server]));
    }

    [Fact]
    public void ListingFailure_ExitsOne_WithJsonDiagnostic()
    {
        var services = TestServices.Create();
        var root = TestRoot.With(new ConnectCommand(
            [new CatalogProvider { Failure = new InvalidOperationException("no access") }],
            FakeWorkspaceCatalog.Empty, () => null, services.State).Build());

        var captured = ConsoleCapture.InvokeThroughProgram(
            root.Parse(["connect", "Workspace", "--list", "--error-format", "json"]));

        Assert.Equal(1, captured.ExitCode);
        Assert.Contains("\"code\": \"TOMIX_REMOTE_LIST_FAILED\"", captured.Stderr);
    }

    private sealed class CatalogProvider(params string[] databases) : IModelProvider, IServerCatalog
    {
        private readonly FakeServerCatalog _catalog = new(databases);

        public Exception? Failure { get; init; }

        public bool CanOpen(ModelReference reference) => false;

        public Task<IModelSession> OpenAsync(ModelReference reference, CancellationToken cancellationToken)
            => throw new NotSupportedException();

        public bool CanList(ModelReference endpoint) => endpoint.IsRemote;

        public Task<IReadOnlyList<ServerDatabaseInfo>> ListDatabasesAsync(ModelReference endpoint, CancellationToken cancellationToken)
            => Failure is null
                ? _catalog.ListDatabasesAsync(endpoint, cancellationToken)
                : Task.FromException<IReadOnlyList<ServerDatabaseInfo>>(Failure);
    }
}
