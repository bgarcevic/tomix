using Tomix.App.Get;
using Tomix.Core.Models;
using Tomix.Provider.Tom;

namespace Tomix.App.Tests;

public sealed class TableExpressionTests
{
    private const string Model = """
        {
          "name": "Test",
          "compatibilityLevel": 1601,
          "model": {
            "tables": [
              { "name": "History",
                "refreshPolicy": {
                  "policyType": "basic", "rollingWindowGranularity": "year", "rollingWindowPeriods": 2,
                  "incrementalGranularity": "day", "incrementalPeriods": 1,
                  "sourceExpression": "let Source = AllRows in Source"
                },
                "partitions": [
                  { "name": "Past", "source": { "type": "m", "expression": "Old" } },
                  { "name": "Current", "source": { "type": "m", "expression": "New" } }
                ] },
              { "name": "Sales", "partitions": [
                  { "name": "Orders", "source": { "type": "m", "expression": "Source[Orders]" } }
                ] },
              { "name": "Split", "partitions": [
                  { "name": "East Coast", "source": { "type": "m", "expression": "Source[East]" } },
                  { "name": "West/2025", "source": { "type": "m", "expression": "Source[West]" } }
                ] },
              { "name": "Empty" }
            ]
          }
        }
        """;

    [Theory]
    [InlineData("History", "let Source = AllRows in Source")]
    [InlineData("Sales", "Source[Orders]")]
    [InlineData("Empty", "")]
    public async Task Query_ResolvesPolicyThenSinglePartitionThenEmpty(string table, string expected)
    {
        using var dir = new TempDir();
        var model = new ModelReference(dir.WriteFile("model.bim", Model));
        var result = await new GetModelHandler([new TomFileModelProvider()]).HandleAsync(
            new(model, table, "Expression", null), CancellationToken.None);

        Assert.True(result.Success, result.Diagnostics.FirstOrDefault()?.Message);
        Assert.Equal(expected, result.Data!.Object!.Properties["expression"]);
    }

    [Fact]
    public async Task MultiplePartitions_OnlyExplicitQueryFails_AndListsPaths()
    {
        using var dir = new TempDir();
        var model = new ModelReference(dir.WriteFile("model.bim", Model));
        var get = new GetModelHandler([new TomFileModelProvider()]);
        var result = await get.HandleAsync(new(model, "Split", "expression", null), CancellationToken.None);

        Assert.Equal(1, result.ExitCode);
        var error = Assert.Single(result.Diagnostics);
        Assert.Equal("TOMIX_OBJECT_AMBIGUOUS", error.Code);
        Assert.Contains("Split/East Coast", error.Message);
        Assert.Contains("Split/'West/2025'", error.Message);
        Assert.StartsWith("tx get 'Split/East Coast' --type partition --query expression --model ", error.Hint);

        var full = await get.HandleAsync(new(model, "Split", null, null), CancellationToken.None);
        Assert.Equal("", full.Data!.Object!.Properties["expression"]);
        var selected = await get.HandleAsync(new(model, "Split/'West/2025'", "expression", ModelObjectKind.Partition), CancellationToken.None);
        Assert.Equal("Source[West]", selected.Data!.Object!.Properties["expression"]);
    }
}
