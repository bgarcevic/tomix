using System.CommandLine;
using Spectre.Console;
using Tomix.App.Connect;
using Tomix.App.Info;
using Tomix.App.Mutations;
using Tomix.App.Profile;
using Tomix.App.State;
using Tomix.Cli.Output;
using Tomix.Core.Authentication;
using Tomix.Core.Diagnostics;
using Tomix.Core.Models;
using Tomix.Core.Results;

namespace Tomix.Cli.Commands;

/// <summary>
/// Thin CLI wrapper for <c>tx connect</c>. Parses options into a <see cref="ConnectPlanRequest"/>,
/// loops <see cref="ConnectPlanHandler.Plan"/> — resolving each reported need with a prompt or
/// Desktop discovery — then runs the planned validation/probe/init handlers and renders via
/// <see cref="ConnectRenderer"/>. All decision logic lives in Tomix.App.
/// </summary>
internal sealed class ConnectCommand : ICommandModule
{
    private readonly IReadOnlyList<IModelProvider> _providers;
    private readonly IWorkspaceCatalog _workspaceCatalog;
    private readonly Func<string?> _cachedUsername;
    private readonly CliStateStore _state;

    public ConnectCommand(
        IReadOnlyList<IModelProvider> providers,
        IWorkspaceCatalog workspaceCatalog,
        Func<string?> cachedUsername,
        CliStateStore state)
    {
        _providers = providers;
        _workspaceCatalog = workspaceCatalog;
        _cachedUsername = cachedUsername;
        _state = state;
    }

