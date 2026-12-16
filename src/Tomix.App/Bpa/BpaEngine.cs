using System.Text.RegularExpressions;
using Tomix.App.Bpa.Model;
using Tomix.Core.Bpa;
using Tomix.Core.Models;

namespace Tomix.App.Bpa;

/// <summary>
/// Evaluates Best-Practice-Analyzer rules against a model snapshot. Each rule's
/// <c>Expression</c> (a Dynamic-LINQ predicate) is evaluated generically against an
/// adapter object model (<see cref="BpaModel"/>). Unsupported scopes and expressions that
/// cannot be evaluated produce rule errors.
/// </summary>
public sealed class BpaEngine
{
    private readonly BpaExpressionEvaluator _evaluator = new();

    public BpaRunResult Evaluate(ModelSnapshot snapshot, BpaEngineOptions options)
    {
        var ruleIds = options.RuleIds is { Count: > 0 }
            ? new HashSet<string>(options.RuleIds, StringComparer.OrdinalIgnoreCase)
            : null;

        var activeRules = ruleIds is null
            ? options.Rules
            : options.Rules.Where(r => ruleIds.Contains(r.Id)).ToList();

        var model = BpaModelBuilder.Build(snapshot);

        // Rules ignored by the model-level annotation, or disabled by the user (machine-wide), are
        // not evaluated. The levels are kept apart so results can say which one applied.
        var suppression = new Suppression(
            BpaIgnoreStore.ReadRuleIds(model.Source),
            new HashSet<string>(options.DisabledRuleIds ?? [], StringComparer.OrdinalIgnoreCase));
        var results = new List<BpaResult>();
        var hasVertipaqStats = HasVertipaqStats(snapshot);

        foreach (var rule in activeRules)
            EvaluateRule(rule, model, snapshot, suppression, hasVertipaqStats, options.PathFilter, results);

        return new BpaRunResult(results, snapshot.Name, activeRules.Count);
    }

    private void EvaluateRule(
        BpaRule rule,
        BpaModel model,
        ModelSnapshot snapshot,
        Suppression suppression,
        bool hasVertipaqStats,
        string? pathFilter,
        List<BpaResult> results)
    {
        // A globally disabled rule is recorded as a sentinel and never evaluated.
        if (suppression.For(rule.Id) is var suppressedBy and not BpaRuleSuppression.None)
        {
            results.Add(BpaResult.Disabled(rule, suppressedBy));
            return;
        }

        // The model must meet the rule's minimum compatibility level, otherwise the rule's
        // metadata may not even exist on this model — emit a sentinel and do not evaluate.
        if (rule.CompatibilityLevel > snapshot.CompatibilityLevel)
        {
            results.Add(BpaResult.Sentinel(
                BpaResultKind.InvalidCompatibilityLevel,
                rule,
                $"Rule requires compatibility level {rule.CompatibilityLevel}; model is {snapshot.CompatibilityLevel}."));
            return;
        }

        if (string.IsNullOrWhiteSpace(rule.Expression))
            return;

        // A missing annotation reads as 0, so a statistics rule on a model that was never
        // annotated would report clean without having checked anything (#266). Skip it with a
        // reason instead, so the gap is visible rather than a silent pass.
        if (!hasVertipaqStats && ReadsVertipaqStats(rule.Expression))
        {
            results.Add(BpaResult.Sentinel(
                BpaResultKind.MissingVertipaqStats,
                rule,
                MissingVertipaqStatsMessage));
            return;
        }

        // A supported scope with no matching objects is clean. A token no adapter handles
        // is a rule error, even if the rule also names scopes that we can evaluate.
        var remaining = new HashSet<string>(rule.Scope, StringComparer.OrdinalIgnoreCase);
        void Eval<T>(string scopeLabel, IReadOnlyList<T> items, params ReadOnlySpan<string> subtypes) where T : BpaObject
        {
            var selected = remaining.Remove(scopeLabel);
            foreach (var subtype in subtypes)
                selected |= remaining.Remove(subtype);
            if (!selected || items.Count == 0)
                return;

            // Multiple tokens can match the same object (Measure and KPI, for example).
            if (!subtypes.IsEmpty)
                items = items.Where(o => MatchesScope(rule.Scope, o)).ToList();

            EmitOutcome(rule, scopeLabel, _evaluator.Evaluate(rule.Expression!, items), o => o.Source, pathFilter, results);
        }

        Eval("Measure", model.AllMeasures, "KPI");
        Eval("Column", model.AllColumns, "DataColumn", "CalculatedColumn", "CalculatedTableColumn");
        Eval("Table", model.Tables, "CalculatedTable", "CalculationGroup");
        Eval("Relationship", model.Relationships);
        Eval("Partition", model.AllPartitions);
        Eval("ModelRole", model.Roles);
        Eval("CalculationItem", model.AllCalculationItems);
        Eval("TablePermission", model.AllTablePermissions);
        Eval("DataSource", model.DataSources, "ProviderDataSource", "StructuredDataSource");
        Eval("Perspective", model.Perspectives);
        Eval("Hierarchy", model.Hierarchies);
        Eval("Level", model.AllLevels);
        Eval("Function", model.Functions);
        Eval("NamedExpression", model.Expressions);

        if (remaining.Remove("Model"))
            EmitOutcome(rule, "Model", _evaluator.Evaluate(rule.Expression!, new[] { model }), _ => model.Source, pathFilter, results);

        foreach (var token in remaining)
            results.Add(BpaResult.Sentinel(BpaResultKind.CompilationError, rule, "Unsupported rule scope.", token));
    }

