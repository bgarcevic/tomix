using Tomix.Core.Models;

namespace Tomix.Provider.Tom.Tests;

public sealed class LiveQueryTraceTests
{
    // Use a dedicated Desktop test model. Each execution clears the database cache.
    [DesktopTraceFact]
    public async Task ColdRuns_MatchIndependentStorageEngineCount()
    {
        var port = ushort.Parse(Environment.GetEnvironmentVariable("TOMIX_TRACE_PORT")!);
        var database = Environment.GetEnvironmentVariable("TOMIX_TRACE_DATABASE");
        var query = Environment.GetEnvironmentVariable("TOMIX_TRACE_DAX");
        var expected = int.Parse(Environment.GetEnvironmentVariable("TOMIX_TRACE_SE_COUNT")!);
        Assert.False(string.IsNullOrWhiteSpace(database));
        Assert.False(string.IsNullOrWhiteSpace(query));
        Assert.True(expected > 0);

        var provider = new TomServerModelProvider(tokenProvider: null);
        await using var session = await provider.OpenAsync(
            new ModelReference($"localhost:{port}", database), CancellationToken.None);
        var executor = Assert.IsAssignableFrom<IModelQuerySession>(session);
        foreach (var runs in new[] { 1, 3, 5 })
        {
            var result = await executor.ExecuteQueryAsync(
                new ModelQueryRequest(query, MaxRows: 1, Trace: true, ClearCache: true, Runs: runs),
                null, CancellationToken.None);

            Assert.Null(result.CacheClearError);
            Assert.Null(result.TraceError);
            Assert.NotNull(result.Runs);
            Assert.Equal(runs, result.Runs.Count);
            Assert.All(result.Runs, run =>
            {
                Assert.True(run.Cold);
                Assert.NotNull(run.Timings);
                Assert.Equal(expected, run.Timings.StorageEngineQueryCount);
            });
        }
    }
}

internal sealed class DesktopTraceFactAttribute : FactAttribute
{
    public DesktopTraceFactAttribute()
    {
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("TOMIX_TRACE_PORT")))
            Skip = "Requires a dedicated Desktop model and DAX Studio baseline. See tests/CONTEXT.md.";
    }
}
