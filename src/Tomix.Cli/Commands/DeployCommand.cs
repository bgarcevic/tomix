using System.CommandLine;
using Spectre.Console;
using Tomix.App.Bpa;
using Tomix.App.Deploy;
using Tomix.App.State;
using Tomix.Cli.Output;
using Tomix.Core.Models;
using Tomix.Core.Results;

namespace Tomix.Cli.Commands;

internal sealed class DeployCommand : ICommandModule
{
    private readonly IReadOnlyList<IModelProvider> _providers;

    private readonly CliStateStore _state;
    private readonly HttpClient? _httpClient;
    private readonly BpaUserRuleState? _bpaRules;
    private readonly string? _configDirectory;

    public DeployCommand(
        IReadOnlyList<IModelProvider> providers,
        CliStateStore state,
        HttpClient? httpClient = null,
        BpaUserRuleState? bpaRules = null,
        string? configDirectory = null)
    {
        _providers = providers;
        _state = state;
        _httpClient = httpClient;
        _bpaRules = bpaRules;
        _configDirectory = configDirectory;
    }

    public Command Build()
    {
        var modelArgument = new Argument<string>("model")
        {
            Description = "Optional path to the model to deploy; defaults to the active connection",
            Arity = ArgumentArity.ZeroOrOne
        };

        var profileOption = new Option<string?>("--profile")
        {
            Description = "Deploy through a saved profile for this run only; see 'tx profile list' and 'tx profile set'"
        };
        profileOption.Aliases.Add("-p");

        var createOnlyOption = new Option<bool>("--create-only")
        {
            Description = "Create the target model only if it does not exist yet; fail when it does"
        };
        var xmlaOption = new Option<string?>("--xmla")
        {
            Description = "Write the deployment as a TMSL script to this file instead of deploying. Pass '-' to write to stdout."
        };
        var skipBpaOption = new Option<bool>("--skip-bpa")
        {
            Description = "Skip the BPA gate check for this deploy"
        }.In("BPA gate options");
        var fixBpaOption = new Option<bool>("--fix-bpa")
        {
            Description = "Apply BPA rule fixes to the model before deploying, where a rule provides one"
        }.In("BPA gate options");
        var bpaRulesOption = new Option<string[]>("--bpa-rules")
        {
            Description = "Additional BPA rule files to enforce for this deploy, alongside the built-in ruleset",
            Arity = ArgumentArity.ZeroOrMore
        }.In("BPA gate options");
        var bpaFailOnOption = new Option<string?>("--bpa-fail-on")
        {
            Description = "Severity that blocks the deploy: error or warning (default: error). Rules that cannot be evaluated count as errors."
        }.In("BPA gate options");
        var rollbackOnErrorOption = new Option<bool>("--rollback-on-error")
        {
            Description = "Check the deployed model before it is committed and roll the deploy back when an object is in an error state"
        };
        var ciOption = new Option<string?>("--ci")
        {
            Description = "Print CI annotations to stderr for post-deploy errors and warnings: vsts or github"
        };
        var deployConnectionsOption = new Option<bool>("--deploy-connections")
        {
            Description = "Overwrite the target's data sources (default: keep the target's connection strings)"
        }.In("Overwrite options");
        var deployPartitionsOption = new Option<bool>("--deploy-partitions")
        {
            Description = "Overwrite the target's table partitions (default: keep the target's partitions and processed data)"
        }.In("Overwrite options");
        var deployPolicyPartitionsOption = new Option<bool>("--deploy-policy-partitions")
        {
            Description = "With --deploy-partitions: also overwrite incremental-refresh policy partitions, discarding processed data (default: keep them)"
        }.In("Overwrite options");
        var deploySharedExpressionsOption = new Option<bool>("--deploy-shared-expressions")
        {
            Description = "Overwrite the target's shared expressions / M parameters (default: keep the target's values)"
        }.In("Overwrite options");
        var deployRolesOption = new Option<bool>("--deploy-roles")
        {
            Description = "Overwrite the target's security roles (default: keep the target's roles)"
        }.In("Overwrite options");
        var deployRoleMembersOption = new Option<bool>("--deploy-role-members")
        {
            Description = "With --deploy-roles: also overwrite role members (default: keep the target's members)"
        }.In("Overwrite options");
        var deployFullOption = new Option<bool>("--deploy-full")
        {
            Description = "Overwrite everything, including incremental-refresh partitions (cannot be combined with other --deploy-* flags)"
        }.In("Overwrite options");

        var command = new Command("deploy", "Deploy a semantic model to a workspace")
        {
            modelArgument,
            profileOption,
            createOnlyOption,
            xmlaOption,
            skipBpaOption,
            fixBpaOption,
            bpaRulesOption,
            bpaFailOnOption,
            rollbackOnErrorOption,
            ciOption,
            deployConnectionsOption,
            deployPartitionsOption,
            deployPolicyPartitionsOption,
            deploySharedExpressionsOption,
            deployRolesOption,
            deployRoleMembersOption,
            deployFullOption
        };
        var parameterOptions = MirrorParameterOptions.AddTo(command);

        command.SetAction(async (parseResult, cancellationToken) =>
        {
            var format = GlobalOptions.OutputFormatValue(parseResult);
            var errorFormat = GlobalOptions.ErrorFormatValue(parseResult, format);
            var quiet = parseResult.GetValue(GlobalOptions.Quiet);
            if (!CommandOutput.TryValidateFormat(parseResult, format, "deploy", OutputFormats.Text, OutputFormats.Json))
                return 2;

            // Validate before confirmation or model work. Keep the resolved profile for this run
            // so a later change to the profile store cannot redirect a confirmed deploy.
            CliProfile? profile = null;
            var profileName = parseResult.GetValue(profileOption);
            if (profileName is not null)
            {
                var resolved = DeployProfileResolver.Resolve(_state, profileName);
                if (!resolved.Success)
                    return CommandOutput.Render(resolved, format, errorFormat, _ => { });

                profile = resolved.Data!;
            }

            var explicitModel = GlobalOptions.ModelValue(parseResult) ?? parseResult.GetValue(modelArgument);
            ModelReference reference;
            if (GlobalOptions.RecentSpecified(parseResult))
            {
                // --recent picks the deploy *source*; --server/--database keep addressing the target.
                if (!string.IsNullOrWhiteSpace(explicitModel))
                {
                    RecentConnections.WriteOptionConflict(
                        "--recent cannot be combined with a model path.",
                        GlobalOptions.ErrorFormatValue(parseResult, format));
                    return 2;
                }

                if (!RecentConnections.TryResolve(parseResult, _state, out var entry, out var recentExit))
                    return recentExit;

                // Resolve against the picked entry (not the active session) so a server-only
                // recent source does not inherit the active connection's database.
                var recent = entry!.Connection;
                reference = new ActiveModelResolver(() => recent).ResolveReference(recent.Model, recent.Database, recent.Server);
            }
            else
            {
                reference = new ActiveModelResolver(_state).ResolveReference(
                    explicitModel,
                    parseResult.GetValue(GlobalOptions.Database));

                // --server/--database address the deploy target, not the source, so they do not
                // make the source explicit: without a model path the source came from the
                // active session and the banner names it.
                if (string.IsNullOrWhiteSpace(explicitModel))
                    ConnectionBanner.Announce(parseResult, reference, _state.LoadCurrentSession());
            }

            var server = parseResult.GetValue(GlobalOptions.Server);
            var database = parseResult.GetValue(GlobalOptions.Database);
            if (profile is not null && string.IsNullOrWhiteSpace(server))
            {
                server = profile.Server;
                database = profile.Database ?? database;
            }

            var deployFull = parseResult.GetValue(deployFullOption);
            var granularFlags = new Option<bool>[]
            {
                deployConnectionsOption, deployPartitionsOption, deployPolicyPartitionsOption,
                deploySharedExpressionsOption, deployRolesOption, deployRoleMembersOption
            };
            if (deployFull && granularFlags.Any(o => parseResult.GetResult(o) is { Implicit: false }))
            {
                // Same rendering pipeline as the handler's flag-dependency errors so all
                // deploy flag failures look alike (and stay structured under JSON output).
                return CommandOutput.Render(
                    TomixResult<DeployModelResult>.Fail(
                        "TOMIX_DEPLOY_INVALID_FLAGS",
                        "--deploy-full cannot be combined with other --deploy-* flags.",
                        exitCode: 2),
                    format,
                    errorFormat,
                    data => DeployRenderer.Render(data, reference.Value));
            }

            var deployOptions = deployFull
                ? ModelDeployOptions.Full
                : new ModelDeployOptions(
                    DeployConnections: parseResult.GetValue(deployConnectionsOption),
                    DeployPartitions: parseResult.GetValue(deployPartitionsOption),
                    DeploySharedExpressions: parseResult.GetValue(deploySharedExpressionsOption),
                    DeployRoles: parseResult.GetValue(deployRolesOption),
                    DeployRoleMembers: parseResult.GetValue(deployRoleMembersOption),
                    DeployPolicyPartitions: parseResult.GetValue(deployPolicyPartitionsOption));

            var xmla = parseResult.GetValue(xmlaOption);
            var suppressSpinner = quiet || OutputFormats.IsJson(format) || OutputFormats.IsCsv(format);
            // --xmla only writes a script, which is its own preview: nothing reaches the target.
            var previewFirst = string.IsNullOrWhiteSpace(xmla) && PreviewGate.PreviewFirst(parseResult);

            // One operation for the preview and the deploy: the source opens and the BPA gate runs
            // once, and its warnings are reported with whichever result comes first.
            await using var operation = await CliSpinner.RunAsync(
                "Preparing deployment...",
                () => new DeployModelHandler(_providers, _state, httpClient: _httpClient, bpaRules: _bpaRules, configDirectory: _configDirectory).OpenAsync(
                    new DeployModelRequest(
                        reference,
                        server,
                        database,
                        null,
                        parseResult.GetValue(createOnlyOption),
                        parseResult.GetValue(skipBpaOption),
                        parseResult.GetValue(fixBpaOption),
                        parseResult.GetValue(bpaRulesOption),
                        xmla,
                        parseResult.GetValue(ciOption),
                        Preview: previewFirst,
                        deployOptions,
                        parseResult.GetValue(bpaFailOnOption),
                        parseResult.GetValue(rollbackOnErrorOption),
                        parameterOptions.Read(parseResult)),
                    cancellationToken),
                suppress: suppressSpinner);

            // Preview first: show what the deploy would change on the target, then confirm.
            if (previewFirst && operation.Failure is null)
            {
                var preview = await CliSpinner.RunAsync(
                    "Previewing deployment...", () => operation.PreviewAsync(cancellationToken), suppress: suppressSpinner,
                    waitingOn: CliSpinner.WaitTarget(server));
                var previewExit = CommandOutput.Render(
                    preview,
                    format,
                    errorFormat,
                    data => DeployRenderer.Render(data, reference.Value));
                if (!preview.Success || previewExit != 0)
                    return previewExit;

                var decision = PreviewGate.Decide(
                    "Deploy", $"{database ?? reference.Value} to {server ?? "workspace"}", parseResult, format);
                if (decision != PreviewDecision.Apply)
                    return PreviewGate.ExitCode(decision);
            }

            var result = await CliSpinner.RunAsync(
                string.IsNullOrWhiteSpace(xmla) ? "Deploying model..." : "Writing deployment script...",
                () => operation.ApplyAsync(cancellationToken),
                suppress: suppressSpinner,
                waitingOn: CliSpinner.WaitTarget(server));

            if (result.Data is not null && result.Data.ScriptPath == "-" && result.Data.Script is not null)
            {
                if (OutputFormats.IsJson(format))
                    JsonOutput.Write(new CommandEnvelope<object>(result.Data, result.Diagnostics));
                else
                    // Raw TMSL: --xmla output is a script for the engine, never an envelope.
                    Console.WriteLine(result.Data.Script);
                return result.ExitCode;
            }

            if (result.Data is not null)
                DeployRenderer.EmitCi(parseResult.GetValue(ciOption), result.Data);

            return CommandOutput.Render(
                result,
                format,
                errorFormat,
                data => DeployRenderer.Render(data, reference.Value));
        });

        return command;
    }

}