    public Command Build()
    {
        var serverArgument = new Argument<string>("server")
        {
            Description = "Workspace name, endpoint, or local model path; combine with --local for Power BI Desktop",
            Arity = ArgumentArity.ZeroOrOne
        };
        var databaseArgument = new Argument<string>("database")
        {
            Description = "Semantic model name (omit on a TTY to pick from the workspace's models)",
            Arity = ArgumentArity.ZeroOrOne
        };
        var workspaceOption = new Option<string?>("--workspace")
        {
            Description = "Enable workspace mode: mirror saves between the primary source and a secondary target. Primary remote -> pass a local folder or .bim file. Primary local -> pass <server> <database>. Pass -w with no value to pick the target workspace and model interactively.",
            Arity = ArgumentArity.ZeroOrOne
        };
        workspaceOption.Aliases.Add("-w");
        var localOption = new Option<bool>("--local")
        {
            Description = "Attach to a Power BI Desktop instance running on this machine (Windows only)"
        };
        var remoteOption = new Option<bool>("--remote")
        {
            Description = "Pick a workspace and semantic model interactively from your Power BI tenant, or use --list to list XMLA-capable workspaces"
        };
        var profileOption = new Option<string?>("--profile")
        {
            Description = "Connect through this saved profile (list them with 'tx profile list')"
        };
        profileOption.Aliases.Add("-p");
        var listOption = new Option<bool>("--list")
        {
            Description = "List without connecting: --remote lists workspaces, <server> lists semantic models, and --local lists running Power BI Desktop instances"
        };
        var workspaceIdOption = new Option<string?>("--workspace-id")
        {
            Description = "Power BI workspace ID returned by --remote --list, for listing models on its endpoint"
        };
        var namesOnlyOption = new Option<bool>("--names-only")
        {
            Description = "List model names, using the Power BI workspace catalog when available"
        };
        var clearOption = new Option<bool>("--clear")
        {
            Description = "Forget the active connection"
        };
        var overwriteOption = new Option<bool>("--overwrite")
        {
            Description = "Replace the workspace folder's contents and overwrite an existing workspace database without asking"
        };
        var workspaceFormatOption = new Option<string?>("--workspace-format")
        {
            Description = "How a local workspace is stored on disk (tmdl or bim); detected from the path when omitted"
        };
        var workspaceAuthOption = new Option<string?>("--workspace-auth")
        {
            Description = "How to authenticate the remote side of workspace mode (default: --auth when set, otherwise auto)"
        };
        var clearAllOption = new Option<bool>("--all")
        {
            Description = "With --clear: forget the connection in every session (every repository, worktree, and TOMIX_SESSION), not just this one"
        };

        var command = new Command("connect", "Set or show the active connection")
        {
            serverArgument,
            databaseArgument,
            workspaceOption,
            localOption,
            remoteOption,
            listOption,
            workspaceIdOption,
            namesOnlyOption,
            profileOption,
            clearOption,
            overwriteOption,
            workspaceFormatOption,
            workspaceAuthOption,
            clearAllOption
        };

        command.SetAction(async (parseResult, cancellationToken) =>
        {
            var format = GlobalOptions.OutputFormatValue(parseResult);
            if (!CommandOutput.TryValidateFormat(parseResult, format, "connect", OutputFormats.Text, OutputFormats.Json))
                return 2;

            var errorFormat = GlobalOptions.ErrorFormatValue(parseResult, format);

            var clearAll = parseResult.GetValue(clearAllOption);
            if (clearAll && !parseResult.GetValue(clearOption))
                return RenderWorkspaceOptionError(parseResult, "--all requires --clear (e.g. 'tx connect --clear --all').");

            var handler = new ConnectHandler(_state);
            var workspaceId = parseResult.GetValue(workspaceIdOption);
            var namesOnly = parseResult.GetValue(namesOnlyOption);
            if (namesOnly && (!parseResult.GetValue(listOption) || GlobalOptions.RecentSpecified(parseResult) ||
                    string.IsNullOrWhiteSpace(parseResult.GetValue(serverArgument))))
                return RenderWorkspaceOptionError(parseResult, "--names-only requires <server> --list.");
            if (workspaceId is not null && (!parseResult.GetValue(listOption) || GlobalOptions.RecentSpecified(parseResult) ||
                    !Guid.TryParseExact(workspaceId, "D", out _)))
                return RenderWorkspaceOptionError(parseResult, "--workspace-id requires a workspace GUID and <server> --list.");
            if (GlobalOptions.RecentSpecified(parseResult))
            {
                if (parseResult.GetValue(clearOption))
                    return RenderRecentOptionError(parseResult, "--recent cannot be combined with --clear.");

                if (!string.IsNullOrWhiteSpace(parseResult.GetValue(serverArgument)) ||
                    !string.IsNullOrWhiteSpace(parseResult.GetValue(databaseArgument)) ||
                    !string.IsNullOrWhiteSpace(parseResult.GetValue(profileOption)) ||
                    parseResult.GetResult(workspaceOption) is not null ||
                    parseResult.GetValue(remoteOption) ||
                    parseResult.GetValue(localOption))
                    return RenderRecentOptionError(parseResult, "--recent cannot be combined with a server/database, --profile, --workspace, --remote, or --local.");

                return await ConnectRecentAsync(handler, parseResult, format, cancellationToken);
            }

            if (parseResult.GetValue(listOption))
            {
                var listServer = parseResult.GetValue(serverArgument);
                var local = parseResult.GetValue(localOption);
                var remote = parseResult.GetValue(remoteOption);
                var hasServer = !string.IsNullOrWhiteSpace(listServer);
                if (!local && !remote && !hasServer)
                    return RenderWorkspaceOptionError(parseResult, "--list requires --local, --remote, or a server (e.g. 'tx connect <workspace> --list').");

                if ((local && remote) || ((local || remote) && hasServer) ||
                    !string.IsNullOrWhiteSpace(parseResult.GetValue(databaseArgument)) ||
                    !string.IsNullOrWhiteSpace(parseResult.GetValue(profileOption)) ||
                    parseResult.GetResult(workspaceOption) is not null ||
                    parseResult.GetValue(clearOption))
                    return RenderWorkspaceOptionError(parseResult, "Choose one listing: --remote --list, <server> --list, or --local --list. Omit the database, --profile, --workspace and --clear.");
                if (workspaceId is not null && (!hasServer || WorkspaceInfo.HomeWorkspaceName(listServer!) is null))
                    return RenderWorkspaceOptionError(parseResult, "--workspace-id requires the Power BI endpoint from --remote --list.");

                var quiet = parseResult.GetValue(GlobalOptions.Quiet) || OutputFormats.IsJson(format) || OutputFormats.IsCsv(format);
                if (remote)
                {
                    try
                    {
                        var workspaces = await ReadConnectionAsync(
                            "Listing workspaces...",
                            token => ConnectWorkspaceListResult.ReadAsync(_workspaceCatalog, token),
                            suppress: quiet, waitingOn: "api.powerbi.com", cancellationToken);
                        return CommandOutput.Render(parseResult, TomixResult<ConnectWorkspaceListResult>.Ok(workspaces),
                            format, RenderWorkspaceList, data => new
                            {
                                workspaces = data.Workspaces.Select(w => new { w.Id, w.Name, server = w.XmlaEndpoint }),
                                data.HiddenCount
                            });
                    }
                    catch (Exception ex) when (ex is not OperationCanceledException)
                    {
                        RenderInteractiveError(ex, errorFormat);
                        return 1;
                    }
                }
                if (!local)
                {
                    var models = await ReadConnectionAsync(
                        "Listing models...",
                        token => new ConnectRemoteListHandler(_providers).HandleAsync(listServer!, token, _workspaceCatalog, workspaceId, namesOnly),
                        suppress: quiet,
                        waitingOn: CliSpinner.WaitTarget(listServer), cancellationToken);
                    return CommandOutput.Render(parseResult, models, format, RenderRemoteList, ProjectRemoteListJson);
                }

                var listed = await new ConnectLocalListHandler(_providers).HandleAsync(cancellationToken);
                return CommandOutput.Render(parseResult, listed, format, RenderLocalList, ProjectLocalListJson);
            }

            if (parseResult.GetValue(clearOption))
            {
                if (clearAll && !ConfirmationHelper.ConfirmOrAbort(
                    "Clear", "the active connection in every session", parseResult, format))
                    return 1;

                return CommandOutput.Render(
                    parseResult,
                    handler.Clear(clearAll),
                    format,
                    result => AnsiConsole.MarkupLine(
                        result.Removed is { } removed ? Styling.Success($"Cleared {removed} session(s).")
                        : result.Cleared ? Styling.Success("Cleared active connection.")
                        : Styling.Muted("No active connection.")));
            }

            // ArgumentArity.ZeroOrOne surfaces both "absent" and "bare -w" as null from GetValue;
            // gate on GetResult so a valueless -w (present, no value) is distinguishable from absent.
            var profileName = parseResult.GetValue(profileOption);
            var request = new ConnectPlanRequest(
                Server: parseResult.GetValue(serverArgument),
                Database: parseResult.GetValue(databaseArgument),
                Profile: profileName,
                WorkspaceValue: parseResult.GetValue(workspaceOption),
                WorkspaceSpecified: parseResult.GetResult(workspaceOption) is not null,
                Local: parseResult.GetValue(localOption),
                Remote: parseResult.GetValue(remoteOption),
                Auth: GlobalOptions.AuthValue(parseResult),
                WorkspaceFormat: parseResult.GetValue(workspaceFormatOption),
                WorkspaceAuth: parseResult.GetValue(workspaceAuthOption),
                CanPrompt: InteractionGate.CanPrompt(parseResult, format));

            if (!string.IsNullOrWhiteSpace(profileName))
            {
                if (!string.IsNullOrWhiteSpace(request.Server) ||
                    !string.IsNullOrWhiteSpace(request.Database) ||
                    request.WorkspaceSpecified || request.Local || request.Remote ||
                    !string.IsNullOrWhiteSpace(request.Auth) ||
                    !string.IsNullOrWhiteSpace(request.WorkspaceFormat) ||
                    !string.IsNullOrWhiteSpace(request.WorkspaceAuth))
                    return RenderWorkspaceOptionError(parseResult,
                        "--profile cannot be combined with a server/database, --workspace, --local, --remote, or auth/workspace overrides.");

                var resolved = new ProfileHandler(_state).Resolve(profileName);
                if (!resolved.Success)
                    return CommandOutput.Render(resolved, format, errorFormat, _ => { });

                var profile = resolved.Data!.Profile;
                request = request with
                {
                    Server = profile.Model ?? profile.Server,
                    Database = profile.Database,
                    WorkspaceValue = profile.Workspace,
                    WorkspaceSpecified = !string.IsNullOrWhiteSpace(profile.Workspace),
                    Local = profile.Local && string.IsNullOrWhiteSpace(profile.Model),
                    Auth = profile.Auth,
                    WorkspaceFormat = profile.WorkspaceFormat,
                    WorkspaceAuth = profile.WorkspaceAuth
                };
            }

            // Set when Desktop discovery resolved the endpoint, so its report name can be cached in
            // the session. Not part of the plan request: it is display state, not a planning input.
            PowerBiDesktopInstance? desktopInstance = null;

            // Set when the workspace came from the picker. Only its REST group id is interesting:
            // it unlocks the fast dataset listing for the model picker on the next pass. The plan
            // request keeps only the XMLA endpoint, which is not enough to address the REST API.
            WorkspaceInfo? pickedWorkspace = null;

            // Plan/resolve loop: each pass either reports the first missing piece (resolved here
            // by a prompt or Desktop discovery, then folded back into the request) or yields a
            // terminal outcome to act on.
            ConnectPlanResult plan;
            while (true)
            {
                plan = ConnectPlanHandler.Plan(request);
                request = plan.Request;

                if (plan.ReinterpretedWorkspaceValue is { } swallowed)
                    ErrConsole().MarkupLine(Styling.Muted($"Treating '{Styling.MarkupEscape(swallowed)}' as the model; -w had no value."));

                if (plan.Need is not { } need)
                    break;

                switch (need.Kind)
                {
                    case ConnectNeedKind.RemotePick:
                        {
                            var picked = await ResolveRemoteInteractiveAsync(errorFormat, cancellationToken);
                            if (picked is null)
                                return 1;
                            request = request with { Server = picked.Value.Server, Database = picked.Value.Database, DatabaseResolved = true };
                            break;
                        }

                    case ConnectNeedKind.MirrorWorkspace:
                        {
                            var picked = await PickWorkspaceAsync(errorFormat, cancellationToken);
                            if (picked is null)
                                return 1;
                            pickedWorkspace = picked;
                            request = request with { WorkspaceValue = picked.XmlaEndpoint };
                            break;
                        }

                    case ConnectNeedKind.MirrorDatabase:
                        {
                            var suggestion = ConnectPrompts.SuggestMirrorDatabaseName(need.SuggestionModelName!, _cachedUsername());
                            var selection = await PickDatabaseAsync(
                                ModelReference.Remote(need.Endpoint!),
                                WorkspaceFor(pickedWorkspace, need.Endpoint!),
                                allowCreateNew: true, allowWorkspaceOnly: false, suggestion, errorFormat, cancellationToken);
                            if (selection is null)
                                return 1; // listing failed — do not save a half-configured mirror
                            request = request with { Database = selection.Value.Name }; // workspace-only is not offered here
                            break;
                        }

                    case ConnectNeedKind.PrimaryDatabase:
                        {
                            var selection = await PickDatabaseAsync(
                                ModelReference.Remote(need.Endpoint!),
                                WorkspaceFor(pickedWorkspace, need.Endpoint!),
                                allowCreateNew: false, allowWorkspaceOnly: true, null, errorFormat, cancellationToken);
                            if (selection is null)
                                return 1; // listing failed — do not overwrite the active connection
                            request = request with
                            {
                                Database = selection.Value.IsWorkspaceOnly ? null : selection.Value.Name,
                                DatabaseResolved = true
                            };
                            break;
                        }

                    case ConnectNeedKind.MirrorFolder:
                        {
                            var folder = await ErrConsole().PromptAsync(
                                new TextPrompt<string>("Local workspace folder:").DefaultValue(need.SuggestedFolder!),
                                cancellationToken);
                            request = request with { WorkspaceValue = folder.Trim() };
                            break;
                        }

                    case ConnectNeedKind.DesktopDiscovery:
                        {
                            AnsiConsole.MarkupLine(Styling.Value("Looking for running Power BI Desktop instances..."));
                            var instances = PowerBiDesktopDiscovery.DiscoverInstances();
                            if (instances.Count == 0)
                            {
                                ErrConsole().MarkupLine(Styling.Error("Power BI Desktop does not appear to be running. Open a report in Power BI Desktop, then try again."));
                                return 1;
                            }

                            var instance = instances[0];
                            if (instances.Count > 1)
                            {
                                // A Desktop model cannot be selected by name — over XMLA its
                                // database is a GUID and its model is always "Model" — so the
                                // choice has to be made per instance, by report name.
                                if (!InteractionGate.CanPrompt(parseResult, format))
                                {
                                    // The endpoint goes in as connect's positional server, e.g.
                                    // `tx connect localhost:59962`; `--server` is a global option
                                    // that this command does not read as its target.
                                    ErrConsole().MarkupLine(Styling.Error(
                                        "Multiple Power BI Desktop instances found. Connect to one directly, e.g. 'tx connect localhost:<port>':"));
                                    foreach (var found in instances)
                                        ErrConsole().MarkupLine(Styling.Muted($"  {ConnectPrompts.DescribeInstance(found)}"));
                                    ErrConsole().MarkupLine(Styling.Guidance("List them as data: tx connect --local --list --output-format json"));
                                    return 1;
                                }

                                instance = await ConnectPrompts.PickDesktopInstanceAsync(
                                    ErrConsole(), instances, cancellationToken);
                            }

                            desktopInstance = instance;
                            request = request with { Server = instance.Endpoint };
                            break;
                        }

                    case ConnectNeedKind.LocalInstanceDatabase:
                        {
                            var localDatabase = await LocalInstanceDatabaseResolver.TryResolveAsync(
                                _providers, need.Endpoint, cancellationToken);
                            request = request with { Database = localDatabase, DatabaseResolved = true };
                            break;
                        }
                }
            }

            if (plan.UsageError is { } usageError)
                return RenderWorkspacePrimaryRequired(parseResult, usageError);

            if (plan.InteractionRequired is { } interaction)
                return RenderInteractiveRequired(parseResult, interaction.Message, interaction.Hint);

            if (plan.ShowCurrent)
                return CommandOutput.Render(parseResult, handler.Show(), format, ConnectRenderer.RenderShow);

            var target = plan.Target!;
            var model = target.Model;
            var remoteServer = target.RemoteServer;
            var database = target.Database;
            var workspace = target.Workspace;
            var overwrite = parseResult.GetValue(overwriteOption);

            if (target.Validation is { } validation)
            {
                var quiet = parseResult.GetValue(GlobalOptions.Quiet);
                var suppressSpinner = quiet || OutputFormats.IsJson(format) || OutputFormats.IsCsv(format);
                MutationProgress.Report("Reading the local model…");
                var infoResult = await ReadConnectionAsync(
                    "Connecting...",
                    token => new InfoModelHandler(_providers).HandleAsync(new InfoModelRequest(validation), token),
                    suppress: suppressSpinner,
                    waitingOn: CliSpinner.WaitTarget(remoteServer), cancellationToken);

                if (!infoResult.Success)
                {
                    ErrorOutput.Write(infoResult.Diagnostics, errorFormat);
                    return infoResult.ExitCode == 0 ? 1 : infoResult.ExitCode;
                }

                if (target.ProbeMirror)
                {
                    MutationProgress.Report("Checking the mirror on the XMLA server…");
                    var probe = await ReadConnectionAsync(
                        "Checking workspace target...",
                        token => new ConnectWorkspaceHandler(_providers).ProbeAsync(new ConnectWorkspaceProbeRequest(workspace!, database!), token),
                        suppress: suppressSpinner, waitingOn: CliSpinner.WaitTarget(workspace), cancellationToken);

                    if (probe.Status == ConnectWorkspaceProbeStatus.Exists)
                    {
                        database = probe.ResolvedDatabase;

                        if (!overwrite && !ConfirmationHelper.ConfirmOrAbort(
                            "Overwrite workspace target", $"'{database}' on {workspace}",
                            parseResult, format))
                        {
                            // Text only: ConfirmOrAbort has already written the diagnostic, and in
                            // JSON mode appending prose after it left stderr holding a JSON object
                            // followed by a sentence -- not parseable as either.
                            if (GlobalOptions.ErrorFormatValue(parseResult, format) is not OutputFormats.Json)
                                ErrConsole().MarkupLine(Styling.Guidance(
                                    "Aborted; connection unchanged. Re-run without -w to connect without the workspace, or pass --overwrite to overwrite it."));
                            return 1;
                        }
                    }
                    else if (probe.Status == ConnectWorkspaceProbeStatus.Unreachable)
                    {
                        // Text mode still shows what was opened before reporting the unreachable
                        // mirror. JSON mode must not: this branch exits non-zero, and writing the
                        // success envelope first left a script holding a well-formed "connected"
                        // document on stdout for a command that failed.
                        if (!OutputFormats.IsJson(format))
                            ConnectRenderer.RenderConnectedModel(
                                infoResult.Data!, format, model, remoteServer, database, workspace, infoResult.Diagnostics);

                        ErrorOutput.Write(
                            [.. probe.Diagnostics.Select(d => new TomixDiagnostic(
                                "TOMIX_WORKSPACE_UNREACHABLE",
                                DiagnosticSeverity.Error,
                                $"The workspace server is unreachable: {ConnectRenderer.WorkspaceConnectMessage(workspace!, d.Message)}",
                                "Check the workspace endpoint and your access, or re-run without -w."))],
                            errorFormat);
                        return probe.ExitCode == 0 ? 1 : probe.ExitCode;
                    }
                    // Missing: server reachable, target database does not exist yet — OK for new mirror.
                }

                if (target.InitializeWorkspace)
                {
                    var init = await new ConnectWorkspaceHandler(_providers).InitializeAsync(
                        new ConnectWorkspaceInitRequest(workspace!, target.WorkspaceFormat, overwrite, validation),
                        cancellationToken);

                    if (init.Initialized && format == OutputFormats.Text)
                        AnsiConsole.MarkupLine(Styling.Success($"Workspace initialized at {Styling.MarkupEscape(workspace!)} ({init.Serialization})"));
                }

                MutationProgress.Report("Saving workspace settings…");
                cancellationToken.ThrowIfCancellationRequested();
                handler.Set(new ConnectSetRequest(
                    remoteServer,
                    database,
                    model,
                    target.Auth,
                    Local: model is not null || target.Local,
                    target.Profile,
                    workspace,
                    target.WorkspaceFormat,
                    target.WorkspaceAuth,
                    desktopInstance?.ReportName,
                    desktopInstance?.PortFile));

                if (format != OutputFormats.Text)
                    return CommandOutput.Render(
                        parseResult,
                        infoResult,
                        format,
                        _ => { },
                        data => ConnectRenderer.ProjectConnectedModelJson(data, model, remoteServer, database, workspace));

                ConnectRenderer.RenderConnectedModelText(infoResult.Data!, model, remoteServer, database, workspace);
                return 0;
            }

            var setResult = handler.Set(new ConnectSetRequest(
                remoteServer,
                database,
                model,
                target.Auth,
                target.Local,
                target.Profile,
                workspace,
                target.WorkspaceFormat,
                target.WorkspaceAuth,
                desktopInstance?.ReportName,
                desktopInstance?.PortFile));

            if (!setResult.Success)
                return CommandOutput.Render(parseResult, setResult, format, _ => { });

            if (format != OutputFormats.Text)
                return CommandOutput.Render(parseResult, setResult, format, _ => { });

            ConnectRenderer.RenderConnection(setResult.Data!.Connection);
            return setResult.ExitCode;
        });

        return command;
    }

