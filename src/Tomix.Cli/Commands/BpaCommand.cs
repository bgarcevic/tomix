using System.CommandLine;
using Tomix.App.Bpa;
using Tomix.App.Models;
using Tomix.App.Mutations;
using Tomix.App.State;
using Tomix.Cli.Interactive;
using Tomix.Cli.Output;
using Tomix.Core.Bpa;
using Tomix.Core.Models;
using Tomix.Core.Results;
using Tomix.Core.Vertipaq;
using Tomix.Provider.Vpax;

namespace Tomix.Cli.Commands;

internal sealed class BpaCommand : ICommandModule
{
    private readonly IReadOnlyList<IModelProvider> _providers;
    private readonly SessionScope? _session;

    private readonly CliStateStore _state;
    private readonly MutationStores _mutations;
    private readonly BpaUserRuleState _bpaRules;
    private readonly string _configDirectory;
    private readonly HttpClient? _httpClient;
    private readonly IVertipaqAnalyzer _vertipaq;

    public BpaCommand(
        IReadOnlyList<IModelProvider> providers,
        CliStateStore state,
        MutationStores mutations,
        BpaUserRuleState bpaRules,
        string configDirectory,
        HttpClient? httpClient = null,
        SessionScope? session = null,
        IVertipaqAnalyzer? vertipaq = null)
    {
        _session = session;
        _providers = providers;
        _state = state;
        _mutations = mutations;
        _bpaRules = bpaRules;
        _configDirectory = configDirectory;
        _httpClient = httpClient;
        // bpa only reads exported files, which needs neither a token nor the extractor version.
        _vertipaq = vertipaq ?? new VpaxVertipaqAnalyzer(tokenProvider: null, version: "");
    }

    /// <summary>The live session inside <c>tx interactive</c>, otherwise the providers.</summary>
    private IModelSessionSource Sessions => SessionScope.SourceFor(_session, _providers);

    public Command Build()
    {
        var command = new Command("bpa", "Run best-practice rules and manage rule collections");
        command.Subcommands.Add(BuildRulesCommand());
        command.Subcommands.Add(BuildRunCommand());
        return command;
    }

