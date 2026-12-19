using Microsoft.AnalysisServices.Tabular;
using Tomix.Core.Models;
using Tomix.Core.Properties;
using Tomix.Provider.Tom;

namespace Tomix.Provider.Tom.Tests;

public sealed class TomModelDeployerTests
{
    [Theory]
    [InlineData(true, true)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(false, false)]
    public void ExistingTarget_RetainsModelLocaleAcrossDeployPlanAndRollback(bool full, bool explicitTargetLocale)
    {
        var source = NewDatabase("BPA", 1600);
        source.Model.Culture = "da-DK";
        source.Model.Collation = "Danish_Norwegian_CI_AS";
        source.Model.SourceQueryCulture = "da-DK";
        source.Model.Cultures.Add(new Culture { Name = "da-DK" });
        AddTable(source, "New table");
        var target = NewDatabase("Mirror", 1600);
        if (explicitTargetLocale)
        {
            target.Model.Culture = "en-GB";
            target.Model.Collation = "Latin1_General_CI_AS";
        }
        target.Model.SourceQueryCulture = "en-GB";
        target.Model.Cultures.Add(new Culture { Name = "en-GB" });
        AddTable(target, "Old table");

        var request = new ModelDeployRequest("localhost", target.Name, CreateOnly: false, Force: true,
            full ? ModelDeployOptions.Full : ModelDeployOptions.Preserve);
        var script = TomModelDeployer.BuildScript(source, target, target.Name, request, forExecution: true);
        var node = System.Text.Json.Nodes.JsonNode.Parse(script)!["createOrReplace"]!["database"]!;
        var scripted = JsonSerializer.DeserializeDatabase(node.ToJsonString());
        var merged = TomModelDeployer.BuildMergedDatabase(source, target, request);
        var plan = TomModelDeployer.BuildPlan(source, target, target.Name, request);

        foreach (var model in new[] { scripted.Model, merged.Model })
        {
            Assert.Equal(target.Model.Culture, model.Culture);
            Assert.Equal(target.Model.Collation, model.Collation);
            Assert.Equal("da-DK", model.SourceQueryCulture);
            Assert.Equal("da-DK", Assert.Single(model.Cultures).Name);
            Assert.Equal("New table", Assert.Single(model.Tables).Name);
        }
        Assert.Equal(target.Model.Culture ?? "", plan.Planned.Properties![PropertyBagKeys.Culture]);
        Assert.Equal(target.Model.Collation ?? "", plan.Planned.Properties[PropertyBagKeys.Collation]);
        Assert.Equal("da-DK", source.Model.Culture);
        Assert.Equal("Danish_Norwegian_CI_AS", source.Model.Collation);
    }