    private async Task<int> ConnectRecentAsync(
        ConnectHandler handler,
        ParseResult parseResult,
        string format,
        CancellationToken cancellationToken)
    {
        var recents = handler.Recents();
        var connections = recents.Data!.Connections;

        // Bare --recent when a prompt is unavailable (or there is nothing to pick from)
        // lists the recents instead of prompting, so scripts and JSON callers never block.
        var bare = GlobalOptions.RecentValue(parseResult) is null;
        if (bare && (!InteractionGate.CanPrompt(parseResult, format) || connections.Count == 0))
            return CommandOutput.Render(parseResult, recents, format, RenderRecentList, ProjectRecentListJson);

        if (!RecentConnections.TryResolve(parseResult, _state, out var entry, out var exitCode))
            return exitCode;

        var connection = entry!.Connection;
        ModelReference? validation = null;
        if (!string.IsNullOrWhiteSpace(connection.Model))
            validation = new ModelReference(connection.Model);
        else if (!string.IsNullOrWhiteSpace(connection.Server) && !string.IsNullOrWhiteSpace(connection.Database))
            validation = ModelReference.Remote(connection.Server, connection.Database);

        InfoModelResult? info = null;
        IReadOnlyList<TomixDiagnostic> infoDiagnostics = [];
        if (validation is not null)
        {
            var infoHandler = new InfoModelHandler(_providers);
            var quiet = parseResult.GetValue(GlobalOptions.Quiet);
            var infoResult = await CliSpinner.RunAsync(
                "Connecting...",
                () => infoHandler.HandleAsync(
                    new InfoModelRequest(validation),
                    cancellationToken),
                suppress: quiet || OutputFormats.IsJson(format) || OutputFormats.IsCsv(format),
                waitingOn: CliSpinner.WaitTarget(connection.Server));

            if (!infoResult.Success)
            {
                ErrorOutput.Write(
                    infoResult.Diagnostics,
                    GlobalOptions.ErrorFormatValue(parseResult, format));
                return infoResult.ExitCode == 0 ? 1 : infoResult.ExitCode;
            }

            info = infoResult.Data;
            infoDiagnostics = infoResult.Diagnostics;
        }

        // Replay the snapshot's raw fields rather than its profile name: the recent entry
        // must keep working even if the profile was renamed or deleted since it was recorded.
        var setResult = handler.Set(new ConnectSetRequest(
            connection.Server,
            connection.Database,
            connection.Model,
            connection.Auth,
            connection.Local,
            Profile: null,
            connection.Workspace,
            connection.WorkspaceFormat,
            connection.WorkspaceAuth));
        // No report cache to replay: recents deliberately do not store one, since Desktop's port
        // changes on every start.

        if (!setResult.Success)
            return CommandOutput.Render(parseResult, setResult, format, _ => { });

        if (info is not null)
        {
            ConnectRenderer.RenderConnectedModel(info, format, connection.Model, connection.Server, connection.Database, connection.Workspace, infoDiagnostics);
            return 0;
        }

        if (format != OutputFormats.Text)
            return CommandOutput.Render(parseResult, setResult, format, _ => { });

        ConnectRenderer.RenderConnection(setResult.Data!.Connection);
        return setResult.ExitCode;
    }