    private Command BuildRunCommand()
    {
        var modelArgument = new Argument<string>("model")
        {
            Description = "Optional path to the model; defaults to the active connection",
            Arity = ArgumentArity.ZeroOrOne
        };

        var rulesOption = new Option<string[]>("--rules", "-r")
        {
            Description = "BPA rule files or URLs (JSON). Repeatable.",
            AllowMultipleArgumentsPerToken = true
        }.In("Rule options");

        var rulesetOption = RulesetOption("use").In("Rule options");

        var noModelRulesOption = new Option<bool>("--no-model-rules")
        {
            Description = "Skip rules embedded in the model's annotations"
        }.In("Rule options");

        var noDefaultsOption = new Option<bool>("--no-defaults")
        {
            Description = "Exclude the selected standard BPA ruleset"
        }.In("Rule options");

        var failOnOption = new Option<string?>("--fail-on")
        {
            Description = "Failure threshold: error or warning (default: error). Rules that cannot be evaluated count as error-severity findings."
        }.In("CI options");

        var fixOption = new Option<bool>("--fix")
        {
            Description = "Fix violations whose rules provide a fix expression"
        };

        var allowDeleteOption = new Option<bool>("--allow-delete")
        {
            Description = "With --fix: also apply destructive Delete() fixes that remove model objects"
        };

        var forceOption = LifecycleOptions.Force();
        var overwriteOption = LifecycleOptions.Overwrite();

        var saveOption = LifecycleOptions.Save();

        var saveToOption = LifecycleOptions.SaveTo();

        var serializationOption = LifecycleOptions.Serialization();

        var stageOption = LifecycleOptions.Stage();

        var revertOption = LifecycleOptions.Revert();

        var noSyncOption = LifecycleOptions.NoSync();

        var ruleOption = new Option<string[]>("--rule")
        {
            Description = "Run only this rule. Repeatable.",
            AllowMultipleArgumentsPerToken = true
        }.In("Rule options");

        var ciOption = new Option<string?>("--ci")
        {
            Description = "Print CI log-group commands to stderr for the given system: vsts or github"
        }.In("CI options");

        var trxOption = new Option<string?>("--trx")
        {
            Description = "Write results to a .trx test-run file at this path"
        }.In("CI options");

        var vpaxOption = new Option<string?>("--vpax")
        {
            Description = "Read VertiPaq statistics from an exported .vpax file for the rules that need them",
            HelpName = "file.vpax"
        }.In("Rule options");

        var allowExternalRulesOption = new Option<bool>("--allow-external-rules")
        {
            Description = "Allow rule URLs found in model annotations to be fetched"
        }.In("Rule options");

        var pathOption = new Option<string?>("--path")
        {
            Description = "Limit analysis to matched objects (literal names, wildcards, or paths)"
        }.In("Display options");

        var noMultilineOption = new Option<bool>("--no-multiline")
        {
            Description = "Show each rule's guidance on one line"
        }.In("Display options");

        var detailsOption = new Option<bool>("--details")
        {
            Description = "Show full guidance and affected objects per rule instead of a compact list"
        }.In("Display options");

        var fullOption = new Option<bool>("--full")
        {
            Description = "Detail view listing every affected object (implies --details)"
        }.In("Display options");

        var errorsOption = new Option<bool>("--errors")
        {
            Description = "Show and fix only error-severity rules (combinable with --warnings/--info)"
        }.In("Display options");

        var warningsOption = new Option<bool>("--warnings")
        {
            Description = "Show and fix only warning-severity rules (combinable with --errors/--info)"
        }.In("Display options");

        var infoOption = new Option<bool>("--info")
        {
            Description = "Show and fix only info-severity rules (combinable with --errors/--warnings)"
        }.In("Display options");

        var runCommand = new Command("run", "Run best-practice rules against a model")
        {
            modelArgument,
            rulesOption,
            rulesetOption,
            noModelRulesOption,
            noDefaultsOption,
            failOnOption,
            fixOption,
            allowDeleteOption,
            forceOption,
            overwriteOption,
            saveOption,
            saveToOption,
            serializationOption,
            ruleOption,
            ciOption,
            trxOption,
            allowExternalRulesOption,
            vpaxOption,
            pathOption,
            noMultilineOption,
            detailsOption,
            fullOption,
            errorsOption,
            warningsOption,
            infoOption,
            stageOption,
            revertOption,
            noSyncOption
        };

        runCommand.SetAction(async (parseResult, cancellationToken) =>
        {
            var format = GlobalOptions.OutputFormatValue(parseResult);
            var quiet = parseResult.GetValue(GlobalOptions.Quiet);
            if (!CommandOutput.TryValidateFormat(parseResult, format, "bpa run", OutputFormats.Text, OutputFormats.Json))
                return 2;

            var ruleFiles = parseResult.GetValue(rulesOption);
            var ruleIds = parseResult.GetValue(ruleOption);
            var severities = new BpaSeverityFilter(
                parseResult.GetValue(errorsOption), parseResult.GetValue(warningsOption), parseResult.GetValue(infoOption));

            if (!SessionScope.TryResolveModel(
                    _session,
                    parseResult,
                    GlobalOptions.ModelValue(parseResult) ?? parseResult.GetValue(modelArgument),
                    _state,
                    out var model,
                    out var recentExit))
                return recentExit;

            // --allow-delete opts into Delete() fixes that remove model objects, and --revert
            // drops staged work; both confirm before running. Without --save/--save-to/--stage
            // --fix is a preview that discards every fix, so it needs no confirmation.
            var persists = LifecycleOptions.Persists(
                    parseResult.GetValue(saveOption), parseResult.GetValue(saveToOption), parseResult.GetValue(stageOption));
            if (parseResult.GetValue(revertOption))
            {
                if (!ConfirmationHelper.ConfirmOrAbort(
                        "Revert staged changes", $"for {model.Value}", parseResult, format))
                    return 1;
            }
            else if (parseResult.GetValue(fixOption) && parseResult.GetValue(allowDeleteOption) && persists
                && !ConfirmationHelper.ConfirmOrAbort(
                    "Apply destructive BPA fixes", $"on {model.Value}", parseResult, format))
                return 1;

            var result = await CliSpinner.RunAsync(
                "Running BPA analysis...",
                () => new BpaRunHandler(
                    Sessions, _mutations, _bpaRules, _configDirectory, _httpClient, vertipaq: _vertipaq).HandleAsync(
                    new BpaRunRequest(
                        model,
                        ruleFiles,
                        parseResult.GetValue(noDefaultsOption),
                        parseResult.GetValue(pathOption),
                        ruleIds,
                        parseResult.GetValue(fixOption),
                        parseResult.GetValue(allowDeleteOption),
                        RulesetValue(parseResult, rulesetOption),
                        parseResult.GetValue(failOnOption),
                        parseResult.GetValue(saveOption),
                        parseResult.GetValue(saveToOption),
                        parseResult.GetValue(serializationOption) ?? "",
                        Force: parseResult.GetValue(forceOption),
                        parseResult.GetValue(noModelRulesOption),
                        parseResult.GetValue(allowExternalRulesOption),
                        parseResult.GetValue(stageOption),
                        parseResult.GetValue(revertOption),
                        NoSync: parseResult.GetValue(noSyncOption),
                        Overwrite: parseResult.GetValue(overwriteOption),
                        VpaxPath: parseResult.GetValue(vpaxOption),
                        FixSeverities: severities),
                    cancellationToken),
                suppress: quiet || OutputFormats.IsJson(format) || OutputFormats.IsCsv(format));

            var ci = parseResult.GetValue(ciOption);

            if (result.Data is not null)
            {
                var trx = parseResult.GetValue(trxOption);
                if (!string.IsNullOrWhiteSpace(trx))
                    TrxWriter.Write(trx, "tx bpa run", BpaRunRenderer.ToTrxTests(result.Data));

                BpaRunRenderer.EmitCi(ci, result.Data.Violations);
            }

            if (!string.IsNullOrWhiteSpace(ci))
                return result.ExitCode;

            var full = parseResult.GetValue(fullOption);
            var ruleScoped = ruleIds is { Length: > 0 };
            var view = new BpaRunView.RunOptions(
                NoMultiline: parseResult.GetValue(noMultilineOption),
                Full: full,
                Details: parseResult.GetValue(detailsOption) || full || ruleScoped,
                Errors: severities.Errors,
                Warnings: severities.Warnings,
                Info: severities.Info,
                CommandTokens: parseResult.Tokens.Select(t => t.Value).ToList(),
                // Statistics come from a live engine: the model itself, or the remote mirror of a
                // workspace-mode local primary. A plain file has neither, so the hint differs.
                CanCollectVertipaqStats: model.IsRemote
                    || new ActiveModelResolver(_state).ResolveSyncTarget(model) is { IsRemote: true });

            return CommandOutput.Render(
                parseResult,
                result,
                format,
                data => BpaRunRenderer.Render(data, view),
                BpaRunRenderer.ToJson);
        });

        return runCommand;
    }