    /// <summary>
    /// Records the violations from a scope evaluation (each subject to the path filter) and, when the
    /// scope could not be fully evaluated, a single compile/eval-error sentinel for the rule.
    /// </summary>
    private static void EmitOutcome<T>(
        BpaRule rule,
        string scopeLabel,
        BpaEvaluation<T> outcome,
        Func<T, ModelObject> source,
        string? pathFilter,
        List<BpaResult> results)
        where T : class
    {
        foreach (var hit in outcome.Matches)
        {
            var obj = source(hit);
            if (pathFilter is not null && !MatchesPathFilter(obj, pathFilter))
                continue;

            // An object-level ignore annotation suppresses this object's violation of this rule
            // (kept in the raw stream, excluded from the visible violations) without disabling the
            // rule globally. Ignores are not inherited from parent objects.
            var ignored = BpaIgnoreStore.IsIgnored(obj, rule.Id);
            results.Add(BpaResult.ForViolation(rule, ToViolation(rule, obj), ignored));
        }

        if (outcome.Status != BpaEvaluationStatus.Ok)
            results.Add(BpaResult.Sentinel(
                outcome.Status == BpaEvaluationStatus.CompilationError
                    ? BpaResultKind.CompilationError
                    : BpaResultKind.EvaluationError,
                rule,
                outcome.ErrorMessage,
                scopeLabel));
    }

    /// <summary>The reason recorded on a rule skipped for missing VertiPaq statistics.</summary>
    public const string MissingVertipaqStatsMessage =
        "Needs VertiPaq statistics (Vertipaq_* annotations), which this model does not have.";

    /// <summary>
    /// The command that writes the statistics these rules read. It needs a live engine: a
    /// connected model, or a local model in workspace mode (statistics come from its mirror).
    /// </summary>
    public const string VertipaqAnnotateCommand = "tx vertipaq --annotate --save";

    /// <summary>Connects a plain model file to a deployed copy (workspace mode) so statistics can be read.</summary>
    public const string VertipaqWorkspaceConnectCommand = "tx connect <path> -w <workspace> <model>";

    /// <summary>Reads statistics from a file exported off a deployed copy, without annotating the model.</summary>
    public const string VertipaqVpaxCommand = "tx bpa run --vpax <file.vpax>";

    private const string VertipaqAnnotationPrefix = "Annotation:Vertipaq_";

