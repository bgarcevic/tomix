using System.Text.Json.Nodes;
using Tomix.App.State;
using Tomix.Cli.Interactive;
using Tomix.Core.Models;

namespace Tomix.Cli.Serve;

internal sealed partial class ServeSession
{
    private async Task<JsonNode> DeploymentParametersAsync(SessionScope scope, string method, JsonObject parameters, CancellationToken token)
    {
        Only(parameters, method, "server", "database");
        var target = DeploymentTarget(scope, method, parameters);
        var configuringMirror = method == "workspace.parameters";
        if (configuringMirror)
            CheckMirrorParameterTarget(scope, target);
        // Read the saved primary under the same gate as deployment. An in-progress draft
        // is not what 'Enable and deploy' sends to the mirror.
        if (_handler!.InTransaction)
            throw ProtocolException.Tomix("TOMIX_SESSION_TRANSACTION_OPEN", "A model transaction is open.",
                "Commit or roll back the transaction first.", 2);
        await using var live = await scope.Session.LeaseAsync(new LiveLeaseOptions(_client, method), token);
        await using var saved = await _host.Opener.SavedModels.LeaseAsync(scope.Model, token);
        var snapshot = await saved.Session.GetSnapshotAsync(token);
        var catalog = new JsonArray();
        foreach (var parameter in MirrorParameterEdits.Parameters(snapshot))
            catalog.Add(new JsonObject { ["name"] = parameter.Name, ["type"] = parameter.Type, ["expression"] = parameter.Expression });

        // Workspace setup can restore a previously used pair. A one-off deploy only
        // inherits settings when the chosen destination is this primary's active mirror.
        var settings = configuringMirror || (_host.Opener.WorkspaceMirror(scope.Model, out var remote) is { } active
              && remote && MirrorParameterStore.SameTarget(active, target))
            ? _host.Opener.MirrorParameters.Read(scope.Model, target) : null;
        var result = new JsonObject { ["parameters"] = catalog, ["overrides"] = ParameterValuesJson(settings?.Values) };
        if (configuringMirror)
            result["revision"] = settings!.Revision;
        await live.CommitAsync(token);
        return Envelope(result, scope);
    }

    private static JsonObject ParameterValuesJson(IReadOnlyDictionary<string, string>? values)
    {
        var result = new JsonObject();
        if (values is not null)
            foreach (var (name, value) in values)
                result[name] = value;
        return result;
    }

    private void CheckMirrorParameterTarget(SessionScope scope, ModelReference target)
    {
        if (MirrorParameterStore.IsUpstreamPrimary(_host.Opener.ActiveConnection, scope.Model, target))
            throw ProtocolException.InvalidParams("This database is the live primary for the local working copy. Choose a separate mirror to override parameters.");
    }

    private static Dictionary<string, string>? ParameterOverrides(JsonObject parameters, bool deploy)
    {
        if (!parameters.ContainsKey("parameterOverrides") && !parameters.ContainsKey("expectedParameterRevision"))
            return null;
        if (!deploy || parameters["parameterOverrides"] is not JsonObject items
            || parameters["expectedParameterRevision"] is not JsonValue revision || !revision.TryGetValue<string>(out _))
            throw ProtocolException.InvalidParams("Updating mirror parameters requires a deployment, a parameterOverrides object, and the reviewed expectedParameterRevision.");
        return ReadParameterValues(items);
    }

    private static Dictionary<string, string> ReadParameterValues(JsonNode? node)
    {
        if (node is not JsonObject items)
            throw ProtocolException.InvalidParams("parameterOverrides must be an object mapping parameter names to string values.");
        var values = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (name, element) in items)
        {
            if (string.IsNullOrWhiteSpace(name) || element is not JsonValue item || !item.TryGetValue<string>(out var value))
                throw ProtocolException.InvalidParams("Parameter overrides must map named parameters to string values.");
            values.Add(name, value);
        }
        return values;
    }
}