    private Command BuildRulesCommand()
    {
        var rulesFileOption = new Option<string?>("--rules-file")
        {
            Description = "Path to a BPA rules JSON file"
        };

        var rulesetOption = RulesetOption("use");

        var noDefaultsOption = new Option<bool>("--no-defaults")
        {
            Description = "Leave the built-in ruleset out of the listing"
        };

        var ignoredOption = new Option<bool>("--ignored")
        {
            Description = "List only ignored rules, whether you or the model ignores them"
        };

        // Superseded by --ignored, whose status column names the level; kept for scripts.
        var disabledOption = new Option<bool>("--disabled")
        {
            Description = "List only rules you ignore (ignore --user)",
            Hidden = true
        };

        var allOption = new Option<bool>("--all")
        {
            Description = "Include ignored rules in the listing"
        };

        var modelArgument = new Argument<string>("model")
        {
            Description = "Path to model",
            Arity = ArgumentArity.ZeroOrOne
        };

        var rulesCommand = new Command("rules", "Manage BPA rule collections")
        {
            rulesFileOption
        };

        var listCommand = new Command("list", "List rules from every source, with each rule's status")
        {
            modelArgument,
            rulesetOption,
            noDefaultsOption,
            ignoredOption,
            disabledOption,
            allOption
        };

        listCommand.SetAction(async (parseResult, cancellationToken) =>
        {
            var format = GlobalOptions.OutputFormatValue(parseResult);
            if (!CommandOutput.TryValidateFormat(parseResult, format, "bpa rules list", OutputFormats.Text, OutputFormats.Json))
                return 2;

            if (!TryResolveOptionalModel(parseResult, parseResult.GetValue(modelArgument), out var model, out var modelExit))
                return modelExit;
            model ??= LocalActiveModel(parseResult);

            var request = new BpaRulesListRequest(
                Model: model,
                All: parseResult.GetValue(allOption),
                RulesFile: parseResult.GetValue(rulesFileOption),
                Ruleset: RulesetValue(parseResult, rulesetOption),
                NoDefaults: parseResult.GetValue(noDefaultsOption),
                IgnoredOnly: parseResult.GetValue(ignoredOption),
                DisabledOnly: parseResult.GetValue(disabledOption));
            var result = await new BpaRulesListHandler(_providers, _bpaRules, _httpClient, _configDirectory).HandleAsync(
                request, cancellationToken);

            return CommandOutput.Render(
                parseResult,
                result,
                format,
                value => BpaRulesRenderer.RenderList(value, request),
                BpaRulesRenderer.ToListJson);
        });

        rulesCommand.Subcommands.Add(BuildRulesAddCommand(rulesFileOption));
        // disable/enable are the pre-`--user` spellings of ignore/unignore --user; hidden, kept for scripts.
        rulesCommand.Subcommands.Add(BuildRulesFlagCommand("disable", "Same as 'ignore --user'", rulesFileOption));
        rulesCommand.Subcommands.Add(BuildRulesFlagCommand("enable", "Same as 'unignore --user'", rulesFileOption));
        rulesCommand.Subcommands.Add(BuildRulesIgnoreCommand("ignore", "Ignore a rule in the model, or just for you", ignore: true, rulesFileOption));
        rulesCommand.Subcommands.Add(BuildRulesInitCommand(rulesFileOption));
        rulesCommand.Subcommands.Add(listCommand);
        rulesCommand.Subcommands.Add(BuildRulesRemoveCommand(rulesFileOption));
        rulesCommand.Subcommands.Add(BuildRulesSetCommand(rulesFileOption));
        rulesCommand.Subcommands.Add(BuildRulesShowCommand(rulesFileOption));
        rulesCommand.Subcommands.Add(BuildRulesIgnoreCommand("unignore", "Stop ignoring a rule in the model, or for you", ignore: false, rulesFileOption));
        return rulesCommand;
    }

