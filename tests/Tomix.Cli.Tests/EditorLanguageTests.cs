using System.Text.Json.Nodes;
using Tomix.Tests.Support;
using static Tomix.Cli.Tests.ServeCommandTests;

namespace Tomix.Cli.Tests;

[Collection(ConsoleStateCollection.Name)]
public sealed class EditorLanguageTests
{
    [Theory]
    [InlineData("dax", "VAR a = \"🌍\"\r\nRETURN (a", "(", "unbalancedGroup")]
    [InlineData("m", "let\r\n x = \"🌍\", in x", "in", "expectedCsvContinuation")]
    [InlineData("m", "let\n x = \"🌍\", y = ^ in x", "^", "expected")]
    public void DraftDiagnostics_PointAtTheOffendingTextInUtf16(string language, string text, string offending, string code)
    {
        var run = ServeCommandTests.Serve(Initialize(), Diagnose(2, language, text));
        var marker = Assert.Single(run.Result(2)["data"]!["diagnostics"]!.AsArray())!;
        Assert.Equal(text.IndexOf(offending, StringComparison.Ordinal), (int)marker["start"]!);
        Assert.Equal(offending.Length, (int)marker["length"]!);
        Assert.Equal(code, (string?)marker["code"]);
        Assert.False(string.IsNullOrEmpty((string?)marker["message"]));
    }

    [Fact]
    public void DraftRequests_UseNoModelDataAndLeaveTheUndoHistoryAlone()
    {
        using var model = SampleModel.CopyToTemp();
        var run = ServeModel(model.Path, Initialize(), Request(2, "dax.vocabulary"),
            Diagnose(3, "dax", "EVALUATE ROW(\"Sales\", [Unsaved measure])"),
            Diagnose(4, "m", "let x = 1 in x"), Request(5, "session.status"));

        var vocabulary = run.Result(2)["data"]!;
        Assert.Contains("CALCULATE", vocabulary["functions"]!.AsArray().Select(node => (string?)node));
        Assert.Contains("EVALUATE", vocabulary["keywords"]!.AsArray().Select(node => (string?)node));
        Assert.Empty(run.Result(3)["data"]!["diagnostics"]!.AsArray());
        Assert.Empty(run.Result(4)["data"]!["diagnostics"]!.AsArray());
        Assert.False((bool)run.Result(5)["data"]!["dirty"]!);
        Assert.Empty(run.Notifications("model.changed"));
    }

    [Fact]
    public void DraftRequests_RejectUnknownLanguagesAndModelTargets()
    {
        var run = ServeCommandTests.Serve(Initialize(), Diagnose(2, "sql", "1"), Request(3, "expression.diagnose", new JsonObject
        {
            ["path"] = "Sales/Revenue",
            ["lang"] = "dax"
        }));
        Assert.Equal(-32602, (int)run.Error(2)["code"]!);
        Assert.Equal(-32602, (int)run.Error(3)["code"]!);
    }

    [Theory]
    [InlineData("")]
    [InlineData(" \t\r\n")]
    [InlineData("-")]
    public void FormattingAnIncompleteDraft_NeverFallsBackToFormattingTheModel(string draft)
    {
        using var model = SampleModel.CopyToTemp();
        var run = ServeModel(model.Path, Initialize(),
            Request(2, "dax.format", new JsonObject { ["expression"] = draft }),
            Request(3, "session.status"));
        Assert.Equal(-32602, (int)run.Error(2)["code"]!);
        Assert.False((bool)run.Result(3)["data"]!["dirty"]!);
        Assert.Empty(run.Notifications("model.changed"));
    }

    private static string Diagnose(int id, string language, string text) =>
        Request(id, "expression.diagnose", new JsonObject { ["lang"] = language, ["expression"] = text });
}
