using System.Text.Json;
using Tomix.App.Bpa;
using Tomix.App.Diff;
using Tomix.App.Models;
using Tomix.App.State;
using Tomix.Core.Authentication;
using Tomix.Core.Bpa;
using Tomix.Core.Diagnostics;
using Tomix.Core.Models;
using Tomix.Core.Properties;
using Tomix.Core.Results;
using Tomix.Core.Rules;

namespace Tomix.App.Deploy;

public sealed class DeployModelHandler
{
    private readonly IReadOnlyList<IModelProvider> _providers;
    private readonly CliStateStore _state;
    private readonly Func<CliConnectionState?> _resolveSession;
    private readonly HttpClient? _httpClient;
    private readonly BpaUserRuleState? _bpaRules;
    private readonly string? _configDirectory;
    private readonly Func<string, string?> _environment;

    /// <param name="configDirectory">Where the gate reads <c>bpa.rules</c>; null skips it.</param>
    /// <param name="environment">Reads <c>TOMIX_BPA_RULES</c>; defaults to the process environment.</param>
    public DeployModelHandler(
        IEnumerable<IModelProvider> providers,
        CliStateStore state,
        Func<CliConnectionState?>? sessionOverride = null,
        HttpClient? httpClient = null,
        BpaUserRuleState? bpaRules = null,
        string? configDirectory = null,
        Func<string, string?>? environment = null)
    {
        _providers = providers.ToList();
        _state = state;
        _resolveSession = sessionOverride ?? state.LoadCurrentSession;
        _httpClient = httpClient;
        _bpaRules = bpaRules;
        _configDirectory = configDirectory;
        _environment = environment ?? Environment.GetEnvironmentVariable;
    }

    /// <summary>Previews (<see cref="DeployModelRequest.Preview"/>) or runs one deploy.</summary>
    public async Task<TomixResult<DeployModelResult>> HandleAsync(
        DeployModelRequest request,
        CancellationToken cancellationToken)
    {
        await using var operation = await OpenAsync(request, cancellationToken);
        return request.Preview
            ? await operation.PreviewAsync(cancellationToken)
            : await operation.ApplyAsync(cancellationToken);
    }