    private Command BuildRulesShowCommand(Option<string?> rulesFileOption)
    {
        var ruleIdArgument = new Argument<string>("rule-id") { Description = "Rule ID" };
        var modelArgument = OptionalModelArgument();
        var rulesetOption = RulesetOption("look in");
        var noDefaultsOption = new Option<bool>("--no-defaults")
        {
            Description = "Leave the built-in ruleset out of the lookup"
        };

        var command = new Command("show", "Show a rule's description, scope, expression, and fix")
        {
            ruleIdArgument,
            modelArgument,
            rulesetOption,
            noDefaultsOption
        };

        command.SetAction(async (parseResult, cancellationToken) =>
        {
            var format = GlobalOptions.OutputFormatValue(parseResult);
            if (!CommandOutput.TryValidateFormat(parseResult, format, "bpa rules show", OutputFormats.Text, OutputFormats.Json))
                return 2;

            if (!TryResolveOptionalModel(parseResult, parseResult.GetValue(modelArgument), out var model, out var modelExit))
                return modelExit;
            model ??= LocalActiveModel(parseResult);

            var result = await new BpaRulesListHandler(_providers, _bpaRules, _httpClient, _configDirectory).HandleAsync(
                new BpaRulesListRequest(
                    Model: model,
                    RulesFile: parseResult.GetValue(rulesFileOption),
                    Ruleset: RulesetValue(parseResult, rulesetOption),
                    NoDefaults: parseResult.GetValue(noDefaultsOption),
                    RuleId: parseResult.GetValue(ruleIdArgument)),
                cancellationToken);

            return CommandOutput.Render(
                parseResult,
                result,
                format,
                BpaRulesRenderer.RenderShow,
                BpaRulesRenderer.ToListJson);
        });

        return command;
    }

    /// <summary>
    /// The model for the read-only <c>bpa rules</c> commands: optional, so without one they
    /// list the rulesets alone; with <c>--recent</c> it comes from the recent list.
    /// </summary>
    /// <summary>
    /// For the read-only <c>bpa rules list</c> and <c>show</c>, the active connection when no model
    /// was named, so a rule the connected model ignores shows as ignored. Only a local model that still exists:
    /// a remote one would add sign-in and network to an offline listing, and a stale path would
    /// fail a command that used to work without a model. Announced like any implicit target.
    /// </summary>
    private ModelReference? LocalActiveModel(ParseResult parseResult)
    {
        var active = new ActiveModelResolver(_state).Resolve(null);
        if (active.Length == 0 || ModelReference.IsRemoteEndpoint(active)
            || !(Directory.Exists(active) || File.Exists(active)))
            return null;

        var model = new ModelReference(active);
        ConnectionBanner.Announce(parseResult, model);
        return model;
    }

    private bool TryResolveOptionalModel(ParseResult parseResult, string? modelArgument, out ModelReference? model, out int exitCode)
    {
        model = null;
        exitCode = 0;
        var modelPath = GlobalOptions.ModelValue(parseResult) ?? modelArgument;
        if (GlobalOptions.RecentSpecified(parseResult))
        {
            if (!RecentConnections.TryGetSource(parseResult, modelPath, _state, out var source, out exitCode))
                return false;
            model = RecentConnections.CreateResolver(source, _state).ResolveReference(source.Model, source.Database, source.Server);
        }
        else if (!string.IsNullOrWhiteSpace(modelPath))
        {
            model = new ActiveModelResolver(_state).ResolveReference(
                modelPath,
                parseResult.GetValue(GlobalOptions.Database),
                parseResult.GetValue(GlobalOptions.Server));
        }

        return true;
    }