    /// <summary>Whether a rule expression reads a <c>Vertipaq_*</c> statistics annotation.</summary>
    internal static bool ReadsVertipaqStats(string expression)
        => expression.Contains("\"Vertipaq_", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Whether any object in the snapshot (or the model itself) carries a <c>Vertipaq_*</c>
    /// annotation. <c>tx vertipaq --annotate</c> writes them model-wide in one pass, so one
    /// present annotation means the statistics were collected.
    /// </summary>
    internal static bool HasVertipaqStats(ModelSnapshot snapshot)
    {
        return HasStat(snapshot.Properties) || snapshot.Objects.Any(Walk);

        static bool Walk(ModelObject obj) => HasStat(obj.Properties) || obj.Children.Any(Walk);

        static bool HasStat(IReadOnlyDictionary<string, string>? properties)
            => properties is not null
                && properties.Keys.Any(k => k.StartsWith(VertipaqAnnotationPrefix, StringComparison.OrdinalIgnoreCase));
    }

    private static bool MatchesScope(IReadOnlyList<string> scope, BpaObject obj)
    {
        foreach (var token in scope)
            if (ObjectInScope(obj, token))
                return true;
        return false;
    }

    /// <summary>Whether an adapter object's real type satisfies a single rule scope token.</summary>
    private static bool ObjectInScope(BpaObject obj, string token) => obj switch
    {
        BpaColumn => Eq(token, "Column") || Eq(token, obj.Source.Property("ObjectType") ?? "DataColumn"),
        BpaMeasure => Eq(token, "Measure") || (Eq(token, "KPI") && obj.Source.Property("KPI") == "Present"),
        // "Table" scope excludes calculated tables and calculation-group tables (spec §10):
        // those have their own dedicated scopes.
        BpaTable => (Eq(token, "Table") && !IsCalculatedTable(obj) && !IsCalculationGroup(obj))
            || (Eq(token, "CalculatedTable") && IsCalculatedTable(obj))
            || (Eq(token, "CalculationGroup") && IsCalculationGroup(obj)),
        BpaDataSource ds => Eq(token, "DataSource")
            || (Eq(token, "StructuredDataSource") && Eq(ds.Type, "Structured"))
            || (Eq(token, "ProviderDataSource") && Eq(ds.Type, "Provider")),
        _ => false
    };

    private sealed record Suppression(IReadOnlySet<string> ModelIgnored, IReadOnlySet<string> UserDisabled)
    {
        public BpaRuleSuppression For(string ruleId)
            => (UserDisabled.Contains(ruleId) ? BpaRuleSuppression.User : BpaRuleSuppression.None)
                | (ModelIgnored.Contains(ruleId) ? BpaRuleSuppression.Model : BpaRuleSuppression.None);
    }

    private static bool Eq(string a, string b) => a.Equals(b, StringComparison.OrdinalIgnoreCase);

    private static bool IsCalculatedTable(BpaObject obj)
        => obj.Source.Property("TableIsCalc") == "true";

    private static bool IsCalculationGroup(BpaObject obj)
        => obj.Source.Property("TableObjectType") == "CalculationGroup";

    private static bool MatchesPathFilter(ModelObject obj, string pathFilter)
    {
        if (obj.Path.StartsWith(pathFilter, StringComparison.OrdinalIgnoreCase))
            return true;

        if (pathFilter.Contains('*'))
        {
            var pattern = "^" + Regex.Escape(pathFilter).Replace("\\*", ".*") + "$";
            return Regex.IsMatch(obj.Path, pattern, RegexOptions.IgnoreCase);
        }

        var slashIndex = obj.Path.IndexOf('/');
        if (slashIndex > 0)
        {
            var tableName = obj.Path[..slashIndex];
            if (tableName.Equals(pathFilter, StringComparison.OrdinalIgnoreCase))
                return true;
        }

        return false;
    }

    private static BpaViolation ToViolation(BpaRule rule, ModelObject obj)
        => new(
            rule.Id,
            rule.Name,
            rule.Category,
            rule.Severity,
            ReferenceObjectType(obj),
            ReferenceObjectName(obj),
            obj.Path,
            rule.Description,
            BpaFixer.IsSupported(rule.FixExpression),
            obj.Kind);

    private static string ReferenceObjectType(ModelObject obj)
    {
        if (obj.Property("ObjectType") == "Model")
            return "Model";

        return obj.Kind switch
        {
            ModelObjectKind.Table => "Table (Import)",
            ModelObjectKind.Column or ModelObjectKind.CalculatedColumn => "Column",
            ModelObjectKind.Measure => "Measure",
            ModelObjectKind.Partition => "Partition",
            ModelObjectKind.Relationship => "Relationship",
            _ => obj.Kind.ToString()
        };
    }

    private static string ReferenceObjectName(ModelObject obj)
    {
        if (obj.Property("ObjectType") == "Model")
            return "Model";

        var parts = obj.Path.Split('/', StringSplitOptions.RemoveEmptyEntries);
        return obj.Kind switch
        {
            ModelObjectKind.Table => $"'{obj.Name}'",
            ModelObjectKind.Column or ModelObjectKind.CalculatedColumn when parts.Length >= 2 => $"'{parts[0]}'[{obj.Name}]",
            ModelObjectKind.Measure => $"[{obj.Name}]",
            // A permission is named after its table, so the role tells same-table permissions apart.
            ModelObjectKind.TablePermission when parts.Length >= 3 => $"{parts[1]}/{obj.Name}",
            _ => obj.Name
        };
    }
}

public sealed record BpaEngineOptions(
    IReadOnlyList<BpaRule> Rules,
    string? PathFilter = null,
    IReadOnlyList<string>? RuleIds = null,
    IReadOnlyList<string>? DisabledRuleIds = null);