    private static void RenderRecentList(ConnectRecentListResult result)
    {
        var err = ErrConsole();
        if (result.Connections.Count == 0)
        {
            AnsiConsole.MarkupLine(Styling.Warning("No recent connections yet."));
            err.MarkupLine(Styling.Guidance("Connect once: tx connect <server> <database>"));
            return;
        }

        var now = DateTimeOffset.UtcNow;
        for (var i = 0; i < result.Connections.Count; i++)
        {
            var entry = result.Connections[i];
            AnsiConsole.MarkupLine(
                $"{Styling.Bold($"{i + 1}.")} {Styling.MarkupEscape(RecentConnections.FormatRecentLabel(entry.Connection))}  {Styling.Muted(RecentConnections.FormatRecentAge(entry.LastUsed, now))}");
        }

        err.MarkupLine(Styling.Guidance("Connect: tx connect --recent <n>"));
    }

    private static object ProjectRecentListJson(ConnectRecentListResult result)
        => new
        {
            connections = result.Connections.Select((entry, i) => new
            {
                index = i + 1,
                lastUsed = entry.LastUsed,
                server = entry.Connection.Server,
                database = entry.Connection.Database,
                model = entry.Connection.Model,
                local = entry.Connection.Local,
                profile = entry.Connection.Profile,
                workspace = entry.Connection.Workspace
            }).ToArray()
        };

