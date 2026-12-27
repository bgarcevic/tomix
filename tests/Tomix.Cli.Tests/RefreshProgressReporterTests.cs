using System.Text.Json.Nodes;
using Tomix.Cli.Serve;
using Tomix.Core.Models;

namespace Tomix.Cli.Tests;

public sealed class RefreshProgressReporterTests
{
    [Fact]
    public void FrequentRowCounts_AreLimitedPerTable_WhileChangesOfPhaseAndPartitionAreImmediate()
    {
        var clock = new RefreshClock();
        var notifications = new List<JsonObject>();
        using var reporter = new RefreshProgressReporter(JsonValue.Create("refresh"), clock, notifications.Add);
        var sales = new RefreshProgress("Sales", 100, "read", false, "H1");
        reporter.Report(sales);
        reporter.Report(sales with { RowsRead = 120 });
        reporter.Report(new RefreshProgress("Products", 30, "read", false));
        clock.Advance(TimeSpan.FromSeconds(1));
        reporter.Report(sales with { RowsRead = 150 });
        reporter.Report(sales with { RowsRead = 150 });
        reporter.Report(sales with { RowsRead = 160, Partition = "H2" });
        reporter.Report(sales with { RowsRead = 170, Partition = "H2", Phase = "processing" });
        reporter.Report(sales with { RowsRead = 190, Partition = "H2", Phase = "processing", Completed = true });

        Assert.Equal([100L, 30L, 150L, 160L, 170L, 190L], notifications.Select(n => (long)n["refresh"]!["rowsRead"]!));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void StragglingTraceEvents_AfterCommitOrRequestEnd_AreIgnored(bool commit)
    {
        var notifications = new List<JsonObject>();
        using var reporter = new RefreshProgressReporter(JsonValue.Create(12), TimeProvider.System, notifications.Add);
        if (commit)
            reporter.Report(new RefreshProgress(null, null, "commit", true));
        else
            reporter.Dispose();

        reporter.Report(new RefreshProgress("Sales", 3, "read", false));
        Assert.DoesNotContain(notifications, notification => notification["refresh"]!["table"] is not null);
    }

    private sealed class RefreshClock : TimeProvider
    {
        private long _ticks;
        public override long TimestampFrequency => TimeSpan.TicksPerSecond;
        public override long GetTimestamp() => _ticks;
        public void Advance(TimeSpan by) => _ticks += by.Ticks;
    }
}
