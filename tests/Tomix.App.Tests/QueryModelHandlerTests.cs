using Tomix.App.Models;
using Tomix.App.Query;
using Tomix.App.State;
using Tomix.Core.Authentication;
using Tomix.Core.Models;

namespace Tomix.App.Tests;

public sealed class QueryModelHandlerTests
{
    private static readonly Func<CliConnectionState?> RemoteState =
        () => new CliConnectionState(
            Server: "powerbi://api.powerbi.com/v1.0/myorg/ws",
            Database: "MyModel",
            Model: null,
            Auth: null,
            Local: false,
            Profile: null,
            Workspace: null);

    private static readonly Func<CliConnectionState?> LocalState =
        () => new CliConnectionState(
            Server: null,
            Database: null,
            Model: "./my-model.tmdl",
            Auth: null,
            Local: true,
            Profile: null,
            Workspace: null);

    private static readonly Func<CliConnectionState?> WorkspaceState =
        () => new CliConnectionState(
            Server: null,
            Database: "MyModel",
            Model: "./my-model.tmdl",
            Auth: null,
            Local: true,
            Profile: null,
            Workspace: "powerbi://api.powerbi.com/v1.0/myorg/ws");

    [Fact]
    public async Task SessionQueryUsesTheHeldServerAndCapsTheReturnedRows()
    {
        var held = new QueryStubs.Session();
        var provider = new QueryStubs.RoutingProvider(_ => held);
        var target = new ModelReference("localhost:12345", "Sales");

        var result = await QueryModelHandler.HandleSessionAsync(new OneShotSessionSource([provider]), target,
            "EVALUATE ROW(\"n\", 1)", 15, CancellationToken.None);

        Assert.True(result.Success);
        Assert.Equal(target, Assert.Single(provider.Opened));
        Assert.Equal(15, held.LastRequest!.MaxRows);
        Assert.Equal(QueryStubs.DefaultResult.Rows, result.Data!.Rows);
    }

    [Fact]
    public void ResolveTarget_PicksMirror_WhenLocalPrimaryIsTheSessionPrimary()
    {
        var resolver = new ActiveModelResolver(WorkspaceState);

        var target = QueryModelHandler.ResolveTarget(null, null, null, resolver);

        Assert.NotNull(target);
        Assert.Equal("powerbi://api.powerbi.com/v1.0/myorg/ws", target!.Value);
    }

    [Fact]
    public void ResolveTarget_ReturnsNull_WhenExplicitLocalModelIsNotTheSessionPrimary()
    {
        // An explicit unrelated local source must not fall back to querying the
        // session's workspace mirror (#134).
        var resolver = new ActiveModelResolver(WorkspaceState);

        var target = QueryModelHandler.ResolveTarget(
            Path.Combine(Path.GetTempPath(), "unrelated.tmdl"), null, null, resolver);

        Assert.Null(target);
    }