    private static void RenderLocalList(ConnectLocalListResult result)
    {
        var err = ErrConsole();
        if (result.Instances.Count == 0)
        {
            AnsiConsole.MarkupLine(Styling.Warning("No running Power BI Desktop instances found."));
            err.MarkupLine(Styling.Guidance("Open a report in Power BI Desktop, then try again."));
            return;
        }

        foreach (var instance in result.Instances)
        {
            var name = instance.ReportName is null
                ? Styling.Muted("(unknown report)")
                : Styling.Bold(instance.ReportName);
            var database = instance.Database is null ? "" : $"  {Styling.Muted(instance.Database)}";
            AnsiConsole.MarkupLine($"{name}  {Styling.Value(instance.Endpoint)}{database}");
        }

        err.MarkupLine(Styling.Guidance("Connect: tx connect <endpoint>"));
    }

    private static object ProjectLocalListJson(ConnectLocalListResult result)
        => new
        {
            instances = result.Instances.Select(instance => new
            {
                endpoint = instance.Endpoint,
                reportName = instance.ReportName,
                database = instance.Database
            }).ToArray()
        };

    private static void RenderRemoteList(ConnectRemoteListResult result)
    {
        var err = ErrConsole();
        if (result.Models.Count == 0)
        {
            AnsiConsole.MarkupLine(Styling.Warning($"No semantic models found on {result.Server}."));
            return;
        }

        foreach (var model in result.Models)
        {
            var details = new List<string>();
            if (model.CompatibilityLevel is { } level)
                details.Add($"CL {level}");
            if (model.LastUpdate is { } updated)
                details.Add($"updated {updated.UtcDateTime:yyyy-MM-dd HH:mm} UTC");
            var suffix = details.Count == 0 ? "" : $"  {Styling.Muted(string.Join(", ", details))}";
            AnsiConsole.MarkupLine($"{Styling.Bold(model.Name)}{suffix}");
        }

        err.MarkupLine(Styling.Guidance($"Connect: tx connect \"{result.Server}\" <model>"));
    }

