using System.Text.Json.Nodes;
using Tomix.App.State;
using Tomix.Cli.Commands;
using Tomix.Core.Models;
using Tomix.Provider.Tmdl;

namespace Tomix.Cli.Tests;

[Collection(ConsoleStateCollection.Name)]
public sealed class MirrorParameterCommandTests
{
    [Fact]
    public void DeployScript_UsesSelectedAndRememberedValuesWithoutChangingPrimaryOrSettings()
    {
        using var model = SampleModel.CopyToTemp("deploy-qa");
        var state = TestServices.Create().State;
        var primary = new ModelReference(model.Path);
        var mirror = ModelReference.Remote(ModelReference.NormalizeEndpoint("Sandbox"), "Sales QA");
        state.SaveCurrentSession(new CliConnectionState(null, mirror.Database, model.Path, null,
            Local: true, Profile: null, Workspace: mirror.Value));
        state.MirrorParameters.Write(primary, mirror, new Dictionary<string, string>
        {
            ["Environment"] = "previous",
            ["RangeEnd"] = "2030-01-01T10:30"
        });
        var settings = state.MirrorParameters.Read(primary, mirror);
        var primaryFile = Path.Combine(model.Path, "expressions.tmdl");
        var before = File.ReadAllText(primaryFile);
        var root = TestRoot.With(new DeployCommand([new TmdlModelProvider()], state).Build());

        var result = ConsoleCapture.InvokeThroughProgram(root.Parse([
            "deploy", model.Path, "-s", "Sandbox", "-d", "Sales QA", "--deploy-full", "--skip-bpa", "--xmla", "-",
            "--parameter", "WarehouseName=Sales QA=2", "--parameter", "RangeStart=2028-11-02T03:04",
            "--clear-parameter", "Environment", "--non-interactive"
        ]));

        Assert.True(result.ExitCode == 0, result.Stderr);
        var script = JsonNode.Parse(result.Stdout)!;
        var expressions = script["createOrReplace"]!["database"]!["model"]!["expressions"]!.AsArray()
            .ToDictionary(item => (string)item!["name"]!, item => (string)item!["expression"]!);
        Assert.StartsWith("\"development\" meta", expressions["Environment"]);
        Assert.StartsWith("\"Sales QA=2\" meta", expressions["WarehouseName"]);
        Assert.StartsWith("#datetime(2028, 11, 2, 3, 4, 0) meta", expressions["RangeStart"]);
        Assert.StartsWith("#datetime(2030, 1, 1, 10, 30, 0) meta", expressions["RangeEnd"]);
        Assert.Equal(before, File.ReadAllText(primaryFile));
        Assert.Equal(settings.Revision, state.MirrorParameters.Read(primary, mirror).Revision);
    }

    [Theory]
    [InlineData("--no-sync", "TOMIX_MIRROR_PARAMETER_TARGET")]
    [InlineData("--non-interactive", "TOMIX_MIRROR_PARAMETER_INVALID")]
    public void Save_RejectsAnInvalidRequestBeforeExporting(string option, string expectedCode)
    {
        using var model = SampleModel.CopyToTemp("deploy-qa");
        using var output = new TempDir();
        var destination = output.Combine("copy.bim");
        var state = TestServices.Create().State;
        var mirror = ModelReference.Remote(ModelReference.NormalizeEndpoint("Sandbox"), "Sales QA");
        state.SaveCurrentSession(new CliConnectionState(null, mirror.Database, model.Path, null,
            Local: true, Profile: null, Workspace: mirror.Value));
        var root = TestRoot.With(new SaveCommand([new TmdlModelProvider()], state).Build());

        var result = ConsoleCapture.InvokeThroughProgram(root.Parse([
            "save", "--parameter", "RangeStart=invalid", option, "--output-file", destination,
            "--serialization", "bim", "--output-format", "json"
        ]));

        Assert.Equal(2, result.ExitCode);
        Assert.Equal(expectedCode, (string?)JsonNode.Parse(result.Stderr)!["code"]);
        Assert.False(File.Exists(destination));
        Assert.Empty(state.MirrorParameters.Read(new(model.Path), mirror).Values);
    }
}