    [Theory]
    [InlineData("en-GB", "Danish_Norwegian_CI_AS", "da-DK", "en-GB")]
    [InlineData("da-DK", "Latin1_General_CI_AS", "Danish_Norwegian_CI_AS", "Latin1_General_CI_AS")]
    [InlineData("DA-dk", "danish_norwegian_ci_as", null, null)]
    [InlineData("", "", null, null)]
    public void LocaleWarning_IdentifiesOnlyKnownChanges(string culture, string collation,
        string? expectedSource, string? expectedTarget)
    {
        var source = NewDatabase("BPA", 1600);
        source.Model.Culture = "da-DK";
        source.Model.Collation = "Danish_Norwegian_CI_AS";
        var target = NewDatabase("Mirror", 1600);
        target.Model.Culture = culture;
        target.Model.Collation = collation;

        var warning = TomModelDeployer.LocaleWarning(source, target);

        if (expectedSource is null)
            Assert.Null(warning);
        else
        {
            Assert.Contains(expectedSource, warning);
            Assert.Contains(expectedTarget!, warning);
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void BuildScript_CreateOnly_AsksTheServerToRejectAnExistingDatabase(bool forExecution)
    {
        var db = new Database { Name = "Source", Model = new Model { Name = "Model" } };
        var request = new ModelDeployRequest("localhost", "Sandbox", CreateOnly: true, Force: false, ModelDeployOptions.Full);
        var script = TomModelDeployer.BuildScript(db, existing: null, request.Database!, request, forExecution);
        var command = System.Text.Json.Nodes.JsonNode.Parse(script)!.AsObject();
        Assert.False(command.ContainsKey("createOrReplace"), "A database created after the existence check could be overwritten.");
        var create = command["create"]!.AsObject();
        Assert.False(create.ContainsKey("object"));
        Assert.Equal("Sandbox", (string?)create["database"]?["name"]);
    }

    /// <summary>
    /// DeployAsync owns its server via try/finally. A pre-connect failure (here: missing
    /// auth for a remote endpoint) must surface the original error, not an
    /// ObjectDisposedException from cleaning up the never-connected server. Deliberately
    /// avoids any live connection attempt so the test stays fast and deterministic.
    /// </summary>
    [Fact]
    public async Task DeployAsync_RemoteWithoutToken_RequiresAuthentication()
    {
        var db = NewDatabase();
        var request = new ModelDeployRequest("powerbi://api.powerbi.com/v1.0/myorg/W", "M", CreateOnly: false, Force: false);

        await Assert.ThrowsAsync<Tomix.Core.Authentication.AuthenticationRequiredException>(
            () => TomModelDeployer.DeployAsync(db, request, tokenProvider: null, CancellationToken.None));
    }

    /// <summary>
    /// A full deploy preserves nothing, so its script must be generated offline — no
    /// connection, no auth. Also locks the envelope: name pinned to the requested database,
    /// ID matching it for a new-database script.
    /// </summary>
    [Fact]
    public async Task GenerateScriptAsync_FullOptions_IsOfflineAndTargetsRequestedName()
    {
        var db = new Database { Name = "Source", ID = "source-id", Model = new Model { Name = "Model" } };
        db.Model.Culture = "da-DK";
        db.Model.Collation = "Danish_Norwegian_CI_AS";
        var request = new ModelDeployRequest(
            "powerbi://api.powerbi.com/v1.0/myorg/W", "Prod", CreateOnly: false, Force: false,
            Options: ModelDeployOptions.Full);

        var script = await TomModelDeployer.GenerateScriptAsync(db, request, tokenProvider: null, CancellationToken.None);

        var parsed = System.Text.Json.Nodes.JsonNode.Parse(script)!;
        Assert.Equal("Prod", parsed["createOrReplace"]!["object"]!["database"]!.GetValue<string>());
        Assert.Equal("Prod", parsed["createOrReplace"]!["database"]!["name"]!.GetValue<string>());
        Assert.Equal("Prod", parsed["createOrReplace"]!["database"]!["id"]!.GetValue<string>());
        var model = parsed["createOrReplace"]!["database"]!["model"]!;
        Assert.Equal("da-DK", (string?)model["culture"]);
        Assert.Equal("Danish_Norwegian_CI_AS", (string?)model["collation"]);
    }

    /// <summary>
    /// Preserve-by-default options require reading the target, so scripting a remote model
    /// without auth must fail loudly rather than silently emitting a full-overwrite script.
    /// </summary>
    [Fact]
    public async Task GenerateScriptAsync_PreserveOptions_RemoteWithoutToken_RequiresAuthentication()
    {
        var db = new Database { Name = "Source", Model = new Model { Name = "Model" } };
        var request = new ModelDeployRequest(
            "powerbi://api.powerbi.com/v1.0/myorg/W", "Prod", CreateOnly: false, Force: false);

        await Assert.ThrowsAsync<Tomix.Core.Authentication.AuthenticationRequiredException>(
            () => TomModelDeployer.GenerateScriptAsync(db, request, tokenProvider: null, CancellationToken.None));
    }
}
