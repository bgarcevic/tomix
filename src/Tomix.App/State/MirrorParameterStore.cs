using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Tomix.Core.Models;
using Tomix.Platform.Configuration;

namespace Tomix.App.State;

/// <summary>Each saved primary and remote mirror pair has its own private, atomic settings file.
/// Values never enter the primary model, connection history, or general session status.</summary>
public sealed class MirrorParameterStore(string configDirectory)
{
    private string SettingsPath(string key) => Path.Combine(configDirectory, "mirror-parameters", key + ".json");

    private static string Key(ModelReference primary, ModelReference mirror)
    {
        var path = ActiveModelResolver.CanonicalPath(primary.Value, resolveSpelling: true);
        return Digest(string.Join('\0', path, Endpoint(mirror), mirror.Database?.ToUpperInvariant()));
    }

    /// <summary>A local workspace for a live primary can be selected as the desktop source.
    /// Its own upstream database must never receive mirror-only parameter values.</summary>
    public static bool IsUpstreamPrimary(CliConnectionState? connection, ModelReference workingCopy, ModelReference target)
    {
        if (ModelReference.IsRemoteEndpoint(connection?.Workspace) ||
            ActiveModelResolver.ResolveSyncTarget(connection, workingCopy) is not { IsRemote: true } upstream)
            return false;
        return SameTarget(upstream, target);
    }

    public static bool SameTarget(ModelReference a, ModelReference b)
        => !string.IsNullOrWhiteSpace(a.Database) && !string.IsNullOrWhiteSpace(b.Database)
            && Endpoint(a) == Endpoint(b)
            && string.Equals(a.Database, b.Database, StringComparison.OrdinalIgnoreCase);

    private static string Endpoint(ModelReference mirror)
    {
        var server = ModelReference.DataSourceOf(ModelReference.NormalizeEndpoint(mirror.Value));
        if (server.StartsWith("powerbi://", StringComparison.OrdinalIgnoreCase))
            server = Uri.UnescapeDataString(server);
        return server.TrimEnd('/').ToUpperInvariant();
    }

    private static string Digest(string text) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text)));

    // A settings update and its deployment must agree. Include syncs from other CLI
    // processes, which do not share the desktop host's in-memory workspace gate.
    public IDisposable AcquireDeployment(ModelReference primary, ModelReference mirror, string? expectedRevision = null)
    {
        var path = SettingsPath(Key(primary, mirror)) + ".lock";
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        FileStream handle;
        try
        {
            handle = new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        }
        catch (IOException ex)
        {
            throw new IOException("Cannot lock this mirror for deployment. Check write access and wait for any active deployment to finish.", ex);
        }
        try
        {
            if (expectedRevision is not null && Read(primary, mirror).Revision != expectedRevision)
                throw new InvalidOperationException("The mirror parameter settings changed. Review the deployment again.");
            return handle;
        }
        catch
        {
            handle.Dispose();
            throw;
        }
    }

    public MirrorParameterSettings Read(ModelReference primary, ModelReference mirror)
    {
        var key = Key(primary, mirror);
        var path = SettingsPath(key);
        string json;
        try
        {
            json = File.ReadAllText(path);
        }
        catch (IOException ex) when (ex is FileNotFoundException or DirectoryNotFoundException)
        {
            json = "{}";
        }
        try
        {
            var values = (JsonNode.Parse(json) as JsonObject ?? throw new JsonException())
                .ToDictionary(p => p.Key, p => p.Value?.GetValue<string>() ?? throw new JsonException(), StringComparer.Ordinal);
            return new(values, Digest(key + json));
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or ArgumentException)
        {
            throw new InvalidDataException("Cannot read the saved mirror parameter settings. Repair or remove the settings file at " + path);
        }
    }

    public void Write(ModelReference primary, ModelReference mirror, IReadOnlyDictionary<string, string> values)
    {
        var path = SettingsPath(Key(primary, mirror));
        if (values.Count == 0)
        {
            if (Directory.Exists(Path.GetDirectoryName(path)))
                File.Delete(path);
            return;
        }
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var json = new JsonObject();
        foreach (var entry in values.OrderBy(pair => pair.Key, StringComparer.Ordinal))
            json[entry.Key] = entry.Value;
        AtomicFile.WriteAllBytes(path, Encoding.UTF8.GetBytes(json.ToJsonString()), userOnly: true);
    }
}

public sealed record MirrorParameterSettings(IReadOnlyDictionary<string, string> Values, string Revision);