    private Command BuildRulesFlagCommand(string name, string description, Option<string?> rulesFileOption)
    {
        var ruleIdArgument = new Argument<string>("rule-id") { Description = "Rule ID" };
        var disable = name.Equals("disable", StringComparison.OrdinalIgnoreCase);
        var allowUnknownOption = AllowUnknownOption();
        var command = new Command(name, description) { ruleIdArgument };
        command.Hidden = true;
        if (disable)
            command.Options.Add(allowUnknownOption);

        command.SetAction(async (parseResult, cancellationToken) =>
        {
            var format = GlobalOptions.OutputFormatValue(parseResult);
            if (!CommandOutput.TryValidateFormat(parseResult, format, $"bpa rules {name}", OutputFormats.Text, OutputFormats.Json))
                return 2;

            return await RunUserIgnoreAsync(
                parseResult,
                format,
                parseResult.GetValue(ruleIdArgument)!,
                ignore: disable,
                allowUnknown: disable && parseResult.GetValue(allowUnknownOption),
                parseResult.GetValue(rulesFileOption),
                cancellationToken);
        });

        return command;
    }

    /// <summary>
    /// <c>ignore/unignore --user</c> (and the hidden <c>disable/enable</c>): switch a rule off or
    /// back on for this user, on this machine, for every model.
    /// </summary>
    private async Task<int> RunUserIgnoreAsync(
        ParseResult parseResult,
        string format,
        string ruleId,
        bool ignore,
        bool allowUnknown,
        string? rulesFile,
        CancellationToken cancellationToken)
    {
        // Unignoring warns when the active model still ignores the rule. Only a local model is
        // read: a remote one would mean sign-in and network for a quick per-user toggle.
        var activeModel = new ActiveModelResolver(_state).Resolve(null);
        var localActiveModel = !ignore && activeModel.Length > 0 && !ModelReference.IsRemoteEndpoint(activeModel)
            ? new ModelReference(activeModel)
            : null;

        var result = await new BpaRulesDisableHandler(_bpaRules, _configDirectory, _providers).HandleAsync(
            new BpaRulesDisableRequest(
                ruleId,
                Disable: ignore,
                AllowUnknown: allowUnknown,
                RulesFile: rulesFile,
                ActiveModel: localActiveModel),
            cancellationToken);

        return CommandOutput.Render(parseResult, result, format, BpaRulesRenderer.RenderDisable, BpaRulesRenderer.ToDisableJson);
    }