    [Fact]
    public async Task HandleAsync_ReturnsRequired_WhenQueryBlank()
    {
        var handler = new QueryModelHandler([new QueryStubs.Provider(new QueryStubs.Session())], RemoteState);
        var result = await handler.HandleAsync(Request(query: "   "), null, CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_QUERY_REQUIRED", result.Diagnostics[0].Code);
        Assert.Equal(2, result.ExitCode);
        // The hint must not send users to -q: that alias belongs to the global --quiet flag (#218).
        Assert.Contains("tx query", result.Diagnostics[0].Hint);
    }

    [Theory]
    [InlineData("SUMMARIZE(Sales)")]
    [InlineData("// only a comment")]
    [InlineData("/* unterminated block")]
    public async Task HandleAsync_ReturnsInvalid_WhenQueryDoesNotStartWithStatement(string query)
    {
        var handler = new QueryModelHandler([new QueryStubs.Provider(new QueryStubs.Session())], RemoteState);
        var result = await handler.HandleAsync(Request(query: query), null, CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_QUERY_INVALID", result.Diagnostics[0].Code);
        Assert.Equal(2, result.ExitCode);
    }

    [Theory]
    [InlineData("EVALUATE 'Sales'")]
    [InlineData("evaluate ROW(\"x\", 1)")]
    [InlineData("DEFINE MEASURE Sales[X] = 1 EVALUATE ROW(\"x\", [X])")]
    [InlineData("SELECT * FROM $SYSTEM.TMSCHEMA_MEASURES")]
    [InlineData("// comment first\nEVALUATE 'Sales'")]
    [InlineData("-- sql-style comment\nSELECT * FROM $SYSTEM.DISCOVER_SESSIONS")]
    [InlineData("/* block */ EVALUATE 'Sales'")]
    public async Task HandleAsync_AcceptsValidLeadingKeywords(string query)
    {
        var session = new QueryStubs.Session();
        var handler = new QueryModelHandler([new QueryStubs.Provider(session)], RemoteState);
        var result = await handler.HandleAsync(Request(query: query), null, CancellationToken.None);

        Assert.True(result.Success);
        Assert.Equal(query, session.LastRequest!.Query);
    }

    [Fact]
    public async Task HandleAsync_SkipsValidation_WithNoValidate()
    {
        var session = new QueryStubs.Session();
        var handler = new QueryModelHandler([new QueryStubs.Provider(session)], RemoteState);
        var result = await handler.HandleAsync(
            Request(query: "SUMMARIZE(Sales)", noValidate: true),
            null,
            CancellationToken.None);

        Assert.True(result.Success);
        Assert.Equal("SUMMARIZE(Sales)", session.LastRequest!.Query);
    }

    [Fact]
    public async Task HandleAsync_BlocksUnknownReference_BeforeSendingTheQuery()
    {
        var session = new QueryStubs.Session { Snapshot = QueryPreflightTests.Model() };
        var handler = new QueryModelHandler([new QueryStubs.Provider(session)], RemoteState);
        var result = await handler.HandleAsync(
            Request(query: "EVALUATE ROW(\"x\", SUM(Sales[Amout]), \"y\", [Total Sale])"),
            null,
            CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(2, result.ExitCode);
        Assert.Null(session.LastRequest);
        Assert.Collection(result.Diagnostics,
            d =>
            {
                Assert.Equal("TOMIX_QUERY_UNKNOWN_REFERENCE", d.Code);
                Assert.Equal(1, d.Line);
                Assert.Contains("Did you mean 'Amount'?", d.Hint);
                Assert.Contains("--no-validate", d.Hint);
            },
            d => Assert.Contains("Did you mean 'Total Sales'?", d.Hint));
    }

    [Theory]
    [InlineData("EVALUATE ROW(\"x\", SUM(Sales[Amount]))", false)]
    [InlineData("EVALUATE ROW(\"x\", SUM(Sales[Amout]))", true)]
    public async Task HandleAsync_SendsTheQuery_WhenReferencesResolveOrValidationIsOff(string query, bool noValidate)
    {
        var session = new QueryStubs.Session { Snapshot = QueryPreflightTests.Model() };
        var handler = new QueryModelHandler([new QueryStubs.Provider(session)], RemoteState);
        var result = await handler.HandleAsync(Request(query: query, noValidate: noValidate), null, CancellationToken.None);

        Assert.True(result.Success);
        Assert.Empty(result.Diagnostics);
        Assert.Equal(query, session.LastRequest!.Query);
    }

    [Fact]
    public async Task HandleAsync_SendsTheQueryWithAWarning_WhenTheReferenceCheckFails()
    {
        var session = new QueryStubs.Session { SnapshotThrow = new InvalidOperationException("metadata unavailable") };
        var handler = new QueryModelHandler([new QueryStubs.Provider(session)], RemoteState);
        var result = await handler.HandleAsync(
            Request(query: "EVALUATE ROW(\"x\", SUM(Sales[Amout]))"),
            null,
            CancellationToken.None);

        Assert.True(result.Success);
        Assert.NotNull(session.LastRequest);
        var warning = Assert.Single(result.Diagnostics);
        Assert.Equal("TOMIX_QUERY_PREFLIGHT_SKIPPED", warning.Code);
        Assert.Equal(Tomix.Core.Diagnostics.DiagnosticSeverity.Warning, warning.Severity);
        Assert.Contains("metadata unavailable", warning.Message);
    }

    [Fact]
    public async Task HandleAsync_SendsTheQueryUnchecked_WhenOnlyReadAccess()
    {
        // The reference is a typo the pre-flight would block, but without metadata it cannot run.
        var session = new QueryStubs.Session { Snapshot = QueryPreflightTests.Model() };
        var handler = new QueryModelHandler([new QueryStubs.ReadOnlyProvider(session)], RemoteState);
        var result = await handler.HandleAsync(
            Request(query: "EVALUATE ROW(\"x\", SUM(Sales[Amout]))"),
            null,
            CancellationToken.None);

        Assert.True(result.Success);
        Assert.NotNull(session.LastRequest);
        Assert.Empty(result.Diagnostics);
    }

    [Fact]
    public async Task HandleAsync_ReturnsMetadataAccessDenied_WhenTheProviderCannotQueryWithoutMetadata()
    {
        var handler = new QueryModelHandler(
            [new QueryStubs.ThrowingProvider(new ModelConnectionException(
                ModelConnectionFailureKind.MetadataUnavailable, "metadata closed"))],
            RemoteState);
        var result = await handler.HandleAsync(Request(query: "EVALUATE 'Sales'"), null, CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_METADATA_ACCESS_DENIED", result.Diagnostics[0].Code);
        Assert.Contains("Build permission", result.Diagnostics[0].Hint);
    }

    [Fact]
    public async Task HandleAsync_WarnsThatTimingsAreMissing_WhenTheTraceIsUnavailable()
    {
        var session = new QueryStubs.Session { Result = QueryStubs.DefaultResult with { TraceError = "access denied" } };
        var handler = new QueryModelHandler([new QueryStubs.Provider(session)], RemoteState);
        var result = await handler.HandleAsync(Request(query: "EVALUATE 'Sales'"), null, CancellationToken.None);

        Assert.True(result.Success);
        var warning = Assert.Single(result.Diagnostics);
        Assert.Equal("TOMIX_QUERY_TRACE_UNAVAILABLE", warning.Code);
        Assert.Equal(Tomix.Core.Diagnostics.DiagnosticSeverity.Warning, warning.Severity);
        Assert.Contains("access denied", warning.Message);
    }

    [Fact]
    public async Task HandleAsync_WarnsThatEveryRunWasWarm_WhenTheCacheCouldNotBeCleared()
    {
        var session = new QueryStubs.Session { Result = QueryStubs.DefaultResult with { CacheClearError = "access denied" } };
        var handler = new QueryModelHandler([new QueryStubs.Provider(session)], RemoteState);
        var result = await handler.HandleAsync(Request(query: "EVALUATE 'Sales'"), null, CancellationToken.None);

        Assert.True(result.Success);
        var warning = Assert.Single(result.Diagnostics);
        Assert.Equal("TOMIX_QUERY_COLD_UNAVAILABLE", warning.Code);
        Assert.Equal(Tomix.Core.Diagnostics.DiagnosticSeverity.Warning, warning.Severity);
        Assert.Contains("access denied", warning.Message);
        Assert.Contains("write access", warning.Hint);
    }

    [Fact]
    public async Task HandleAsync_ReturnsNoRemoteTarget_WhenConnectionIsLocal()
    {
        var handler = new QueryModelHandler([new QueryStubs.Provider(new QueryStubs.Session())], LocalState);
        var result = await handler.HandleAsync(Request(query: "EVALUATE 'Sales'"), null, CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_QUERY_NO_REMOTE_TARGET", result.Diagnostics[0].Code);
        Assert.Equal(2, result.ExitCode);
    }

    [Fact]
    public async Task HandleAsync_ReturnsUnsupported_WhenSessionIsNotQueryCapable()
    {
        var handler = new QueryModelHandler([new QueryStubs.NonQueryProvider()], RemoteState);
        var result = await handler.HandleAsync(Request(query: "EVALUATE 'Sales'"), null, CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_QUERY_UNSUPPORTED", result.Diagnostics[0].Code);
        Assert.Equal(2, result.ExitCode);
    }

    [Fact]
    public async Task HandleAsync_ReturnsAuthRequired_WhenProviderThrowsAuthException()
    {
        var handler = new QueryModelHandler(
            [new QueryStubs.ThrowingProvider(new AuthenticationRequiredException("login"))], RemoteState);
        var result = await handler.HandleAsync(Request(query: "EVALUATE 'Sales'"), null, CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_AUTH_REQUIRED", result.Diagnostics[0].Code);
        Assert.Equal(1, result.ExitCode);
    }

    [Fact]
    public async Task HandleAsync_ReturnsDatabaseRequired_WhenEndpointHostsSeveralModels()
    {
        var handler = new QueryModelHandler(
            [new QueryStubs.ThrowingProvider(new ModelConnectionException(
                ModelConnectionFailureKind.DatabaseRequired, "Multiple databases on the endpoint (3)."))],
            RemoteState);
        var result = await handler.HandleAsync(Request(query: "EVALUATE 'Sales'"), null, CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_DATABASE_REQUIRED", result.Diagnostics[0].Code);
        Assert.Contains("--list", result.Diagnostics[0].Hint);
    }

    [Fact]
    public async Task HandleAsync_ReturnsQueryFailed_WhenExecutionThrows()
    {
        var session = new QueryStubs.Session { Throw = new InvalidOperationException("syntax error near BAD") };
        var handler = new QueryModelHandler([new QueryStubs.Provider(session)], RemoteState);
        var result = await handler.HandleAsync(Request(query: "EVALUATE BAD("), null, CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_QUERY_FAILED", result.Diagnostics[0].Code);
        Assert.Equal(1, result.ExitCode);
        Assert.Contains("syntax error near BAD", result.Diagnostics[0].Message);
    }

    [Fact]
    public async Task HandleAsync_MapsRowsetAndForwardsLimitAndParameters()
    {
        var session = new QueryStubs.Session();
        var handler = new QueryModelHandler([new QueryStubs.Provider(session)], RemoteState);
        var result = await handler.HandleAsync(
            Request(
                query: "EVALUATE 'Sales'",
                parameters: new Dictionary<string, string> { ["color"] = "Red" },
                limit: 10),
            null,
            CancellationToken.None);

        Assert.True(result.Success);
        Assert.Equal(10, session.LastRequest!.MaxRows);
        Assert.Equal("Red", session.LastRequest.Parameters!["color"]);

        var data = result.Data!;
        Assert.Equal("stub-server", data.Server);
        Assert.Equal("stub-db", data.Database);
        Assert.Equal(["Sales[Amount]"], data.Columns.Select(c => c.Name));
        Assert.Equal(2, data.RowCount);
        Assert.True(data.Truncated);
        Assert.Equal(7, data.DurationMs);
    }

    [Fact]
    public async Task HandleAsync_ForwardsPerfOptionsAndTraceWriter()
    {
        var session = new QueryStubs.Session();
        var handler = new QueryModelHandler([new QueryStubs.Provider(session)], RemoteState);
        var writer = new StringWriter();

        var result = await handler.HandleAsync(
            Request(query: "EVALUATE 'Sales'", trace: true, cold: true, runs: 3),
            writer,
            CancellationToken.None);

        Assert.True(result.Success);
        Assert.True(session.LastRequest!.Trace);
        Assert.True(session.LastRequest.ClearCache);
        Assert.Equal(3, session.LastRequest.Runs);
        Assert.Same(writer, session.LastTraceWriter);
    }

    [Fact]
    public async Task HandleAsync_ClampsRunsBelowOneToOne()
    {
        var session = new QueryStubs.Session();
        var handler = new QueryModelHandler([new QueryStubs.Provider(session)], RemoteState);

        await handler.HandleAsync(Request(query: "EVALUATE 'Sales'", runs: 0), null, CancellationToken.None);

        Assert.Equal(1, session.LastRequest!.Runs);
    }

    [Fact]
    public async Task HandleAsync_SurfacesTimingsAndBenchmark_FromRuns()
    {
        var runs = new List<QueryRun>
        {
            new(1, Cold: true, ClientMs: 100, Timings: new QueryTimings(90, 120, 30, 60, 80, 2, 1)),
            new(2, Cold: true, ClientMs: 80, Timings: new QueryTimings(70, 100, 20, 50, 70, 2, 0))
        };
        var session = new QueryStubs.Session { Runs = runs };
        var handler = new QueryModelHandler([new QueryStubs.Provider(session)], RemoteState);

        var result = await handler.HandleAsync(
            Request(query: "EVALUATE 'Sales'", trace: true, runs: 2),
            null,
            CancellationToken.None);

        Assert.True(result.Success);
        var data = result.Data!;
        Assert.Equal(90, data.Timings!.TotalMs);          // first run's server timings
        Assert.NotNull(data.Benchmark);
        Assert.Equal(2, data.Benchmark!.Runs.Count);
        Assert.Equal(80, data.Benchmark.TotalStats.Avg);  // (90 + 70) / 2
        Assert.Equal(70, data.Benchmark.TotalStats.Min);
        Assert.Equal(90, data.Benchmark.TotalStats.Max);
    }

    [Fact]
    public async Task HandleAsync_DegradesGracefully_WhenNoTimingsCaptured()
    {
        // Trace requested but the provider returned no runs (e.g. non-admin, tracing unavailable).
        var session = new QueryStubs.Session { Runs = null };
        var handler = new QueryModelHandler([new QueryStubs.Provider(session)], RemoteState);

        var result = await handler.HandleAsync(
            Request(query: "EVALUATE 'Sales'", trace: true),
            null,
            CancellationToken.None);

        Assert.True(result.Success);
        Assert.Null(result.Data!.Timings);
        Assert.Null(result.Data.Benchmark);
        Assert.Equal(2, result.Data.RowCount);  // rowset still returned
    }

    [Theory]
    [InlineData("EVALUATE 'Sales'", "EVALUATE")]
    [InlineData("  \t\n evaluate x", "evaluate")]
    [InlineData("// c1\n-- c2\n/* c3 */ SELECT 1", "SELECT")]
    [InlineData("", "")]
    [InlineData("/* never closed", "")]
    [InlineData("123", "")]
    public void FirstSignificantToken_SkipsCommentsAndWhitespace(string query, string expected)
        => Assert.Equal(expected, QueryModelHandler.FirstSignificantToken(query));

    private static QueryModelRequest Request(
        string? query = null,
        IReadOnlyDictionary<string, string>? parameters = null,
        int? limit = null,
        bool noValidate = false,
        bool trace = false,
        bool cold = false,
        int runs = 1) =>
        new(Model: null,
            Server: null,
            Database: null,
            Auth: null,
            Query: query,
            Parameters: parameters,
            Limit: limit,
            NoValidate: noValidate,
            Trace: trace,
            TracePath: null,
            Cold: cold,
            Runs: runs);
}
