using Tomix.Core.Models;
using Tomix.Core.Rules;

namespace Tomix.App.Bpa;

public sealed record BpaRunRequest(
    ModelReference Model,
    IReadOnlyList<string>? RulesFiles = null,
    bool NoDefaults = false,
    string? PathFilter = null,
    IReadOnlyList<string>? RuleIds = null,
    bool Fix = false,
    bool AllowDelete = false,
    string? Ruleset = null,
    string? FailOn = null,
    bool Save = false,
    string? SaveTo = null,
    string Serialization = "",
    bool Force = false,
    bool NoModelRules = false,
    bool AllowExternalRules = false,
    bool Stage = false,
    bool Revert = false,
    bool NoSync = false,
    bool Overwrite = false,
    string? VpaxPath = null,
    BpaSeverityFilter FixSeverities = default);

public readonly record struct BpaSeverityFilter(bool Errors, bool Warnings, bool Info)
{
    public bool Includes(RuleSeverity severity)
        => this == default
            || (Errors && severity == RuleSeverity.Error)
            || (Warnings && severity == RuleSeverity.Warning)
            || (Info && severity == RuleSeverity.Info);
}