    private static void RenderWorkspaceList(ConnectWorkspaceListResult result)
    {
        if (result.Workspaces.Count == 0)
            AnsiConsole.MarkupLine(Styling.Muted("No XMLA-capable workspaces found for this account."));
        foreach (var workspace in result.Workspaces)
            AnsiConsole.MarkupLine($"{Styling.Bold(workspace.Name)}  {Styling.Value(workspace.XmlaEndpoint)}");
        if (result.HiddenCount > 0)
            ErrConsole().MarkupLine(Styling.Muted($"Hidden {result.HiddenCount} workspace(s) without XMLA capacity."));
    }

    private static object ProjectRemoteListJson(ConnectRemoteListResult result)
        => new
        {
            server = result.Server,
            models = result.Models.Select(model => new
            {
                name = model.Name,
                compatibilityLevel = model.CompatibilityLevel,
                lastUpdate = model.LastUpdate
            }).ToArray()
        };

    private static int RenderRecentOptionError(ParseResult parseResult, string message)
    {
        RecentConnections.WriteOptionConflict(message, GlobalOptions.ErrorFormatValue(parseResult));
        return 2;
    }

    /// <summary>
    /// A planner usage error: <c>-w</c> was given without enough of a primary connection to mirror
    /// from. Distinct from <c>TOMIX_OPTION_CONFLICT</c> — every message
    /// <see cref="ConnectPlanHandler"/> produces here says a value is <em>missing</em>
    /// ("--workspace requires ..."), and nothing about them is mutually exclusive, so reporting
    /// them as a conflict sent a scripted caller down the wrong branch.
    /// </summary>
    private static int RenderWorkspacePrimaryRequired(ParseResult parseResult, string message)
    {
        ErrorOutput.Write(
            [new TomixDiagnostic(
                "TOMIX_WORKSPACE_PRIMARY_REQUIRED",
                DiagnosticSeverity.Error,
                message,
                "Give the primary connection: 'tx connect <server> <database> -w <target>', or a local path with -w <server> <database>.")],
            GlobalOptions.ErrorFormatValue(parseResult));
        return 2;
    }

