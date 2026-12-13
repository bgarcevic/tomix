using System.CommandLine;
using System.Text.Json;
using Tomix.Cli.Commands;
using Tomix.Provider.Tmdl;

namespace Tomix.Cli.Tests;

[Collection(ConsoleStateCollection.Name)]
public sealed class BpaFixSeverityTests
{
    private static RootCommand BuildRoot()
    {
        var services = TestServices.Create();
        return TestRoot.With(new BpaCommand(
            [new TmdlModelProvider()], services.State, services.Mutations, services.BpaRules, services.ConfigDirectory).Build());
    }

    [Theory]
    [InlineData("--errors", false)]
    [InlineData("--warnings", true)]
    [InlineData("--info", false)]
    public void Save_OnlyFixesSelectedSeverities(string flag, bool hideKeys)
    {
        using var model = SampleModel.CopyToTemp();
        var result = ConsoleCapture.Invoke(BuildRoot().Parse(
            ["bpa", "run", model.Path, "--rule", "HIDE_FOREIGN_KEYS", flag, "--fix", "--save"]),
            captureAnsiConsole: true);

        Assert.Equal(0, result.ExitCode);
        var sales = File.ReadAllText(model.Combine("tables", "Sales.tmdl"));
        Assert.Equal(hideKeys, sales.Contains("isHidden", StringComparison.Ordinal));
    }

    [Fact]
    public void Save_LeavesUnselectedErrorsBlockingAndReported()
    {
        using var model = SampleModel.CopyToTemp();
        using var dir = new TempDir();
        var rules = dir.WriteFile("rules.json", """
            [
              {"ID":"ERR","Name":"error","Category":"Test","Severity":3,"Scope":"Column",
               "Expression":"Name == \"SaleID\" && !IsHidden","FixExpression":"IsHidden = true"},
              {"ID":"WARN","Name":"warning","Category":"Test","Severity":2,"Scope":"Column",
               "Expression":"Name == \"Amount\" && !IsHidden","FixExpression":"IsHidden = true"}
            ]
            """);

        var result = ConsoleCapture.Invoke(BuildRoot().Parse(
            ["bpa", "run", model.Path, "--rules", rules, "--no-defaults", "--warnings", "--fix", "--save",
                "--output-format", "json"]));

        Assert.Equal(1, result.ExitCode);
        using var json = JsonDocument.Parse(result.Stdout);
        var data = json.RootElement.GetProperty("data");
        Assert.Equal(2, data.GetProperty("violations").GetInt32());
        Assert.Equal(1, data.GetProperty("remaining").GetInt32());
        Assert.Equal("WARN", Assert.Single(data.GetProperty("fixes").EnumerateArray()).GetProperty("ruleId").GetString());
    }

    [Fact]
    public void Preview_PreservesCombinedSeverityScopeInSaveHint()
    {
        var result = ConsoleCapture.Invoke(BuildRoot().Parse(
            ["bpa", "run", SampleModel.Locate(), "--errors", "--warnings", "--fix"]),
            captureAnsiConsole: true);

        Assert.Contains("HIDE_FOREIGN_KEYS", result.Stdout);
        Assert.Contains("--errors --warnings --fix --save", result.Stderr.ReplaceLineEndings(""));
    }
}
