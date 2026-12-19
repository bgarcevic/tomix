using System.Text.Json.Nodes;
using Tomix.Core.Models;

namespace Tomix.Cli.Serve;

/// <summary>Forwards session trace activity to the client running this refresh.
/// XMLA can report row counts many times per second while reading each table.</summary>
internal sealed class RefreshProgressReporter(JsonNode token, TimeProvider time, Action<JsonObject> send)
    : IProgress<RefreshProgress>, IDisposable
{
    private static readonly TimeSpan RowUpdateInterval = TimeSpan.FromMilliseconds(250);
    private readonly Dictionary<string, (RefreshProgress Update, long Timestamp)> _sent = new(StringComparer.Ordinal);
    private readonly object _lock = new();
    private bool _finished;

    public void Report(RefreshProgress value)
    {
        lock (_lock)
        {
            if (_finished) return;
            var table = value.Table ?? "";
            var now = time.GetTimestamp();
            if (_sent.TryGetValue(table, out var previous) &&
                value.Phase == previous.Update.Phase && value.Partition == previous.Update.Partition &&
                value.Completed == previous.Update.Completed &&
                (value.RowsRead == previous.Update.RowsRead || time.GetElapsedTime(previous.Timestamp, now) < RowUpdateInterval))
                return;
            _sent[table] = (value, now);

            var activity = new JsonObject { ["completed"] = value.Completed };
            if (table.Length > 0) activity["table"] = table;
            if (value.Phase is { } phase) activity["phase"] = phase;
            if (value.Partition is { } partition) activity["partition"] = partition;
            if (value.RowsRead is { } rows) activity["rowsRead"] = rows;
            var message = table.Length > 0
                ? (value.Completed ? $"Finished processing {table}." : $"Refreshing {table}…")
                : value.Phase ?? "Processing the model…";
            send(new JsonObject { ["token"] = token.DeepClone(), ["message"] = message, ["refresh"] = activity });
            // Some servers deliver straggling table events after reporting the commit.
            if (table.Length == 0 && value.Completed) _finished = true;
        }
    }

    public void Dispose()
    {
        lock (_lock)
            _finished = true;
    }
}
