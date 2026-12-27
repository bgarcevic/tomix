using System.Text.Json.Nodes;
using Tomix.App.Deploy;
using Tomix.Cli.Interactive;
using Tomix.Cli.Output;
using Tomix.Core.Diagnostics;
using Tomix.Core.Models;
using Tomix.Core.Results;

namespace Tomix.Cli.Serve;

internal sealed partial class ServeSession
{
    // One prepared operation per client owns the saved source and its completed BPA gate.
    // No lease or server connection is held while the user reviews the changes.
    private sealed record DeployPreview(
        string Id, ILiveModelSession Session, ModelReference Target, DeployOperation Operation,
        bool CreatesDatabase, bool HasDiffError, JsonNode? Diff);

    private DeployPreview? _deployPreview;

    private async ValueTask DiscardDeployPreviewAsync()
    {
        if (_deployPreview is { } preview)
        {
            _deployPreview = null;
            await preview.Operation.DisposeAsync();
        }
    }

    private async Task<JsonNode> DiscardDeployAsync(JsonObject parameters)
    {
        Only(parameters, "deploy.discard", "previewId");
        var id = Text(parameters, "previewId");
        if (string.IsNullOrWhiteSpace(id))
            throw ProtocolException.InvalidParams("deploy.discard needs the previewId to release.");
        var discarded = _deployPreview?.Id == id;
        if (discarded)
            await DiscardDeployPreviewAsync();
        return Envelope(new JsonObject { ["discarded"] = discarded }, Bind());
    }

    private async Task<JsonNode> DirectDeployAsync(
        SessionScope scope, string method, JsonObject parameters, CancellationToken cancellationToken)
    {
        if (method == "deploy.preview")
            Only(parameters, method, "server", "database", "parameterOverrides");
        else
            Only(parameters, method, "server", "database", "previewId");
        var target = DeploymentTarget(scope, method, parameters);
        var token = ProgressToken(parameters);
        void Report(string message)
        {
            if (token is not null)
                Notify("$/progress", new JsonObject { ["token"] = token.DeepClone(), ["message"] = message });
        }

        try
        {
            return method == "deploy.preview"
                ? await PrepareDeploymentAsync(scope, target, parameters, Report, cancellationToken)
                : await ApplyDeploymentAsync(scope, target, Text(parameters, "previewId"), Report, cancellationToken);
        }
        catch (ModelLoadException ex)
        {
            throw ProtocolException.Tomix("TOMIX_MODEL_LOAD_FAILED", ex.Message, "Check the saved model and preview again.", 2);
        }
    }

    private static ModelReference DeploymentTarget(SessionScope scope, string method, JsonObject parameters)
    {
        var server = ModelReference.NormalizeEndpoint(Text(parameters, "server")?.Trim());
        var database = Text(parameters, "database")?.Trim();
        if (!scope.Model.IsLocalPath || !ModelReference.IsRemoteEndpoint(server) || string.IsNullOrWhiteSpace(database))
            throw ProtocolException.InvalidParams($"{method} needs a local primary, destination server and database.");
        if (method != "workspace.parameters" && ModelReference.IsConnectionString(server))
            throw ProtocolException.InvalidParams("Enter a workspace name or XMLA server address in 'server'.");
        return ModelReference.Remote(server, database);
    }

