using System.CommandLine;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Tomix.App.Connect;
using Tomix.App.Format;
using Tomix.App.Vertipaq;
using Tomix.Cli.Commands;
using Tomix.Cli.Interactive;
using Tomix.Cli.Serve;
using Tomix.Core.Models;
using Tomix.Core.Vertipaq;
using Tomix.Provider.Tmdl;
using Tomix.Provider.Tom;
using Tomix.Tests.Support;
using Tomix.Ui;

namespace Tomix.Cli.Tests;

/// <summary>
/// One live session shared by several clients over the localhost endpoint (#369): an edit by one
/// client reaches the others, a transaction holds other clients' edits until it ends, and the
/// endpoint refuses requests without the token or from another host or origin. The server is an
/// in-memory test server, so nothing listens on the network.
/// </summary>
[Collection(ConsoleStateCollection.Name)]
public sealed class SharedSessionTests
{
    private static readonly IReadOnlyList<IModelProvider> Providers = [new TmdlModelProvider(), new TomFileModelProvider()];

    [Fact]
    public async Task WorkspaceBrowser_FiltersWorkspacesAndUsesTheirRestIds_WithoutChangingTheConnection()
    {
        const string id = "550e8400-e29b-41d4-a716-446655440000";
        var workspaces = new FakeWorkspaceCatalog(
            new WorkspaceInfo(id, "Sales.Prod", true),
            new WorkspaceInfo("other", "Shared capacity", false))
        {
            Datasets = { [id] = ["Sales", "Costs"] }
        };
        await using var shared = await Shared.StartAsync(workspaces: workspaces);
        await using var editor = await shared.ConnectAsync("editor");
        var before = await editor.RequestAsync("session.status");
        var list = (await editor.RequestAsync("workspace.list"))["result"]!["data"]!;
        var picked = Assert.Single(list["workspaces"]!.AsArray());
        Assert.Equal(1, (int)list["hiddenCount"]!);
        Assert.Equal("powerbi://api.powerbi.com/v1.0/myorg/Sales.Prod", (string?)picked!["server"]);
        var models = await editor.RequestAsync("workspace.models", new JsonObject
        {
            ["workspaceId"] = (string?)picked["id"],
            ["server"] = (string?)picked["server"]
        });
        Assert.Equal(["Costs", "Sales"], models["result"]!["data"]!["models"]!.AsArray().Select(m => (string?)m!["name"]));
        var typed = await editor.RequestAsync("workspace.models", new JsonObject { ["server"] = (string?)picked["server"] });
        Assert.True(JsonNode.DeepEquals(models["result"], typed["result"]));
        Assert.Equal([id, id], workspaces.DatasetRequests);
        var after = await editor.RequestAsync("session.status");
        Assert.True(JsonNode.DeepEquals(before["result"], after["result"]));
    }