    private Command BuildRulesIgnoreCommand(string name, string description, bool ignore, Option<string?> rulesFileOption)
    {
        var ruleIdArgument = new Argument<string>("rule-id") { Description = "Rule ID" };
        var modelArgument = OptionalModelArgument();
        var overwriteOption = LifecycleOptions.Overwrite();
        var saveOption = LifecycleOptions.Save();
        var saveToOption = LifecycleOptions.SaveTo();
        var serializationOption = LifecycleOptions.Serialization();
        var stageOption = LifecycleOptions.Stage();
        var revertOption = LifecycleOptions.Revert();
        var noSyncOption = LifecycleOptions.NoSync();
        var forceOption = LifecycleOptions.Force();
        var allowUnknownOption = AllowUnknownOption();
        var userOption = new Option<bool>("--user")
        {
            Description = ignore
                ? "Ignore the rule for you, on this machine, for every model, instead of in the model"
                : "Stop ignoring the rule for you, instead of in the model"
        };

        var command = new Command(name, description)
        {
            ruleIdArgument,
            modelArgument,
            userOption,
            overwriteOption,
            saveOption,
            saveToOption,
            serializationOption,
            stageOption,
            revertOption,
            noSyncOption,
            forceOption
        };
        if (ignore)
            command.Options.Add(allowUnknownOption);

        command.SetAction(async (parseResult, cancellationToken) =>
        {
            var format = GlobalOptions.OutputFormatValue(parseResult);
            if (!CommandOutput.TryValidateFormat(parseResult, format, $"bpa rules {name}", OutputFormats.Text, OutputFormats.Json))
                return 2;

            if (parseResult.GetValue(userOption))
            {
                // The user level lives in the config directory, not in a model, so nothing
                // model-bound applies; say so rather than silently dropping it.
                Option[] modelBound =
                [
                    overwriteOption, saveOption, saveToOption, serializationOption,
                    stageOption, revertOption, noSyncOption, forceOption
                ];
                if (GlobalOptions.ModelValue(parseResult) is not null
                    || parseResult.GetValue(modelArgument) is not null
                    || modelBound.Any(option => parseResult.GetResult(option) is { Implicit: false }))
                {
                    RecentConnections.WriteOptionConflict(
                        $"--user applies to you on this machine, for every model; it cannot be combined with a model or with --save, --stage, or the other save options.",
                        GlobalOptions.ErrorFormatValue(parseResult));
                    return 2;
                }

                return await RunUserIgnoreAsync(
                    parseResult,
                    format,
                    parseResult.GetValue(ruleIdArgument)!,
                    ignore,
                    allowUnknown: ignore && parseResult.GetValue(allowUnknownOption),
                    parseResult.GetValue(rulesFileOption),
                    cancellationToken);
            }

            if (!SessionScope.TryResolveModel(
                    _session,
                    parseResult,
                    GlobalOptions.ModelValue(parseResult) ?? parseResult.GetValue(modelArgument),
                    _state,
                    out var model,
                    out var recentExit))
                return recentExit;

            var result = await new BpaRulesIgnoreHandler(Sessions, _mutations, _configDirectory).HandleAsync(
                new BpaRulesIgnoreRequest(
                    model,
                    parseResult.GetValue(ruleIdArgument)!,
                    Ignore: ignore,
                    Overwrite: parseResult.GetValue(overwriteOption),
                    Save: parseResult.GetValue(saveOption),
                    SaveTo: parseResult.GetValue(saveToOption),
                    Serialization: parseResult.GetValue(serializationOption) ?? "",
                    Stage: parseResult.GetValue(stageOption),
                    Revert: parseResult.GetValue(revertOption),
                    NoSync: parseResult.GetValue(noSyncOption),
                    Force: parseResult.GetValue(forceOption),
                    AllowUnknown: ignore && parseResult.GetValue(allowUnknownOption),
                    RulesFile: parseResult.GetValue(rulesFileOption)),
                cancellationToken);

            return CommandOutput.Render(parseResult, result, format, BpaRulesRenderer.RenderIgnore, BpaRulesRenderer.ToIgnoreJson);
        });

        return command;
    }

    /// <summary>The rule-field options shared by <c>bpa rules add</c> and <c>set</c>.</summary>
    private sealed class RuleFieldOptions
    {
        public Option<string?> Name { get; } = new("--name") { Description = "Rule name shown in results" };
        public Option<string?> Category { get; } = new("--category") { Description = $"Rule category (add default: {BpaRulesAddHandler.DefaultCategory})" };
        public Option<string?> Severity { get; } = new("--severity") { Description = "error, warning, or info (add default: warning)" };
        public Option<string?> Scope { get; } = new("--scope") { Description = "Object types the rule checks, comma-separated (for example \"Measure, CalculatedColumn\")" };
        public Option<string?> Expression { get; } = new("--expression") { Description = "Rule expression; an object that matches it is a violation" };
        public Option<string?> Description { get; } = new("--description") { Description = "Guidance shown with violations (\"\" removes it)" };
        public Option<string?> FixExpression { get; } = new("--fix-expression") { Description = "Fix applied by 'bpa run --fix' (\"\" removes it)" };

        public void AddTo(Command command)
        {
            foreach (var option in new[] { Name, Category, Severity, Scope, Expression, Description, FixExpression })
                command.Options.Add(option);
        }

        public BpaRuleFields Read(ParseResult parseResult) => new(
            parseResult.GetValue(Name),
            parseResult.GetValue(Category),
            parseResult.GetValue(Severity),
            parseResult.GetValue(Scope),
            parseResult.GetValue(Expression),
            parseResult.GetValue(Description),
            parseResult.GetValue(FixExpression));
    }

    /// <summary>
    /// The model target and lifecycle options of <c>bpa rules add/set/remove</c>. Without a model
    /// the commands edit a rules file; naming one (the argument, <c>--model</c>, <c>--recent</c>, or
    /// <c>--server</c>) edits the model's <c>BestPracticeAnalyzer</c> annotation instead.
    /// </summary>
    private sealed class RuleTargetOptions
    {
        public Argument<string?> Model { get; } = OptionalModelArgument(
            "Model whose BestPracticeAnalyzer annotation to edit (default: the rules file)");
        public Option<bool> Overwrite { get; } = LifecycleOptions.Overwrite();
        public Option<bool> Save { get; } = LifecycleOptions.Save();
        public Option<string?> SaveTo { get; } = LifecycleOptions.SaveTo();
        public Option<string?> Serialization { get; } = LifecycleOptions.Serialization();
        public Option<bool> Stage { get; } = LifecycleOptions.Stage();
        public Option<bool> Revert { get; } = LifecycleOptions.Revert();
        public Option<bool> NoSync { get; } = LifecycleOptions.NoSync();
        public Option<bool> Force { get; } = LifecycleOptions.Force();