    private async Task<JsonNode> PrepareDeploymentAsync(
        SessionScope scope, ModelReference target, JsonObject parameters, Action<string> report, CancellationToken cancellationToken)
    {
        await DiscardDeployPreviewAsync();
        var overrides = parameters.TryGetPropertyValue("parameterOverrides", out var selected) ? ReadParameterValues(selected) : null;
        report("Checking the saved model and deployment rules…");
        var request = new DeployModelRequest(scope.Model, target.Value, target.Database, Profile: null,
            CreateOnly: false, SkipBpa: false, FixBpa: false, BpaRules: null, XmlaOutput: null, Ci: null,
            DeployOptions: ModelDeployOptions.Preserve with { MirrorParameters = overrides });

        DeployOperation? operation = null;
        try
        {
            // A save must not rewrite a multi-file TMDL definition partway through loading.
            // Comparing the detached source to the destination can then run alongside edits.
            await using (var lease = await scope.Session.LeaseAsync(new LiveLeaseOptions(_client, "deploy.preview"), cancellationToken))
            {
                operation = await _host.Opener.Deployments.OpenAsync(request, cancellationToken, captureSource: true);
                await lease.CommitAsync(cancellationToken);
            }
            if (operation.Failure is null)
                report("Comparing the saved model with the destination…");
            var plan = await operation.PreviewAsync(cancellationToken);
            var envelope = DeployEnvelope(plan, scope);
            var id = Guid.NewGuid().ToString("N");
            envelope["data"]!["previewId"] = id;
            envelope["data"]!["parameterOverrides"] = ParameterValuesJson(operation.ParameterOverrides);
            _deployPreview = new(id, scope.Session, target, operation, plan.Data!.CreatesDatabase == true,
                plan.Data.DiffError is not null, envelope["data"]!["diff"]?.DeepClone());
            return envelope;
        }
        catch
        {
            if (operation is not null)
                await operation.DisposeAsync();
            throw;
        }
    }

    private async Task<JsonNode> ApplyDeploymentAsync(
        SessionScope scope, ModelReference target, string? id, Action<string> report, CancellationToken cancellationToken)
    {
        var preview = _deployPreview;
        if (preview is null || preview.Id != id || preview.Target != target || !ReferenceEquals(preview.Session, scope.Session))
            throw NeedsDeployPreview("This deployment preview does not match the model and destination.");

        _deployPreview = null;
        await using var reviewed = preview.Operation;
        // Serialize the final destination check and write with a session save that could also
        // sync this database, just as workspace.deploy does.
        await using var lease = await scope.Session.LeaseAsync(new LiveLeaseOptions(_client, "deploy.apply"), cancellationToken);
        report("Checking the destination against the reviewed changes…");
        var current = await reviewed.PreviewAsync(cancellationToken);
        var currentPlan = DeployEnvelope(current, scope);
        if (preview.CreatesDatabase != (current.Data!.CreatesDatabase == true) ||
            preview.HasDiffError != (current.Data.DiffError is not null) ||
            !JsonNode.DeepEquals(preview.Diff, currentPlan["data"]!["diff"]))
            throw NeedsDeployPreview("The destination changed since this deployment was reviewed.");

        report($"Deploying to {target.Database}…");
        var result = DeployEnvelope(await reviewed.ApplyAsync(cancellationToken, requireNewDatabase: preview.CreatesDatabase), scope);
        await lease.CommitAsync(CancellationToken.None);
        return result;
    }

    private static ProtocolException NeedsDeployPreview(string message)
        => ProtocolException.Tomix("TOMIX_CONFIRMATION_REQUIRED", message, "Preview the deployment again, then confirm it.", 1);

    private static JsonObject DeployEnvelope(TomixResult<DeployModelResult> result, SessionScope scope)
    {
        if (!result.Success || result.Data is null)
        {
            var diagnostic = result.Diagnostics.FirstOrDefault(d => d.Severity == DiagnosticSeverity.Error) ?? result.Diagnostics.First();
            throw ProtocolException.Tomix(diagnostic.Code, diagnostic.Message, diagnostic.Hint, result.ExitCode);
        }
        var envelope = JsonNode.Parse(JsonOutput.Serialize(new CommandEnvelope<DeployModelResult>(result.Data, result.Diagnostics)))!.AsObject();
        var warnings = result.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Warning).Select(d => d.Message).ToList();
        if (warnings.Count > 0)
            envelope["data"]!["warning"] = string.Join(" ", warnings);
        envelope["version"] = scope.Session.Version;
        return envelope;
    }
}
