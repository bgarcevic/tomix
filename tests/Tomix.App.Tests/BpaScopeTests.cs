using Tomix.App.Bpa;
using Tomix.Core.Bpa;
using Tomix.Core.Models;
using Tomix.Core.Rules;
using Tomix.Provider.Tom;

namespace Tomix.App.Tests;

public sealed class BpaScopeTests
{
    private const string Model = """
        {
          "name": "ScopeProbe",
          "compatibilityLevel": 1702,
          "model": {
            "functions": [{ "name": "AddOne", "expression": "(x) => x + 1", "isHidden": true }],
            "expressions": [{ "name": "Limit", "kind": "m", "expression": "42" }],
            "tables": [{
              "name": "Sales",
              "columns": [
                { "name": "Country", "dataType": "string", "sourceColumn": "Country" },
                { "name": "City", "dataType": "string", "sourceColumn": "City" }
              ],
              "hierarchies": [{
                "name": "Location",
                "levels": [
                  { "name": "Country", "ordinal": 0, "column": "Country" },
                  { "name": "Town", "ordinal": 1, "column": "City" }
                ]
              }]
            }]
          }
        }
        """;

    private static async Task<ModelSnapshot> LoadSnapshotAsync(TempDir dir)
    {
        var file = dir.WriteFile("model.bim", Model);
        await using var session = await new TomFileModelProvider()
            .OpenAsync(new ModelReference(file), CancellationToken.None);
        return await session.GetSnapshotAsync(CancellationToken.None);
    }

    [Theory]
    [InlineData("Function", "IsHidden and Expression.Contains(\"x + 1\")", ModelObjectKind.Function, "Functions/AddOne")]
    [InlineData("NamedExpression", "Kind = \"M\" and Expression = \"42\"", ModelObjectKind.Expression, "Expressions/Limit")]
    [InlineData("Level", "Ordinal = 1 and Hierarchy.Name = \"Location\" and Column.Name = \"City\"", ModelObjectKind.Level, "Sales/Location/Town")]
    public async Task Evaluate_UsesScopeMetadataAndReportsTheSnapshotPath(
        string scope, string expression, ModelObjectKind kind, string path)
    {
        using var dir = new TempDir();
        var snapshot = await LoadSnapshotAsync(dir);
        var rule = new BpaRule("CHECK", "Check", "Custom", RuleSeverity.Warning, [scope], Expression: expression);

        var result = new BpaEngine().Evaluate(snapshot, new BpaEngineOptions([rule]));

        Assert.Empty(result.RuleErrorViolations);
        var finding = Assert.Single(result.Violations);
        Assert.Equal(kind, finding.ObjectKind);
        Assert.Equal(path, finding.ObjectPath);
    }

    [Fact]
    public async Task AuthoredRule_ChecksEachMatchingObjectOnce_AndSkipsAbsentKinds()
    {
        using var dir = new TempDir();
        var fields = new BpaRuleFields(Name: "Check names", Scope: "function, namedexpression, level", Expression: "true");
        var added = new BpaRulesAddHandler(dir.Path).Handle(new BpaRulesAddRequest("CHECK", fields));
        Assert.True(added.Success, added.Diagnostics.FirstOrDefault()?.Message);
        var rule = Assert.Single(BpaRuleLoader.LoadFromFile(added.Data!.Path));
        Assert.Equal(["Function", "NamedExpression", "Level"], rule.Scope);

        var snapshot = await LoadSnapshotAsync(dir);
        var engine = new BpaEngine();
        var options = new BpaEngineOptions([rule]);

        var result = engine.Evaluate(snapshot, options);
        Assert.Equal(["Expressions/Limit", "Functions/AddOne", "Sales/Location/Country", "Sales/Location/Town"],
            result.Violations.Select(v => v.ObjectPath).Order(StringComparer.Ordinal));
        Assert.Empty(engine.Evaluate(new ModelSnapshot("Empty", 1702, []), options).Results);
    }

    [Theory]
    [InlineData("Typo")]
    [InlineData("Culture")]
    public void Evaluate_UnsupportedScopeReportsRuleErrorAndStillChecksSupportedScope(string unsupported)
    {
        var rule = new BpaRule("CHECK", "Check", "Custom", RuleSeverity.Warning, ["Model", unsupported], Expression: "true");

        var result = new BpaEngine().Evaluate(new ModelSnapshot("Empty", 1702, []), new BpaEngineOptions([rule]));

        var error = Assert.Single(result.RuleErrorViolations);
        Assert.Equal(RuleSeverity.Error, error.Severity);
        Assert.Contains(unsupported, error.Description);
        Assert.Contains(result.Violations, v => v.ObjectType == "Model");
    }
}