        public void AddTo(Command command)
        {
            command.Arguments.Add(Model);
            foreach (var option in new Option[] { Overwrite, Save, SaveTo, Serialization, Stage, Revert, NoSync, Force })
                command.Options.Add(option);
        }

        /// <summary>True when the invocation names a model rather than relying on the rules file.</summary>
        public bool TargetsModel(ParseResult parseResult)
            => !string.IsNullOrWhiteSpace(parseResult.GetValue(Model))
                || !string.IsNullOrWhiteSpace(GlobalOptions.ModelValue(parseResult))
                || GlobalOptions.RecentSpecified(parseResult)
                || !string.IsNullOrWhiteSpace(parseResult.GetValue(GlobalOptions.Server));

        public BpaRulesModelRequest Request(
            ParseResult parseResult, ModelReference model, BpaRulesModelAction action, string ruleId, BpaRuleFields? fields)
            => new(
                model,
                action,
                ruleId,
                fields,
                Save: parseResult.GetValue(Save),
                SaveTo: parseResult.GetValue(SaveTo),
                Serialization: parseResult.GetValue(Serialization) ?? "",
                Overwrite: parseResult.GetValue(Overwrite),
                Stage: parseResult.GetValue(Stage),
                Revert: parseResult.GetValue(Revert),
                NoSync: parseResult.GetValue(NoSync),
                Force: parseResult.GetValue(Force));
    }

    private Command BuildRulesAddCommand(Option<string?> rulesFileOption)
    {
        var idOption = new Option<string>("--id") { Description = "Rule ID", Required = true };
        var fields = new RuleFieldOptions();
        var target = new RuleTargetOptions();
        var command = new Command("add", "Add a custom rule to a rules file or a model") { idOption };
        target.AddTo(command);
        fields.AddTo(command);

        command.SetAction((parseResult, cancellationToken) => RenderRuleEdit(
            parseResult, "bpa rules add", rulesFileOption, target, BpaRulesModelAction.Add,
            parseResult.GetValue(idOption)!, fields.Read(parseResult),
            () => new BpaRulesAddHandler(_configDirectory).Handle(new BpaRulesAddRequest(
                parseResult.GetValue(idOption)!,
                fields.Read(parseResult),
                parseResult.GetValue(rulesFileOption))),
            cancellationToken));

        return command;
    }

    private Command BuildRulesSetCommand(Option<string?> rulesFileOption)
    {
        var ruleIdArgument = new Argument<string>("rule-id") { Description = "Rule ID" };
        var fields = new RuleFieldOptions();
        var target = new RuleTargetOptions();
        var command = new Command("set", "Change a custom rule in a rules file or a model") { ruleIdArgument };
        target.AddTo(command);
        fields.AddTo(command);

        command.SetAction((parseResult, cancellationToken) => RenderRuleEdit(
            parseResult, "bpa rules set", rulesFileOption, target, BpaRulesModelAction.Set,
            parseResult.GetValue(ruleIdArgument)!, fields.Read(parseResult),
            () => new BpaRulesSetHandler(_configDirectory).Handle(new BpaRulesSetRequest(
                parseResult.GetValue(ruleIdArgument)!,
                fields.Read(parseResult),
                parseResult.GetValue(rulesFileOption))),
            cancellationToken));

        return command;
    }

    private Command BuildRulesRemoveCommand(Option<string?> rulesFileOption)
    {
        var ruleIdArgument = new Argument<string>("rule-id") { Description = "Rule ID" };
        var target = new RuleTargetOptions();
        var command = new Command("remove", "Delete a custom rule from a rules file or a model") { ruleIdArgument };
        target.AddTo(command);

        command.SetAction((parseResult, cancellationToken) => RenderRuleEdit(
            parseResult, "bpa rules remove", rulesFileOption, target, BpaRulesModelAction.Remove,
            parseResult.GetValue(ruleIdArgument)!, fields: null,
            () => new BpaRulesRemoveHandler(_configDirectory).Handle(new BpaRulesRemoveRequest(
                parseResult.GetValue(ruleIdArgument)!,
                parseResult.GetValue(rulesFileOption))),
            cancellationToken));

        return command;
    }