    /// <summary>
    /// Validates the request, opens the source model, and runs the BPA gate once. The returned
    /// operation previews and applies against that same session, so a preview-then-confirm flow
    /// opens the model and evaluates the gate only once. A failure here is carried by the
    /// operation and returned by whichever of its methods is called.
    /// </summary>
    public async Task<DeployOperation> OpenAsync(
        DeployModelRequest request,
        CancellationToken cancellationToken,
        bool captureSource = false)
    {
        CliProfile? profile = null;
        if (request.Profile is not null)
        {
            var resolved = DeployProfileResolver.Resolve(_state, request.Profile);
            if (!resolved.Success)
            {
                var diagnostic = resolved.Diagnostics[0];
                return DeployOperation.Failed(TomixResult<DeployModelResult>.Fail(
                    diagnostic.Code, diagnostic.Message, resolved.ExitCode, diagnostic.Hint));
            }

            profile = resolved.Data!;
        }

        var deployOptions = request.DeployOptions ?? ModelDeployOptions.Preserve;
        if (deployOptions.MirrorParameters is not null && request.ParameterEdits is not null)
            return DeployOperation.Failed(TomixResult<DeployModelResult>.Fail(
                "TOMIX_DEPLOY_INVALID_FLAGS", "Choose either one-off parameter overrides or edits to remembered mirror settings.", exitCode: 2));
        if (deployOptions.DeployRoleMembers && !deployOptions.DeployRoles)
            return DeployOperation.Failed(TomixResult<DeployModelResult>.Fail(
                "TOMIX_DEPLOY_INVALID_FLAGS",
                "--deploy-role-members requires --deploy-roles: members cannot be overwritten while the target's role definitions are preserved.",
                exitCode: 2));

        if (deployOptions.DeployPolicyPartitions && !deployOptions.DeployPartitions)
            return DeployOperation.Failed(TomixResult<DeployModelResult>.Fail(
                "TOMIX_DEPLOY_INVALID_FLAGS",
                "--deploy-policy-partitions requires --deploy-partitions.",
                exitCode: 2));

        // A script never reaches the target, so there is nothing to check or undo.
        if (request.RollbackOnError && !string.IsNullOrWhiteSpace(request.XmlaOutput))
            return DeployOperation.Failed(TomixResult<DeployModelResult>.Fail(
                "TOMIX_DEPLOY_INVALID_FLAGS",
                "--rollback-on-error cannot be combined with --xmla: a script is not deployed, so there is nothing to roll back.",
                exitCode: 2));

        // #236: the project's tomix.json tunes the gate; the command line still wins over it.
        BpaProjectSettings project;
        try
        {
            project = BpaProjectConfig.Resolve(request.Model, _environment);
        }
        catch (BpaProjectConfigException ex)
        {
            return DeployOperation.Failed(TomixResult<DeployModelResult>.Fail(
                BpaProjectConfig.InvalidCode, ex.Message, exitCode: 2));
        }

        // Validated even when --skip-bpa makes the threshold unused, so a typo fails as a usage
        // error instead of being silently ignored. The file's own value was validated on load.
        if (!BpaFailOn.TryParse(request.BpaFailOn ?? project.FailOn, "--bpa-fail-on", out var bpaFailOn, out var bpaFailOnError))
            return DeployOperation.Failed(TomixResult<DeployModelResult>.Fail(
                "TOMIX_BPA_INVALID_FAIL_ON",
                bpaFailOnError!,
                exitCode: 2));

        if (request.Model.Value.Length == 0)
            return DeployOperation.Failed(TomixResult<DeployModelResult>.Fail(
                "TOMIX_NO_MODEL",
                "No model specified. Use --model <path>, --server <url> --database <name>, or set an active connection with 'tx connect'.",
                exitCode: 2,
                hint: "Specify a model path or use --recent."));

        var connection = _resolveSession();
        var (server, database) = ResolveTarget(request, profile, connection);
        var mirror = request.Model.IsLocalPath && ModelReference.IsRemoteEndpoint(connection?.Workspace)
            ? ActiveModelResolver.ResolveSyncTarget(connection, request.Model)
            : null;
        if (mirror is not null && (string.IsNullOrWhiteSpace(server)
            || !MirrorParameterStore.SameTarget(mirror, new(server, string.IsNullOrWhiteSpace(database) ? mirror.Database : database))))
            mirror = null;
        if (request.ParameterEdits is not null && mirror is null)
            return InvalidParameterTarget();

        var provider = _providers.ResolveSingleProvider(request.Model);
        if (provider is null)
            return DeployOperation.Failed(TomixResult<DeployModelResult>.Fail(
                "TOMIX_NO_PROVIDER",
                $"No provider can open model: {request.Model.Value}",
                exitCode: 2,
                hint: "Supported formats: TMDL folder, .bim file. For remote models, use --server and --database."));

        var session = await provider.OpenAsync(request.Model, cancellationToken);
        try
        {

            // Non-fatal gate findings (rules the gate could not check) ride along on every
            // successful outcome, so a deploy never looks fully gated when it was not.
            IReadOnlyList<TomixDiagnostic> warnings = project.Attribution;
            if (!request.SkipBpa && !project.Enabled)
            {
                warnings = [.. warnings, GateDisabledWarning(project.EnabledSetting!)];
            }
            else if (!request.SkipBpa)
            {
                var (bpaResult, notChecked) = await RunBpaGate(session, request, project, bpaFailOn, cancellationToken);
                if (bpaResult is not null)
                {
                    await session.DisposeAsync();
                    return DeployOperation.Failed(bpaResult);
                }
                warnings = [.. warnings, .. MissingVertipaqStatsWarning(notChecked)];
            }

            if (session is not IModelDeploySession deployer)
            {
                await session.DisposeAsync();
                return DeployOperation.Failed(TomixResult<DeployModelResult>.Fail(
                    "TOMIX_DEPLOY_UNSUPPORTED",
                    $"Provider cannot deploy model: {request.Model.Value}",
                    exitCode: 1));
            }

            if (string.IsNullOrWhiteSpace(server))
            {
                await session.DisposeAsync();
                return DeployOperation.Failed(TomixResult<DeployModelResult>.Fail(
                    "TOMIX_DEPLOY_NO_TARGET",
                    "No target workspace specified. Use -s/--server or set an active connection with 'tx connect'.",
                    exitCode: 2,
                    hint: "Specify --workspace or --server and --database."));
            }

            warnings = [.. warnings, .. AmbiguousServerWarning(server)];

            ModelSnapshot? snapshot = null;
            if (mirror is not null && string.IsNullOrWhiteSpace(database))
            {
                // An explicit server without -d uses the name (or ID) on the source database.
                snapshot = await session.GetSnapshotAsync(cancellationToken);
                var name = snapshot.Properties?.GetValueOrDefault(PropertyBagKeys.DatabaseName);
                if (string.IsNullOrWhiteSpace(name))
                    name = snapshot.Properties?.GetValueOrDefault(PropertyBagKeys.DatabaseId);
                if (!MirrorParameterStore.SameTarget(mirror, new(server, name)))
                {
                    if (request.ParameterEdits is not null)
                    {
                        await session.DisposeAsync();
                        return InvalidParameterTarget();
                    }
                    mirror = null;
                }
            }

            Func<IDisposable>? beginMirrorDeployment = null;
            Action? rememberParameters = null;
            if (mirror is not null)
            {
                var store = _state.MirrorParameters;
                MirrorParameterSettings settings;
                try
                {
                    settings = store.Read(request.Model, mirror);
                }
                catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException)
                {
                    await session.DisposeAsync();
                    return DeployOperation.Failed(TomixResult<DeployModelResult>.Fail(
                        "TOMIX_WORKSPACE_SETTINGS_FAILED", $"Could not read the mirror parameter settings. {ex.Message}",
                        exitCode: 1, hint: "Check the mirror settings file and read access to the Tomix configuration directory."));
                }
                var values = settings.Values;
                if (request.ParameterEdits is { } edits)
                {
                    snapshot ??= await session.GetSnapshotAsync(cancellationToken);
                    try
                    {
                        values = edits.Apply(settings.Values, snapshot);
                    }
                    catch (ArgumentException ex)
                    {
                        await session.DisposeAsync();
                        return DeployOperation.Failed(TomixResult<DeployModelResult>.Fail(
                            "TOMIX_MIRROR_PARAMETER_INVALID", ex.Message, exitCode: 2));
                    }
                    if (edits.Clear.Count > 0)
                    {
                        var restored = edits.Clear.Intersect(MirrorParameterEdits.Parameters(snapshot).Select(parameter => parameter.Name));
                        deployOptions = deployOptions with { RestoredMirrorParameters = restored.ToArray() };
                    }
                    rememberParameters = () => store.Write(request.Model, mirror, values);
                }
                // A direct deploy can supply a complete, temporary selection, including
                // an empty selection. Otherwise the matching mirror supplies its defaults.
                if (values.Count > 0 && deployOptions.MirrorParameters is null)
                    deployOptions = deployOptions with { MirrorParameters = values };
                // Preview and script need only the reviewed settings. At apply time serialize
                // writes with desktop setup/sync, refusing a stale preview before sending XMLA.
                beginMirrorDeployment = () =>
                {
                    var active = _resolveSession();
                    if (!ModelReference.IsRemoteEndpoint(active?.Workspace) ||
                        ActiveModelResolver.ResolveSyncTarget(active, request.Model) is not { } target ||
                        !MirrorParameterStore.SameTarget(mirror, target))
                        throw new InvalidOperationException("The selected workspace mirror changed. Review the deployment again.");
                    return store.AcquireDeployment(request.Model, mirror, settings.Revision);
                };
            }

            // Validate whichever values a desktop preview will advertise, including
            // remembered defaults whose parameter might have changed type on disk.
            if ((captureSource || request.DeployOptions?.MirrorParameters is not null)
                && deployOptions.MirrorParameters is { } selected)
            {
                var values = new Dictionary<string, string>(selected, StringComparer.Ordinal);
                if (values.Count > 0)
                {
                    snapshot ??= await session.GetSnapshotAsync(cancellationToken);
                    try
                    {
                        MirrorParameterEdits.Validate(values, snapshot);
                    }
                    catch (ArgumentException ex)
                    {
                        await session.DisposeAsync();
                        return DeployOperation.Failed(TomixResult<DeployModelResult>.Fail(
                            "TOMIX_MIRROR_PARAMETER_INVALID", ex.Message, exitCode: 2));
                    }
                }
                deployOptions = deployOptions with { MirrorParameters = values };
            }

            var deployRequest = new ModelDeployRequest(
                server,
                database,
                request.CreateOnly,
                Force: false,
                deployOptions,
                request.RollbackOnError);

            // File providers load lazily. The desktop may release its live save lease after
            // this method returns. If the gate never read the model, load it before that.
            if (captureSource && (request.SkipBpa || !project.Enabled) && snapshot is null)
                await session.GetSummaryAsync(cancellationToken);

            return new DeployOperation(session, deployer, deployRequest, request, server, database, warnings, beginMirrorDeployment, rememberParameters);
        }
        catch
        {
            // The operation owns the session only once it is returned.
            await session.DisposeAsync();
            throw;
        }
    }

    /// <summary>
    /// The deploy-side face of #266: rules that read VertiPaq statistics the model does not
    /// have are skipped, not passed. Warn by default — missing statistics are the normal state
    /// of a fresh model — but name the rules and the command that collects the statistics.
    /// </summary>
    internal static IReadOnlyList<TomixDiagnostic> MissingVertipaqStatsWarning(IReadOnlyList<BpaResult> notChecked)
        => notChecked.Count == 0
            ? []
            :
            [
                new TomixDiagnostic(
                    "TOMIX_BPA_VERTIPAQ_STATS_MISSING",
                    DiagnosticSeverity.Warning,
                    $"BPA gate skipped {notChecked.Count} rule(s) that need VertiPaq statistics: "
                        + string.Join(", ", notChecked.Select(r => r.RuleId)) + ".",
                    // A plain model file cannot collect statistics itself; it reads them from a
                    // deployed copy through workspace mode.
                    Hint: $"Run '{BpaEngine.VertipaqAnnotateCommand}' on a deployed model. For a model file, "
                        + $"connect it to a deployed copy in workspace mode first ({BpaEngine.VertipaqWorkspaceConnectCommand}).")
            ];

    /// <summary>
    /// A committed <c>"enabled": false</c> deploys ungated; say so, and which file did it, so the
    /// CI log never reads as a passed gate.
    /// </summary>
    internal static TomixDiagnostic GateDisabledWarning(string setting)
        => new(
            BpaProjectConfig.GateDisabledCode,
            DiagnosticSeverity.Warning,
            $"BPA gate skipped: disabled by {setting}.",
            Hint: "Set it to true, or remove it, to gate deploys again.");

    /// <summary>
    /// A dotted two-part target such as <c>Sales.Prod</c> deploys to the Analysis Services server
    /// of that name, but reads just as well as a Power BI workspace. Say which one it went to, and
    /// how to pick the other, so a misrouted deploy is visible in the CI log.
    /// </summary>
    internal static IReadOnlyList<TomixDiagnostic> AmbiguousServerWarning(string server)
        => ModelReference.IsAmbiguousServerName(server)
            ?
            [
                new TomixDiagnostic(
                    "TOMIX_DEPLOY_AMBIGUOUS_SERVER",
                    DiagnosticSeverity.Warning,
                    $"Deploying to the Analysis Services server '{server}'.",
                    Hint: $"For a Power BI workspace with that name, pass -s powerbi://api.powerbi.com/v1.0/myorg/{server}.")
            ]
            : [];

    private async Task<(TomixResult<DeployModelResult>? Failure, IReadOnlyList<BpaResult> NotChecked)> RunBpaGate(
        IModelSession session,
        DeployModelRequest request,
        BpaProjectSettings project,
        RuleSeverity failOn,
        CancellationToken cancellationToken)
    {
        var snapshot = await session.GetSnapshotAsync(cancellationToken);
        IReadOnlyList<BpaRule> rules;
        try
        {
            // #233: the team's shared rules (bpa.rules, TOMIX_BPA_RULES) gate a deploy the same way
            // they reach `bpa run`, so a pipeline that sets them checks what it deploys.
            rules = (await BpaRuleSources.LoadGateRulesAsync(
                    _configDirectory, _environment, request.BpaRules, "--bpa-rules", _httpClient, cancellationToken,
                    hasVertipaqStats: BpaEngine.HasVertipaqStats(snapshot), projectRules: project.Rules)
                .ConfigureAwait(false)).Rules;
        }
        catch (Exception ex) when (ex is ArgumentException or FileNotFoundException or HttpRequestException or JsonException or InvalidOperationException)
        {
            return (TomixResult<DeployModelResult>.Fail(
                "TOMIX_BPA_RULES_LOAD_FAILED",
                ex.Message,
                exitCode: 2), []);
        }

        var engine = new BpaEngine();
        // Issue #254: user-level disables (`bpa rules ignore --user`) must reach the gate exactly as
        // they reach `bpa run`, so the two agree on the same machine. A handler built without
        // the state disables nothing; the path/rule filters stay empty — a gate evaluates all.
        // #236: the project's disabledRuleIds add to the user's.
        List<string> userDisabled = [.. _bpaRules?.GetDisabled() ?? Enumerable.Empty<string>(), .. project.DisabledRuleIds];
        var options = new BpaEngineOptions(rules, null, null, userDisabled);
        var result = engine.Evaluate(snapshot, options);

        if (result.Violations.Count == 0)
            return (null, result.MissingVertipaqStatsRules);

        BpaRunResult? postFixResult = null;
        if (request.FixBpa)
        {
            if (session is not IModelMutationSession mutationSession)
                return (TomixResult<DeployModelResult>.Fail(
                    "TOMIX_DEPLOY_FIX_UNSUPPORTED",
                    $"Provider cannot apply BPA fixes for model: {request.Model.Value}. Use --skip-bpa to bypass.",
                    exitCode: 2), []);

            var fixer = new BpaFixer();
            fixer.ApplyFixes(mutationSession, result.Violations, rules, snapshot: snapshot);

            // Re-evaluate so the gate reflects the actual post-fix state, catching both
            // unfixable violations and any fixes that did not resolve their target.
            var postFixSnapshot = await session.GetSnapshotAsync(cancellationToken);
            postFixResult = engine.Evaluate(postFixSnapshot, options);
        }

        // postFixResult is always set when FixBpa reaches this line (unsupported providers fail
        // above), so the active phase — the one the blocking count comes from — supplies the
        // unevaluable-rule findings named in the block message.
        var activeResult = request.FixBpa ? postFixResult : result;
        var failure = EvaluateBpaGate(result.Violations, postFixResult?.Violations, request.FixBpa, failOn,
            ruleErrors: activeResult!.RuleErrorViolations,
            notChecked: activeResult.MissingVertipaqStatsRules);
        return (failure, activeResult.MissingVertipaqStatsRules);
    }

    /// <summary>
    /// Pure decision logic for the BPA deploy gate, extracted for branch-complete testing.
    /// Both phases apply the same severity threshold: the deploy is blocked only when a
    /// violation at or above <paramref name="failOn"/> remains — among the pre-fix violations
    /// when <paramref name="fixBpa"/> is false, otherwise among the post-fix re-evaluation
    /// (findings below the threshold are tolerated). Returns <c>null</c> when the deploy may
    /// proceed. <paramref name="ruleErrors"/> is the active phase's unevaluable-rule findings
    /// (already part of <paramref name="violations"/>); naming them in the message makes the
    /// block actionable instead of an anonymous count. <paramref name="notChecked"/> names the
    /// rules skipped for missing VertiPaq statistics, so a block never implies they passed.
    /// </summary>
    internal static TomixResult<DeployModelResult>? EvaluateBpaGate(
        IReadOnlyList<BpaViolation> violations,
        IReadOnlyList<BpaViolation>? postFixViolations,
        bool fixBpa,
        RuleSeverity failOn,
        IReadOnlyList<BpaViolation>? ruleErrors = null,
        IReadOnlyList<BpaResult>? notChecked = null)
    {
        if (violations.Count == 0)
            return null;

        var blocking = BpaFailOn.Blocking(fixBpa ? postFixViolations ?? [] : violations, failOn);
        if (blocking.Count == 0)
            return null;

        var severityLabel = failOn == RuleSeverity.Warning ? "warning-severity or higher" : "error-severity";
        var phase = fixBpa ? " remaining after auto-fix" : string.Empty;
        var hint = fixBpa
            ? "Use --skip-bpa to bypass."
            : "Use --fix-bpa to auto-fix or --skip-bpa to bypass.";
        var ruleErrorNotes = ruleErrors is { Count: > 0 }
            ? " " + string.Join(" ", ruleErrors.Select(e => $"{e.Description} ('{e.RuleName}' [{e.RuleId}])."))
            : string.Empty;
        var notCheckedNote = notChecked is { Count: > 0 }
            ? $" Not checked (no VertiPaq statistics): {string.Join(", ", notChecked.Select(r => r.RuleId))}."
            : string.Empty;

        return TomixResult<DeployModelResult>.Fail(
            "TOMIX_BPA_VIOLATIONS",
            $"BPA check found {blocking.Count} {severityLabel} violation(s){phase}.{ruleErrorNotes}{notCheckedNote} {hint}",
            exitCode: 1);
    }

    private static DeployOperation InvalidParameterTarget()
        => DeployOperation.Failed(TomixResult<DeployModelResult>.Fail(
            "TOMIX_MIRROR_PARAMETER_TARGET", "Parameter overrides require deploying the active local primary to its configured remote mirror.",
            exitCode: 2, hint: "Connect a local model with a remote workspace mirror and deploy to that database."));

    private static (string? server, string? database) ResolveTarget(
        DeployModelRequest request, CliProfile? profile, CliConnectionState? session)
    {
        if (!string.IsNullOrWhiteSpace(request.Server))
            return (request.Server, request.Database);

        if (profile is not null)
            return (profile.Server, profile.Database ?? request.Database);

        if (session is not null)
        {
            if (!string.IsNullOrWhiteSpace(session.Server))
                return (session.Server, session.Database ?? request.Database);

            // Local primary with a remote workspace-mode mirror: deploy targets the mirror,
            // matching refresh's primary-if-remote-else-secondary resolution.
            var mirror = ActiveModelResolver.ResolveSyncTarget(session);
            if (mirror is not null && mirror.IsRemote)
                return (mirror.Value, request.Database ?? mirror.Database);
        }

        return (null, request.Database);
    }
}
