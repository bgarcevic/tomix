using System.CommandLine;
using Tomix.Cli.Commands;

namespace Tomix.Cli.Tests;

public sealed class MirrorParameterOptionsTests
{
    [Theory]
    [InlineData("--parameter")]
    [InlineData("--parameter", "--parameter", "A=b")]
    [InlineData("--parameter", "A=b", "--parameter")]
    [InlineData("--clear-parameter")]
    [InlineData("--clear-parameter", "--clear-parameter", "A")]
    [InlineData("--clear-parameter", "A", "--clear-parameter")]
    public void RequiresOneArgumentForEachOccurrence(params string[] args)
    {
        var parsed = TestRoot.Full().Parse(["deploy", .. args]);
        Assert.NotEmpty(parsed.Errors);
    }

    [Theory]
    [InlineData("--parameter", "PrivateValue", "--clear-parameter", "Good")]
    [InlineData("--parameter", "=PrivateValue", "--clear-parameter", "Good")]
    [InlineData("--parameter", "Name=PrivateValue", "--clear-parameter", "Name")]
    [InlineData("--parameter", "Name=PrivateValue", "--parameter", "Name=PrivateValue2")]
    [InlineData("--clear-parameter", "Name", "--clear-parameter", "Name")]
    public void RejectsMalformedOrRepeatedOverridesWithoutEchoingValues(params string[] args)
    {
        var parsed = TestRoot.Full().Parse(["deploy", .. args]);
        var error = Assert.Single(parsed.Errors);
        Assert.DoesNotContain("PrivateValue", error.Message);
        Assert.Contains("parameter", error.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void ReadsRepeatedOptionsAndPreservesEmptyAndVerbatimText()
    {
        var model = new Argument<string>("model");
        var command = new Command("example") { model };
        var options = MirrorParameterOptions.AddTo(command);
        var parsed = TestRoot.With(command).Parse(["example", "--parameter", "Source Name= host=qa ", "--parameter", "Suffix=", "--clear-parameter", "Old Name", "./primary"]);

        Assert.Empty(parsed.Errors);
        Assert.Equal("./primary", parsed.GetValue(model));
        var edits = options.Read(parsed)!;
        Assert.Equal(" host=qa ", edits.Set["Source Name"]);
        Assert.Equal("", edits.Set["Suffix"]);
        Assert.Equal(["Old Name"], edits.Clear);
    }
}