    /// <summary>
    /// <c>bpa rules add/set/remove</c>: edits the model's annotation when the invocation names a
    /// model, else the rules file. A model and <c>--rules-file</c> together are ambiguous and fail.
    /// </summary>
    private async Task<int> RenderRuleEdit(
        ParseResult parseResult,
        string commandName,
        Option<string?> rulesFileOption,
        RuleTargetOptions target,
        BpaRulesModelAction action,
        string ruleId,
        BpaRuleFields? fields,
        Func<TomixResult<BpaRulesFileResult>> editFile,
        CancellationToken cancellationToken)
    {
        if (!target.TargetsModel(parseResult))
            return RenderRulesFile(parseResult, commandName, editFile);

        var format = GlobalOptions.OutputFormatValue(parseResult);
        if (!CommandOutput.TryValidateFormat(parseResult, format, commandName, OutputFormats.Text, OutputFormats.Json))
            return 2;

        if (!string.IsNullOrWhiteSpace(parseResult.GetValue(rulesFileOption)))
            return CommandOutput.Render(
                parseResult,
                TomixResult<BpaRulesModelResult>.Fail(
                    "TOMIX_BPA_RULES_TARGET_CONFLICT",
                    "Pass either a model or --rules-file, not both.",
                    exitCode: 2,
                    hint: "A model edits its BestPracticeAnalyzer annotation; --rules-file edits that file."),
                format,
                BpaRulesRenderer.RenderModel,
                BpaRulesRenderer.ToModelJson);

        if (!SessionScope.TryResolveModel(
                _session,
                parseResult,
                GlobalOptions.ModelValue(parseResult) ?? parseResult.GetValue(target.Model),
                _state,
                out var model,
                out var recentExit))
            return recentExit;

        var result = await new BpaRulesModelHandler(Sessions, _mutations).HandleAsync(
            target.Request(parseResult, model, action, ruleId, fields), cancellationToken);

        return CommandOutput.Render(parseResult, result, format, BpaRulesRenderer.RenderModel, BpaRulesRenderer.ToModelJson);
    }

    private Command BuildRulesInitCommand(Option<string?> rulesFileOption)
    {
        var overwriteOption = new Option<bool>("--overwrite") { Description = "Overwrite an existing rules file with an empty one" };
        var command = new Command("init", "Create an empty rules file") { overwriteOption };

        command.SetAction(parseResult => RenderRulesFile(parseResult, "bpa rules init", () =>
            new BpaRulesInitHandler(_configDirectory).Handle(new BpaRulesInitRequest(
                parseResult.GetValue(rulesFileOption),
                parseResult.GetValue(overwriteOption)))));

        return command;
    }

    /// <summary>Format check, then the shared add/set/remove/init rendering.</summary>
    private static int RenderRulesFile(
        ParseResult parseResult, string commandName, Func<TomixResult<BpaRulesFileResult>> handle)
    {
        var format = GlobalOptions.OutputFormatValue(parseResult);
        if (!CommandOutput.TryValidateFormat(parseResult, format, commandName, OutputFormats.Text, OutputFormats.Json))
            return 2;

        return CommandOutput.Render(parseResult, handle(), format, BpaRulesRenderer.RenderFile, BpaRulesRenderer.ToFileJson);
    }

    /// <summary>
    /// <c>--ruleset</c>: one preset per occurrence, repeatable, and each value may itself be a
    /// comma list. Repeating needs no quoting, which matters in PowerShell, where an unquoted
    /// <c>a,b</c> becomes two arguments. One token per occurrence, so a model path after
    /// <c>--ruleset full</c> is still the model.
    /// </summary>
    private static Option<string[]> RulesetOption(string verb)
        => new("--ruleset")
        {
            Description = $"Standard BPA ruleset to {verb} ({string.Join(", ", BpaRuleLoader.KnownRulesets)}). Repeat or comma-separate to combine.",
            AllowMultipleArgumentsPerToken = false
        };

    /// <summary>Every <c>--ruleset</c> value as the comma list the loader takes; null when none.</summary>
    private static string? RulesetValue(ParseResult parseResult, Option<string[]> option)
        => parseResult.GetValue(option) is { Length: > 0 } values ? string.Join(",", values) : null;

    private static Option<bool> AllowUnknownOption()
        => new(BpaKnownRules.AllowUnknownOption)
        {
            Description = "Accept a rule ID that no loaded rule has (for example, one from a remote rule file)"
        };

    private static Argument<string?> OptionalModelArgument(string description = "Path to model")
        => new("model")
        {
            Description = description,
            Arity = ArgumentArity.ZeroOrOne
        };
}