    private static int RenderWorkspaceOptionError(ParseResult parseResult, string message)
    {
        RecentConnections.WriteOptionConflict(message, GlobalOptions.ErrorFormatValue(parseResult));
        return 2;
    }

    // An interactive-only flow (--remote, valueless -w) was invoked without a usable TTY. Emit the
    // documented TOMIX_INTERACTIVE_REQUIRED diagnostic through ErrorOutput so --error-format json
    // callers can detect the condition, and exit 1.
    private static int RenderInteractiveRequired(ParseResult parseResult, string message, string hint)
    {
        ErrorOutput.Write(
            new[] { new TomixDiagnostic("TOMIX_INTERACTIVE_REQUIRED", DiagnosticSeverity.Error, message, Hint: hint) },
            GlobalOptions.ErrorFormatValue(parseResult));
        return 1;
    }

    // XMLA and the credential store may block synchronously before returning a Task. Offload
    // only read-only provider work. After cancellation the caller can serve the next request;
    // a late response from the provider cannot render output or save connection settings.
    private static Task<T> ReadConnectionAsync<T>(
        string label, Func<CancellationToken, Task<T>> read, bool suppress, string? waitingOn, CancellationToken cancellationToken)
        => CliSpinner.RunAsync(label, () => Task.Run(() => read(cancellationToken), cancellationToken).WaitAsync(cancellationToken), suppress, waitingOn);

