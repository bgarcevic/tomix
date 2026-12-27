using Tomix.App.Bpa;
using Tomix.App.Deploy;
using Tomix.App.State;
using Tomix.Core.Configuration;
using Tomix.Core.Models;
using Tomix.Core.Properties;
using Tomix.Core.Results;
using Tomix.Core.Rules;

namespace Tomix.App.Tests;

public sealed class DeployModelHandlerTests
{

    private static Tomix.App.State.CliStateStore TestState => new(
        Path.Combine(Path.GetTempPath(), $"tomix-tests-{Guid.NewGuid():N}"));

    [Fact]
    public async Task HandleAsync_MissingProfile_FailsBeforeOpeningModel_EvenWithExplicitServer()
    {
        using var config = new TempConfigDir();
        config.State.SaveCurrentSession(new CliConnectionState(
            "active-workspace", "Active", null, null, Local: false, Profile: null));
        var provider = new StubDeployProvider();
        var handler = new DeployModelHandler([provider], config.State);

        var result = await handler.HandleAsync(
            PreviewRequest() with { Profile = "sandbox" }, CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(1, result.ExitCode);
        Assert.Equal("TOMIX_PROFILE_NOT_FOUND", result.Diagnostics[0].Code);
        Assert.Contains("sandbox", result.Diagnostics[0].Message);
        Assert.Contains("tx profile list", result.Diagnostics[0].Hint);
        Assert.Contains("tx profile set", result.Diagnostics[0].Hint);
        Assert.Equal(0, provider.OpenCount);
    }

    [Fact]
    public async Task HandleAsync_LocalProfile_FailsBeforeOpeningModel_DespiteActiveRemoteAndMirror()
    {
        using var config = new TempConfigDir();
        config.State.SaveProfiles(new Dictionary<string, CliProfile>
        {
            ["local"] = new("local", null, null, "./model", null, null,
                Local: true, Workspace: "mirror-workspace")
        });
        config.State.SaveCurrentSession(new CliConnectionState(
            "active-workspace", "Active", null, null, Local: false, Profile: null));
        var provider = new StubDeployProvider();
        var handler = new DeployModelHandler([provider], config.State);

        var result = await handler.HandleAsync(
            PreviewRequest() with { Server = null, Database = null, Profile = "local" },
            CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(2, result.ExitCode);
        Assert.Equal("TOMIX_DEPLOY_PROFILE_NO_SERVER", result.Diagnostics[0].Code);
        Assert.Contains("local", result.Diagnostics[0].Message);
        Assert.Contains("tx profile set", result.Diagnostics[0].Hint);
        Assert.Equal(0, provider.OpenCount);
    }

    [Fact]
    public async Task HandleAsync_RemoteProfile_UsesSavedTarget_InsteadOfActiveSession()
    {
        using var config = new TempConfigDir();
        config.State.SaveProfiles(new Dictionary<string, CliProfile>
        {
            ["prod"] = new("prod", "profile-workspace", "ProfileDb", null, null, null)
        });
        config.State.SaveCurrentSession(new CliConnectionState(
            "active-workspace", "Active", null, null, Local: false, Profile: null));
        var handler = new DeployModelHandler([new StubDeployProvider()], config.State);

        var result = await handler.HandleAsync(
            PreviewRequest() with { Server = null, Database = null, Profile = "PROD" },
            CancellationToken.None);

        Assert.True(result.Success);
        Assert.Equal("profile-workspace", result.Data!.Server);
        Assert.Equal("ProfileDb", result.Data.Database);
    }

    [Fact]
    public async Task HandleAsync_RemoteProfile_WithExplicitServer_PreservesExplicitTarget()
    {
        using var config = new TempConfigDir();
        config.State.SaveProfiles(new Dictionary<string, CliProfile>
        {
            ["prod"] = new("prod", "profile-workspace", "ProfileDb", null, null, null)
        });
        var handler = new DeployModelHandler([new StubDeployProvider()], config.State);

        var result = await handler.HandleAsync(
            PreviewRequest() with { Profile = "prod" }, CancellationToken.None);

        Assert.True(result.Success);
        Assert.Equal("my-workspace", result.Data!.Server);
        Assert.Equal("my-model", result.Data.Database);
    }

    [Fact]
    public async Task HandleAsync_NoProfile_UsesActiveRemoteSession()
    {
        using var config = new TempConfigDir();
        config.State.SaveCurrentSession(new CliConnectionState(
            "active-workspace", "Active", null, null, Local: false, Profile: null));
        var handler = new DeployModelHandler([new StubDeployProvider()], config.State);

        var result = await handler.HandleAsync(
            PreviewRequest() with { Server = null, Database = null }, CancellationToken.None);

        Assert.True(result.Success);
        Assert.Equal("active-workspace", result.Data!.Server);
        Assert.Equal("Active", result.Data.Database);
    }

    [Fact]
    public async Task HandleAsync_ReturnsFail_WhenNoModelSpecified()
    {
        var handler = new DeployModelHandler([new StubDeployProvider()], TestState);
        var result = await handler.HandleAsync(
            new DeployModelRequest(
                new ModelReference(""),
                Server: "my-workspace",
                Database: "my-model",
                Profile: null,
                CreateOnly: false,
                SkipBpa: true,
                FixBpa: false,
                BpaRules: null,
                XmlaOutput: null,
                Ci: null),
            CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_NO_MODEL", result.Diagnostics[0].Code);
        Assert.Equal(2, result.ExitCode);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("Reporting")]
    [InlineData("Other database")]
    public async Task WorkspaceDeploy_OnlyUsesMirrorParametersForTheReviewedDestination(string? explicitDatabase)
    {
        using var config = new TempConfigDir();
        var primary = new ModelReference(config.CreateSubdirectory("model"));
        var mirror = ModelReference.Remote(ModelReference.NormalizeEndpoint("Sandbox"), "Reporting");
        config.State.SaveCurrentSession(new CliConnectionState(null, mirror.Database, primary.Value, null,
            Local: true, Profile: null, Workspace: mirror.Value));
        config.State.MirrorParameters.Write(primary, mirror, new Dictionary<string, string> { ["Environment"] = "sandbox" });

        var session = new StubDeployOnlySession();
        var handler = new DeployModelHandler([new StubDeployOnlyProvider(session)], config.State);
        var request = PreviewRequest() with
        {
            Model = primary,
            Server = explicitDatabase is null ? null : mirror.Value,
            Database = explicitDatabase,
            DeployOptions = ModelDeployOptions.Full
        };
        await using var deployment = await handler.OpenAsync(request, CancellationToken.None);
        Assert.True((await deployment.PreviewAsync(CancellationToken.None)).Success);
        Assert.True((await deployment.ApplyAsync(CancellationToken.None)).Success);

        foreach (var outbound in new[] { session.PlannedRequest, session.DeployedRequest })
        {
            Assert.NotNull(outbound);
            Assert.Equal(mirror.Value, outbound.Server);
            Assert.Equal(explicitDatabase ?? mirror.Database, outbound.Database);
            Assert.Equal(explicitDatabase is null or "Reporting" ? "sandbox" : null,
                outbound.Options?.MirrorParameters?.GetValueOrDefault("Environment"));
        }
    }

    [Theory]
    [InlineData("preview", false, true)]
    [InlineData("script", false, true)]
    [InlineData("deployed", true, true)]
    [InlineData("validation failed after commit", true, false)]
    [InlineData("rolled back", false, false)]
    [InlineData("deployment failed", false, false)]
    public async Task WorkspaceDeploy_OnlyRemembersThePatchWhenTheMirrorWasUpdated(string outcome, bool remembered, bool success)
    {
        using var config = new TempConfigDir();
        var (primary, mirror) = ConfigureMirror(config);
        config.State.SaveProfiles(new Dictionary<string, CliProfile>
        {
            ["sandbox"] = new("sandbox", "Sandbox", mirror.Database, null, null, null)
        });
        var store = config.State.MirrorParameters;
        var original = new Dictionary<string, string> { ["Kept"] = "previous", ["Reset"] = "previous", ["Removed"] = "previous" };
        store.Write(primary, mirror, original);
        var snapshot = new ModelSnapshot("Reporting", 1601, [TextParameter("New"), TextParameter("Kept"), TextParameter("Reset"), TextParameter("Default")]);
        var session = new StubDeployOnlySession(snapshot)
        {
            Result = outcome switch
            {
                "rolled back" => new("Sandbox", "Reporting", ModelDeployResult.RolledBack, 1),
                "validation failed after commit" => new("Sandbox", "Reporting", "updated", 1,
                    new DeployValidation([new(RuleSeverity.Error, "Measure", "Total", "SemanticError", null)])),
                _ => null
            },
            FailDeploy = outcome == "deployment failed"
        };
        var handler = new DeployModelHandler([new StubDeployOnlyProvider(session)], config.State);
        var edits = new MirrorParameterEdits(new Dictionary<string, string> { ["New"] = "new value" }, ["Reset", "Removed", "Default"]);
        var request = PreviewRequest() with
        {
            Model = primary,
            Server = null,
            Database = null,
            Profile = "sandbox",
            ParameterEdits = edits,
            Preview = outcome == "preview",
            XmlaOutput = outcome == "script" ? "-" : null
        };
        var result = await handler.HandleAsync(request, CancellationToken.None);
        Assert.Equal(success, result.Success);
        var outbound = session.PlannedRequest ?? session.ScriptedRequest ?? session.DeployedRequest;
        Assert.NotNull(outbound);
        var patched = new Dictionary<string, string> { ["Kept"] = "previous", ["New"] = "new value" };
        Assert.Equal(patched, outbound.Options!.MirrorParameters);
        Assert.Equal(["Reset", "Default"], outbound.Options.RestoredMirrorParameters);
        Assert.Equal(remembered ? patched : original, store.Read(primary, mirror).Values);
    }

    [Theory]
    [InlineData("different server")]
    [InlineData("different database")]
    [InlineData("different primary")]
    [InlineData("remote primary")]
    [InlineData("unrelated inferred database")]
    public async Task WorkspaceDeploy_RejectsParameterEditsOutsideTheConfiguredPair(string mismatch)
    {
        using var config = new TempConfigDir();
        var (primary, mirror) = ConfigureMirror(config);
        var snapshot = new ModelSnapshot("Reporting", 1601, [TextParameter("New")],
            new Dictionary<string, string> { [PropertyBagKeys.DatabaseName] = "Other" });
        var session = new StubDeployOnlySession(snapshot);
        var handler = new DeployModelHandler([new StubDeployOnlyProvider(session)], config.State);
        var request = PreviewRequest() with
        {
            Model = mismatch switch
            {
                "different primary" => new(config.CreateSubdirectory("other")),
                "remote primary" => mirror,
                _ => primary
            },
            Server = mismatch == "different server" ? "Different" : "Sandbox",
            Database = mismatch switch { "unrelated inferred database" => null, "different database" => "Other", _ => mirror.Database },
            ParameterEdits = new(new Dictionary<string, string> { ["New"] = "test" }, [])
        };
        var result = await handler.HandleAsync(request, CancellationToken.None);
        Assert.False(result.Success);
        Assert.Equal("TOMIX_MIRROR_PARAMETER_TARGET", Assert.Single(result.Diagnostics).Code);
        Assert.Null(session.PlannedRequest);
        Assert.False(session.DeployCalled);
        Assert.Empty(config.State.MirrorParameters.Read(primary, mirror).Values);
    }

    [Fact]
    public async Task WorkspaceDeploy_StalePreviewCannotOverwriteNewMirrorSettings()
    {
        using var config = new TempConfigDir();
        var (primary, mirror) = ConfigureMirror(config);
        var snapshot = new ModelSnapshot("Reporting", 1601, [TextParameter("Environment")],
            new Dictionary<string, string> { [PropertyBagKeys.DatabaseId] = mirror.Database! });
        var session = new StubDeployOnlySession(snapshot);
        var handler = new DeployModelHandler([new StubDeployOnlyProvider(session)], config.State);
        var edits = new MirrorParameterEdits(new Dictionary<string, string> { ["Environment"] = "proposed" }, []);
        await using var deployment = await handler.OpenAsync(PreviewRequest() with
        {
            Model = primary,
            Server = "Sandbox",
            Database = null,
            ParameterEdits = edits
        }, CancellationToken.None);
        Assert.True((await deployment.PreviewAsync(CancellationToken.None)).Success);
        var other = new Dictionary<string, string> { ["Environment"] = "from another deployment" };
        config.State.MirrorParameters.Write(primary, mirror, other);
        Assert.False((await deployment.ApplyAsync(CancellationToken.None)).Success);
        Assert.False(session.DeployCalled);
        Assert.Equal(other, config.State.MirrorParameters.Read(primary, mirror).Values);
    }

    [Theory]
    [InlineData(false, "TOMIX_MIRROR_PARAMETER_INVALID")]
    [InlineData(true, "TOMIX_WORKSPACE_SETTINGS_FAILED")]
    public async Task WorkspaceDeploy_BadSettingsAndInvalidParametersFailBeforeSendingAPlan(bool corruptSettings, string diagnostic)
    {
        using var config = new TempConfigDir();
        var (primary, mirror) = ConfigureMirror(config);
        config.State.MirrorParameters.Write(primary, mirror, new Dictionary<string, string> { ["Kept"] = "previous" });
        if (corruptSettings)
        {
            var path = Assert.Single(Directory.GetFiles(config.Combine("mirror-parameters"), "*.json"));
            File.WriteAllText(path, "[]");
        }
        var session = new StubDeployOnlySession(new ModelSnapshot("Reporting", 1601, [TextParameter("Kept")]));
        var handler = new DeployModelHandler([new StubDeployOnlyProvider(session)], config.State);
        var result = await handler.HandleAsync(PreviewRequest() with
        {
            Model = primary,
            Server = null,
            Database = null,
            ParameterEdits = new(new Dictionary<string, string> { ["Unknown"] = "private-value" }, [])
        }, CancellationToken.None);
        Assert.False(result.Success);
        var error = Assert.Single(result.Diagnostics);
        Assert.Equal(diagnostic, error.Code);
        Assert.DoesNotContain("private-value", error.Message);
        Assert.Null(session.PlannedRequest);
        Assert.False(session.DeployCalled);
    }

    private static (ModelReference Primary, ModelReference Mirror) ConfigureMirror(TempConfigDir config)
    {
        var primary = new ModelReference(config.CreateSubdirectory("model"));
        var mirror = ModelReference.Remote(ModelReference.NormalizeEndpoint("Sandbox"), "Reporting");
        config.State.SaveCurrentSession(new CliConnectionState(null, mirror.Database, primary.Value, null,
            Local: true, Profile: null, Workspace: mirror.Value));
        return (primary, mirror);
    }

    private static ModelObject TextParameter(string name) =>
        new(name, ModelObjectKind.Expression, $"Expressions/{name}", "M", "\"default\" meta [IsParameterQuery=true, Type=\"Text\"]", null, false, null, []);

    [Fact]
    public async Task HandleAsync_ReturnsFail_WhenRoleMembersWithoutRoles()
    {
        var handler = new DeployModelHandler([new StubDeployProvider()], TestState);
        var result = await handler.HandleAsync(
            new DeployModelRequest(
                new ModelReference("samples/basic-tmdl"),
                Server: "my-workspace",
                Database: "my-model",
                Profile: null,
                CreateOnly: false,
                SkipBpa: true,
                FixBpa: false,
                BpaRules: null,
                XmlaOutput: null,
                Ci: null,
                DeployOptions: new ModelDeployOptions(DeployRoleMembers: true)),
            CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_DEPLOY_INVALID_FLAGS", result.Diagnostics[0].Code);
        Assert.Equal(2, result.ExitCode);
    }

    [Fact]
    public async Task HandleAsync_ReturnsFail_WhenPolicyPartitionsWithoutPartitions()
    {
        var handler = new DeployModelHandler([new StubDeployProvider()], TestState);
        var result = await handler.HandleAsync(
            new DeployModelRequest(
                new ModelReference("samples/basic-tmdl"),
                Server: "my-workspace",
                Database: "my-model",
                Profile: null,
                CreateOnly: false,
                SkipBpa: true,
                FixBpa: false,
                BpaRules: null,
                XmlaOutput: null,
                Ci: null,
                DeployOptions: new ModelDeployOptions(DeployPolicyPartitions: true)),
            CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_DEPLOY_INVALID_FLAGS", result.Diagnostics[0].Code);
        Assert.Equal(2, result.ExitCode);
    }

    [Fact]
    public async Task HandleAsync_FullOptions_PassValidation()
    {
        var handler = new DeployModelHandler([new StubDeployProvider()], TestState);
        var result = await handler.HandleAsync(
            new DeployModelRequest(
                new ModelReference("samples/basic-tmdl"),
                Server: "my-workspace",
                Database: "my-model",
                Profile: null,
                CreateOnly: false,
                SkipBpa: true,
                FixBpa: false,
                BpaRules: null,
                XmlaOutput: null,
                Ci: null,
                DeployOptions: ModelDeployOptions.Full),
            CancellationToken.None);

        Assert.True(result.Success);
    }

    /// <summary>
    /// The preview diff answers "what will this deploy change on the target": an object that
    /// exists in the source but not on the target must read as "added" (it will be added to
    /// the target), not "removed".
    /// </summary>
    [Fact]
    public async Task HandleAsync_Preview_DiffsInDeployDirection()
    {
        var planned = SnapshotWithMeasure(includeMeasure: true);
        var target = SnapshotWithMeasure(includeMeasure: false);
        var provider = new DirectionalDeployProvider(
            reference => reference.Value == "local-model" ? planned : target,
            () => new ModelDeployPlan(TargetExists: true, target, planned));

        var handler = new DeployModelHandler([provider], TestState);
        var result = await handler.HandleAsync(PreviewRequest(), CancellationToken.None);

        Assert.True(result.Success);
        var change = Assert.Single(result.Data!.Diff!.Changes);
        Assert.Equal("added", change.Action);
        Assert.Equal("Sales/Total Sales", change.Path);
    }

    /// <summary>
    /// The proof of the #128 fix at the handler level: the preview diffs the deploy plan, not
    /// the raw source. Here the source carries a measure the deploy will not send (the plan
    /// preserves the target's state), so the honest answer is "no changes" — diffing the raw
    /// source would report an addition the deploy never makes.
    /// </summary>
    [Fact]
    public async Task HandleAsync_Preview_DiffsThePlan_NotTheRawSource()
    {
        var rawSource = SnapshotWithMeasure(includeMeasure: true);
        var target = SnapshotWithMeasure(includeMeasure: false);
        var provider = new DirectionalDeployProvider(
            reference => reference.Value == "local-model" ? rawSource : target,
            () => new ModelDeployPlan(TargetExists: true, target, Planned: target));

        var handler = new DeployModelHandler([provider], TestState);
        var result = await handler.HandleAsync(PreviewRequest(), CancellationToken.None);

        Assert.True(result.Success);
        Assert.False(result.Data!.Diff!.HasChanges);
        Assert.Empty(result.Data.Diff.Changes);
    }

    [Fact]
    public async Task HandleAsync_Preview_IgnoresCalculatedTableColumnDataTypeFromProcessedTarget()
    {
        var target = SnapshotWithCalculatedTableColumn("double");
        var planned = SnapshotWithCalculatedTableColumn("string");
        var provider = new DirectionalDeployProvider(
            reference => reference.Value == "local-model" ? planned : target,
            () => new ModelDeployPlan(TargetExists: true, target, planned));

        var handler = new DeployModelHandler([provider], TestState);
        var result = await handler.HandleAsync(PreviewRequest(), CancellationToken.None);

        Assert.True(result.Success);
        Assert.False(result.Data!.Diff!.HasChanges);
        Assert.Equal(0, result.Data.Diff.Summary.Modified);
        Assert.Empty(result.Data.Diff.Changes);
    }

    /// <summary>
    /// A target database that does not exist yet has nothing to diff against: the deploy creates
    /// it with the full source model, and the preview must say so rather than report every object
    /// in the model as an addition or fail as "target unreachable".
    /// </summary>
    [Fact]
    public async Task HandleAsync_Preview_TargetMissing_ReportsCreatesDatabase()
    {
        var source = SnapshotWithMeasure(includeMeasure: true);
        var provider = new DirectionalDeployProvider(
            _ => source,
            () => new ModelDeployPlan(TargetExists: false, Target: null, Planned: source));

        var handler = new DeployModelHandler([provider], TestState);
        var result = await handler.HandleAsync(PreviewRequest(), CancellationToken.None);

        Assert.True(result.Success);
        Assert.True(result.Data!.CreatesDatabase);
        Assert.Null(result.Data.Diff);
        Assert.Null(result.Data.DiffError);
    }

    /// <summary>
    /// Without -d the deploy writes a database named after the source model. The preview must
    /// diff that database and name it, not skip the diff and show the model path as the target.
    /// </summary>
    [Fact]
    public async Task HandleAsync_Preview_WithoutDatabase_DiffsTheDatabaseTheDeployWouldWrite()
    {
        var source = SnapshotWithMeasure(includeMeasure: true);
        var provider = new DirectionalDeployProvider(
            _ => source,
            () => new ModelDeployPlan(TargetExists: true, Target: SnapshotWithMeasure(includeMeasure: false), Planned: source,
                TargetName: "Sales Model"));

        var handler = new DeployModelHandler([provider], TestState);
        var result = await handler.HandleAsync(PreviewRequest() with { Database = null }, CancellationToken.None);

        Assert.True(result.Success);
        Assert.Equal("Sales Model", result.Data!.Database);
        Assert.NotNull(result.Data.Diff);
        Assert.True(result.Data.Diff!.HasChanges);
    }

    /// <summary>
    /// An unreadable target degrades the preview instead of failing the command: it
    /// still succeeds, reporting why the diff is missing.
    /// </summary>
    [Fact]
    public async Task HandleAsync_Preview_PlanFailure_SetsDiffError_AndStillSucceeds()
    {
        var source = SnapshotWithMeasure(includeMeasure: true);
        var provider = new DirectionalDeployProvider(
            _ => source,
            () => throw new InvalidOperationException("workspace is unreachable"));

        var handler = new DeployModelHandler([provider], TestState);
        var result = await handler.HandleAsync(PreviewRequest(), CancellationToken.None);

        Assert.True(result.Success);
        Assert.Equal("preview", result.Data!.Status);
        Assert.Null(result.Data.Diff);
        Assert.Contains("workspace is unreachable", result.Data.DiffError);
    }

    private static DeployModelRequest PreviewRequest()
        => new(
            new ModelReference("local-model"),
            Server: "my-workspace",
            Database: "my-model",
            Profile: null,
            CreateOnly: false,
            SkipBpa: true,
            FixBpa: false,
            BpaRules: null,
            XmlaOutput: null,
            Ci: null,
            Preview: true);

    private static ModelSnapshot SnapshotWithMeasure(bool includeMeasure)
    {
        var children = new List<ModelObject>();
        if (includeMeasure)
            children.Add(new ModelObject(
                "Total Sales", ModelObjectKind.Measure, "Sales/Total Sales",
                Detail: null, Expression: "SUM(Sales[Amount])", Description: null, Hidden: false,
                SourceColumn: null, Children: []));

        var table = new ModelObject(
            "Sales", ModelObjectKind.Table, "Sales",
            Detail: "regular", Expression: null, Description: null, Hidden: false,
            SourceColumn: null, Children: children);

        return new ModelSnapshot("stub", 1601, [table]);
    }

    private static ModelSnapshot SnapshotWithCalculatedTableColumn(string dataType)
    {
        var column = new ModelObject(
            "Group", ModelObjectKind.CalculatedColumn, "PnL/Group",
            Detail: dataType, Expression: null, Description: null, Hidden: false,
            SourceColumn: null, Children: [],
            Properties: new Dictionary<string, string>
            {
                [PropertyBagKeys.ColumnType] = "CalculatedTableColumn",
                [PropertyBagKeys.DataType] = dataType
            });
        var table = new ModelObject(
            "PnL", ModelObjectKind.Table, "PnL",
            Detail: "regular", Expression: null, Description: null, Hidden: false,
            SourceColumn: null, Children: [column]);

        return new ModelSnapshot("stub", 1601, [table]);
    }

    [Fact]
    public async Task HandleAsync_ReturnsFail_WhenNoProviderMatches()
    {
        var handler = new DeployModelHandler([], TestState);
        var result = await handler.HandleAsync(
            new DeployModelRequest(
                new ModelReference("missing.bim"),
                Server: "my-workspace",
                Database: "my-model",
                Profile: null,
                CreateOnly: false,
                SkipBpa: true,
                FixBpa: false,
                BpaRules: null,
                XmlaOutput: null,
                Ci: null),
            CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_NO_PROVIDER", result.Diagnostics[0].Code);
    }

    [Fact]
    public async Task HandleAsync_ReturnsFail_WhenNoTargetServer()
    {
        var handler = new DeployModelHandler([new StubDeployProvider()], TestState, () => null);
        var result = await handler.HandleAsync(
            new DeployModelRequest(
                new ModelReference("samples/basic-tmdl"),
                Server: null,
                Database: null,
                Profile: null,
                CreateOnly: false,
                SkipBpa: true,
                FixBpa: false,
                BpaRules: null,
                XmlaOutput: null,
                Ci: null),
            CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_DEPLOY_NO_TARGET", result.Diagnostics[0].Code);
    }

    [Fact]
    public async Task HandleAsync_GeneratesScript_WhenXmlaOutputIsDash()
    {
        var handler = new DeployModelHandler([new StubDeployProvider()], TestState);
        var result = await handler.HandleAsync(
            new DeployModelRequest(
                new ModelReference("samples/basic-tmdl"),
                Server: "my-workspace",
                Database: "my-model",
                Profile: null,
                CreateOnly: false,
                SkipBpa: true,
                FixBpa: false,
                BpaRules: null,
                XmlaOutput: "-",
                Ci: null),
            CancellationToken.None);

        Assert.True(result.Success);
        Assert.Equal("script", result.Data!.Status);
        Assert.Equal("-", result.Data.ScriptPath);
        Assert.NotNull(result.Data.Script);
        Assert.Contains("my-model", result.Data.Script);
    }

    [Fact]
    public async Task HandleAsync_GeneratesScript_WhenXmlaOutputIsFile()
    {
        using var outputDir = new TempDir();
        var scriptPath = outputDir.Combine("script.json");
        var handler = new DeployModelHandler([new StubDeployProvider()], TestState);
        var result = await handler.HandleAsync(
            new DeployModelRequest(
                new ModelReference("samples/basic-tmdl"),
                Server: "my-workspace",
                Database: "my-model",
                Profile: null,
                CreateOnly: false,
                SkipBpa: true,
                FixBpa: false,
                BpaRules: null,
                XmlaOutput: scriptPath,
                Ci: null),
            CancellationToken.None);

        Assert.True(result.Success);
        Assert.Equal("script", result.Data!.Status);
        Assert.True(File.Exists(result.Data.ScriptPath));
        var content = await File.ReadAllTextAsync(result.Data.ScriptPath!);
        Assert.Contains("my-model", content);
    }

    [Fact]
    public async Task HandleAsync_Fails_WhenFixBpaRequestedOnNonMutationSession()
    {
        // The snapshot carries an empty role so the bundled REMOVE_ROLES_WITH_NO_MEMBERS rule
        // fires at least one violation; that is required to reach the --fix-bpa branch, which
        // then fails because the deploy-only session cannot apply fixes.
        var session = new StubDeployOnlySession();
        var handler = new DeployModelHandler([new StubDeployOnlyProvider(session)], TestState);
        var result = await handler.HandleAsync(
            new DeployModelRequest(
                new ModelReference("samples/basic-tmdl"),
                Server: "my-workspace",
                Database: "my-model",
                Profile: null,
                CreateOnly: false,
                SkipBpa: false,
                FixBpa: true,
                BpaRules: null,
                XmlaOutput: null,
                Ci: null),
            CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_DEPLOY_FIX_UNSUPPORTED", result.Diagnostics[0].Code);
        Assert.Equal(2, result.ExitCode);
        Assert.False(session.DeployCalled);
    }

    // A team rule that reads VertiPaq statistics: the bundled ones are default-off (#234).
    private const string StatisticsRuleJson =
            "[{\"ID\":\"TEAM_RI\",\"Name\":\"ri\",\"Category\":\"c\",\"Severity\":2,\"Scope\":\"Relationship\","
            + "\"Expression\":\"Convert.ToInt64(GetAnnotation(\\\"Vertipaq_RIViolationInvalidRows\\\")) > 0\",\"CompatibilityLevel\":1200}]";

    [Fact]
    public async Task HandleAsync_UnannotatedModel_DeploysWithWarningNamingStatisticsRules()
    {
        // #266: the gate passes a model without VertiPaq statistics (warn by default), but the
        // deploy result names the rules it could not check and how to collect the statistics.
        // The bundled statistics rules are default-off (#234), so a team rules file brings one in.
        using var root = new TempDir();
        var rules = root.WriteFile("rules.json", StatisticsRuleJson);
        var handler = new DeployModelHandler(
            [new DirectionalDeployProvider(_ => new ModelSnapshot("m", 1601, []))], TestState);

        var result = await handler.HandleAsync(
            new DeployModelRequest(
                new ModelReference("samples/basic-tmdl"),
                Server: "my-workspace",
                Database: "my-model",
                Profile: null,
                CreateOnly: false,
                SkipBpa: false,
                FixBpa: false,
                BpaRules: [rules],
                XmlaOutput: null,
                Ci: null),
            CancellationToken.None);

        Assert.True(result.Success);
        Assert.Equal("created", result.Data!.Status);
        var warning = Assert.Single(result.Diagnostics);
        Assert.Equal("TOMIX_BPA_VERTIPAQ_STATS_MISSING", warning.Code);
        Assert.Contains("TEAM_RI", warning.Message);
        Assert.Contains("tx vertipaq --annotate --save", warning.Hint);
    }

    [Theory]
    [InlineData("5", 1)]
    [InlineData("2000000", 2)]
    public async Task HandleAsync_AnnotatedModel_GateAlsoChecksTheVertipaqPreset(string cardinality, int violations)
    {
        // #234: the bundled statistics rules are default-off, but a model that carries statistics
        // can be checked, so the gate adds the vertipaq preset. The stub model always misses a
        // date table (one standard warning); a high-cardinality unused hidden column adds a second.
        var column = new ModelObject(
            "Key", ModelObjectKind.Column, "Sales/Key",
            Detail: "Int64", Expression: null, Description: null, Hidden: true,
            SourceColumn: "Key", Children: [],
            Properties: new Dictionary<string, string>
            {
                [PropertyBagKeys.DataType] = "Int64",
                ["Annotation:Vertipaq_Cardinality"] = cardinality
            });
        var table = new ModelObject(
            "Sales", ModelObjectKind.Table, "Sales",
            Detail: "regular", Expression: null, Description: null, Hidden: false,
            SourceColumn: null, Children: [column]);
        var handler = new DeployModelHandler(
            [new DirectionalDeployProvider(_ => new ModelSnapshot("m", 1601, [table]))], TestState);

        var result = await handler.HandleAsync(
            new DeployModelRequest(
                new ModelReference("samples/basic-tmdl"),
                Server: "my-workspace",
                Database: "my-model",
                Profile: null,
                CreateOnly: false,
                SkipBpa: false,
                FixBpa: false,
                BpaRules: null,
                XmlaOutput: null,
                Ci: null,
                BpaFailOn: "warning"),
            CancellationToken.None);

        Assert.False(result.Success);
        var failure = Assert.Single(result.Diagnostics);
        Assert.Equal("TOMIX_BPA_VIOLATIONS", failure.Code);
        Assert.Contains($"found {violations} warning-severity", failure.Message);
    }

    [Fact]
    public async Task Operation_PreviewThenApply_OpensOnceAndReportsGateWarningsOnce()
    {
        // The CLI previews, confirms, then deploys: one open and one BPA gate, and the gate's
        // warning rides on the preview only, so it is not printed twice.
        using var root = new TempDir();
        var rules = root.WriteFile("rules.json", StatisticsRuleJson);
        var provider = new DirectionalDeployProvider(_ => new ModelSnapshot("m", 1601, []));
        var handler = new DeployModelHandler([provider], TestState);

        await using var operation = await handler.OpenAsync(
            new DeployModelRequest(
                new ModelReference("samples/basic-tmdl"),
                Server: "my-workspace",
                Database: "my-model",
                Profile: null,
                CreateOnly: false,
                SkipBpa: false,
                FixBpa: false,
                BpaRules: [rules],
                XmlaOutput: null,
                Ci: null),
            CancellationToken.None);
        var preview = await operation.PreviewAsync(CancellationToken.None);
        var deployed = await operation.ApplyAsync(CancellationToken.None);

        Assert.Equal("preview", preview.Data!.Status);
        Assert.Equal("TOMIX_BPA_VERTIPAQ_STATS_MISSING", Assert.Single(preview.Diagnostics).Code);
        Assert.Equal("created", deployed.Data!.Status);
        Assert.Empty(deployed.Diagnostics);
        Assert.Equal(1, provider.OpenCount);
    }

    [Theory]
    [InlineData("fatal")]
    [InlineData("info")]
    [InlineData("errors")]
    public async Task HandleAsync_ReturnsFail_WhenBpaFailOnIsInvalid(string failOn)
    {
        // The threshold is validated at entry even when --skip-bpa makes it unused, so a typo
        // fails fast as a usage error instead of being silently ignored.
        var session = new StubDeployOnlySession();
        var handler = new DeployModelHandler([new StubDeployOnlyProvider(session)], TestState);
        var result = await handler.HandleAsync(
            new DeployModelRequest(
                new ModelReference("samples/basic-tmdl"),
                Server: "my-workspace",
                Database: "my-model",
                Profile: null,
                CreateOnly: false,
                SkipBpa: true,
                FixBpa: false,
                BpaRules: null,
                XmlaOutput: null,
                Ci: null,
                BpaFailOn: failOn),
            CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_BPA_INVALID_FAIL_ON", result.Diagnostics[0].Code);
        Assert.Equal(2, result.ExitCode);
        Assert.Contains("--bpa-fail-on", result.Diagnostics[0].Message);
        Assert.False(session.DeployCalled);
    }

    /// <summary>
    /// The #221 behavior change at the handler level: warning-severity BPA findings block under
    /// --bpa-fail-on warning but no longer block the default (error) gate. The stub snapshot also
    /// trips the bundled MODEL_SHOULD_HAVE_A_DATE_TABLE warning, so the warning-threshold count
    /// is deliberately not asserted — it moves with the bundled ruleset.
    /// </summary>
    [Fact]
    public async Task HandleAsync_BpaGate_WarningFinding_BlocksOnlyUnderWarningThreshold()
    {
        using var rulesDir = new TempDir();
        var rulesPath = WriteRuleFile(rulesDir, "TEAM_WARNING_RULE", severity: 2);

        var proceeded = await DeployThroughGate(rulesPath, bpaFailOn: null);
        var blocked = await DeployThroughGate(rulesPath, bpaFailOn: "warning");

        Assert.True(proceeded.Success);
        Assert.False(blocked.Success);
        Assert.Equal("TOMIX_BPA_VIOLATIONS", blocked.Diagnostics[0].Code);
        Assert.Equal(1, blocked.ExitCode);
        Assert.Contains("warning-severity or higher violation(s)", blocked.Diagnostics[0].Message);
    }

    [Fact]
    public async Task HandleAsync_BpaGate_ErrorFinding_BlocksUnderDefaultThreshold()
    {
        using var rulesDir = new TempDir();
        var rulesPath = WriteRuleFile(rulesDir, "TEAM_ERROR_RULE", severity: 3);

        var result = await DeployThroughGate(rulesPath, bpaFailOn: null);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_BPA_VIOLATIONS", result.Diagnostics[0].Code);
        Assert.Equal(1, result.ExitCode);
        // Only the error crosses the default threshold; the bundled warning rides along uncounted.
        Assert.Contains("1 error-severity violation(s)", result.Diagnostics[0].Message);
    }

    [Fact]
    public async Task HandleAsync_BpaGate_InfoFinding_ProceedsUnderDefaultThreshold()
    {
        // Info sits below every threshold, so even next to the bundled warning the deploy goes through.
        using var rulesDir = new TempDir();
        var rulesPath = WriteRuleFile(rulesDir, "TEAM_INFO_RULE", severity: 1);

        var result = await DeployThroughGate(rulesPath, bpaFailOn: null);

        Assert.True(result.Success);
    }

    /// <summary>
    /// Issue #253 at the handler level: a rule that cannot be compiled blocks the deploy and the
    /// block message names the broken rule — even though the model has zero real violations.
    /// </summary>
    [Fact]
    public async Task HandleAsync_BpaGate_UncompilableRule_BlocksAndNamesTheRule()
    {
        using var rulesDir = new TempDir();
        var rulesPath = WriteBrokenRuleFile(rulesDir, "TEAM_BROKEN_RULE");

        var result = await DeployThroughGate(rulesPath, bpaFailOn: null);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_BPA_VIOLATIONS", result.Diagnostics[0].Code);
        Assert.Equal(1, result.ExitCode);
        Assert.Contains("could not be evaluated", result.Diagnostics[0].Message);
        Assert.Contains("TEAM_BROKEN_RULE", result.Diagnostics[0].Message);
    }

    /// <summary>
    /// Issue #254 at the handler level: the deploy gate honors <c>bpa rules disable</c> state
    /// exactly like <c>bpa run</c>. The same error-severity rule blocks while enabled and is
    /// skipped once the user disabled it — the lowercase ID on purpose, since matching is
    /// case-insensitive end to end.
    /// </summary>
    [Fact]
    public async Task HandleAsync_BpaGate_UserDisabledRule_IsSkipped()
    {
        using var rulesDir = new TempDir();
        var rulesPath = WriteRuleFile(rulesDir, "TEAM_DISABLED_RULE", severity: 3);

        // Control: with nothing disabled the gate blocks on the error-severity finding.
        var blocked = await DeployThroughGate(rulesPath, bpaFailOn: null);
        Assert.False(blocked.Success);
        Assert.Equal("TOMIX_BPA_VIOLATIONS", blocked.Diagnostics[0].Code);

        using var config = new TempConfigDir();
        var userRules = new BpaUserRuleState(config.Path);
        Assert.True(userRules.Disable("team_disabled_rule"));

        var proceeded = await DeployThroughGate(rulesPath, bpaFailOn: null, bpaRules: userRules);
        Assert.True(proceeded.Success);
    }

    /// <summary>
    /// #233: a team rule shared through <c>TOMIX_BPA_RULES</c> or the <c>bpa.rules</c> key gates a
    /// deploy just as it runs in <c>bpa run</c>, with no <c>--bpa-rules</c> on the command line.
    /// </summary>
    [Theory]
    [InlineData(BpaRuleOrigin.Environment)]
    [InlineData(BpaRuleOrigin.Config)]
    public async Task HandleAsync_BpaGate_LoadsTheConfiguredRuleSources(BpaRuleOrigin origin)
    {
        using var rulesDir = new TempDir();
        using var config = new TempConfigDir();
        var rulesPath = WriteRuleFile(rulesDir, "TEAM_SHARED_RULE", severity: 3);
        if (origin == BpaRuleOrigin.Config)
            new Config.TomixConfigStore(Platform.Configuration.TomixPaths.ConfigFileIn(config.Path))
                .Save(new Dictionary<string, string> { [ConfigKeys.BpaRules] = rulesPath });
        Func<string, string?> environment = name =>
            origin == BpaRuleOrigin.Environment && name == BpaRuleSources.EnvironmentVariable ? rulesPath : null;

        var result = await DeployThroughGate(
            rulesPath: null, bpaFailOn: null, configDirectory: config.Path, environment: environment);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_BPA_VIOLATIONS", result.Diagnostics[0].Code);

        // Control: without the setting, the same deploy passes the gate.
        using var emptyConfig = new TempConfigDir();
        var unconfigured = await DeployThroughGate(rulesPath: null, bpaFailOn: null, configDirectory: emptyConfig.Path);
        Assert.True(unconfigured.Success);
    }

    [Fact]
    public async Task HandleAsync_BpaGate_MissingConfiguredRuleFile_NamesTheSetting()
    {
        using var rulesDir = new TempDir();
        var missing = rulesDir.Combine("missing.json");

        var result = await DeployThroughGate(
            rulesPath: null, bpaFailOn: null,
            environment: name => name == BpaRuleSources.EnvironmentVariable ? missing : null);

        Assert.False(result.Success);
        Assert.Equal("TOMIX_BPA_RULES_LOAD_FAILED", result.Diagnostics[0].Code);
        Assert.Contains(BpaRuleSources.EnvironmentVariable, result.Diagnostics[0].Message);
    }

    /// <summary>
    /// #236: a project's tomix.json tunes the gate with no flags; the command line still wins.
    /// The stub model has warning-severity findings only, so the threshold decides whether they
    /// block; the project's own rule (team.json) is an error, so it blocks unless disabled.
    /// </summary>
    [Theory]
    // The file alone: its threshold, rules, and disables apply.
    [InlineData("""{ "bpa": { "failOn": "warning" } }""", null, false, "TOMIX_BPA_VIOLATIONS")]
    [InlineData("""{ "bpa": { "failOn": "error" } }""", null, false, null)]
    [InlineData("""{ "bpa": { "rules": ["team.json"] } }""", null, false, "TOMIX_BPA_VIOLATIONS")]
    [InlineData("""{ "bpa": { "rules": ["team.json"], "disabledRuleIds": ["team_error"] } }""", null, false, null)]
    // --bpa-fail-on beats the file's threshold, in both directions.
    [InlineData("""{ "bpa": { "failOn": "warning" } }""", "error", false, null)]
    [InlineData("""{ "bpa": { "failOn": "error" } }""", "warning", false, "TOMIX_BPA_VIOLATIONS")]
    // --skip-bpa beats "enabled": true; "enabled": false skips without a flag.
    [InlineData("""{ "bpa": { "enabled": true, "rules": ["team.json"] } }""", null, true, null)]
    [InlineData("""{ "bpa": { "enabled": false, "rules": ["team.json"] } }""", null, false, null)]
    // A broken file stops the deploy before it opens the model.
    [InlineData("""{ "bpa": { "failOn": "sometimes" } }""", null, false, "TOMIX_PROJECT_CONFIG_INVALID")]
    public async Task HandleAsync_BpaGate_HonorsTheProjectConfig(string tomixJson, string? bpaFailOn, bool skipBpa, string? failure)
    {
        using var root = new TempDir();
        root.CreateSubdirectory(".git");
        var model = root.CreateSubdirectory("model");
        File.Move(WriteRuleFile(root, "TEAM_ERROR", severity: 3), root.Combine("team.json"));
        root.WriteFile("tomix.json", tomixJson);

        var result = await DeployThroughGate(rulesPath: null, bpaFailOn, model: model, skipBpa: skipBpa);

        Assert.Equal(failure, result.Success ? null : result.Diagnostics[0].Code);
    }

    [Fact]
    public async Task HandleAsync_BpaGate_DisabledByTheProjectConfig_SaysWhichFile()
    {
        using var root = new TempDir();
        root.CreateSubdirectory(".git");
        var model = root.CreateSubdirectory("model");
        var tomixJson = root.WriteFile("tomix.json", """{ "bpa": { "enabled": false } }""");

        var result = await DeployThroughGate(rulesPath: null, bpaFailOn: null, model: model);

        Assert.True(result.Success);
        var disabled = Assert.Single(result.Diagnostics, d => d.Code == "TOMIX_BPA_GATE_DISABLED");
        Assert.Equal(Core.Diagnostics.DiagnosticSeverity.Warning, disabled.Severity);
        Assert.Contains(tomixJson, disabled.Message);
        Assert.Contains(result.Diagnostics, d => d.Code == "TOMIX_PROJECT_CONFIG_LOADED");

        // --skip-bpa already says the gate is off, so the file adds no warning.
        var skipped = await DeployThroughGate(rulesPath: null, bpaFailOn: null, model: model, skipBpa: true);
        Assert.DoesNotContain(skipped.Diagnostics, d => d.Code == "TOMIX_BPA_GATE_DISABLED");
    }

    private static string WriteBrokenRuleFile(TempDir dir, string id)
    {
        var path = dir.Combine($"{id.ToLowerInvariant()}.json");
        File.WriteAllText(path,
            $"[{{\"ID\":\"{id}\",\"Name\":\"{id.ToLowerInvariant()}\",\"Category\":\"test\",\"Severity\":2,\"Scope\":\"ModelRole\",\"Expression\":\"ThisIsNotARealMember = 1\",\"CompatibilityLevel\":1200}}]");
        return path;
    }

    /// <summary>
    /// Runs the deploy gate against a session whose snapshot carries an empty role, so the
    /// custom rule (scoped to ModelRole, same expression as the bundled empty-role rule) fires
    /// with the severity the test chose.
    /// </summary>
    private async Task<TomixResult<DeployModelResult>> DeployThroughGate(
        string? rulesPath,
        string? bpaFailOn,
        BpaUserRuleState? bpaRules = null,
        string? configDirectory = null,
        Func<string, string?>? environment = null,
        string model = "samples/basic-tmdl",
        bool skipBpa = false)
    {
        var session = new StubDeployOnlySession();
        var handler = new DeployModelHandler(
            [new StubDeployOnlyProvider(session)], TestState, bpaRules: bpaRules,
            configDirectory: configDirectory, environment: environment ?? (_ => null));
        var result = await handler.HandleAsync(
            new DeployModelRequest(
                new ModelReference(model),
                Server: "my-workspace",
                Database: "my-model",
                Profile: null,
                CreateOnly: false,
                SkipBpa: skipBpa,
                FixBpa: false,
                BpaRules: rulesPath is null ? null : [rulesPath],
                XmlaOutput: null,
                Ci: null,
                BpaFailOn: bpaFailOn),
            CancellationToken.None);

        if (result.Success)
            Assert.True(session.DeployCalled);
        else
            Assert.False(session.DeployCalled);

        return result;
    }

    private static string WriteRuleFile(TempDir dir, string id, int severity)
    {
        var path = dir.Combine($"{id.ToLowerInvariant()}.json");
        File.WriteAllText(path,
            $"[{{\"ID\":\"{id}\",\"Name\":\"{id.ToLowerInvariant()}\",\"Category\":\"test\",\"Severity\":{severity},\"Scope\":\"ModelRole\",\"Expression\":\"Members.Count() == 0\",\"CompatibilityLevel\":1200}}]");
        return path;
    }

    [Fact]
    public async Task HandleAsync_LetsModelLoadExceptionPropagate()
    {
        var handler = new DeployModelHandler([new BrokenModelDeployProvider()], TestState, () => null);

        // The source model being unloadable is not a deploy failure: it must reach the CLI's
        // top-level TOMIX_MODEL_LOAD_FAILED handler instead of becoming TOMIX_DEPLOY_FAILED.
        await Assert.ThrowsAsync<ModelLoadException>(() => handler.HandleAsync(
            new DeployModelRequest(
                new ModelReference("broken.bim"),
                Server: "my-workspace",
                Database: "my-model",
                Profile: null,
                CreateOnly: false,
                SkipBpa: true,
                FixBpa: false,
                BpaRules: null,
                XmlaOutput: null,
                Ci: null),
            CancellationToken.None));
    }

    private sealed class BrokenModelDeployProvider : IModelProvider
    {
        public bool CanOpen(ModelReference _) => true;

        public Task<IModelSession> OpenAsync(ModelReference _, CancellationToken ct)
            => Task.FromResult<IModelSession>(new BrokenModelDeploySession());
    }

    /// <summary>Loads its model lazily like the real file sessions: deploy is the first touch.</summary>
    private sealed class BrokenModelDeploySession : IModelSession, IModelDeploySession
    {
        public string SourcePath => "";

        public Task<ModelSummary> GetSummaryAsync(CancellationToken _)
            => throw Load();

        public Task<ModelSnapshot> GetSnapshotAsync(CancellationToken _)
            => throw Load();

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;

        public Task<ModelDeployResult> DeployAsync(ModelDeployRequest request, CancellationToken ct)
            => throw Load();

        public Task<string> GenerateScriptAsync(ModelDeployRequest request, CancellationToken ct)
            => throw Load();

        public Task<ModelDeployPlan> GeneratePlanAsync(ModelDeployRequest request, CancellationToken ct)
            => throw Load();

        private static ModelLoadException Load()
            => new("Cannot load model from 'broken.bim': unparsable.", new InvalidOperationException("inner"));
    }

    /// <summary>
    /// Serves a different snapshot per reference — the raw source for the local model, the live
    /// model for the remote target — plus the deploy plan the preview is supposed to diff. The
    /// two are configured independently so a handler that went back to diffing the raw source
    /// instead of the plan produces a visibly different answer.
    /// </summary>
    private sealed class DirectionalDeployProvider(
        Func<ModelReference, ModelSnapshot> snapshots,
        Func<ModelDeployPlan>? plan = null) : IModelProvider
    {
        public int OpenCount { get; private set; }

        public bool CanOpen(ModelReference _) => true;

        public Task<IModelSession> OpenAsync(ModelReference reference, CancellationToken ct)
        {
            OpenCount++;
            return Task.FromResult<IModelSession>(new DirectionalDeploySession(snapshots(reference), plan));
        }
    }

    private sealed class DirectionalDeploySession(ModelSnapshot snapshot, Func<ModelDeployPlan>? plan)
        : IModelSession, IModelDeploySession
    {
        public string SourcePath => "";

        public Task<ModelSummary> GetSummaryAsync(CancellationToken _)
            => Task.FromResult(new ModelSummary("stub", 1601, 1, 0, 1, 0, 0));

        public Task<ModelSnapshot> GetSnapshotAsync(CancellationToken _)
            => Task.FromResult(snapshot);

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;

        public Task<ModelDeployResult> DeployAsync(ModelDeployRequest request, CancellationToken ct)
            => Task.FromResult(new ModelDeployResult(request.Server, request.Database ?? "stub", "created", 42));

        public Task<string> GenerateScriptAsync(ModelDeployRequest request, CancellationToken ct)
            => Task.FromResult("{}");

        public Task<ModelDeployPlan> GeneratePlanAsync(ModelDeployRequest request, CancellationToken ct)
            => plan is null
                ? throw new InvalidOperationException("This session has no configured deploy plan.")
                : Task.FromResult(plan());
    }

    private sealed class StubDeployProvider : IModelProvider
    {
        public int OpenCount { get; private set; }

        public bool CanOpen(ModelReference _) => true;

        public Task<IModelSession> OpenAsync(ModelReference _, CancellationToken ct)
        {
            OpenCount++;
            return Task.FromResult<IModelSession>(new StubDeploySession());
        }
    }

    private sealed class StubDeploySession : IModelSession, IModelDeploySession
    {
        public string SourcePath => "";

        public Task<ModelSummary> GetSummaryAsync(CancellationToken _)
            => Task.FromResult(new ModelSummary("stub", 1601, 3, 12, 4, 2, 0));

        public Task<ModelSnapshot> GetSnapshotAsync(CancellationToken _)
            => Task.FromResult(new ModelSnapshot("stub", 1601, []));

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;

        public Task<ModelDeployResult> DeployAsync(ModelDeployRequest request, CancellationToken ct)
            => Task.FromResult(new ModelDeployResult(request.Server, request.Database ?? "stub", "created", 42));

        public Task<string> GenerateScriptAsync(ModelDeployRequest request, CancellationToken ct)
            => Task.FromResult($"{{\"createOrReplace\":{{\"object\":{{\"database\":\"{request.Database ?? "stub"}\"}},\"database\":{{\"name\":\"{request.Database ?? "stub"}\",\"compatibilityLevel\":1601}}}}}}");

        public Task<ModelDeployPlan> GeneratePlanAsync(ModelDeployRequest request, CancellationToken ct)
            => Task.FromResult(new ModelDeployPlan(
                TargetExists: true,
                new ModelSnapshot("stub", 1601, []),
                new ModelSnapshot("stub", 1601, [])));
    }

    private sealed class StubDeployOnlyProvider : IModelProvider
    {
        private readonly StubDeployOnlySession _session;

        public StubDeployOnlyProvider(StubDeployOnlySession session) => _session = session;

        public bool CanOpen(ModelReference _) => true;

        public Task<IModelSession> OpenAsync(ModelReference _, CancellationToken ct)
            => Task.FromResult<IModelSession>(_session);
    }

    /// <summary>
    /// A deploy-capable session that does NOT implement <see cref="IModelMutationSession"/>,
    /// and whose snapshot carries an empty role so BPA rules fire. Tracks whether deploy was
    /// reached so the gate-failure test can assert the deploy never happened.
    /// </summary>
    private sealed class StubDeployOnlySession(ModelSnapshot? snapshot = null) : IModelSession, IModelDeploySession
    {
        public ModelDeployRequest? PlannedRequest { get; private set; }
        public ModelDeployRequest? ScriptedRequest { get; private set; }
        public ModelDeployRequest? DeployedRequest { get; private set; }
        public bool DeployCalled => DeployedRequest is not null;
        public ModelDeployResult? Result { get; init; }
        public bool FailDeploy { get; init; }

        public string SourcePath => "";

        public Task<ModelSummary> GetSummaryAsync(CancellationToken _)
            => Task.FromResult(new ModelSummary("stub", 1601, 3, 12, 4, 2, 0));

        public Task<ModelSnapshot> GetSnapshotAsync(CancellationToken _)
            => Task.FromResult(snapshot ?? new ModelSnapshot("stub", 1601, [EmptyRole()]));

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;

        public Task<ModelDeployResult> DeployAsync(ModelDeployRequest request, CancellationToken ct)
        {
            DeployedRequest = request;
            if (FailDeploy)
                throw new InvalidOperationException("Deploy failed.");
            return Task.FromResult(Result ?? new ModelDeployResult(request.Server, request.Database ?? "stub", "created", 42));
        }

        public Task<string> GenerateScriptAsync(ModelDeployRequest request, CancellationToken ct)
        {
            ScriptedRequest = request;
            return Task.FromResult($"{{\"createOrReplace\":{{\"object\":{{\"database\":\"{request.Database ?? "stub"}\"}},\"database\":{{\"name\":\"{request.Database ?? "stub"}\",\"compatibilityLevel\":1601}}}}}}");
        }

        public Task<ModelDeployPlan> GeneratePlanAsync(ModelDeployRequest request, CancellationToken ct)
        {
            PlannedRequest = request;
            return Task.FromResult(new ModelDeployPlan(
                TargetExists: true,
                new ModelSnapshot("stub", 1601, []),
                new ModelSnapshot("stub", 1601, [])));
        }

        private static ModelObject EmptyRole()
            => new("Empty", ModelObjectKind.Role, "Roles/Empty",
                Detail: null,
                Expression: null,
                Description: "desc",
                Hidden: false,
                SourceColumn: null,
                Children: [],
                Properties: new Dictionary<string, string> { ["ObjectType"] = "ModelRole", ["RlsExpression"] = "" });
    }
}
