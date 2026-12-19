using Microsoft.AnalysisServices.Tabular;
using Tomix.Core.Models;
using OperationException = Microsoft.AnalysisServices.OperationException;
using XmlaResultCollection = Microsoft.AnalysisServices.XmlaResultCollection;

namespace Tomix.Provider.Tom.Tests;

public sealed class TomModelRefresherTests
{
    // XMLA errors reported by Analysis Services when a user cancels or a lock conflict aborts a command.
    private const int UserCanceled = unchecked((int)0xC11C000A);
    private const int LockConflict = unchecked((int)0xC11C0009);
    private const int TransactionAborted = unchecked((int)0xC11C0006);

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ExecuteCommand_InFlight_CancelsTheCommandAndWaitsForXmla(bool serverThrows)
    {
        using var source = new CancellationTokenSource();
        using var canceledOnServer = new ManualResetEventSlim();
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var reply = XmlaResults.NewCollection(XmlaResults.NewError("Afbrudt af brugeren.", UserCanceled));
        if (serverThrows)
            XmlaResults.AddResult(reply, XmlaResults.NewError("Another operation in the transaction failed.", TransactionAborted));

        var pending = Task.Run(() => TomModelRefresher.ExecuteCommand(() =>
        {
            started.SetResult();
            Assert.True(canceledOnServer.Wait(TimeSpan.FromSeconds(5)), "The active XMLA command did not receive CancelCommand.");
            return serverThrows ? throw new OperationException(reply) : reply;
        }, canceledOnServer.Set, null, source.Token));

        await started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        await source.CancelAsync();
        var error = await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pending);
        Assert.Equal(source.Token, error.CancellationToken);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void ExecuteCommand_MixedXmlaErrorsDuringCancellation_PreservesTheFailure(bool serverThrows)
    {
        using var source = new CancellationTokenSource();
        var reply = XmlaResults.NewCollection(XmlaResults.NewError("Afbrudt af brugeren.", UserCanceled));
        XmlaResults.AddResult(reply, XmlaResults.NewError("Lock conflict.", LockConflict));
        var failure = new OperationException(reply);
        XmlaResultCollection Execute() => TomModelRefresher.ExecuteCommand(() =>
        {
            source.Cancel();
            return serverThrows ? throw failure : reply;
        }, () => { }, null, source.Token);

        if (serverThrows)
            Assert.Same(failure, Assert.Throws<OperationException>(() => Execute()));
        else
            Assert.Same(reply, Execute());
    }

    [Fact]
    public void ExecuteCommand_TransactionRollbackAlone_IsNotUserCancellation()
    {
        using var source = new CancellationTokenSource();
        var rollback = XmlaResults.NewCollection(XmlaResults.NewError("A peer operation failed.", TransactionAborted));

        var result = TomModelRefresher.ExecuteCommand(() =>
        {
            source.Cancel();
            return rollback;
        }, () => { }, null, source.Token);

        Assert.Same(rollback, result);
    }

