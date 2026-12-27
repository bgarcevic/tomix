using Tomix.App.State;
using Tomix.Core.Models;

namespace Tomix.App.Tests;

public sealed class MirrorParameterEditsTests
{
    private static readonly ModelSnapshot Snapshot = new("Model", 1600,
    [
        Expression("Server", "\"local\" meta [IsParameterQuery=true, Type=\"Text\"]"),
        Expression("Port", "1 meta [IsParameterQuery=true, Type=\"Whole Number\"]"),
        Expression("Other", "\"regular query\"")
    ]);

    private static ModelObject Expression(string name, string m) =>
        new(name, ModelObjectKind.Expression, "Expressions/" + name, "M", m, null, false, null, []);

    [Fact]
    public void EditsPreserveUntouchedOverridesAndCanRemoveAnOrphan()
    {
        var stored = new Dictionary<string, string> { ["Server"] = "qa", ["Old"] = "value" };
        var edits = new MirrorParameterEdits(new Dictionary<string, string> { ["Port"] = "443" }, ["Old"]);

        var values = edits.Apply(stored, Snapshot);

        Assert.Equal(2, values.Count);
        Assert.Equal("qa", values["Server"]);
        Assert.Equal("443", values["Port"]);
        Assert.True(stored.ContainsKey("Old"));
        Assert.False(stored.ContainsKey("Port"));
    }

    [Theory]
    [InlineData("Other", false)]
    [InlineData("Missing", false)]
    [InlineData("Port", false)]
    [InlineData("Missing", true)]
    public void InvalidEditFailsWithoutEchoingTheSuppliedValue(string name, bool remove)
    {
        var values = new Dictionary<string, string>();
        if (!remove)
            values[name] = "private-value";
        var edits = new MirrorParameterEdits(values, remove ? [name] : []);
        var ex = Assert.Throws<ArgumentException>(() => edits.Apply(new Dictionary<string, string>(), Snapshot));
        Assert.Contains(name, ex.Message);
        Assert.DoesNotContain("private-value", ex.Message);
    }

    [Fact]
    public void RevalidatesTheRememberedValueAgainstTheCurrentParameterType()
    {
        var stored = new Dictionary<string, string> { ["Port"] = "formerly text" };
        var edit = new MirrorParameterEdits(new Dictionary<string, string> { ["Server"] = "new" }, []);
        var ex = Assert.Throws<ArgumentException>(() => edit.Apply(stored, Snapshot));
        Assert.Contains("Port", ex.Message);
        Assert.DoesNotContain("formerly text", ex.Message);

        var clear = edit with { Clear = ["Port"] };
        Assert.Equal("new", Assert.Single(clear.Apply(stored, Snapshot)).Value);
    }
}