    private static IAnsiConsole ErrConsole()
        => StdErr.Console();

    private async Task<(string Server, string? Database)?> ResolveRemoteInteractiveAsync(string? errorFormat, CancellationToken cancellationToken)
    {
        var workspace = await PickWorkspaceAsync(errorFormat, cancellationToken);
        if (workspace is null)
            return null;

        var selection = await PickDatabaseAsync(
            ModelReference.Remote(workspace.XmlaEndpoint),
            workspace,
            allowCreateNew: false, allowWorkspaceOnly: true, suggestedNewName: null, errorFormat, cancellationToken);
        if (selection is null)
            return null; // listing failed — do not fall through to "workspace only"

        return (workspace.XmlaEndpoint, selection.Value.IsWorkspaceOnly ? null : selection.Value.Name);
    }

    private async Task<WorkspaceInfo?> PickWorkspaceAsync(string? errorFormat, CancellationToken cancellationToken)
    {
        try
        {
            return await ConnectPrompts.PickWorkspaceAsync(ErrConsole(), _workspaceCatalog, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            RenderInteractiveError(ex, errorFormat);
            return null;
        }
    }

    /// <summary>
    /// The picked workspace, but only when it is the one <paramref name="endpoint"/> refers to.
    /// <c>PrimaryDatabase</c> can be reached with an endpoint the user typed, which must not
    /// inherit the group id of a workspace picked earlier in the same run.
    /// </summary>
    internal static WorkspaceInfo? WorkspaceFor(WorkspaceInfo? picked, string endpoint)
        => picked is not null && string.Equals(picked.XmlaEndpoint, endpoint, StringComparison.OrdinalIgnoreCase)
            ? picked
            : null;

    // Returns the model selection, or null on failure (listing error, expired auth, or no catalog).
    // A null here means "could not resolve" and must NOT be treated as an explicit workspace-only
    // choice — callers stop with exit 1 rather than saving a connection.
    private async Task<ConnectPrompts.DatabaseSelection?> PickDatabaseAsync(
        ModelReference endpoint,
        WorkspaceInfo? workspace,
        bool allowCreateNew,
        bool allowWorkspaceOnly,
        string? suggestedNewName,
        string? errorFormat,
        CancellationToken cancellationToken)
    {
        var catalog = _providers.OfType<IServerCatalog>().FirstOrDefault(c => c.CanList(endpoint));
        if (catalog is null && workspace is null)
        {
            RenderInteractiveError(new InvalidOperationException(
                $"No provider can list models on '{endpoint.Value}'."), errorFormat);
            return null;
        }

        try
        {
            return await ConnectPrompts.PickDatabaseAsync(
                ErrConsole(), BuildModelLister(endpoint, workspace, catalog, _workspaceCatalog),
                allowCreateNew, allowWorkspaceOnly, suggestedNewName, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            RenderInteractiveError(ex, errorFormat);
            return null;
        }
    }

    /// <summary>
    /// Chooses how to enumerate the models on <paramref name="endpoint"/>. A workspace picked from
    /// the REST catalog carries a group id, so its models come from one REST call instead of an
    /// XMLA handshake; anything else (a typed endpoint, Azure AS, Desktop) still goes over XMLA.
    /// A REST failure — most often a token without <c>Dataset.Read.All</c> — degrades to the XMLA
    /// listing rather than failing the picker.
    /// </summary>
    internal static Func<CancellationToken, Task<ConnectPrompts.ModelListing>> BuildModelLister(
        ModelReference endpoint,
        WorkspaceInfo? workspace,
        IServerCatalog? catalog,
        IWorkspaceCatalog workspaceCatalog)
    {
        return async ct =>
        {
            var listing = await ConnectRemoteListHandler.ListModelsAsync(endpoint, catalog, workspaceCatalog, workspace?.Id, ct);
            return new ConnectPrompts.ModelListing(listing.Models, listing.Note);
        };
    }

    /// <remarks>
    /// Takes the resolved stderr format rather than passing <c>null</c>: its three sibling helpers
    /// were converted to honour <c>--error-format</c> and this one was missed, so a JSON caller
    /// still got prose for <c>TOMIX_AUTH_REQUIRED</c> and <c>TOMIX_REMOTE_LIST_FAILED</c>.
    /// </remarks>
    private static void RenderInteractiveError(Exception ex, string? errorFormat)
    {
        var (code, hint) = ex is AuthenticationRequiredException
            ? ("TOMIX_AUTH_REQUIRED", "Sign in with 'tx auth login', then try again.")
            : ("TOMIX_REMOTE_LIST_FAILED", (string?)null);
        ErrorOutput.Write(
            new[] { new TomixDiagnostic(code, DiagnosticSeverity.Error, ex.Message, Hint: hint) },
            errorFormat);
    }
}