    [Fact]
    public void ExecuteCommand_PreCanceled_DoesNotStartOrCancelAServerCommand()
    {
        using var source = new CancellationTokenSource();
        source.Cancel();

        var error = Assert.ThrowsAny<OperationCanceledException>(() => TomModelRefresher.ExecuteCommand(
            () => throw new InvalidOperationException("The refresh started after cancellation."),
            () => throw new InvalidOperationException("There is no active command to cancel."),
            null, source.Token));

        Assert.Equal(source.Token, error.CancellationToken);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ExecuteCommand_ServerCommittedBeforeCancellation_PreservesSuccessfulResult(bool cancelDeliveryFails)
    {
        using var source = new CancellationTokenSource();
        var committed = XmlaResults.NewCollection(XmlaResults.NewWarning("Processing finished with a warning."));
        var feedback = new TaskCompletionSource<RefreshProgress>(TaskCreationOptions.RunContinuationsAsynchronously);
        var progress = new Progress<RefreshProgress>(message => feedback.TrySetResult(message));
        var result = TomModelRefresher.ExecuteCommand(() =>
        {
            source.Cancel();
            return committed;
        }, () =>
        {
            if (cancelDeliveryFails) throw new InvalidOperationException("The connection rejected cancellation.");
        }, progress, source.Token);

        Assert.Same(committed, result);
        if (cancelDeliveryFails)
        {
            var message = await feedback.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Contains("The connection rejected cancellation.", message.Phase);
            Assert.False(message.Completed);
        }
    }

    [Fact]
    public void ExecuteCommand_SimultaneousFailure_PreservesOriginalException()
    {
        using var source = new CancellationTokenSource();
        var failure = new InvalidOperationException("The source column is missing.");

        var actual = Assert.Throws<InvalidOperationException>(() => TomModelRefresher.ExecuteCommand(() =>
        {
            source.Cancel();
            throw failure;
        }, () => { }, null, source.Token));

        Assert.Same(failure, actual);
    }

    [Fact]
    public async Task ExecuteCommand_CancelAfterCompletion_DoesNotTargetTheReusedConnection()
    {
        using var source = new CancellationTokenSource();
        int cancelCalls = 0;
        TomModelRefresher.ExecuteCommand(() => XmlaResults.NewCollection(),
            () => Interlocked.Increment(ref cancelCalls), null, source.Token);

        await source.CancelAsync();

        Assert.Equal(0, cancelCalls);
    }

    [Fact]
    public void GenerateRefreshScript_FullModel_UsesSingleDatabaseObject()
    {
        var db = NewDatabase();
        var request = new ModelRefreshRequest(
            Database: db.Name, RefreshType: "full",
            Tables: null, Partitions: null);

        var script = TomModelRefresher.GenerateRefreshScript(db, request);

        Assert.Contains("\"refresh\":{", script);
        Assert.Contains("\"type\":\"full\"", script);
        // Full model refresh uses a single {"database":"<name>"} object, not per-table enumeration.
        Assert.Contains("\"objects\":[{\"database\":\"TestModel\"}]", script);
        Assert.DoesNotContain("\"table\"", script);
        // applyRefreshPolicy is omitted when default (true); only emitted when explicitly false.
        Assert.DoesNotContain("\"applyRefreshPolicy\"", script);
    }

    [Theory]
    [InlineData(true, null, "Customers", "Sales")]
    [InlineData(false, null)]
    [InlineData(false, "Saved table", "Saved table")]
    public void RefreshFallback_UsesOnlySavedOrExplicitTableNames(bool includeModelTables, string? table, params string[] expected)
    {
        var db = NewDatabase();
        var request = new ModelRefreshRequest(db.Name, "full", table is null ? null : [table], Partitions: null);

        var results = TomModelRefresher.BuildTableResultsFromRequest(db, request, includeModelTables);

        Assert.Equal(expected, results.Select(result => result.Table));
    }

    [Fact]
    public void GenerateRefreshScript_TableScope_ListsTableObjects()
    {
        var db = NewDatabase();
        var request = new ModelRefreshRequest(
            Database: db.Name, RefreshType: "full",
            Tables: ["Sales", "Customers"], Partitions: null);

        var script = TomModelRefresher.GenerateRefreshScript(db, request);

        Assert.Contains("\"objects\":[{\"database\":\"TestModel\",\"table\":\"Sales\"},{\"database\":\"TestModel\",\"table\":\"Customers\"}]", script);
    }

    [Fact]
    public void GenerateRefreshScript_PartitionScope_ListsTablePartitionObjects()
    {
        var db = NewDatabase();
        var request = new ModelRefreshRequest(
            Database: db.Name, RefreshType: "full",
            Tables: null, Partitions: [new TablePartition("Sales", "Internet"), new TablePartition("Sales", "Reseller")]);

        var script = TomModelRefresher.GenerateRefreshScript(db, request);

        Assert.Contains("{\"database\":\"TestModel\",\"table\":\"Sales\",\"partition\":\"Internet\"}", script);
        Assert.Contains("{\"database\":\"TestModel\",\"table\":\"Sales\",\"partition\":\"Reseller\"}", script);
        Assert.DoesNotContain("\"applyRefreshPolicy\":false", script);
    }

    [Fact]
    public void GenerateRefreshScript_EscapesTableNamesWithQuotes()
    {
        var db = NewDatabase();
        var request = new ModelRefreshRequest(
            Database: db.Name, RefreshType: "full",
            Tables: ["My\"Weird\"Table"], Partitions: null);

        var script = TomModelRefresher.GenerateRefreshScript(db, request);

        Assert.Contains("{\"database\":\"TestModel\",\"table\":\"My\\\"Weird\\\"Table\"}", script);
    }

    [Theory]
    [InlineData("full", "full")]
    [InlineData("automatic", "automatic")]
    [InlineData("auto", "automatic")]
    [InlineData("dataonly", "dataOnly")]
    [InlineData("dataOnly", "dataOnly")]
    [InlineData("calculate", "calculate")]
    [InlineData("clearvalues", "clearValues")]
    [InlineData("defragment", "defragment")]
    [InlineData("add", "add")]
    public void NormalizeRefreshType_MapsTeAliases(string input, string expected)
        => Assert.Equal(expected, TomModelRefresher.NormalizeRefreshType(input));

    [Fact]
    public void NormalizeRefreshType_ThrowsOnUnknown()
    {
        Assert.Throws<InvalidOperationException>(() => TomModelRefresher.NormalizeRefreshType("bogus"));
    }

    [Fact]
    public void GenerateRefreshScript_EmptyTypeDefaultsToAutomatic()
    {
        var db = NewDatabase();
        var request = new ModelRefreshRequest(db.Name, "", null, null);

        var script = TomModelRefresher.GenerateRefreshScript(db, request);

        Assert.Contains("\"type\":\"automatic\"", script);
    }

    [Fact]
    public void GenerateRefreshScript_IncludesEffectiveDate_WhenProvided()
    {
        var db = NewDatabase();
        var request = new ModelRefreshRequest(
            Database: db.Name, RefreshType: "full",
            Tables: null, Partitions: null,
            ApplyRefreshPolicy: true,
            EffectiveDate: new DateOnly(2026, 1, 15));

        var script = TomModelRefresher.GenerateRefreshScript(db, request);

        Assert.Contains("\"effectiveDate\":\"2026-01-15\"", script);
        Assert.Contains("\"applyRefreshPolicy\":true", script);
    }

    [Fact]
    public void GenerateRefreshScript_IncludesMaxParallelism_WhenProvided()
    {
        var db = NewDatabase();
        var request = new ModelRefreshRequest(
            Database: db.Name, RefreshType: "full",
            Tables: null, Partitions: null,
            ApplyRefreshPolicy: true, EffectiveDate: null,
            MaxParallelism: 4);

        var script = TomModelRefresher.GenerateRefreshScript(db, request);

        Assert.Contains("\"maxParallelism\":4", script);
    }

    [Fact]
    public void GenerateRefreshScript_AppliesApplyRefreshPolicyFalse()
    {
        var db = NewDatabase();
        var request = new ModelRefreshRequest(
            Database: db.Name, RefreshType: "full",
            Tables: null, Partitions: null,
            ApplyRefreshPolicy: false);

        var script = TomModelRefresher.GenerateRefreshScript(db, request);

        Assert.Contains("\"applyRefreshPolicy\":false", script);
    }

    [Fact]
    public async Task Session_ImplementsIModelRefreshSession()
    {
        using var server = new Server();
        var db = NewDatabase();
        await using var session = new TomServerModelSession(server, db, new ModelReference("localhost:0"), null);

        Assert.IsAssignableFrom<IModelRefreshSession>(session);
    }

    [Fact]
    public async Task GenerateRefreshScriptViaSession_EmitsValidTmsl()
    {
        using var server = new Server();
        var db = NewDatabase();
        await using var session = new TomServerModelSession(server, db, new ModelReference("localhost:0"), null);
        var refresher = (IModelRefreshSession)session;

        var script = refresher.GenerateRefreshScript(
            new ModelRefreshRequest(db.Name, "full", ["Sales"], null));

        Assert.Contains("\"refresh\":{", script);
        Assert.Contains("\"table\":\"Sales\"", script);
    }

    private static Database NewDatabase()
    {
        var db = new Database { Name = "TestModel" };
        db.Model = new Model { Name = "Model" };
        db.Model.Tables.Add(new Table { Name = "Sales" });
        db.Model.Tables.Add(new Table { Name = "Customers" });
        return db;
    }
}