    [Fact]
    public async Task MirrorParameterSettings_FollowTheReviewedPairAndSurviveRedeployment()
    {
        var primary = new RecordingPrimaryProvider();
        await using var shared = await Shared.StartAsync(remote: new MirrorProvider(), primary: primary, modelName: "deploy-qa");
        await using var editor = await shared.ConnectAsync("editor");
        var target = new JsonObject { ["server"] = "Design", ["database"] = "Sandbox" };
        async Task<JsonNode> ReadAsync(JsonObject pair)
            => (await editor.RequestAsync("workspace.parameters", pair.DeepClone().AsObject()))["result"]!["data"]!;
        var initial = await ReadAsync(target);
        var environment = initial["parameters"]!.AsArray().Single(p => (string?)p!["name"] == "Environment");
        Assert.Equal("Text", (string?)environment!["type"]);
        Assert.Equal("\"development\"", (string?)environment["expression"]);
        var configure = target.DeepClone().AsObject();
        configure["enabled"] = true;
        configure["deploy"] = true;
        configure["overwrite"] = true;
        configure["expectedWorkspace"] = null;
        configure["parameterOverrides"] = new JsonObject { ["Environment"] = "mirror-value" };
        configure["expectedParameterRevision"] = initial["revision"]!.DeepClone();
        var result = await editor.RequestAsync("workspace.configure", configure.DeepClone().AsObject());
        var mirror = result["result"]!["data"]!["workspace"]!;
        Assert.Equal("mirror-value", primary.Deployments.Single().EffectiveOptions.MirrorParameters!["Environment"]);
        var current = await ReadAsync(target);
        Assert.Equal("mirror-value", (string?)current["overrides"]!["Environment"]);
        Assert.NotEqual((string?)initial["revision"], (string?)current["revision"]);
        var other = await ReadAsync(new JsonObject { ["server"] = "Design", ["database"] = "Other" });
        Assert.Empty(other["overrides"]!.AsObject());
        await editor.RequestAsync("workspace.deploy", new JsonObject { ["expectedWorkspace"] = mirror.DeepClone() });
        Assert.Equal("mirror-value", primary.Deployments.Last().EffectiveOptions.MirrorParameters!["Environment"]);
        var status = await editor.RequestAsync("session.status");
        Assert.DoesNotContain("mirror-value", status.ToJsonString());

        configure["expectedWorkspace"] = mirror.DeepClone();
        configure["parameterOverrides"] = new JsonObject();
        var stale = await editor.RequestAsync("workspace.configure", configure.DeepClone().AsObject());
        Assert.Equal("TOMIX_WORKSPACE_CHANGED", (string?)stale["error"]?["data"]?["code"]);
        Assert.Equal(2, primary.Deployments.Count);
        configure["expectedParameterRevision"] = current["revision"]!.DeepClone();
        primary.Failure = new InvalidOperationException("Deploy failed");
        var failed = await editor.RequestAsync("workspace.configure", configure.DeepClone().AsObject());
        Assert.NotNull(failed["error"]);
        Assert.Equal("mirror-value", (string?)(await ReadAsync(target))["overrides"]!["Environment"]);
        primary.Failure = null;
        var cleared = await editor.RequestAsync("workspace.configure", configure);
        Assert.NotNull(cleared["result"]);
        Assert.Empty((await ReadAsync(target))["overrides"]!.AsObject());
        Assert.DoesNotContain("mirror-value", File.ReadAllText(Path.Combine(shared.ModelPath, "expressions.tmdl")));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, true)]
    public async Task OneOffDeploy_PublishesOnlyTheSavedLocalModelToTheReviewedDestination(bool hasMirror, bool targetExists)
    {
        var primary = new RecordingPrimaryProvider();
        await using var shared = await Shared.StartAsync(remote: new MirrorProvider(), primary: primary);
        await using var editor = await shared.ConnectAsync("editor");
        if (hasMirror)
            shared.Host.Opener.SetWorkspaceMirror(new ModelReference(shared.ModelPath), ModelReference.Remote("localhost:53001", "Working copy"));
        var connection = shared.Host.Opener.ActiveConnection;
        var edit = await editor.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/Pending", ["type"] = "Measure", ["expression"] = "42" });
        Assert.NotNull(edit["result"]);
        var before = (await editor.RequestAsync("session.status"))["result"]!["data"]!;
        var files = SnapshotFiles(shared.ModelPath);
        var destination = new JsonObject { ["server"] = "localhost:53002", ["database"] = "Published" };
        if (targetExists)
            primary.Target = new ModelSnapshot("Published", 1600, []);

        var response = await editor.RequestAsync("deploy.preview", destination.DeepClone().AsObject());
        Assert.True(response["error"] is null, response["error"]?.ToJsonString());
        var preview = response["result"]!["data"]!;
        Assert.Equal("Published", (string?)preview["database"]);
        if (targetExists)
        {
            var changes = preview["diff"]!["changes"]!.AsArray();
            Assert.Contains(changes, c => (string?)c!["path"] == "Sales");
            Assert.DoesNotContain(changes, c => ((string?)c!["path"])!.Contains("Pending", StringComparison.Ordinal));
        }
        else
            Assert.True((bool?)preview["createsDatabase"]);
        Assert.Empty(primary.Deployments);

        destination["previewId"] = preview["previewId"]!.DeepClone();
        var deployed = await editor.RequestAsync("deploy.apply", destination.DeepClone().AsObject());
        Assert.True(deployed["error"] is null, deployed["error"]?.ToJsonString());
        Assert.Equal("Published", (string?)deployed["result"]?["data"]?["database"]);
        var write = Assert.Single(primary.Deployments);
        Assert.Equal("localhost:53002", write.Server);
        Assert.Equal("Published", write.Database);
        Assert.Equal(ModelDeployOptions.Preserve, write.EffectiveOptions);
        Assert.Equal(!targetExists, write.CreateOnly);
        Assert.DoesNotContain(Assert.Single(primary.Snapshots).Objects.Single(o => o.Name == "Sales").Children, o => o.Name == "Pending");
        var repeated = await editor.RequestAsync("deploy.apply", destination);
        Assert.Equal("TOMIX_CONFIRMATION_REQUIRED", (string?)repeated["error"]?["data"]?["code"]);
        Assert.Single(primary.Deployments);
        Assert.Equal(connection, shared.Host.Opener.ActiveConnection);
        var after = (await editor.RequestAsync("session.status"))["result"]!["data"]!;
        Assert.True(JsonNode.DeepEquals(before, after));
        Assert.Equal(files, SnapshotFiles(shared.ModelPath));
    }

    [Fact]
    public async Task OneOffDeploy_ValidatesSavedParametersBeforePreparingAPlan()
    {
        var provider = new RecordingPrimaryProvider();
        await using var shared = await Shared.StartAsync(primary: provider, modelName: "deploy-qa");
        await using var editor = await shared.ConnectAsync("editor");
        var target = new JsonObject { ["server"] = "Design", ["database"] = "Sandbox" };
        var before = SnapshotFiles(shared.ModelPath);
        foreach (var (name, value) in new[] { ("Typo", "test"), ("RangeStart", "invalid date") })
        {
            target["parameterOverrides"] = new JsonObject { [name] = value };
            var response = await editor.RequestAsync("deploy.preview", target.DeepClone().AsObject());
            Assert.Equal("TOMIX_MIRROR_PARAMETER_INVALID", (string?)response["error"]?["data"]?["code"]);
            Assert.Contains(name, (string)response["error"]!["message"]!);
        }
        Assert.Empty(provider.Plans);
        Assert.Empty(provider.Deployments);
        Assert.Equal(before, SnapshotFiles(shared.ModelPath));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task OneOffDeploy_UsesTheReviewedParametersForPlanAndWriteWithoutRememberingThem(bool hasMirror, bool targetIsMirror)
    {
        var provider = new RecordingPrimaryProvider();
        await using var shared = await Shared.StartAsync(primary: provider, modelName: "deploy-qa");
        await using var editor = await shared.ConnectAsync("editor");
        var source = new ModelReference(shared.ModelPath);
        var mirror = ModelReference.Remote(ModelReference.NormalizeEndpoint("Design"), "Workspace mirror");
        var target = targetIsMirror ? mirror : ModelReference.Remote(ModelReference.NormalizeEndpoint("Design"), "Sandbox");
        var parameters = shared.Host.Opener.MirrorParameters;
        if (hasMirror)
        {
            shared.Host.Opener.SetWorkspaceMirror(source, mirror);
            parameters.Write(source, mirror, new Dictionary<string, string> { ["Environment"] = "mirror-env", ["WarehouseName"] = "mirror-db" });
            provider.Target = new ModelSnapshot(target.Database!, 1600, []);
        }
        var beforeMirror = parameters.Read(source, mirror);
        var beforeTarget = parameters.Read(source, target);
        var connection = shared.Host.Opener.ActiveConnection;
        var before = SnapshotFiles(shared.ModelPath);
        var destination = new JsonObject { ["server"] = target.Value, ["database"] = target.Database };
        var catalog = await editor.RequestAsync("deploy.parameters", destination.DeepClone().AsObject());
        Assert.True(catalog["error"] is null, catalog["error"]?.ToJsonString());
        var data = catalog["result"]!["data"]!;
        var parameter = data["parameters"]!.AsArray().Single(p => (string?)p!["name"] == "Environment");
        Assert.Equal("\"development\"", (string?)parameter!["expression"]);
        Assert.Equal(targetIsMirror ? "mirror-db" : null, (string?)data["overrides"]!["WarehouseName"]);

        var chosen = new JsonObject { ["Environment"] = "sandbox-env" };
        var request = destination.DeepClone().AsObject();
        request["parameterOverrides"] = chosen.DeepClone();
        var response = await editor.RequestAsync("deploy.preview", request);
        Assert.True(response["error"] is null, response["error"]?.ToJsonString());
        var preview = response["result"]!["data"]!;
        Assert.True(JsonNode.DeepEquals(chosen, preview["parameterOverrides"]));
        var plan = Assert.Single(provider.Plans);
        var pair = Assert.Single(plan.EffectiveOptions.MirrorParameters!);
        Assert.Equal("Environment", pair.Key);
        Assert.Equal("sandbox-env", pair.Value);
        Assert.False(plan.EffectiveOptions.DeploySharedExpressions);
        Assert.Null(plan.EffectiveOptions.RestoredMirrorParameters);
        Assert.Empty(provider.Deployments);

        destination["previewId"] = preview["previewId"]!.DeepClone();
        var tampered = destination.DeepClone().AsObject();
        tampered["parameterOverrides"] = new JsonObject { ["WarehouseName"] = "unreviewed" };
        Assert.NotNull((await editor.RequestAsync("deploy.apply", tampered))["error"]);
        Assert.Empty(provider.Deployments);
        var applied = await editor.RequestAsync("deploy.apply", destination.DeepClone().AsObject());
        Assert.True(applied["error"] is null, applied["error"]?.ToJsonString());
        var write = Assert.Single(provider.Deployments);
        Assert.Equal(pair, Assert.Single(write.EffectiveOptions.MirrorParameters!));
        Assert.False(write.EffectiveOptions.DeploySharedExpressions);
        Assert.Equal(before, SnapshotFiles(shared.ModelPath));
        Assert.Equal(connection, shared.Host.Opener.ActiveConnection);
        Assert.Equal(beforeMirror.Revision, parameters.Read(source, mirror).Revision);
        Assert.Equal(beforeTarget.Revision, parameters.Read(source, target).Revision);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task OneOffDeploy_MirrorDefaultsCanBeOmittedForThisDeployment(bool explicitlyUseNoOverrides)
    {
        var provider = new RecordingPrimaryProvider();
        await using var shared = await Shared.StartAsync(primary: provider, modelName: "deploy-qa");
        await using var editor = await shared.ConnectAsync("editor");
        var source = new ModelReference(shared.ModelPath);
        var target = ModelReference.Remote(ModelReference.NormalizeEndpoint("Design"), "Sandbox");
        shared.Host.Opener.SetWorkspaceMirror(source, target);
        var settings = shared.Host.Opener.MirrorParameters;
        settings.Write(source, target, new Dictionary<string, string> { ["WarehouseName"] = "mirror-db" });
        var request = new JsonObject { ["server"] = target.Value, ["database"] = target.Database };
        if (explicitlyUseNoOverrides)
            request["parameterOverrides"] = new JsonObject();
        var response = await editor.RequestAsync("deploy.preview", request);
        Assert.True(response["error"] is null, response["error"]?.ToJsonString());
        var reviewed = response["result"]!["data"]!["parameterOverrides"]!.AsObject();
        if (explicitlyUseNoOverrides)
            Assert.Empty(reviewed);
        else
            Assert.Equal("mirror-db", (string?)reviewed["WarehouseName"]);
        var options = Assert.Single(provider.Plans).EffectiveOptions;
        Assert.Equal(explicitlyUseNoOverrides ? null : "mirror-db", options.MirrorParameters?.GetValueOrDefault("WarehouseName"));
        Assert.Null(options.RestoredMirrorParameters);
        Assert.Equal("mirror-db", settings.Read(source, target).Values["WarehouseName"]);
    }

    [Fact]
    public async Task OneOffDeploy_RejectsAnUnreviewedTargetAndChangesSinceThePreview()
    {
        var primary = new RecordingPrimaryProvider();
        await using var shared = await Shared.StartAsync(remote: new MirrorProvider(), primary: primary);
        await using var editor = await shared.ConnectAsync("editor");
        var target = new JsonObject { ["server"] = "localhost:53002", ["database"] = "Published" };
        async Task<JsonObject> PreviewAsync()
        {
            var response = await editor.RequestAsync("deploy.preview", target.DeepClone().AsObject());
            Assert.True(response["error"] is null, response["error"]?.ToJsonString());
            var confirmation = target.DeepClone().AsObject();
            confirmation["previewId"] = response["result"]!["data"]!["previewId"]!.DeepClone();
            return confirmation;
        }

        var wrong = await PreviewAsync();
        wrong["database"] = "Unreviewed";
        var wrongTarget = await editor.RequestAsync("deploy.apply", wrong);
        Assert.Equal("TOMIX_CONFIRMATION_REQUIRED", (string?)wrongTarget["error"]?["data"]?["code"]);
        var reviewed = await PreviewAsync();
        // A different client created this database after the editor reviewed a first deploy.
        primary.Target = new ModelSnapshot("Published", 1600, []);
        Assert.NotNull((await editor.RequestAsync("deploy.apply", reviewed))["error"]);
        Assert.Empty(primary.Deployments);
    }

    [Fact]
    public async Task OneOffDeploy_DiscardReleasesOnlyTheMatchingPreview()
    {
        var primary = new RecordingPrimaryProvider();
        await using var shared = await Shared.StartAsync(remote: new MirrorProvider(), primary: primary);
        await using var editor = await shared.ConnectAsync("editor");
        var target = new JsonObject { ["server"] = "localhost:53002", ["database"] = "Published" };
        async Task<string> PreviewAsync()
        {
            var response = await editor.RequestAsync("deploy.preview", target.DeepClone().AsObject());
            return (string)response["result"]!["data"]!["previewId"]!;
        }
        async Task<bool?> DiscardAsync(string id)
        {
            var response = await editor.RequestAsync("deploy.discard", new JsonObject { ["previewId"] = id });
            return (bool?)response["result"]?["data"]?["discarded"];
        }

        var previous = await PreviewAsync();
        var initialDisposals = primary.DisposedSessions;
        var current = await PreviewAsync();
        Assert.Equal(initialDisposals + 1, primary.DisposedSessions);
        Assert.False(await DiscardAsync(previous));
        Assert.Equal(initialDisposals + 1, primary.DisposedSessions);
        Assert.True(await DiscardAsync(current));
        Assert.Equal(initialDisposals + 2, primary.DisposedSessions);
        target["previewId"] = current;
        var stale = await editor.RequestAsync("deploy.apply", target);
        Assert.Equal("TOMIX_CONFIRMATION_REQUIRED", (string?)stale["error"]?["data"]?["code"]);
        Assert.Empty(primary.Deployments);
    }

    [Fact]
    public async Task DeployWorkspace_UsesOnlySavedPrimaryAndConfirmedMirror_AndCanRedeploy()
    {
        var primary = new RecordingPrimaryProvider();
        await using var shared = await Shared.StartAsync(remote: new MirrorProvider(), primary: primary);
        await using var editor = await shared.ConnectAsync("editor");
        var configured = await editor.RequestAsync("workspace.configure", new JsonObject
        {
            ["enabled"] = true,
            ["server"] = "Design",
            ["database"] = "Sandbox",
            ["overwrite"] = true
        });
        var mirror = configured["result"]!["data"]!["workspace"]!;
        await editor.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/Pending", ["type"] = "Measure", ["expression"] = "42" });
        var before = (await editor.RequestAsync("session.status"))["result"]!["data"]!;
        Assert.True((bool?)before["dirty"]);

        var missing = await editor.RequestAsync("workspace.deploy", new JsonObject());
        Assert.Equal(-32602, (int?)missing["error"]?["code"]);
        var changed = await editor.RequestAsync("workspace.deploy", new JsonObject
        {
            ["expectedWorkspace"] = new JsonObject { ["server"] = "Design", ["database"] = "Other" }
        });
        Assert.Equal("TOMIX_WORKSPACE_CHANGED", (string?)changed["error"]?["data"]?["code"]);
        Assert.Empty(primary.Deployments);

        for (var attempt = 0; attempt < 2; attempt++)
        {
            var deployed = await editor.RequestAsync("workspace.deploy", new JsonObject { ["expectedWorkspace"] = mirror.DeepClone() });
            Assert.Equal((string?)mirror["server"], (string?)deployed["result"]?["data"]?["server"]);
            Assert.Equal("Sandbox", (string?)deployed["result"]?["data"]?["database"]);
        }
        Assert.Equal(2, primary.Deployments.Count);
        Assert.All(primary.Deployments, request =>
        {
            Assert.False(request.CreateOnly);
            Assert.Equal(ModelDeployOptions.Full, request.Options);
        });
        Assert.All(primary.Snapshots, snapshot =>
            Assert.DoesNotContain(snapshot.Objects.Single(o => o.Name == "Sales").Children, o => o.Name == "Pending"));
        Assert.DoesNotContain("Pending", File.ReadAllText(Path.Combine(shared.ModelPath, "tables", "Sales.tmdl")));
        var after = (await editor.RequestAsync("session.status"))["result"]!["data"]!;
        Assert.Equal((int?)before["undoSteps"], (int?)after["undoSteps"]);
        Assert.Equal((long?)before["version"], (long?)after["version"]);
        Assert.True((bool?)after["dirty"]);
    }

    [Fact]
    public async Task QueuedDeploy_RechecksTheMirrorAfterAnotherClientsDeployment()
    {
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var finish = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var primary = new RecordingPrimaryProvider
        {
            DuringDeploy = token =>
            {
                started.TrySetResult();
                return finish.Task.WaitAsync(token);
            }
        };
        await using var shared = await Shared.StartAsync(remote: new MirrorProvider(), primary: primary);
        await using var editor = await shared.ConnectAsync("editor");
        var config = await editor.RequestAsync("workspace.configure", new JsonObject
        {
            ["enabled"] = true,
            ["server"] = "Design",
            ["database"] = "Sandbox",
            ["overwrite"] = true
        });
        var reviewed = new JsonObject { ["expectedWorkspace"] = config["result"]!["data"]!["workspace"]!.DeepClone() };
        var id = await editor.SendAsync("workspace.deploy", reviewed.DeepClone().AsObject());
        var other = new ServeSession(shared.Host);
        other.Attach("second", null, (_, _) => { });
        try
        {
            await started.Task.WaitAsync(TimeSpan.FromSeconds(5));
            // Invoke directly so this request has reached its first incomplete await before we
            // change the active mirror, just as a separate CLI process can do.
            var queued = other.InvokeAsync("workspace.deploy", reviewed, CancellationToken.None);
            shared.Host.Opener.SetWorkspaceMirror(new ModelReference(shared.ModelPath), ModelReference.Remote("Other", "Changed"));
            finish.TrySetResult();
            var stale = await Assert.ThrowsAsync<ProtocolException>(() => queued);
            Assert.Equal("TOMIX_WORKSPACE_CHANGED", (string?)stale.ErrorData?["code"]);
            Assert.NotNull((await editor.AnswerAsync(id))["result"]);
            Assert.Single(primary.Deployments);
        }
        finally
        {
            finish.TrySetResult();
            await other.DetachAsync();
        }
    }

    [Fact]
    public async Task AnEditByOneClient_ReachesTheOthers()
    {
        await using var shared = await Shared.StartAsync();
        await using var web = await shared.ConnectAsync("web");
        await using var agent = await shared.ConnectAsync("agent");

        var added = await agent.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/Margin", ["type"] = "Measure", ["expression"] = "1" });

        Assert.NotNull(added["result"]);
        var changed = await web.NotificationAsync("model.changed");
        Assert.Equal("agent-1", (string?)changed["origin"]!["client"]);
        Assert.Contains(changed["changes"]!.AsArray(), change => (string?)change!["path"] == "Sales/Margin");
    }

    [Fact]
    public async Task ClientIds_AreNumberedPerName()
    {
        await using var shared = await Shared.StartAsync();
        await using var first = await shared.ConnectAsync("web");
        await using var second = await shared.ConnectAsync("web");

        Assert.Equal("web-1", first.ClientId);
        Assert.Equal("web-2", second.ClientId);
        Assert.Equal(["web-1", "web-2"], (await shared.StatusAsync())["clients"]!.AsArray().Select(id => (string?)id));
    }

    [Theory]
    [InlineData("workspace.configure", false, false)]
    [InlineData("workspace.configure", true, false)]
    [InlineData("workspace.configure", false, true)]
    [InlineData("workspace.configure", true, true)]
    [InlineData("workspace.models", false, false)]
    public async Task StalledWorkspaceCheck_ReleasesTheClientAndCannotEnableAMirror(string method, bool expire, bool deploy)
    {
        var catalog = new StalledXmlaCatalog();
        var clock = new ManualTime();
        await using var shared = await Shared.StartAsync(time: clock, remote: catalog);
        await using var editor = await shared.ConnectAsync("editor");
        var args = new JsonObject { ["server"] = "localhost:53001" };
        if (method == "workspace.configure")
        {
            args["enabled"] = true;
            args["database"] = "Sandbox";
            args["overwrite"] = true;
            if (deploy)
            {
                args["deploy"] = true;
                args["expectedWorkspace"] = null;
            }
        }

        var id = await editor.SendAsync(method, args);
        try
        {
            await catalog.Entered.Task.WaitAsync(TimeSpan.FromSeconds(5));
            if (expire)
                clock.Advance(TimeSpan.FromSeconds(90));
            else
                await editor.CancelAsync(id);

            var answer = await editor.AnswerAsync(id).WaitAsync(TimeSpan.FromSeconds(3));
            if (expire)
                Assert.Contains("90 seconds", (string?)answer["error"]?["message"]);
            else
                Assert.Equal(-32800, (int?)answer["error"]?["code"]);
            var status = await editor.RequestAsync("session.status");
            Assert.NotNull(status["result"]);
            Assert.Null(status["result"]!["data"]!["workspace"]);
        }
        finally
        {
            catalog.Release.TrySetResult();
        }
        await catalog.Returned.Task.WaitAsync(TimeSpan.FromSeconds(5));
        Assert.Null((await editor.RequestAsync("session.status"))["result"]!["data"]!["workspace"]);
    }

    // XMLA can block synchronously before returning a Task, even after the caller cancels.
    private sealed class StalledXmlaCatalog : IModelProvider, IServerCatalog
    {
        public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Returned { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public bool CanOpen(ModelReference reference) => reference.IsRemote;
        public bool CanList(ModelReference reference) => reference.IsRemote;
        public Task<IModelSession> OpenAsync(ModelReference reference, CancellationToken token) => throw new NotSupportedException();
        public Task<IReadOnlyList<ServerDatabaseInfo>> ListDatabasesAsync(ModelReference reference, CancellationToken token)
        {
            Entered.TrySetResult();
            Release.Task.GetAwaiter().GetResult();
            Returned.TrySetResult();
            return Task.FromResult<IReadOnlyList<ServerDatabaseInfo>>([new("Sandbox")]);
        }
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    public async Task WorkspaceConfigure_DeploysTheSavedPrimaryBeforeEnablingTheReviewedMirror(bool missing, bool overwrite)
    {
        var primary = new RecordingPrimaryProvider { LocaleWarning = missing ? null : "The mirror retained its culture 'da-DK' (primary 'en-US')." };
        await using var shared = await Shared.StartAsync(remote: new MirrorProvider { MissingDatabase = missing }, primary: primary);
        await using var observer = await shared.ConnectAsync("observer");
        await using var editor = await shared.ConnectAsync("editor");
        await editor.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/Unsaved", ["type"] = "Measure", ["expression"] = "1" });
        var request = new JsonObject
        {
            ["enabled"] = true,
            ["deploy"] = true,
            ["server"] = "Design",
            ["database"] = "Sandbox",
            ["expectedWorkspace"] = null,
            ["overwrite"] = overwrite,
            ["progressToken"] = 42
        };
        var response = await editor.RequestAsync("workspace.configure", request);
        var status = (await editor.RequestAsync("session.status"))["result"]!["data"]!;
        Assert.Equal(true, (bool?)status["dirty"]);
        if (!missing && !overwrite)
        {
            Assert.Equal("TOMIX_CONFIRMATION_REQUIRED", (string?)response["error"]?["data"]?["code"]);
            Assert.Empty(primary.Deployments);
            Assert.Null(status["workspace"]);
            return;
        }
        Assert.Equal(true, (bool?)response["result"]?["data"]?["deployed"]);
        Assert.Equal(primary.LocaleWarning, (string?)response["result"]?["data"]?["warning"]);
        var target = Assert.Single(primary.Deployments);
        Assert.Equal(!overwrite, target.CreateOnly);
        Assert.Equal(ModelDeployOptions.Full, target.Options);
        Assert.Equal((string?)status["workspace"]!["server"], target.Server);
        Assert.Equal("Sandbox", target.Database);
        var snapshot = Assert.Single(primary.Snapshots);
        Assert.DoesNotContain(snapshot.Objects.Single(o => o.Name == "Sales").Children!, o => o.Name == "Unsaved");
        var progress = await editor.NotificationsAsync("$/progress", 4);
        Assert.All(progress, item => Assert.Equal(42, (int?)item["token"]));
        Assert.Equal("deploying", (string?)progress[2]["stage"]);
        Assert.Equal("Saving workspace settings…", (string?)progress[3]["message"]);
        var changed = await observer.NotificationAsync("workspace.changed");
        Assert.True(JsonNode.DeepEquals(response["result"]?["data"], changed));
        Assert.False(observer.Received("$/progress"));
    }

    [Fact]
    public async Task FailedInitialDeploy_KeepsThePreviousMirrorAndAllowsRetry()
    {
        var primary = new RecordingPrimaryProvider { Failure = new InvalidOperationException("Deployment rejected by XMLA") };
        await using var shared = await Shared.StartAsync(remote: new MirrorProvider(), primary: primary);
        await using var editor = await shared.ConnectAsync("editor");
        var previous = await editor.RequestAsync("workspace.configure", new JsonObject
        {
            ["enabled"] = true,
            ["server"] = "Old workspace",
            ["database"] = "Previous",
            ["overwrite"] = true
        });
        var oldTarget = previous["result"]!["data"]!["workspace"]!;
        var request = new JsonObject
        {
            ["enabled"] = true,
            ["deploy"] = true,
            ["server"] = "New workspace",
            ["database"] = "Next",
            ["expectedWorkspace"] = oldTarget.DeepClone(),
            ["overwrite"] = true
        };
        var refused = await editor.RequestAsync("workspace.configure", request.DeepClone().AsObject());
        Assert.Equal("TOMIX_DEPLOY_FAILED", (string?)refused["error"]?["data"]?["code"]);
        var state = (await editor.RequestAsync("session.status"))["result"]!["data"]!;
        Assert.True(JsonNode.DeepEquals(oldTarget, state["workspace"]));
        Assert.Single(primary.Deployments);
        primary.Failure = null;
        var retried = await editor.RequestAsync("workspace.configure", request.DeepClone().AsObject());
        Assert.Equal("Next", (string?)retried["result"]?["data"]?["workspace"]?["database"]);
        var stale = await editor.RequestAsync("workspace.configure", request);
        Assert.Equal("TOMIX_WORKSPACE_CHANGED", (string?)stale["error"]?["data"]?["code"]);
        Assert.Equal(2, primary.Deployments.Count);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task InitialDeploy_OutlivesTheProbeTimeoutAndRespectsExternalConnectionChanges(bool switchConnection)
    {
        var clock = new ManualTime();
        var submitting = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var finish = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var primary = new RecordingPrimaryProvider
        {
            DuringDeploy = token =>
            {
                submitting.TrySetResult();
                return finish.Task.WaitAsync(token);
            }
        };
        await using var shared = await Shared.StartAsync(remote: new MirrorProvider(), primary: primary, time: clock);
        await using var editor = await shared.ConnectAsync("editor");
        var id = await editor.SendAsync("workspace.configure", new JsonObject
        {
            ["enabled"] = true,
            ["deploy"] = true,
            ["server"] = "Design",
            ["database"] = "Sandbox",
            ["expectedWorkspace"] = null,
            ["overwrite"] = true
        });
        try
        {
            await submitting.Task.WaitAsync(TimeSpan.FromSeconds(5));
            clock.Advance(TimeSpan.FromMinutes(3));
            if (switchConnection)
                shared.Host.Opener.SetWorkspaceMirror(new ModelReference(shared.ModelPath), ModelReference.Remote("localhost:53002", "Changed"));
        }
        finally
        {
            finish.TrySetResult();
        }
        var reply = await editor.AnswerAsync(id);
        Assert.Single(primary.Deployments);
        if (switchConnection)
        {
            Assert.Equal("TOMIX_WORKSPACE_CHANGED", (string?)reply["error"]?["data"]?["code"]);
            Assert.Contains("Deployed the saved primary", (string?)reply["error"]?["message"]);
        }
        else
            Assert.Equal(true, (bool?)reply["result"]?["data"]?["deployed"]);
        var state = (await editor.RequestAsync("session.status"))["result"]!["data"]!;
        Assert.Equal(switchConnection ? "Changed" : "Sandbox", (string?)state["workspace"]?["database"]);
    }

    [Fact]
    public async Task WorkspaceConfigure_ReportsStagesOnlyToTheRequestingClient()
    {
        await using var shared = await Shared.StartAsync(remote: new MirrorProvider());
        await using var observer = await shared.ConnectAsync("observer");
        await using var editor = await shared.ConnectAsync("editor");
        var target = new JsonObject
        {
            ["enabled"] = true,
            ["server"] = "Design",
            ["database"] = "Sandbox",
            ["overwrite"] = true,
            ["progressToken"] = 42
        };
        var response = await editor.RequestAsync("workspace.configure", target);

        Assert.NotNull(response["result"]);
        Assert.True(editor.Received("$/progress"));
        var stages = await editor.NotificationsAsync("$/progress", 3);
        Assert.All(stages, stage => Assert.Equal(42, (int?)stage["token"]));
        Assert.Equal(["Reading the local model…", "Checking the mirror on the XMLA server…", "Saving workspace settings…"],
            stages.Select(stage => (string?)stage["message"]));
        await observer.NotificationAsync("workspace.changed");
        Assert.False(observer.Received("$/progress"));
    }

    [Fact]
    public async Task WorkspaceMirror_RequiresConfirmation_ThenQueriesOnlyTheReviewedDatabase()
    {
        await using var shared = await Shared.StartAsync(remote: new MirrorProvider());
        await using var editor = await shared.ConnectAsync("editor");
        var target = new JsonObject { ["enabled"] = true, ["server"] = "Design", ["database"] = "Sandbox" };
        var refused = await editor.RequestAsync("workspace.configure", target.DeepClone().AsObject());
        Assert.Equal("TOMIX_CONFIRMATION_REQUIRED", (string?)refused["error"]?["data"]?["code"]);
        target["overwrite"] = true;
        var configured = await editor.RequestAsync("workspace.configure", target);
        Assert.Equal(true, (bool?)configured["result"]?["data"]?["enabled"]);
        var status = await editor.RequestAsync("session.status");
        var mirror = status["result"]!["data"]!["workspace"]!;
        Assert.Equal("Sandbox", (string?)mirror["database"]);

        var query = new JsonObject { ["query"] = "EVALUATE ROW(\"value\", 1)", ["expectedWorkspace"] = mirror.DeepClone() };
        var result = await editor.RequestAsync("query.run", query.DeepClone().AsObject());
        Assert.Equal("Sandbox", (string?)result["result"]?["data"]?["database"]);
        Assert.Equal("powerbi://api.powerbi.com/v1.0/myorg/Design", (string?)result["result"]?["data"]?["server"]);
        await editor.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/Workspace draft", ["type"] = "Measure", ["expression"] = "1" });
        var table = Path.Combine(shared.ModelPath, "tables", "Sales.tmdl");
        var refusedSave = await editor.RequestAsync("session.save", new JsonObject { ["expectedWorkspace"] = null });
        Assert.Equal("TOMIX_WORKSPACE_CHANGED", (string?)refusedSave["error"]?["data"]?["code"]);
        Assert.DoesNotContain("Workspace draft", File.ReadAllText(table));

        // The real local provider has no token for the test mirror. Deploy fails before any network
        // connection, after the reviewed save has written the primary and returned its sync outcome.
        var saved = await editor.RequestAsync("session.save", new JsonObject { ["expectedWorkspace"] = mirror.DeepClone() });
        var sync = saved["result"]?["data"]?["sync"];
        Assert.Equal("failed", (string?)sync?["status"]);
        Assert.Contains("Sandbox", (string?)sync?["target"]);
        Assert.Contains("Workspace draft", File.ReadAllText(table));

        await editor.RequestAsync("workspace.configure", new JsonObject { ["enabled"] = false });
        var stale = await editor.RequestAsync("query.run", query);
        Assert.Equal("TOMIX_WORKSPACE_CHANGED", (string?)stale["error"]?["data"]?["code"]);
        var local = await editor.RequestAsync("query.run", new JsonObject { ["query"] = "EVALUATE {1}" });
        Assert.Equal("TOMIX_QUERY_NO_REMOTE_TARGET", (string?)local["error"]?["data"]?["code"]);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task StorageMetrics_OnlyReadsTheReviewedServer_AndPreservesTheSession(bool primary)
    {
        var target = ModelReference.Remote(ModelReference.NormalizeEndpoint("Design"), "Sandbox");
        var analyzer = new RecordingAnalyzer();
        var provider = new MirrorProvider();
        await using var shared = await Shared.StartAsync(remote: provider, analyzer: analyzer, decorate: primary
            ? local => new TestLiveSession(local, target, new MirrorSession(target, 1, provider))
            : null);
        await using var editor = await shared.ConnectAsync("editor");
        var missing = await editor.RequestAsync("model.metrics");
        Assert.Equal(-32602, (int?)missing["error"]?["code"]);
        if (!primary)
        {
            var unavailable = await editor.RequestAsync("model.metrics", new JsonObject { ["expectedTarget"] = new JsonObject() });
            Assert.Equal("TOMIX_VERTIPAQ_UNSUPPORTED_SOURCE", (string?)unavailable["error"]?["data"]?["code"]);
            shared.Host.Opener.SetWorkspaceMirror(new ModelReference(shared.ModelPath), target);
        }
        await editor.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/Draft", ["type"] = "Measure", ["expression"] = "1" });
        var before = (await editor.RequestAsync("session.status"))["result"]!["data"]!;
        Assert.True((bool?)before["dirty"]);
        var reviewed = before["dataTarget"]!.DeepClone();
        var wrong = reviewed.DeepClone();
        wrong["database"] = "Different";
        var changed = await editor.RequestAsync("model.metrics", new JsonObject { ["expectedTarget"] = wrong });
        Assert.Equal("TOMIX_CONFIRMATION_REQUIRED", (string?)changed["error"]?["data"]?["code"]);
        var extra = await editor.RequestAsync("model.metrics", new JsonObject
        {
            ["expectedTarget"] = reviewed.DeepClone(),
            ["annotate"] = true
        });
        Assert.Equal(-32602, (int?)extra["error"]?["code"]);
        Assert.Null(analyzer.Target);
        var reply = await editor.RequestAsync("model.metrics", new JsonObject { ["expectedTarget"] = reviewed.DeepClone() });
        var data = reply["result"]!["data"]!;
        Assert.True(JsonNode.DeepEquals(reviewed, data["target"]));
        Assert.Equal(1024, (long?)data["stats"]?["totalSize"]);
        Assert.Equal(12, (long?)data["stats"]?["tables"]?[0]?["rowCount"]);
        Assert.DoesNotContain("private connection", data.ToJsonString());
        Assert.Equal(target.Value, analyzer.Target?.Value);
        Assert.Equal(target.Database, analyzer.Target?.Database);
        var after = (await editor.RequestAsync("session.status"))["result"]!["data"]!;
        Assert.True((bool?)after["dirty"]);
        Assert.Equal((long?)before["version"], (long?)after["version"]);
        Assert.Equal((int?)before["undoSteps"], (int?)after["undoSteps"]);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task QueryProfile_RequiresTheReviewedTarget_AndDoesNotAffectOrdinaryQueries(bool primary)
    {
        const string endpoint = "localhost:53001";
        var target = ModelReference.Remote(primary ? $"Data Source={endpoint};Application Name=private-client" : endpoint, "Sandbox");
        var provider = new MirrorProvider();
        await using var shared = await Shared.StartAsync(remote: provider, decorate: primary
            ? local => new TestLiveSession(local, target, new MirrorSession(target, 1, provider))
            : null);
        await using var editor = await shared.ConnectAsync("editor");
        if (!primary)
            shared.Host.Opener.SetWorkspaceMirror(new ModelReference(shared.ModelPath), target);
        var status = (await editor.RequestAsync("session.status"))["result"]!["data"]!;
        var reviewed = status["dataTarget"]!.DeepClone();
        Assert.Equal(endpoint, (string?)reviewed["server"]);
        Assert.DoesNotContain("private-client", status.ToJsonString());
        var query = new JsonObject { ["query"] = "EVALUATE {1}", ["maxRows"] = 50 };
        var missing = await editor.RequestAsync("query.profile", query.DeepClone().AsObject());
        Assert.Equal(-32602, (int?)missing["error"]?["code"]);
        var profile = query.DeepClone().AsObject();
        profile["expectedTarget"] = reviewed.DeepClone();
        profile["expectedTarget"]!["database"] = "Different";
        var changed = await editor.RequestAsync("query.profile", profile.DeepClone().AsObject());
        Assert.Equal("TOMIX_CONFIRMATION_REQUIRED", (string?)changed["error"]?["data"]?["code"]);
        profile["expectedTarget"] = reviewed;
        var extra = profile.DeepClone().AsObject();
        extra["clearCache"] = true;
        var invalid = await editor.RequestAsync("query.profile", extra);
        Assert.Equal(-32602, (int?)invalid["error"]?["code"]);
        Assert.Null(provider.LastQuery);

        var measured = await editor.RequestAsync("query.profile", profile.DeepClone().AsObject());
        var data = measured["result"]!["data"]!;
        Assert.Equal(endpoint, (string?)data["server"]);
        Assert.Equal(21L, (long?)data["timings"]?["totalMs"]);
        Assert.Equal(3, (int?)data["timings"]?["storageEngineQueryCount"]);
        Assert.Equal(1, (int?)data["rowCount"]);
        Assert.True(provider.LastQuery!.Trace);
        Assert.False(provider.LastQuery.ClearCache);
        Assert.Equal(1, provider.LastQuery.Runs);
        Assert.Equal(50, provider.LastQuery.MaxRows);
        Assert.False(provider.RawTraceRequested);

        provider.TraceError = "No trace permission";
        var denied = await editor.RequestAsync("query.profile", profile);
        Assert.Equal("TOMIX_QUERY_TRACE_UNAVAILABLE", (string?)denied["result"]?["diagnostics"]?[0]?["code"]);
        Assert.Equal(1, (int?)denied["result"]?["data"]?["rowCount"]);
        Assert.Null(denied["result"]?["data"]?["timings"]);
        var normal = await editor.RequestAsync("query.run", query);
        Assert.Null(normal["result"]?["data"]?["timings"]);
        Assert.Equal(endpoint, (string?)normal["result"]?["data"]?["server"]);
        Assert.False(provider.LastQuery.Trace);
        var after = (await editor.RequestAsync("session.status"))["result"]!["data"]!;
        Assert.Equal((long?)status["version"], (long?)after["version"]);
        Assert.Equal((int?)status["undoSteps"], (int?)after["undoSteps"]);
    }

    private sealed class RecordingAnalyzer : IVertipaqAnalyzer
    {
        public ModelReference? Target { get; private set; }

        public Task<VertipaqModelStats> AnalyzeAsync(ModelReference model, CancellationToken cancellationToken)
        {
            Target = model;
            return Task.FromResult(new VertipaqModelStats("Sandbox", "private connection", null, 1024, 1, 0, 12,
                [new VertipaqTableStats("Sales", 12, 1024, 1024, 1024, 0, 0, 0, 0, 100, 0, 1, 1, true)], [], [], []));
        }

        public Task<VertipaqModelStats> ImportAsync(string vpaxPath, CancellationToken cancellationToken)
            => throw new InvalidOperationException("The session cannot import a metrics file.");

        public Task<VertipaqExportResult> ExportAsync(ModelReference model, string vpaxPath, bool obfuscate,
            string? dictionaryPath, CancellationToken cancellationToken)
            => throw new InvalidOperationException("The session cannot export a metrics file.");
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Refresh_RequiresTheSameSavedTableIdentity(bool primary)
    {
        var target = ModelReference.Remote(ModelReference.NormalizeEndpoint("Design"), "Sandbox");
        var provider = new MirrorProvider();
        await using var shared = await Shared.StartAsync(remote: provider, decorate: primary
            ? local => new TestLiveSession(local, target, new MirrorSession(target, 1, provider))
            : null);
        await using var editor = await shared.ConnectAsync("editor");
        if (!primary)
            await editor.RequestAsync("workspace.configure", new JsonObject
            {
                ["enabled"] = true,
                ["server"] = "Design",
                ["database"] = "Sandbox",
                ["overwrite"] = true
            });
        var before = (await editor.RequestAsync("session.status"))["result"]!["data"]!;
        var reviewed = before["dataTarget"]!;
        async Task Rename(string from, string to)
        {
            var edit = await editor.RequestAsync("object.set", new JsonObject
            {
                ["path"] = from,
                ["set"] = new JsonObject { ["name"] = to }
            });
            Assert.NotNull(edit["result"]);
        }
        async Task RefreshBlocked(string name)
        {
            var reply = await editor.RequestAsync("data.refresh", new JsonObject
            {
                ["table"] = name,
                ["expectedTarget"] = reviewed.DeepClone()
            });
            Assert.Equal("TOMIX_CONFIRMATION_REQUIRED", (string?)reply["error"]?["data"]?["code"]);
            Assert.Empty(provider.Refreshes);
        }

        await Rename("Sales", "Revenue");
        await RefreshBlocked("Revenue");
        await RefreshBlocked("Sales");
        await Rename("Customers", "Sales");
        await Rename("Revenue", "Customers");
        await RefreshBlocked("Sales");
        await RefreshBlocked("Customers");
        var status = (await editor.RequestAsync("session.status"))["result"]!["data"]!;
        Assert.Equal(["Customers", "Sales"], status["unsavedTables"]!.AsArray().Select(t => (string?)t).Order());
        for (var i = 0; i < 3; i++)
            await editor.RequestAsync("session.undo");
        var restored = (await editor.RequestAsync("session.status"))["result"]!["data"]!;
        Assert.Null(restored["unsavedTables"]);
        var stale = await editor.RequestAsync("data.refresh", new JsonObject
        {
            ["table"] = "Sales",
            ["expectedTableId"] = "odeadbeef",
            ["expectedTarget"] = reviewed.DeepClone()
        });
        Assert.Equal("TOMIX_CONFIRMATION_REQUIRED", (string?)stale["error"]?["data"]?["code"]);
        Assert.Empty(provider.Refreshes);
        var ok = await editor.RequestAsync("data.refresh", new JsonObject
        {
            ["table"] = "Sales",
            ["expectedTarget"] = reviewed.DeepClone()
        });
        Assert.NotNull(ok["result"]);
        Assert.Single(provider.Refreshes);
    }

    [Theory]
    [InlineData(true, "data.refresh", "Sales")]
    [InlineData(false, "data.refresh", "Sales")]
    [InlineData(true, "model.refresh", null)]
    [InlineData(false, "model.refresh", null)]
    public async Task Refresh_ProcessesTheReviewedServerScope_AndPreservesDrafts(bool primary, string method, string? table)
    {
        var target = ModelReference.Remote(ModelReference.NormalizeEndpoint("Design"), "Sandbox");
        var provider = new MirrorProvider();
        await using var shared = await Shared.StartAsync(remote: provider, decorate: primary
            ? local => new TestLiveSession(local, target, new MirrorSession(target, 1, provider))
            : null);
        await using var editor = await shared.ConnectAsync("editor");
        var refresh = new JsonObject();
        if (table is not null)
            refresh["table"] = table;
        var withoutTarget = await editor.RequestAsync(method, refresh.DeepClone().AsObject());
        Assert.Equal(-32602, (int?)withoutTarget["error"]?["code"]);
        if (!primary)
        {
            refresh["expectedTarget"] = new JsonObject { ["server"] = target.Value, ["database"] = target.Database };
            var local = await editor.RequestAsync(method, refresh.DeepClone().AsObject());
            Assert.Equal("TOMIX_REFRESH_NO_REMOTE_TARGET", (string?)local["error"]?["data"]?["code"]);
            await editor.RequestAsync("workspace.configure", new JsonObject
            {
                ["enabled"] = true,
                ["server"] = "Design",
                ["database"] = "Sandbox",
                ["overwrite"] = true
            });
        }
        await editor.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/Draft", ["type"] = "Measure", ["expression"] = "1" });
        var before = (await editor.RequestAsync("session.status"))["result"]!["data"]!;
        Assert.True((bool?)before["dirty"]);
        var reviewed = before["dataTarget"]!.AsObject();
        Assert.Equal(target.Value, (string?)reviewed["server"]);
        Assert.Equal(target.Database, (string?)reviewed["database"]);

        // Omitting a table must never escalate a table refresh to a whole-model operation.
        // Likewise, a table restriction accidentally sent to model.refresh must not be ignored.
        var wrongScope = new JsonObject { ["expectedTarget"] = reviewed.DeepClone() };
        if (table is null)
            wrongScope["table"] = "Sales";
        var invalid = await editor.RequestAsync(method, wrongScope);
        Assert.Equal(-32602, (int?)invalid["error"]?["code"]);
        refresh["expectedTarget"] = new JsonObject { ["server"] = target.Value, ["database"] = "Other" };
        var wrong = await editor.RequestAsync(method, refresh.DeepClone().AsObject());
        Assert.Equal("TOMIX_CONFIRMATION_REQUIRED", (string?)wrong["error"]?["data"]?["code"]);
        Assert.Empty(provider.Refreshes);
        var opens = provider.OpenCount;
        refresh["expectedTarget"] = reviewed.DeepClone();
        var result = (await editor.RequestAsync(method, refresh))["result"]?["data"];
        Assert.Equal(target.Value, (string?)result?["server"]);
        Assert.Equal(target.Database, (string?)result?["database"]);
        Assert.Equal("full", (string?)result?["refreshType"]);
        var call = Assert.Single(provider.Refreshes);
        Assert.Equal(table is null ? [] : new[] { table }, call.Tables ?? []);
        Assert.Empty(call.Partitions ?? []);
        Assert.True(call.ApplyRefreshPolicy);
        Assert.Equal("full", call.RefreshType);
        Assert.Equal("Sandbox", call.Database);
        Assert.Equal(opens + (primary ? 0 : 1), provider.OpenCount);
        var after = (await editor.RequestAsync("session.status"))["result"]!["data"]!;
        Assert.True(JsonNode.DeepEquals(before, after));
        Assert.DoesNotContain("measure Draft", File.ReadAllText(Path.Combine(shared.ModelPath, "tables", "Sales.tmdl")));
    }

    [Fact]
    public async Task ModelRefresh_OnServerOpenedWithoutCatalog_ProcessesTheDisplayedDatabase()
    {
        var server = ModelReference.Remote("localhost:12345");
        var provider = new MirrorProvider();
        await using var shared = await Shared.StartAsync(remote: provider, decorate: local =>
            new TestLiveSession(local, server, new MirrorSession(server, 1, provider)));
        await using var editor = await shared.ConnectAsync("editor");
        var target = (await editor.RequestAsync("session.status"))["result"]!["data"]!["dataTarget"]!;
        var database = (string?)target["database"];
        Assert.False(string.IsNullOrWhiteSpace(database));

        var response = await editor.RequestAsync("model.refresh", new JsonObject { ["expectedTarget"] = target.DeepClone() });

        Assert.Equal(database, (string?)response["result"]?["data"]?["database"]);
        Assert.Equal(database, Assert.Single(provider.Refreshes).Database);
        Assert.Equal(0, provider.OpenCount);
    }

    [Theory]
    [InlineData(true, "model.refresh")]
    [InlineData(false, "model.refresh")]
    [InlineData(true, "data.refresh")]
    [InlineData(false, "data.refresh")]
    public async Task Refresh_StreamsProgressToItsRequester_AndCancelsTheRunningProvider(bool primary, string method)
    {
        var target = ModelReference.Remote(ModelReference.NormalizeEndpoint("Design"), "Sandbox");
        var reported = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var finish = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var provider = new MirrorProvider
        {
            DuringRefresh = (progress, token) =>
            {
                progress?.Report(new RefreshProgress("Sales", 0, "query", false, "Q1"));
                progress?.Report(new RefreshProgress("Products", 25, "read", false));
                progress?.Report(new RefreshProgress("Sales", 150, "done", true, "Q1"));
                progress?.Report(new RefreshProgress("", null, "commit", true));
                reported.TrySetResult(progress is not null);
                return finish.Task.WaitAsync(token);
            }
        };
        await using var shared = await Shared.StartAsync(remote: provider, decorate: primary
            ? local => new TestLiveSession(local, target, new MirrorSession(target, 1, provider))
            : null);
        await using var editor = await shared.ConnectAsync("editor");
        await using var observer = await shared.ConnectAsync("observer");
        if (!primary)
        {
            var configured = await editor.RequestAsync("workspace.configure", new JsonObject
            {
                ["enabled"] = true,
                ["server"] = target.Value,
                ["database"] = target.Database,
                ["overwrite"] = true
            });
            Assert.NotNull(configured["result"]);
        }
        var reviewed = (await editor.RequestAsync("session.status"))["result"]!["data"]!["dataTarget"]!;
        JsonNode progressToken = primary ? JsonValue.Create("refresh-1") : JsonValue.Create(104);
        var request = new JsonObject { ["expectedTarget"] = reviewed.DeepClone(), ["progressToken"] = progressToken };
        if (method == "data.refresh") request["table"] = "Sales";
        var id = await editor.SendAsync(method, request);
        try
        {
            Assert.True(await reported.Task.WaitAsync(TimeSpan.FromSeconds(5)), "The refresh provider did not receive a progress listener.");
            var updates = await editor.NotificationsAsync("$/progress", 4);
            Assert.All(updates, update =>
            {
                Assert.True(JsonNode.DeepEquals(progressToken, update["token"]));
                Assert.False(string.IsNullOrWhiteSpace((string?)update["message"]));
            });
            Assert.Collection(updates.Select(update => update["refresh"]!.AsObject()),
                update => AssertUpdate(update, "Sales", "Q1", "query", 0, false),
                update => AssertUpdate(update, "Products", null, "read", 25, false),
                update => AssertUpdate(update, "Sales", "Q1", "done", 150, true),
                update => AssertUpdate(update, null, null, "commit", null, true));

            // The provider stays in WaitAsync until the request token reaches it.
            await editor.CancelAsync(id);
            var answer = await editor.AnswerAsync(id).WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Equal(-32800, (int?)answer["error"]?["code"]);
        }
        finally
        {
            finish.TrySetResult();
        }
        var afterCancel = (await editor.RequestAsync("session.status"))["result"]!["data"]!["dataTarget"];
        Assert.True(JsonNode.DeepEquals(reviewed, afterCancel));

        // A second client on the same host also uses refresh without opting in to progress.
        Assert.NotNull((await observer.RequestAsync("model.refresh", new JsonObject { ["expectedTarget"] = reviewed.DeepClone() }))["result"]);
        Assert.False(observer.Received("$/progress"));

        static void AssertUpdate(JsonObject update, string? table, string? partition, string phase, long? rows, bool completed)
        {
            Assert.Equal(table, (string?)update["table"]);
            Assert.Equal(partition, (string?)update["partition"]);
            Assert.Equal(phase, (string?)update["phase"]);
            Assert.Equal(rows, (long?)update["rowsRead"]);
            Assert.Equal(completed, (bool?)update["completed"]);
        }
    }

    // Keep the real TMDL primary and record what the one-shot deploy sends instead of opening XMLA.
    private sealed class RecordingPrimaryProvider : IModelProvider, ILiveModelProvider
    {
        private readonly TmdlModelProvider _provider = new();
        public List<ModelDeployRequest> Deployments { get; } = [];
        public List<ModelDeployRequest> Plans { get; } = [];
        public List<ModelSnapshot> Snapshots { get; } = [];
        public ModelSnapshot? Target { get; set; }
        public int DisposedSessions { get; private set; }
        public Exception? Failure { get; set; }
        public string? LocaleWarning { get; init; }
        public Func<CancellationToken, Task>? DuringDeploy { get; init; }
        public bool CanOpen(ModelReference reference) => _provider.CanOpen(reference);
        public Task<ILiveModelSession> OpenLiveAsync(ModelReference reference, CancellationToken token)
            => _provider.OpenLiveAsync(reference, token);
        public async Task<IModelSession> OpenAsync(ModelReference reference, CancellationToken token)
            => new RecordingSession(await _provider.OpenAsync(reference, token), this);

        private sealed class RecordingSession(IModelSession inner, RecordingPrimaryProvider recorder) : IModelSession, IModelDeploySession
        {
            public string SourcePath => inner.SourcePath;
            public ValueTask DisposeAsync()
            {
                recorder.DisposedSessions++;
                return inner.DisposeAsync();
            }
            public Task<ModelSummary> GetSummaryAsync(CancellationToken token) => inner.GetSummaryAsync(token);
            public Task<ModelSnapshot> GetSnapshotAsync(CancellationToken token) => inner.GetSnapshotAsync(token);
            public Task<string> GenerateScriptAsync(ModelDeployRequest request, CancellationToken token) => throw new NotSupportedException();
            public async Task<ModelDeployPlan> GeneratePlanAsync(ModelDeployRequest request, CancellationToken token)
            {
                recorder.Plans.Add(request);
                return new(recorder.Target is not null, recorder.Target, await inner.GetSnapshotAsync(token), request.Database);
            }
            public async Task<ModelDeployResult> DeployAsync(ModelDeployRequest request, CancellationToken token)
            {
                recorder.Deployments.Add(request);
                recorder.Snapshots.Add(await inner.GetSnapshotAsync(token));
                if (recorder.DuringDeploy is { } duringDeploy) await duringDeploy(token);
                if (recorder.Failure is { } failure) throw failure;
                return new ModelDeployResult(request.Server, request.Database!, "deployed", 10) { LocaleWarning = recorder.LocaleWarning };
            }
        }
    }

    private sealed class MirrorProvider(int rowCount = 1) : IModelProvider
    {
        public ModelQueryRequest? LastQuery { get; set; }
        public string? TraceError { get; set; }
        public bool RawTraceRequested { get; set; }
        public List<ModelRefreshRequest> Refreshes { get; } = [];
        public bool MissingDatabase { get; init; }
        public Func<IProgress<RefreshProgress>?, CancellationToken, Task>? DuringRefresh { get; init; }
        public int OpenCount { get; private set; }
        public bool CanOpen(ModelReference reference) => reference.IsRemote;
        public Task<IModelSession> OpenAsync(ModelReference reference, CancellationToken cancellationToken)
        {
            OpenCount++;
            if (MissingDatabase)
                throw new ModelConnectionException(ModelConnectionFailureKind.DatabaseNotFound, "Database not found.");
            return Task.FromResult<IModelSession>(new MirrorSession(reference, rowCount, this));
        }
    }

    private sealed class MirrorSession(ModelReference target, int rowCount, MirrorProvider provider) : IModelSession, IModelQuerySession, IModelRefreshSession
    {
        public async Task<ModelRefreshResult> RefreshAsync(ModelRefreshRequest request, IProgress<RefreshProgress>? progress, TextWriter? traceWriter, CancellationToken cancellationToken)
        {
            provider.Refreshes.Add(request);
            if (provider.DuringRefresh is { } duringRefresh)
                await duringRefresh(progress, cancellationToken);
            return new ModelRefreshResult(target.Value, target.Database ?? request.Database!, request.RefreshType, 42, [], null);
        }
        public string GenerateRefreshScript(ModelRefreshRequest request) => throw new NotSupportedException();
        public string SourcePath => target.Value;
        public Task<ModelSummary> GetSummaryAsync(CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<ModelSnapshot> GetSnapshotAsync(CancellationToken cancellationToken) => Task.FromResult(new ModelSnapshot("Sandbox", 1600, []));
        public Task<ModelQueryResult> ExecuteQueryAsync(ModelQueryRequest request, TextWriter? traceWriter, CancellationToken cancellationToken)
        {
            provider.LastQuery = request;
            provider.RawTraceRequested = traceWriter is not null;
            var count = Math.Min(rowCount, request.MaxRows ?? rowCount);
            return Task.FromResult(new ModelQueryResult(target.Value, target.Database!, [new QueryColumn("value", "int64")],
                [.. Enumerable.Range(1, count).Select(i => (IReadOnlyList<object?>)[(long)i])], count < rowCount, 1,
                Runs: request.Trace && provider.TraceError is null
                    ? [new QueryRun(1, false, 24, new QueryTimings(21, 18, 12, 9, 6, 3, 1))] : null,
                TraceError: request.Trace ? provider.TraceError : null));
        }
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    [Fact]
    public async Task AnOpenTransaction_HoldsOtherClientsEdits_UntilItCommits()
    {
        await using var shared = await Shared.StartAsync();
        await using var web = await shared.ConnectAsync("web");
        await using var agent = await shared.ConnectAsync("agent");

        await web.RequestAsync("transaction.begin", new JsonObject { ["label"] = "review" });
        await web.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/A", ["type"] = "Measure", ["expression"] = "1" });
        var held = agent.SendAsync("object.add", new JsonObject { ["path"] = "Sales/B", ["type"] = "Measure", ["expression"] = "2" });
        var status = await shared.StatusAsync();
        await web.RequestAsync("transaction.commit");
        var answered = await agent.AnswerAsync(await held);

        Assert.Equal("web-1", (string?)status["transaction"]!["client"]);
        Assert.Equal("review", (string?)status["transaction"]!["label"]);
        Assert.NotNull(answered["result"]);
        var batches = await agent.NotificationsAsync("model.changed", count: 2);
        Assert.Equal(["web-1", "agent-1"], batches.Select(batch => (string?)batch["origin"]!["client"]));
        Assert.True((long)batches[1]["version"]! > (long)batches[0]["version"]!);
    }

    [Fact]
    public async Task AClientThatLeaves_HasItsTransactionRolledBack_AndTheOthersKeepTheSession()
    {
        await using var shared = await Shared.StartAsync();
        await using var agent = await shared.ConnectAsync("agent");
        await using (var web = await shared.ConnectAsync("web"))
        {
            await web.RequestAsync("transaction.begin");
            await web.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/A", ["type"] = "Measure", ["expression"] = "1" });
        }

        var closed = await agent.NotificationAsync("transaction.closed");
        var get = await agent.RequestAsync("object.get", new JsonObject { ["path"] = "Sales/A" });

        Assert.Equal("rolledBack", (string?)closed["outcome"]);
        Assert.Equal("TOMIX_OBJECT_NOT_FOUND", (string?)get["error"]!["data"]!["code"]);
        Assert.Equal(["agent-1"], (await shared.StatusAsync())["clients"]!.AsArray().Select(id => (string?)id));
    }

    [Theory]
    [InlineData("session.open")]
    [InlineData("session.close")]
    public async Task OpeningOrClosing_WhileOthersAreConnected_IsRefused(string method)
    {
        await using var shared = await Shared.StartAsync();
        await using var web = await shared.ConnectAsync("web");
        await using var agent = await shared.ConnectAsync("agent");

        var answer = await agent.RequestAsync(method, method == "session.open"
            ? new JsonObject { ["model"] = shared.ModelPath }
            : new JsonObject { ["discard"] = true });

        Assert.Equal("TOMIX_SESSION_IN_USE", (string?)answer["error"]!["data"]!["code"]);
        Assert.NotNull((await web.RequestAsync("session.status"))["result"]);
    }

    [Fact]
    public async Task Status_ReportsTheSession_ItsClients_AndTheLastChange()
    {
        await using var shared = await Shared.StartAsync();
        var before = await shared.StatusAsync();
        await using var agent = await shared.ConnectAsync("agent");
        await agent.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/A", ["type"] = "Measure", ["expression"] = "1" });
        var after = await shared.StatusAsync();

        Assert.Equal(
            ["protocolVersion", "model", "state", "dirty", "version", "undoSteps", "redoSteps", "canReload", "sourceUnavailable", "transaction", "clients", "lastChange"],
            after.Select(pair => pair.Key));
        Assert.Equal("clean", (string?)before["state"]);
        Assert.Null(before["lastChange"]);
        Assert.Equal("dirty", (string?)after["state"]);
        Assert.Equal(true, (bool?)after["dirty"]);
        Assert.Equal(1, (int?)after["undoSteps"]);
        Assert.Equal(true, (bool?)after["canReload"]);
        Assert.Equal(false, (bool?)after["sourceUnavailable"]);
        Assert.Null(after["transaction"]);
        Assert.Equal("agent-1", (string?)after["lastChange"]!["client"]);
        Assert.Equal((long?)after["version"], (long?)after["lastChange"]!["version"]);
    }

    [Fact]
    public async Task Status_FollowsTheServerGoingAway_ThoughNoSessionStateChanges()
    {
        var model = SampleModel.CopyToTemp();
        try
        {
            var services = TestServices.Create();
            var opener = new SessionOpener(Providers, services.State, services.Staging);
            var (opened, failure) = await opener.TryOpenAsync(opener.Resolve(model.Path, null, null), showSpinner: false, CancellationToken.None);
            Assert.True(opened is not null, failure?.Message);
            await using var session = new TestLiveSession(opened);
            var host = new SessionHost((_, _) => new RootCommand(), opener, TextWriter.Null, session);

            Assert.Equal(false, (bool?)JsonNode.Parse(host.Status)!["sourceUnavailable"]);
            session.SourceUnavailable = true;
            Assert.Equal(true, (bool?)JsonNode.Parse(host.Status)!["sourceUnavailable"]);
            session.SourceUnavailable = false;
            Assert.Equal(false, (bool?)JsonNode.Parse(host.Status)!["sourceUnavailable"]);
        }
        finally
        {
            model.Dispose();
        }
    }

    [Fact]
    public async Task Diagnostics_FollowEdits_ForTheClientsThatAskForThem()
    {
        await using var shared = await Shared.StartAsync();
        await using var web = await shared.ConnectAsync("web", new JsonObject { ["diagnostics"] = true });
        await using var agent = await shared.ConnectAsync("agent");
        await web.NotificationAsync("diagnostics.updated");

        await agent.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/Broken", ["type"] = "Measure", ["expression"] = "SUM(" });
        var version = (long)(await web.NotificationAsync("model.changed"))["version"]!;
        var broken = await DiagnosticsAtAsync(web, version);
        var check = await web.RequestAsync("dax.check");
        await agent.RequestAsync("object.set", new JsonObject { ["path"] = "Sales/Broken", ["set"] = new JsonObject { ["expression"] = "1" } });
        var fixedAt = (long)(await web.NotificationsAsync("model.changed", count: 2))[1]["version"]!;
        await DiagnosticsAtAsync(web, fixedAt);
        var fixedCheck = await web.RequestAsync("dax.check");

        Assert.Equal(version, (long)broken["version"]!);
        Assert.Equal(version, (long)check["result"]!["version"]!);
        Assert.Equal(false, (bool?)check["result"]!["data"]!["valid"]);
        Assert.Contains("Broken", check["result"]!["data"]!["errors"]!.ToJsonString());
        Assert.Equal(true, (bool?)fixedCheck["result"]!["data"]!["valid"]);
        Assert.False(agent.Received("diagnostics.updated"));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Diagnostics_AnswerDaxCheckAndBpaRun_FromTheRecompute_AndRunBpaOnlyWhenAsked(bool bpa)
    {
        await using var shared = await Shared.StartAsync();
        await using var web = await shared.ConnectAsync("web", new JsonObject { ["diagnostics"] = new JsonObject { ["bpa"] = bpa } });
        await web.NotificationAsync("diagnostics.updated");
        var session = shared.Host.Session!;

        var daxCheck = shared.Host.Diagnostics.Answer("dax.check", session);
        var bpaRun = shared.Host.Diagnostics.Answer("bpa.run", session);
        var answered = await web.RequestAsync("dax.check");
        var fresh = await web.RequestAsync("dax.check", new JsonObject { ["noWarnings"] = true });

        Assert.NotNull(daxCheck);
        Assert.Equal(bpa, bpaRun is not null);
        Assert.Equal(daxCheck.ToJsonString(), answered["result"]!.ToJsonString());
        Assert.Empty(fresh["result"]!["data"]!["warnings"]!.AsArray());
    }

    [Fact]
    public async Task Diagnostics_WaitForEditsToSettle_ThenRecomputeOnce()
    {
        var time = new ManualTime();
        await using var shared = await Shared.StartAsync(time);
        await using var web = await shared.ConnectAsync("web", new JsonObject { ["diagnostics"] = true });
        time.Advance(DerivedState.DefaultDelay);
        await web.NotificationAsync("diagnostics.updated");
        var before = shared.Host.Diagnostics.Recomputes;

        await web.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/A", ["type"] = "Measure", ["expression"] = "1" });
        time.Advance(TimeSpan.FromMilliseconds(200));
        await web.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/B", ["type"] = "Measure", ["expression"] = "2" });
        time.Advance(TimeSpan.FromMilliseconds(200));
        var whileEditing = shared.Host.Diagnostics.Recomputes;
        time.Advance(TimeSpan.FromMilliseconds(50));
        var updated = (await web.NotificationsAsync("diagnostics.updated", count: 2))[1];

        Assert.Equal(before, whileEditing);
        Assert.Equal(before + 1, shared.Host.Diagnostics.Recomputes);
        Assert.Equal(shared.Host.Session!.Version, (long)updated["version"]!);
    }

    [Fact]
    public async Task Analysis_ReadsTheLastCommittedVersion_WithoutWaitingForAnotherClientsTransaction()
    {
        await using var shared = await Shared.StartAsync();
        await using var web = await shared.ConnectAsync("web");
        await using var agent = await shared.ConnectAsync("agent");
        var committed = shared.Host.Session!.Version;

        await web.RequestAsync("transaction.begin");
        JsonObject check, deps, own;
        try
        {
            await web.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/Broken", ["type"] = "Measure", ["expression"] = "SUM(" });
            check = await agent.RequestAsync("dax.check").WaitAsync(TimeSpan.FromSeconds(10));
            deps = await agent.RequestAsync("deps.get", new JsonObject { ["path"] = "Sales/Broken" }).WaitAsync(TimeSpan.FromSeconds(10));
            own = await web.RequestAsync("dax.check");
        }
        finally
        {
            // Lets a read that waited for the transaction finish, so a failure does not hang.
            await web.RequestAsync("transaction.rollback");
        }

        Assert.Equal(committed, (long)check["result"]!["version"]!);
        Assert.Equal(true, (bool?)check["result"]!["data"]!["valid"]);
        Assert.Equal("TOMIX_OBJECT_NOT_FOUND", (string?)deps["error"]!["data"]!["code"]);
        Assert.Equal(false, (bool?)own["result"]!["data"]!["valid"]);
    }

    [Theory]
    [InlineData("\"yes\"")]
    [InlineData("1")]
    public async Task Initialize_RefusesDiagnosticsThatAreNotTrueFalseOrAnObject(string value)
    {
        await using var shared = await Shared.StartAsync();
        await using var web = await shared.ConnectAsync("web", new JsonObject { ["diagnostics"] = JsonNode.Parse(value) });

        Assert.Equal(-32602, (int?)web.Initialized!["error"]!["code"]);
        Assert.Contains("capabilities.diagnostics", (string?)web.Initialized!["error"]!["message"]);
    }

    /// <summary>The <c>diagnostics.updated</c> for <paramref name="version"/>, skipping earlier ones.</summary>
    private static async Task<JsonObject> DiagnosticsAtAsync(Client client, long version)
    {
        for (var count = 1; ; count++)
        {
            var updates = await client.NotificationsAsync("diagnostics.updated", count);
            if ((long)updates[^1]["version"]! >= version)
                return updates[^1];
        }
    }

    /// <summary>A clock the test moves by hand; a timer fires when the clock passes its due time.</summary>
    private sealed class ManualTime : TimeProvider
    {
        private readonly Lock _sync = new();
        private readonly List<ManualTimer> _timers = [];
        private DateTimeOffset _now = DateTimeOffset.UtcNow;

        public override DateTimeOffset GetUtcNow()
        {
            lock (_sync)
                return _now;
        }

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            var timer = new ManualTimer(this, callback, state);
            lock (_sync)
                _timers.Add(timer);
            timer.Change(dueTime, period);
            return timer;
        }

        public void Advance(TimeSpan by)
        {
            List<ManualTimer> due;
            lock (_sync)
            {
                _now += by;
                due = [.. _timers.Where(timer => timer.Due is { } at && at <= _now)];
                foreach (var timer in due)
                    timer.Due = null;
            }

            foreach (var timer in due)
                timer.Fire();
        }

        private sealed class ManualTimer(ManualTime time, TimerCallback callback, object? state) : ITimer
        {
            public DateTimeOffset? Due { get; set; }

            public bool Change(TimeSpan dueTime, TimeSpan period)
            {
                lock (time._sync)
                    Due = dueTime == Timeout.InfiniteTimeSpan ? null : time._now + dueTime;
                return true;
            }

            public void Fire() => callback(state);

            public void Dispose()
            {
                lock (time._sync)
                    time._timers.Remove(this);
            }

            public ValueTask DisposeAsync()
            {
                Dispose();
                return ValueTask.CompletedTask;
            }
        }
    }

    /// <summary>Wraps the real sample session, optionally exposing the test server's refresh capability.</summary>
    private sealed class TestLiveSession(ILiveModelSession inner, ModelReference? target = null, IModelSession? serverView = null) : ILiveModelSession
    {
        public bool SourceUnavailable { get; set; }
        public ModelReference Reference => target ?? inner.Reference;
        public SessionState State => inner.State;
        public bool IsDirty => inner.IsDirty;
        public IReadOnlyDictionary<ObjectId, string>? SavedTableNames => inner.SavedTableNames;
        public long Version => inner.Version;
        public bool CanUndo => inner.CanUndo;
        public bool CanRedo => inner.CanRedo;
        public IReadOnlyList<LiveHistoryStep> History => inner.History;
        public bool CanReload => inner.CanReload;
        public string SourcePath => inner.SourcePath;

        public event EventHandler<ModelChangeBatch>? Changed
        {
            add => inner.Changed += value;
            remove => inner.Changed -= value;
        }

        public event EventHandler<SessionStateChange>? StateChanged
        {
            add => inner.StateChanged += value;
            remove => inner.StateChanged -= value;
        }

        public Task<LiveModelSnapshot> GetLiveSnapshotAsync(CancellationToken cancellationToken) => inner.GetLiveSnapshotAsync(cancellationToken);
        public Task<ILiveSessionLease> LeaseAsync(LiveLeaseOptions options, CancellationToken cancellationToken)
        {
            // Enter the lease flow on the caller's context so nested operations join it.
            var lease = inner.LeaseAsync(options, cancellationToken);
            return serverView is not null && options.Label is "data.refresh" or "model.refresh" or "query.run" or "query.profile"
                ? WrapAsync(lease, serverView) : lease;

            static async Task<ILiveSessionLease> WrapAsync(Task<ILiveSessionLease> pending, IModelSession view)
                => new ServerLease(await pending, view);
        }
        public Task<ILiveSessionLease> BeginTransactionAsync(LiveLeaseOptions options, CancellationToken cancellationToken) => inner.BeginTransactionAsync(options, cancellationToken);
        public Task<ModelChangeBatch?> UndoAsync(string? client, CancellationToken cancellationToken) => inner.UndoAsync(client, cancellationToken);
        public Task<ModelChangeBatch?> RedoAsync(string? client, CancellationToken cancellationToken) => inner.RedoAsync(client, cancellationToken);
        public Task<bool> CheckSourceAsync(CancellationToken cancellationToken) => inner.CheckSourceAsync(cancellationToken);
        public Task<ModelChangeBatch> ReloadAsync(string? client, CancellationToken cancellationToken) => inner.ReloadAsync(client, cancellationToken);
        public Task<ModelSummary> GetSummaryAsync(CancellationToken cancellationToken) => inner.GetSummaryAsync(cancellationToken);
        public Task<ModelSnapshot> GetSnapshotAsync(CancellationToken cancellationToken) => inner.GetSnapshotAsync(cancellationToken);
        public ValueTask DisposeAsync() => inner.DisposeAsync();
    }

    private sealed class ServerLease(ILiveSessionLease inner, IModelSession view) : ILiveSessionLease
    {
        public IModelSession Session => view;
        public string Transaction => inner.Transaction;
        public long BaseVersion => inner.BaseVersion;
        public bool IsJoined => inner.IsJoined;
        public Task<ModelChangeBatch?> CommitAsync(CancellationToken cancellationToken) => inner.CommitAsync(cancellationToken);
        public Task RollbackAsync(CancellationToken cancellationToken) => inner.RollbackAsync(cancellationToken);
        public ValueTask DisposeAsync() => inner.DisposeAsync();
    }

    [Theory]
    [InlineData(null, null, HttpStatusCode.Unauthorized)]
    [InlineData("Bearer wrong", null, HttpStatusCode.Unauthorized)]
    [InlineData("Bearer {token}", null, HttpStatusCode.OK)]
    [InlineData(null, "?token={token}", HttpStatusCode.OK)]
    public async Task Status_NeedsTheToken(string? authorization, string? query, HttpStatusCode expected)
    {
        await using var shared = await Shared.StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/status" + query?.Replace("{token}", shared.Token, StringComparison.Ordinal));
        if (authorization is not null)
            request.Headers.TryAddWithoutValidation("Authorization", authorization.Replace("{token}", shared.Token, StringComparison.Ordinal));

        using var response = await shared.Http.SendAsync(request);

        Assert.Equal(expected, response.StatusCode);
        if (expected == HttpStatusCode.Unauthorized)
            Assert.Contains("TOMIX_UI_UNAUTHORIZED", await response.Content.ReadAsStringAsync());
    }

    [Theory]
    [InlineData("Host", "evil.example")]
    [InlineData("Host", "localhost:8080")]
    [InlineData("Origin", "http://evil.example")]
    [InlineData("Origin", "null")]
    public async Task Requests_NamingAnotherHostOrOrigin_AreRefused(string header, string value)
    {
        await using var shared = await Shared.StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/status");
        request.Headers.TryAddWithoutValidation("Authorization", $"Bearer {shared.Token}");
        if (header == "Host")
            request.Headers.Host = value;
        else
            request.Headers.TryAddWithoutValidation(header, value);

        using var response = await shared.Http.SendAsync(request);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Contains("TOMIX_UI_FORBIDDEN", await response.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task Requests_FromTheHostsOwnOrigin_AreAccepted()
    {
        await using var shared = await Shared.StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/status");
        request.Headers.TryAddWithoutValidation("Authorization", $"Bearer {shared.Token}");
        request.Headers.TryAddWithoutValidation("Origin", "http://localhost");

        using var response = await shared.Http.SendAsync(request);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task AWebSocket_WithoutTheToken_IsRefused()
    {
        await using var shared = await Shared.StartAsync();
        var client = shared.Server.CreateWebSocketClient();

        var refused = await Assert.ThrowsAnyAsync<Exception>(() => client.ConnectAsync(new Uri("ws://localhost/ws"), CancellationToken.None));

        Assert.Contains("401", refused.Message);
    }

    [Fact]
    public async Task ThePage_IsServed_WithItsScriptUnderAFreshNonce_AndNoReferrer()
    {
        await using var shared = await Shared.StartAsync();

        using var response = await shared.Http.GetAsync($"/?token={shared.Token}");
        using var again = await shared.Http.GetAsync($"/?token={shared.Token}");
        using var refused = await shared.Http.GetAsync("/");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("text/html", response.Content.Headers.ContentType?.MediaType);
        var policy = response.Headers.GetValues("Content-Security-Policy").Single();
        var nonce = System.Text.RegularExpressions.Regex.Match(policy, "script-src 'nonce-([^']+)'").Groups[1].Value;
        Assert.NotEmpty(nonce);
        Assert.Contains($"<script nonce=\"{nonce}\">", await response.Content.ReadAsStringAsync());
        Assert.DoesNotContain(nonce, again.Headers.GetValues("Content-Security-Policy").Single());
        Assert.Equal("no-referrer", response.Headers.GetValues("Referrer-Policy").Single());
        Assert.Equal(HttpStatusCode.Unauthorized, refused.StatusCode);
    }

    [Fact]
    public async Task EditorBundle_LoadsRelativeAssetsWithTheToken_AndKeepsTheSessionOrigin()
    {
        using var bundle = new TempDir();
        File.WriteAllText(Path.Combine(bundle.Path, "index.html"), "<title>Model editor</title>");
        Directory.CreateDirectory(Path.Combine(bundle.Path, "assets"));
        File.WriteAllText(Path.Combine(bundle.Path, "assets", "app.js"), "export {};");
        await using var shared = await Shared.StartAsync(webRoot: bundle.Path);
        var directory = $"/desktop/{shared.Token}/";

        using var page = await shared.Http.GetAsync($"/?token={shared.Token}");
        Assert.Equal(HttpStatusCode.Redirect, page.StatusCode);
        Assert.Equal(directory + "?token=" + shared.Token, page.Headers.Location?.OriginalString);
        using var editor = await shared.Http.GetAsync(directory);
        Assert.Contains("Model editor", await editor.Content.ReadAsStringAsync());
        Assert.Contains("script-src 'self'", editor.Headers.GetValues("Content-Security-Policy").Single());
        using var script = await shared.Http.GetAsync(directory + "assets/app.js");
        Assert.Equal("text/javascript", script.Content.Headers.ContentType?.MediaType);
        Assert.Equal("no-referrer", script.Headers.GetValues("Referrer-Policy").Single());
        using var refused = await shared.Http.GetAsync("/desktop/wrong/assets/app.js");
        Assert.Equal(HttpStatusCode.Unauthorized, refused.StatusCode);
        using var hidden = await shared.Http.GetAsync(directory + "assets/private.json");
        Assert.Equal(HttpStatusCode.NotFound, hidden.StatusCode);
    }

    [Fact]
    public async Task QueryRun_RejectsALocalModelAndInvalidLimits()
    {
        await using var shared = await Shared.StartAsync();
        await using var web = await shared.ConnectAsync("desktop");
        var parameters = new JsonObject { ["query"] = "EVALUATE ROW(\"n\", 1)", ["maxRows"] = 1 };
        var local = await web.RequestAsync("query.run", parameters);
        Assert.Equal("TOMIX_QUERY_NO_REMOTE_TARGET", (string?)local["error"]!["data"]!["code"]);

        parameters["maxRows"] = 0;
        var invalid = await web.RequestAsync("query.run", (JsonObject)parameters.DeepClone());
        Assert.Equal(-32602, (int?)invalid["error"]!["code"]);
    }

    [Fact]
    public async Task TheServeRelay_MakesAStdioClient_OneMoreClientOfTheSharedSession()
    {
        await using var shared = await Shared.StartAsync();
        await using var web = await shared.ConnectAsync("web");

        var relay = await shared.RelayAsync(
            ServeCommandTests.Initialize(),
            ServeCommandTests.Request(2, "object.add", new JsonObject { ["path"] = "Sales/Relayed", ["type"] = "Measure", ["expression"] = "1" }),
            ServeCommandTests.Request(3, "shutdown"),
            ServeCommandTests.Exit());

        Assert.Equal(0, relay.ExitCode);
        Assert.Equal("test-1", (string?)relay.Result(1)["clientId"]);
        Assert.Equal("Sales/Relayed", (string?)relay.Result(2)["data"]!["added"]);
        Assert.Single(relay.Notifications("model.changed"));
        var changed = await web.NotificationAsync("model.changed");
        Assert.Equal("test-1", (string?)changed["origin"]!["client"]);
    }

    [Fact]
    public async Task TheServeRelay_ExitsWithOne_OnExitWithoutShutdown()
    {
        await using var shared = await Shared.StartAsync();

        var relay = await shared.RelayAsync(ServeCommandTests.Initialize(), ServeCommandTests.Exit());

        Assert.Equal(1, relay.ExitCode);
    }

    [Fact]
    public async Task WhenTheRelaysInputEnds_ItsAnswersStillArrive_AndTheSessionStaysOpen()
    {
        await using var shared = await Shared.StartAsync();
        await using var web = await shared.ConnectAsync("web");

        var relay = await shared.RelayAsync(
            ServeCommandTests.Initialize(),
            ServeCommandTests.Request(2, "object.add", new JsonObject { ["path"] = "Sales/Kept", ["type"] = "Measure", ["expression"] = "1" }));

        Assert.Equal(0, relay.ExitCode);
        Assert.Equal("Sales/Kept", (string?)relay.Result(2)["data"]!["added"]);
        var status = await shared.StatusAsync();
        Assert.Equal("dirty", (string?)status["state"]);
        Assert.Equal(["web-1"], status["clients"]!.AsArray().Select(id => (string?)id));
    }

    [Fact]
    public async Task TxMcp_OnAModelTxUiHolds_JoinsItsSession_AndLeavesItOpen()
    {
        await using var shared = await Shared.StartAsync();
        await using var web = await shared.ConnectAsync("web");

        var run = await shared.McpAsync(
            shared.ModelPath,
            McpCommandTests.Initialize(name: "claude-code"),
            McpCommandTests.Call(2, "object_add", new JsonObject { ["path"] = "Sales/ByAgent", ["type"] = "Measure", ["expression"] = "1" }),
            McpCommandTests.Call(3, "session_status"));

        Assert.True(run.ExitCode == 0, run.Stderr);
        Assert.Equal("Sales/ByAgent", (string?)run.Tool(2)["data"]!["added"]);
        Assert.Equal(true, (bool?)run.Tool(3)["data"]!["dirty"]);
        var changed = await web.NotificationAsync("model.changed");
        Assert.Equal("claude-code-1", (string?)changed["origin"]!["client"]);
        var status = await shared.StatusAsync();
        Assert.Equal("dirty", (string?)status["state"]);
        Assert.Equal(["web-1"], status["clients"]!.AsArray().Select(id => (string?)id));
    }

    [Theory]
    [InlineData(1, 1, 1, false)]
    [InlineData(2, 1, 1, true)]
    [InlineData(1001, 1001, 1000, false)]
    public async Task McpQuery_ReturnsRowsAndSharesThemWithSubscribedEditors(int available, int limit, int previewCount, bool truncated)
    {
        await using var shared = await Shared.StartAsync(remote: new MirrorProvider(available));
        await using var editor = await shared.ConnectAsync("editor", new JsonObject { ["queryResults"] = true });
        await using var other = await shared.ConnectAsync("other");
        const string query = "EVALUATE ROW(\"value\", 1)";
        var target = new JsonObject { ["enabled"] = true, ["server"] = "Design", ["database"] = "Sandbox", ["overwrite"] = true };
        await editor.RequestAsync("workspace.configure", target);

        var local = await editor.RequestAsync("query.run", new JsonObject { ["query"] = query });
        Assert.NotNull(local["result"]);
        Assert.False(editor.Received("query.completed"));

        var run = await shared.McpAsync(shared.ModelPath, McpCommandTests.Initialize(name: "agent"),
            McpCommandTests.Call(2, "query_run", new JsonObject { ["query"] = query, ["maxRows"] = 0 }),
            McpCommandTests.Call(3, "query_run", new JsonObject { ["query"] = query, ["maxRows"] = limit }));
        Assert.Equal("TOMIX_MCP_INVALID_ARGUMENT", (string?)run.ToolError(2)["code"]);
        var result = run.Tool(3)["data"]!;
        Assert.Equal("Sandbox", (string?)result["database"]);
        Assert.Equal(limit, result["rows"]!.AsArray().Count);
        Assert.Equal(truncated, (bool?)result["truncated"]);
        var completed = await editor.NotificationAsync("query.completed");
        Assert.Equal("agent-1", (string?)completed["client"]);
        Assert.Equal(query, (string?)completed["query"]);
        var preview = completed["result"]!;
        Assert.Equal((string?)result["database"], (string?)preview["database"]);
        Assert.True(JsonNode.DeepEquals(result["columns"], preview["columns"]));
        Assert.Equal(previewCount, preview["rows"]!.AsArray().Count);
        Assert.Equal(previewCount, (int?)preview["rowCount"]);
        Assert.Equal(previewCount, (int)preview["rows"]![previewCount - 1]![0]!);
        Assert.Equal(truncated || limit > previewCount, (bool?)preview["truncated"]);
        await other.RequestAsync("session.status");
        Assert.False(other.Received("query.completed"));
        Assert.Equal("clean", (string?)(await shared.StatusAsync())["state"]);
    }

    [Fact]
    public async Task TxMcp_SessionOpen_OnAModelTxUiHolds_JoinsIt()
    {
        await using var shared = await Shared.StartAsync();
        await using var web = await shared.ConnectAsync("web");

        var run = await shared.McpAsync(
            null,
            McpCommandTests.Initialize(name: "agent"),
            McpCommandTests.Call(2, "session_open", new JsonObject { ["model"] = shared.ModelPath }),
            McpCommandTests.Call(3, "object_set", new JsonObject { ["path"] = "Sales/Amount", ["set"] = new JsonObject { ["description"] = "Net" } }));

        Assert.True(run.ExitCode == 0, run.Stderr);
        Assert.Equal(Path.GetFullPath(shared.ModelPath), (string?)run.Tool(2)["data"]!["source"]);
        var changed = await web.NotificationAsync("model.changed");
        Assert.Equal("agent-1", (string?)changed["origin"]!["client"]);
        Assert.Contains("joined the session tx ui holds", run.Stderr);
    }

    [Fact]
    public async Task ACommandOnTheLiveModel_RunsInTheSession_AsAnUndoStep_AndLeavesTheFilesAlone()
    {
        await using var shared = await Shared.StartAsync();
        await using var web = await shared.ConnectAsync("web");
        var onDisk = SnapshotFiles(shared.ModelPath);

        var run = await shared.RouteAsync("add", "Sales/Routed", "--type", "Measure", "--expression", "1");

        Assert.True(run.ExitCode == 0, run.Stderr);
        Assert.Contains("Sales/Routed", run.Stdout);
        var changed = await web.NotificationAsync("model.changed");
        Assert.Equal("tx add-1", (string?)changed["origin"]!["client"]);
        var status = await shared.StatusAsync();
        Assert.Equal("dirty", (string?)status["state"]);
        Assert.Equal(1, (int?)status["undoSteps"]);
        Assert.Equal(["web-1"], status["clients"]!.AsArray().Select(id => (string?)id));
        Assert.Equal(onDisk, SnapshotFiles(shared.ModelPath));
    }

    [Fact]
    public async Task ACommandOnTheLiveModel_SeesTheSessionsUnsavedEdits()
    {
        await using var shared = await Shared.StartAsync();
        await using var agent = await shared.ConnectAsync("agent");
        await agent.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/Unsaved", ["type"] = "Measure", ["expression"] = "1" });

        var run = await shared.RouteAsync("get", "Sales/Unsaved", "--output-format", "json");

        Assert.True(run.ExitCode == 0, run.Stderr);
        Assert.Contains("\"Sales/Unsaved\"", run.Stdout);
    }

    [Fact]
    public async Task ARoutedCommand_KeepsItsExitCodeAndError()
    {
        await using var shared = await Shared.StartAsync();

        var run = await shared.RouteAsync("get", "Sales/Missing", "--error-format", "json");

        Assert.Equal(1, run.ExitCode);
        Assert.Equal("TOMIX_OBJECT_NOT_FOUND", (string?)JsonNode.Parse(run.Stderr)!["code"]);
    }

    [Fact]
    public async Task ARoutedSave_WritesTheSession_AndTellsTheOtherClients()
    {
        await using var shared = await Shared.StartAsync();
        await using var web = await shared.ConnectAsync("web");
        await shared.RouteAsync("add", "Sales/SavedByRoute", "--type", "Measure", "--expression", "1");

        var run = await shared.RouteAsync("save");

        Assert.True(run.ExitCode == 0, run.Stderr);
        Assert.Equal(Path.GetFullPath(shared.ModelPath), (string?)(await web.NotificationAsync("session.saved"))["savedTo"]);
        Assert.Equal("clean", (string?)(await shared.StatusAsync())["state"]);
        Assert.Contains(
            Directory.EnumerateFiles(shared.ModelPath, "*.tmdl", SearchOption.AllDirectories),
            file => File.ReadAllText(file).Contains("SavedByRoute", StringComparison.Ordinal));
    }

    [Fact]
    public async Task ARoutedSave_ValidatesParameterEditsAgainstTheLiveModel_AndKeepsSettingsOnMirrorFailure()
    {
        await using var shared = await Shared.StartAsync(remote: new MirrorProvider(), modelName: "deploy-qa");
        await using var editor = await shared.ConnectAsync("editor");
        var primary = new ModelReference(shared.ModelPath);
        var mirror = ModelReference.Remote("powerbi://api.powerbi.com/v1.0/myorg/Design", "Sandbox");
        var settings = shared.Host.Opener.MirrorParameters;
        shared.Host.Opener.SetWorkspaceMirror(primary, mirror);
        settings.Write(primary, mirror, new Dictionary<string, string> { ["Environment"] = "previous" });
        var expressions = Path.Combine(shared.ModelPath, "expressions.tmdl");
        var before = File.ReadAllText(expressions);
        var edit = await editor.RequestAsync("object.set", new JsonObject
        {
            ["path"] = "Expressions/Environment",
            ["set"] = new JsonObject { ["expression"] = "false meta [IsParameterQuery=true, Type=\"Logical\"]" }
        });
        Assert.NotNull(edit["result"]);

        var invalid = await shared.RouteAsync("save", "--parameter", "Environment=staging", "--error-format", "json");
        Assert.Equal(2, invalid.ExitCode);
        Assert.Equal("TOMIX_MIRROR_PARAMETER_INVALID", (string?)JsonNode.Parse(invalid.Stderr)!["code"]);
        Assert.Equal(before, File.ReadAllText(expressions));

        // The local provider has no token for this mirror. It saves the draft and reports
        // the failed sync without contacting XMLA or committing the proposed override.
        var synced = await shared.RouteAsync("save", "--parameter", "Environment=true", "--output-format", "json");
        Assert.Equal(1, synced.ExitCode);
        var sync = JsonNode.Parse(synced.Stdout)!["data"]!["sync"]!;
        Assert.Equal("failed", (string?)sync["status"]);
        Assert.Contains("Sandbox", (string?)sync["target"]);
        Assert.Contains("false meta", File.ReadAllText(expressions));
        Assert.Equal("previous", settings.Read(primary, mirror).Values["Environment"]);
    }

    [Fact]
    public async Task ADashValue_SendsTheCommandsStdin()
    {
        await using var shared = await Shared.StartAsync();
        await using var agent = await shared.ConnectAsync("agent");
        InputValueResolver.Stdin.Value = new StringReader("6 * 7\n");

        var run = await shared.RouteAsync("add", "Sales/Piped", "--type", "Measure", "--expression", "-");

        Assert.True(run.ExitCode == 0, run.Stderr);
        Assert.Equal("6 * 7", run.Routed!.Stdin);
        var get = await agent.RequestAsync("object.get", new JsonObject { ["path"] = "Sales/Piped" });
        Assert.Contains("6 * 7", get["result"]!["data"]!.ToJsonString());
    }

    [Fact]
    public async Task ARoutedCommand_NamesTheModelByItsFullPath()
    {
        await using var shared = await Shared.StartAsync();
        var full = Path.GetFullPath(shared.ModelPath);
        var relative = Path.GetRelativePath(Environment.CurrentDirectory, full);

        var named = shared.Plan("summary", relative)!;
        var unnamed = shared.Plan("summary")!;

        Assert.Equal(["summary", full], named.Args);
        Assert.Equal(["--model", full, "summary"], unnamed.Args);
    }

    [Theory]
    [InlineData("rm", "Sales/A", "Sales/B")]
    [InlineData("rm", "--from", "-")]
    public async Task ARemoveNamingTheModelLast_RoutesToItsSession(params string[] args)
    {
        await using var shared = await Shared.StartAsync();
        var full = Path.GetFullPath(shared.ModelPath);

        var routed = shared.Plan([.. args, shared.ModelPath]);

        // The trailing value is read as the model, so no --model from the active connection is added.
        Assert.NotNull(routed);
        Assert.DoesNotContain("--model", routed.Args);
        Assert.Equal(full, routed.Args[^1]);
    }

    [Theory]
    [InlineData("diff")]
    [InlineData("bpa", "rules", "list")]
    [InlineData("summary", "--recent", "1")]
    public void CommandsTheSessionDoesNotRun_RunOnTheirOwn(params string[] args)
    {
        using var model = SampleModel.CopyToTemp();
        using var live = new TempDir();
        var services = TestServices.Create();
        var registry = new LiveRegistry(live.Path, _ => true);
        using var _ = registry.Register(new LiveEntry(Path.GetFullPath(model.Path), Environment.ProcessId, 80, "token", DateTimeOffset.UtcNow));

        var routed = new LiveCommandRoute(registry, services.State).Plan(FullRoot(services).Parse([.. args, model.Path]));

        Assert.Null(routed);
    }

    [Fact]
    public void AModelNoSessionHolds_RunsOnItsOwn()
    {
        using var model = SampleModel.CopyToTemp();
        using var live = new TempDir();
        var services = TestServices.Create();

        var routed = new LiveCommandRoute(new LiveRegistry(live.Path, _ => true), services.State)
            .Plan(FullRoot(services).Parse(["set", "Sales/A", model.Path, "--set", "Description=x"]));

        Assert.Null(routed);
    }

    [Theory]
    [InlineData("connect")]
    [InlineData("undo")]
    public async Task CommandRun_RunsOnlyTheRoutedCommands(string command)
    {
        await using var shared = await Shared.StartAsync();
        await using var agent = await shared.ConnectAsync("agent");

        var answer = await agent.RequestAsync("command.run", new JsonObject { ["args"] = new JsonArray(command, shared.ModelPath) });

        Assert.Equal(-32602, (int?)answer["error"]!["code"]);
        Assert.Contains("cannot run through command.run", (string?)answer["error"]!["message"]);
    }

    [Fact]
    public async Task FilesChangedOnDisk_TurnTheSessionStale_ForEveryClient_AndASaveIsRefused()
    {
        await using var shared = await Shared.StartAsync();
        await using var web = await shared.ConnectAsync("web");
        await using var agent = await shared.ConnectAsync("agent");
        await agent.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/Mine", ["type"] = "Measure", ["expression"] = "1" });
        var theirs = EditSalesOnDisk(shared);

        var states = await web.NotificationsAsync("session.state", 2);
        var save = await agent.RequestAsync("session.save");

        Assert.Equal("stale", (string?)states[^1]["state"]);
        Assert.Equal("TOMIX_SESSION_STALE", (string?)save["error"]!["data"]!["code"]);
        Assert.Equal(theirs, File.ReadAllText(SalesFile(shared)));
    }

    [Fact]
    public async Task ASaveWithForce_KeepsTheSessionsVersion_OverTheFiles()
    {
        await using var shared = await Shared.StartAsync();
        await using var agent = await shared.ConnectAsync("agent");
        await agent.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/Mine", ["type"] = "Measure", ["expression"] = "1" });
        EditSalesOnDisk(shared);

        var save = await agent.RequestAsync("session.save", new JsonObject { ["force"] = true });

        Assert.NotNull(save["result"]);
        var sales = File.ReadAllText(SalesFile(shared));
        Assert.Contains("measure Mine = 1", sales);
        Assert.DoesNotContain("Theirs", sales);
        Assert.Equal("clean", (string?)(await shared.StatusAsync())["state"]);
    }

    [Fact]
    public async Task Reload_TakesTheFiles_AfterTheClientAgreesToDiscardItsChanges()
    {
        await using var shared = await Shared.StartAsync();
        await using var web = await shared.ConnectAsync("web");
        await using var agent = await shared.ConnectAsync("agent");
        await agent.RequestAsync("object.add", new JsonObject { ["path"] = "Sales/Mine", ["type"] = "Measure", ["expression"] = "1" });
        EditSalesOnDisk(shared);

        var refused = await web.RequestAsync("session.reload");
        var reloaded = await web.RequestAsync("session.reload", new JsonObject { ["discard"] = true });

        Assert.Equal("TOMIX_SESSION_DIRTY", (string?)refused["error"]!["data"]!["code"]);
        Assert.NotNull(reloaded["result"]);
        var changed = (await agent.NotificationsAsync("model.changed", 2))[^1];
        Assert.Equal("reload", (string?)changed["origin"]!["kind"]);
        Assert.Contains(changed["changes"]!.AsArray(), change => (string?)change!["path"] == "Sales/Theirs" && (string?)change["change"] == "added");
        Assert.Contains(changed["changes"]!.AsArray(), change => (string?)change!["path"] == "Sales/Mine" && (string?)change["change"] == "removed");
        var status = await shared.StatusAsync();
        Assert.Equal("clean", (string?)status["state"]);
        Assert.Equal(0, (int?)status["undoSteps"]);
    }

    [Fact]
    public async Task ARoutedSaveWithForce_OverwritesTheFiles()
    {
        await using var shared = await Shared.StartAsync();
        await shared.RouteAsync("add", "Sales/Mine", "--type", "Measure", "--expression", "1");
        EditSalesOnDisk(shared);

        var refused = await shared.RouteAsync("save", "--error-format", "json");
        var forced = await shared.RouteAsync("save", "--force");

        Assert.Equal(1, refused.ExitCode);
        Assert.Equal("TOMIX_SESSION_STALE", (string?)JsonNode.Parse(refused.Stderr)!["code"]);
        Assert.True(forced.ExitCode == 0, forced.Stderr);
        Assert.Contains("measure Mine = 1", File.ReadAllText(SalesFile(shared)));
    }

    private static string SalesFile(Shared shared) => Path.Combine(shared.ModelPath, "tables", "Sales.tmdl");

    /// <summary>Adds a measure to the Sales file, as another editor would; returns the file's new text.</summary>
    private static string EditSalesOnDisk(Shared shared)
    {
        var text = File.ReadAllText(SalesFile(shared)).Replace(
            "\tmeasure 'Total Sales' = SUM ( Sales[Amount] )",
            "\tmeasure 'Total Sales' = SUM ( Sales[Amount] )\n\n\tmeasure Theirs = 2");
        Assert.Contains("Theirs", text);
        File.WriteAllText(SalesFile(shared), text);
        return text;
    }

    private static Dictionary<string, string> SnapshotFiles(string folder)
        => Directory.EnumerateFiles(folder, "*", SearchOption.AllDirectories).ToDictionary(file => file, File.ReadAllText);

    private static System.CommandLine.RootCommand FullRoot(Tomix.App.AppServices services)
        => Program.BuildRootCommand(Providers, new CompositeExpressionFormatterClient([]), TestRoot.Version, services);

    private sealed record RouteRun(int ExitCode, string Stdout, string Stderr, LiveCommandRoute.Routed? Routed);

    /// <summary>A session on a copy of the sample model, shared through an in-memory test server.</summary>
    private sealed class Shared : IAsyncDisposable
    {
        private readonly TempDir _model;
        private readonly IDisposable _routing;
        private readonly SessionHost _host;
        private readonly UiHost _endpoint;
        private readonly Tomix.App.AppServices _services;
        private readonly TempDir _live = new();
        private readonly LiveRegistry _registry;
        private readonly IDisposable _registration;

        private Shared(TempDir model, IDisposable routing, SessionHost host, UiHost endpoint, string token, Tomix.App.AppServices services)
        {
            // As after 'tx connect': a command that names no model addresses this one.
            _services = services;
            _services.State.SaveCurrentSession(new Tomix.App.State.CliConnectionState(
                Server: null, Database: null, Model: model.Path, Auth: null, Local: true, Profile: null));
            _registry = new LiveRegistry(_live.Path, _ => true);
            _registration = _registry.Register(new LiveEntry(Path.GetFullPath(model.Path), Environment.ProcessId, 80, token, DateTimeOffset.UtcNow));
            _model = model;
            _routing = routing;
            _host = host;
            _endpoint = endpoint;
            Token = token;
            Server = endpoint.App.GetTestServer();
            Http = Server.CreateClient();
        }

        public string Token { get; }

        public TestServer Server { get; }

        public HttpClient Http { get; }

        public string ModelPath => _model.Path;

        public SessionHost Host => _host;

        /// <param name="time">The clock of the diagnostics delay; the real one when <c>null</c>.</param>
        /// <param name="webRoot">Optional built editor directory.</param>
        /// <param name="remote">Optional provider for a remote workspace mirror.</param>
        /// <param name="workspaces">Remote discovery catalog.</param>
        /// <param name="decorate">Optional server capabilities for the sample's live session.</param>
        public static async Task<Shared> StartAsync(TimeProvider? time = null, string? webRoot = null, IModelProvider? remote = null,
            IWorkspaceCatalog? workspaces = null, Func<ILiveModelSession, ILiveModelSession>? decorate = null,
            RecordingPrimaryProvider? primary = null, string modelName = SampleModel.DefaultName,
            IVertipaqAnalyzer? analyzer = null)
        {
            var model = SampleModel.CopyToTemp(modelName);
            var log = TextWriter.Synchronized(new StringWriter());
            var routing = ConsoleRouting.Install(log);
            var services = TestServices.Create();
            var formatter = new CompositeExpressionFormatterClient([new OfflineDaxFormatterClient()]);
            IReadOnlyList<IModelProvider> local = primary is null ? Providers : [primary, new TomFileModelProvider()];
            IReadOnlyList<IModelProvider> providers = remote is null ? local : [.. local, remote];
            var opener = new SessionOpener(providers, services.State, services.Staging,
                metrics: analyzer is null ? null : new VertipaqHandler(providers, analyzer, services.Mutations));
            var (session, failure) = await opener.TryOpenAsync(opener.Resolve(model.Path, null, null), showSpinner: false, CancellationToken.None);
            Assert.True(session is not null, failure?.Message);
            var host = new SessionHost(
                (scope, commands) => Program.BuildSessionRootCommand(scope, commands, providers, formatter, services, httpClient: null, workspaceCatalog: workspaces),
                opener,
                log,
                decorate?.Invoke(session) ?? session,
                time);
            var token = UiHost.NewToken();
            var endpoint = await WebEndpoint.StartAsync(host, "test", port: 80, token, CancellationToken.None, web => web.UseTestServer(), webRoot);
            return new Shared(model, routing, host, endpoint, token, services);
        }

        public async Task<Client> ConnectAsync(string name, JsonObject? capabilities = null)
        {
            var socket = await Server.CreateWebSocketClient().ConnectAsync(new Uri($"ws://localhost/ws?token={Token}"), CancellationToken.None);
            var client = new Client(socket);
            var parameters = new JsonObject
            {
                ["protocolVersion"] = "0",
                ["clientInfo"] = new JsonObject { ["name"] = name }
            };
            if (capabilities is not null)
                parameters["capabilities"] = capabilities;
            var initialized = await client.RequestAsync("initialize", parameters);
            client.ClientId = (string?)initialized["result"]?["clientId"];
            client.Initialized = initialized;
            return client;
        }

        /// <summary>Runs <c>tx serve</c>'s relay into the session, with <paramref name="frames"/> as its stdin.</summary>
        public async Task<ServeRun> RelayAsync(params string[] frames)
        {
            var socket = await Server.CreateWebSocketClient().ConnectAsync(new Uri($"ws://localhost/ws?token={Token}"), CancellationToken.None);
            using (socket)
            {
                using var input = new MemoryStream(Encoding.UTF8.GetBytes(string.Concat(frames)));
                using var output = new MemoryStream();
                var exitCode = await ServeRelay.RunAsync(new StreamChannel(input, output), new WebSocketChannel(socket), CancellationToken.None)
                    .WaitAsync(TimeSpan.FromSeconds(30));
                return new ServeRun(exitCode, "", "", ServeRun.ReadFrames(output.ToArray()));
            }
        }

        /// <summary>Runs <c>tx mcp</c>, with <paramref name="lines"/> as its stdin, where this session is the running tx ui.</summary>
        public async Task<McpRun> McpAsync(string? model, params string[] lines)
        {
            var root = FullRoot(_services);
            root.Subcommands.Remove(root.Subcommands.Single(command => command.Name == "mcp"));
            var formatter = new CompositeExpressionFormatterClient([new OfflineDaxFormatterClient()]);
            root.Subcommands.Add(new McpCommand(
                new SessionOpener(Providers, _services.State, _services.Staging),
                "test",
                (scope, commands) => Program.BuildSessionRootCommand(scope, commands, Providers, formatter, _services, httpClient: null),
                _registry,
                (_, cancellationToken) => Server.CreateWebSocketClient().ConnectAsync(new Uri($"ws://localhost/ws?token={Token}"), cancellationToken)).Build());

            using var input = new MemoryStream(Encoding.UTF8.GetBytes(string.Concat(lines)));
            using var output = new MemoryStream();
            using var logDir = new TempDir();
            var logPath = Path.Combine(logDir.Path, "mcp.log");
            McpCommand.TestStreams.Value = (input, output);
            try
            {
                string[] args = model is null ? ["mcp", "--log", logPath] : ["mcp", model, "--log", logPath];
                var exitCode = await root.Parse(args).InvokeAsync(
                    new System.CommandLine.InvocationConfiguration { EnableDefaultExceptionHandler = false, ProcessTerminationTimeout = null })
                    .WaitAsync(TimeSpan.FromSeconds(30));
                return new McpRun(exitCode, "", File.ReadAllText(logPath), McpRun.ReadLines(output.ToArray()));
            }
            finally
            {
                McpCommand.TestStreams.Value = null;
            }
        }

        /// <summary>What <c>tx</c> would send the session for <paramref name="args"/>.</summary>
        public LiveCommandRoute.Routed? Plan(params string[] args)
            => Route().Plan(FullRoot(_services).Parse(args));

        /// <summary>Runs <paramref name="args"/> as <c>tx</c> would while this session holds the model.</summary>
        public async Task<RouteRun> RouteAsync(params string[] args)
        {
            var parseResult = FullRoot(_services).Parse(args);
            var routed = Route().Plan(parseResult);
            Assert.NotNull(routed);
            var stdout = new StringWriter();
            var stderr = new StringWriter();
            var exitCode = await Route().RunAsync(routed, parseResult, stdout, stderr, CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(30));
            return new RouteRun(exitCode, stdout.ToString(), stderr.ToString(), routed);
        }

        private LiveCommandRoute Route()
            => new(_registry, _services.State, (_, cancellationToken) => Server.CreateWebSocketClient().ConnectAsync(new Uri($"ws://localhost/ws?token={Token}"), cancellationToken));

        public async Task<JsonObject> StatusAsync()
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, "/status");
            request.Headers.TryAddWithoutValidation("Authorization", $"Bearer {Token}");
            using var response = await Http.SendAsync(request);
            response.EnsureSuccessStatusCode();
            return JsonNode.Parse(await response.Content.ReadAsStringAsync())!.AsObject();
        }

        public async ValueTask DisposeAsync()
        {
            Http.Dispose();
            await _endpoint.DisposeAsync();
            await _host.CloseAsync();
            _routing.Dispose();
            _registration.Dispose();
            _live.Dispose();
            _model.Dispose();
        }
    }

    /// <summary>One protocol client on a WebSocket: requests by id, notifications kept in order.</summary>
    private sealed class Client(WebSocket socket) : IAsyncDisposable
    {
        private static readonly TimeSpan Patience = TimeSpan.FromSeconds(20);
        private readonly List<JsonObject> _received = [];
        private int _nextId;

        public string? ClientId { get; set; }

        public JsonObject? Initialized { get; set; }

        /// <summary>Whether a <paramref name="method"/> notification has arrived so far.</summary>
        public bool Received(string method) => Matching(method).Count > 0;

        public async Task<JsonObject> RequestAsync(string method, JsonObject? parameters = null)
            => await AnswerAsync(await SendAsync(method, parameters));

        /// <summary>Sends a request and returns its id without waiting for the answer.</summary>
        public async Task<int> SendAsync(string method, JsonObject? parameters = null)
        {
            var id = ++_nextId;
            var message = new JsonObject { ["jsonrpc"] = "2.0", ["id"] = id, ["method"] = method };
            if (parameters is not null)
                message["params"] = parameters;
            await socket.SendAsync(Encoding.UTF8.GetBytes(message.ToJsonString()), WebSocketMessageType.Text, endOfMessage: true, CancellationToken.None);
            return id;
        }

        public async Task CancelAsync(int id)
        {
            var message = new JsonObject
            {
                ["jsonrpc"] = "2.0",
                ["method"] = "$/cancelRequest",
                ["params"] = new JsonObject { ["id"] = id }
            };
            await socket.SendAsync(Encoding.UTF8.GetBytes(message.ToJsonString()), WebSocketMessageType.Text, true, CancellationToken.None);
        }

        public Task<JsonObject> AnswerAsync(int id)
            => WaitForAsync(message => (int?)message["id"] == id && !message.ContainsKey("method"));

        public async Task<JsonObject> NotificationAsync(string method)
            => (await WaitForAsync(message => (string?)message["method"] == method))["params"]!.AsObject();

        public async Task<IReadOnlyList<JsonObject>> NotificationsAsync(string method, int count)
        {
            using var timeout = new CancellationTokenSource(Patience);
            while (Matching(method).Count < count)
                _received.Add(await ReceiveAsync(timeout.Token));
            return [.. Matching(method).Take(count).Select(message => message["params"]!.AsObject())];
        }

        public async ValueTask DisposeAsync()
        {
            if (socket.State == WebSocketState.Open)
                await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, null, CancellationToken.None);
            socket.Dispose();
        }

        private List<JsonObject> Matching(string method) => [.. _received.Where(message => (string?)message["method"] == method)];

        private async Task<JsonObject> WaitForAsync(Func<JsonObject, bool> match)
        {
            using var timeout = new CancellationTokenSource(Patience);
            while (true)
            {
                if (_received.FirstOrDefault(match) is { } found)
                    return found;
                _received.Add(await ReceiveAsync(timeout.Token));
            }
        }

        private async Task<JsonObject> ReceiveAsync(CancellationToken cancellationToken)
        {
            var buffer = new byte[64 * 1024];
            using var message = new MemoryStream();
            WebSocketReceiveResult received;
            do
            {
                received = await socket.ReceiveAsync(buffer, cancellationToken);
                message.Write(buffer, 0, received.Count);
            }
            while (!received.EndOfMessage);
            return JsonNode.Parse(message.ToArray())!.AsObject();
        }
    }
}
