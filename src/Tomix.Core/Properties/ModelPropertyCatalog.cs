using Tomix.Core.Models;

namespace Tomix.Core.Properties;

/// <summary>
/// The single catalog of model-object properties. Every command that surfaces properties
/// (get, ls, find, diff, set/add error hints) consumes these descriptors, so a property added
/// here appears in JSON, CSV, and text output everywhere at once and the formats cannot drift.
/// Conventions: absent string values project as <c>""</c> (never null); data types are
/// canonicalized via <see cref="NormalizeDataType"/> with <c>Unknown</c> treated as absent.
/// </summary>
public static class ModelPropertyCatalog
{
    private const string NamesScope = "names";
    private const string ExpressionsScope = "expressions";
    private const string DescriptionsScope = "descriptions";
    private const string FormatStringsScope = "formatstrings";
    private const string DisplayFoldersScope = "displayfolders";

    private static readonly IReadOnlyList<PropertyDescriptor> Table =
    [
        Name(writable: true),
        Description(writable: true),
        IsHidden(writable: true),
        new("dataCategory", "DataCategory", o => Bag(o, PropertyBagKeys.DataCategory), Writable: true, Diffable: true),
        new("lineageTag", "LineageTag", o => Bag(o, PropertyBagKeys.LineageTag), Writable: true),
        new("columns", "Columns", o => Count(o, ModelObjectKind.Column, ModelObjectKind.CalculatedColumn)),
        new("measures", "Measures", o => Count(o, ModelObjectKind.Measure)),
        new("hierarchies", "Hierarchies", o => Count(o, ModelObjectKind.Hierarchy)),
        new("partitions", "Partitions", o => Count(o, ModelObjectKind.Partition)),
        new("refreshPolicy", "RefreshPolicy", o => Bag(o, PropertyBagKeys.RefreshPolicy)),
        new("refreshPolicySourceExpression", "RefreshPolicySourceExpression", o => Bag(o, PropertyBagKeys.RefreshPolicySourceExpression), Searchable: true, SearchScope: ExpressionsScope),
        new("refreshPolicyPollingExpression", "RefreshPolicyPollingExpression", o => Bag(o, PropertyBagKeys.RefreshPolicyPollingExpression), Searchable: true, SearchScope: ExpressionsScope),
        // Calculation-group selection expressions; empty for regular tables.
        new("noSelectionExpression", "NoSelectionExpression", o => Bag(o, PropertyBagKeys.NoSelectionExpression), Searchable: true, SearchScope: ExpressionsScope),
        new("multipleOrEmptySelectionExpression", "MultipleOrEmptySelectionExpression", o => Bag(o, PropertyBagKeys.MultipleOrEmptySelectionExpression), Searchable: true, SearchScope: ExpressionsScope),
        new("defaultDetailRowsExpression", "DefaultDetailRowsExpression", o => Bag(o, PropertyBagKeys.DefaultDetailRowsExpression), Searchable: true, SearchScope: ExpressionsScope, Diffable: true),
        // Refresh/aggregation/DirectLake behavior, source precedence, and the source lineage tag
        // carry model semantics; the visibility/system flags below are writable for parity but
        // not diffable: they carry no model semantics diff should report on.
        new("isPrivate", "IsPrivate", o => BoolBag(o, PropertyBagKeys.IsPrivate), Writable: true),
        new("excludeFromModelRefresh", "ExcludeFromModelRefresh", o => BoolBag(o, PropertyBagKeys.ExcludeFromModelRefresh), Writable: true, Diffable: true),
        new("excludeFromAutomaticAggregations", "ExcludeFromAutomaticAggregations", o => BoolBag(o, PropertyBagKeys.ExcludeFromAutomaticAggregations), Writable: true, Diffable: true),
        new("alternateSourcePrecedence", "AlternateSourcePrecedence", o => IntBag(o, PropertyBagKeys.AlternateSourcePrecedence), Writable: true, Diffable: true),
        new("showAsVariationsOnly", "ShowAsVariationsOnly", o => BoolBag(o, PropertyBagKeys.ShowAsVariationsOnly), Writable: true),
        new("systemManaged", "SystemManaged", o => BoolBag(o, PropertyBagKeys.SystemManaged), Writable: true),
        new("directLakeIndexingBehavior", "DirectLakeIndexingBehavior", o => Bag(o, PropertyBagKeys.DirectLakeIndexingBehavior), Writable: true, Diffable: true),
        new("sourceLineageTag", "SourceLineageTag", o => Bag(o, PropertyBagKeys.SourceLineageTag), Writable: true, Diffable: true),
        // Calculation-group precedence; set rejects it and the hint hides it on plain tables.
        new("precedence", "Precedence", o => IntBag(o, PropertyBagKeys.Precedence), Writable: true, Diffable: true)
    ];

    private static readonly IReadOnlyList<PropertyDescriptor> RefreshPolicy =
    [
        Name(writable: false),
        new("mode", "Mode", o => o.PolicyInfo?.Mode ?? "", Writable: true, Diffable: true),
        new("rollingWindowGranularity", "RollingWindowGranularity", o => o.PolicyInfo?.RollingWindowGranularity ?? "", Writable: true, Diffable: true),
        new("rollingWindowPeriods", "RollingWindowPeriods", o => o.PolicyInfo?.RollingWindowPeriods ?? 0, Writable: true, Diffable: true),
        new("incrementalGranularity", "IncrementalGranularity", o => o.PolicyInfo?.IncrementalGranularity ?? "", Writable: true, Diffable: true),
        new("incrementalPeriods", "IncrementalPeriods", o => o.PolicyInfo?.IncrementalPeriods ?? 0, Writable: true, Diffable: true),
        new("incrementalPeriodsOffset", "IncrementalPeriodsOffset", o => o.PolicyInfo?.IncrementalOffset ?? 0, Writable: true, Diffable: true),
        new("sourceExpression", "SourceExpression", o => o.PolicyInfo?.SourceExpression ?? "", Writable: true, Diffable: true),
        new("pollingExpression", "PollingExpression", o => o.PolicyInfo?.PollingExpression ?? "", Writable: true, Diffable: true),
        new("policyPartitions", "PolicyPartitions", o => o.PolicyInfo?.PolicyPartitions ?? []),
        new("issues", "Issues", o => o.PolicyInfo?.Issues ?? [])
    ];

    private static readonly IReadOnlyList<PropertyDescriptor> Measure =
    [
        Name(writable: true),
        Description(writable: true),
        IsHidden(writable: true),
        Expression(writable: true),
        FormatString(),
        DisplayFolder(),
        DataType(diffable: true),
        new("detailRowsExpression", "DetailRowsExpression", o => Bag(o, PropertyBagKeys.DetailRowsExpression), Searchable: true, SearchScope: ExpressionsScope, Diffable: true),
        new("formatStringExpression", "FormatStringExpression", o => Bag(o, PropertyBagKeys.FormatStringExpression), Searchable: true, SearchScope: ExpressionsScope, Diffable: true),
        new("kpi", "KPI", o => Bag(o, PropertyBagKeys.Kpi), Diffable: true),
        new("kpiTargetExpression", "KpiTargetExpression", o => Bag(o, PropertyBagKeys.KpiTargetExpression), Diffable: true),
        new("kpiStatusExpression", "KpiStatusExpression", o => Bag(o, PropertyBagKeys.KpiStatusExpression), Diffable: true),
        new("kpiTrendExpression", "KpiTrendExpression", o => Bag(o, PropertyBagKeys.KpiTrendExpression), Diffable: true),
        new("lineageTag", "LineageTag", o => Bag(o, PropertyBagKeys.LineageTag), Writable: true),
        new("dataCategory", "DataCategory", o => Bag(o, PropertyBagKeys.DataCategory), Writable: true, Diffable: true),
        new("isSimpleMeasure", "IsSimpleMeasure", o => BoolBag(o, PropertyBagKeys.IsSimpleMeasure), Writable: true, Diffable: true),
        new("sourceLineageTag", "SourceLineageTag", o => Bag(o, PropertyBagKeys.SourceLineageTag), Writable: true, Diffable: true)
    ];

    private static readonly IReadOnlyList<PropertyDescriptor> Column =
    [
        Name(writable: true),
        Description(writable: true),
        new("sourceColumn", "SourceColumn", o => o.SourceColumn ?? "", Writable: true),
        Expression(writable: false),
        // Not diffable: a column's Detail IS its data type, and diff already compares Detail
        // in its fixed identity set — marking this diffable would report the same edit twice.
        DataType(diffable: false, writable: true),
        IsHidden(writable: true),
        FormatString(),
        DisplayFolder(),
        new("sortByColumn", "SortByColumn", o => Bag(o, PropertyBagKeys.SortByColumn), Writable: true, Diffable: true),
        new("summarizeBy", "SummarizeBy", o => Bag(o, PropertyBagKeys.SummarizeBy), Writable: true, Diffable: true),
        new("lineageTag", "LineageTag", o => Bag(o, PropertyBagKeys.LineageTag), Writable: true),
        new("sourceLineageTag", "SourceLineageTag", o => Bag(o, PropertyBagKeys.SourceLineageTag), Writable: true, Diffable: true),
        new("dataCategory", "DataCategory", o => Bag(o, PropertyBagKeys.DataCategory), Writable: true, Diffable: true),
        new("isKey", "IsKey", o => BoolBag(o, PropertyBagKeys.IsKey), Writable: true, Diffable: true),
        new("isNullable", "IsNullable", o => BoolBag(o, PropertyBagKeys.IsNullable), Writable: true, Diffable: true, Default: true),
        new("isUnique", "IsUnique", o => BoolBag(o, PropertyBagKeys.IsUnique), Writable: true, Diffable: true),
        new("isAvailableInMDX", "IsAvailableInMDX", o => BoolBag(o, PropertyBagKeys.IsAvailableInMDX), Writable: true, Diffable: true, Default: true),
        new("keepUniqueRows", "KeepUniqueRows", o => BoolBag(o, PropertyBagKeys.KeepUniqueRows), Writable: true, Diffable: true),
        new("encodingHint", "EncodingHint", o => Bag(o, PropertyBagKeys.EncodingHint), Writable: true, Diffable: true),
        // Display/plumbing properties below are writable for parity but not diffable: they carry
        // no model semantics diff should report on.
        new("alignment", "Alignment", o => Bag(o, PropertyBagKeys.Alignment), Writable: true),
        new("tableDetailPosition", "TableDetailPosition", o => IntBag(o, PropertyBagKeys.TableDetailPosition), Writable: true, Default: -1),
        new("isDefaultLabel", "IsDefaultLabel", o => BoolBag(o, PropertyBagKeys.IsDefaultLabel), Writable: true),
        new("isDefaultImage", "IsDefaultImage", o => BoolBag(o, PropertyBagKeys.IsDefaultImage), Writable: true),
        new("displayOrdinal", "DisplayOrdinal", o => IntBag(o, PropertyBagKeys.DisplayOrdinal), Writable: true),
        new("sourceProviderType", "SourceProviderType", o => Bag(o, PropertyBagKeys.SourceProviderType), Writable: true),
        new("isDataTypeInferred", "IsDataTypeInferred", o => BoolBag(o, PropertyBagKeys.IsDataTypeInferred), Writable: true)
    ];

    // The generic keys (including the always-empty expression) stay in place so existing
    // JSON/CSV consumers keep their schema; displayFolder is appended, not substituted.
    private static readonly IReadOnlyList<PropertyDescriptor> Hierarchy =
    [
        Name(writable: true),
        Description(writable: true),
        IsHidden(writable: true),
        new("detail", "Detail", o => o.Detail ?? ""),
        Expression(writable: false),
        DisplayFolder(),
        new("hideMembers", "HideMembers", o => Bag(o, PropertyBagKeys.HideMembers), Writable: true, Diffable: true),
        new("lineageTag", "LineageTag", o => Bag(o, PropertyBagKeys.LineageTag), Writable: true),
        new("sourceLineageTag", "SourceLineageTag", o => Bag(o, PropertyBagKeys.SourceLineageTag), Writable: true, Diffable: true)
    ];

    // The generic keys levels answered before the catalog modeled them (including the
    // always-empty expression and isHidden — TOM has no such Level properties) stay in
    // place so existing JSON/CSV consumers keep their schema; detail remains the level's
    // column name and the writable scalars are appended, not substituted.
    private static readonly IReadOnlyList<PropertyDescriptor> Level =
    [
        Name(writable: true),
        Description(writable: true),
        IsHidden(writable: false),
        new("detail", "Detail", o => o.Detail ?? ""),
        Expression(writable: false),
        new("ordinal", "Ordinal", o => IntBag(o, PropertyBagKeys.Ordinal), Writable: true, Diffable: true),
        new("lineageTag", "LineageTag", o => Bag(o, PropertyBagKeys.LineageTag), Writable: true),
        new("sourceLineageTag", "SourceLineageTag", o => Bag(o, PropertyBagKeys.SourceLineageTag), Writable: true, Diffable: true)
    ];

    private static readonly IReadOnlyList<PropertyDescriptor> Partition =
    [
        Name(writable: true),
        Description(writable: true),
        Expression(writable: true),
        // Not diffable: mode is the partition's Detail (which diff already compares in its
        // fixed identity set) — marking it diffable would report the same edit twice.
        new("mode", "Mode", o => o.Detail ?? "", Writable: true),
        new("dataView", "DataView", o => Bag(o, PropertyBagKeys.DataView), Writable: true, Diffable: true),
        new("queryGroup", "QueryGroup", o => Bag(o, PropertyBagKeys.QueryGroup), Writable: true, Diffable: true),
        new("retainDataTillForceCalculate", "RetainDataTillForceCalculate", o => BoolBag(o, PropertyBagKeys.RetainDataTillForceCalculate), Writable: true, Diffable: true)
    ];

    private static readonly IReadOnlyList<PropertyDescriptor> Relationship =
    [
        // Not searchable: the name is synthesized from the endpoint columns, not authored
        // text, and replace never rewrites it. Relationship annotations remain searchable.
        // Writable 'name' sets the underlying TOM relationship name; the display name here
        // stays endpoint-derived.
        new("name", "Name", o => o.Name, Writable: true),
        // Endpoints, cardinality, and active state are also encoded in the relationship's Detail
        // string, which diff already compares in its fixed identity set — only properties absent
        // from Detail are diffable here, so an edit is never reported twice. The endpoints
        // themselves are read-only: re-pointing a relationship is not a supported edit.
        new("fromColumn", "FromColumn", o => Bag(o, PropertyBagKeys.FromColumn)),
        new("toColumn", "ToColumn", o => Bag(o, PropertyBagKeys.ToColumn)),
        new("fromCardinality", "FromCardinality", o => Bag(o, PropertyBagKeys.FromCardinality), Writable: true),
        new("toCardinality", "ToCardinality", o => Bag(o, PropertyBagKeys.ToCardinality), Writable: true),
        new("crossFilteringBehavior", "CrossFilteringBehavior", o => Bag(o, PropertyBagKeys.CrossFilteringBehavior), Writable: true, Diffable: true, Default: "OneDirection"),
        new("isActive", "IsActive", o => Bag(o, PropertyBagKeys.IsActive) == "true", Writable: true, Default: true),
        // RelyOnReferentialIntegrity is documented "Unused; reserved for future use" in TOM but
        // is a real settable bool, so it stays in the writable surface.
        new("securityFilteringBehavior", "SecurityFilteringBehavior", o => Bag(o, PropertyBagKeys.SecurityFilteringBehavior), Writable: true, Diffable: true, Default: "OneDirection"),
        new("relyOnReferentialIntegrity", "RelyOnReferentialIntegrity", o => BoolBag(o, PropertyBagKeys.RelyOnReferentialIntegrity), Writable: true, Diffable: true),
        new("joinOnDateBehavior", "JoinOnDateBehavior", o => Bag(o, PropertyBagKeys.JoinOnDateBehavior), Writable: true, Diffable: true, Default: "DateAndTime")
    ];

    private static readonly IReadOnlyList<PropertyDescriptor> Role =
    [
        Name(writable: true),
        Description(writable: true),
        // ModelPermission is the role's Detail, which diff already compares — not diffable here.
        new("modelPermission", "ModelPermission", o => o.Detail ?? "", Writable: true),
        new("rlsExpression", "RlsExpression", o => Bag(o, PropertyBagKeys.RlsExpression), Diffable: true),
        new("members", "Members", o => Count(o, ModelObjectKind.RoleMember))
    ];

    // The generic keys members answered before the catalog modeled them (description, isHidden,
    // detail, and expression are always empty — TOM has no such member properties) stay in place
    // so existing JSON/CSV consumers keep their schema; the identity fields are appended.
    private static readonly IReadOnlyList<PropertyDescriptor> RoleMember =
    [
        Name(writable: true),
        Description(writable: false),
        IsHidden(writable: false),
        new("detail", "Detail", o => o.Detail ?? ""),
        Expression(writable: false),
        // memberId is plumbing like the lineage tags — writable but not diffed.
        new("memberId", "MemberId", o => Bag(o, PropertyBagKeys.MemberId), Writable: true),
        new("identityProvider", "IdentityProvider", o => Bag(o, PropertyBagKeys.IdentityProvider), Writable: true, Diffable: true),
        new("memberType", "MemberType", o => Bag(o, PropertyBagKeys.MemberType), Writable: true, Diffable: true)
    ];

    private static readonly IReadOnlyList<PropertyDescriptor> Kpi =
    [
        Name(writable: false),
        Description(writable: true),
        // KPI expressions are diffed via the parent measure's kpi* properties — not diffable here.
        // They are searchable here (and only here) so find reports each site exactly once.
        new("targetExpression", "TargetExpression", o => Bag(o, PropertyBagKeys.KpiTargetExpression), Writable: true, Searchable: true, SearchScope: ExpressionsScope),
        new("statusExpression", "StatusExpression", o => Bag(o, PropertyBagKeys.KpiStatusExpression), Writable: true, Searchable: true, SearchScope: ExpressionsScope),
        new("trendExpression", "TrendExpression", o => Bag(o, PropertyBagKeys.KpiTrendExpression), Writable: true, Searchable: true, SearchScope: ExpressionsScope),
        // Only surfaced here (the measure's kpi* properties omit it), so it is diffable.
        new("targetFormatString", "TargetFormatString", o => Bag(o, PropertyBagKeys.KpiTargetFormatString), Writable: true, Searchable: true, SearchScope: FormatStringsScope, Diffable: true),
        // Presentation strings below are only surfaced here (the measure's kpi* properties omit
        // them), so — like targetFormatString — they are diffable.
        new("statusGraphic", "StatusGraphic", o => Bag(o, PropertyBagKeys.StatusGraphic), Writable: true, Diffable: true),
        new("trendGraphic", "TrendGraphic", o => Bag(o, PropertyBagKeys.TrendGraphic), Writable: true, Diffable: true),
        new("statusDescription", "StatusDescription", o => Bag(o, PropertyBagKeys.StatusDescription), Writable: true, Diffable: true),
        new("targetDescription", "TargetDescription", o => Bag(o, PropertyBagKeys.TargetDescription), Writable: true, Diffable: true),
        new("trendDescription", "TrendDescription", o => Bag(o, PropertyBagKeys.TrendDescription), Writable: true, Diffable: true)
    ];

    private static readonly IReadOnlyList<PropertyDescriptor> TablePermission =
    [
        // Not searchable and not writable: TOM derives the permission's name from the referenced
        // table, so the site is find/replace-addressable only via the table, and renaming throws.
        new("name", "Name", o => o.Name),
        // MetadataPermission is the permission's Detail, which diff already compares — not diffable here.
        new("metadataPermission", "MetadataPermission", o => o.Detail ?? "", Writable: true),
        // The RLS filter is diffed via the parent role's rlsExpression — not diffable here.
        // It is searchable here (the role's aggregated rlsExpression is not) so find reports
        // each filter exactly once, at the object replace rewrites.
        new("filterExpression", "FilterExpression", o => o.Expression ?? "", Writable: true, Searchable: true, SearchScope: ExpressionsScope)
    ];

    private static readonly IReadOnlyList<PropertyDescriptor> NamedExpression =
    [
        Name(writable: true),
        Description(writable: true),
        Expression(writable: true),
        new("kind", "Kind", o => Bag(o, PropertyBagKeys.ExpressionKind), Writable: true, Diffable: true),
        new("remoteParameterName", "RemoteParameterName", o => Bag(o, PropertyBagKeys.RemoteParameterName), Writable: true, Diffable: true),
        new("lineageTag", "LineageTag", o => Bag(o, PropertyBagKeys.LineageTag), Writable: true),
        new("sourceLineageTag", "SourceLineageTag", o => Bag(o, PropertyBagKeys.SourceLineageTag), Writable: true, Diffable: true)
    ];

    private static readonly IReadOnlyList<PropertyDescriptor> Function =
    [
        Name(writable: true),
        Description(writable: true),
        IsHidden(writable: true),
        Expression(writable: true),
        new("lineageTag", "LineageTag", o => Bag(o, PropertyBagKeys.LineageTag), Writable: true),
        new("sourceLineageTag", "SourceLineageTag", o => Bag(o, PropertyBagKeys.SourceLineageTag), Writable: true, Diffable: true)
    ];

    // Calculation items carry no TOM lineage tags or hidden flag; the generic keys stay
    // in place for schema stability and the writable surface is appended.
    private static readonly IReadOnlyList<PropertyDescriptor> CalculationItem =
    [
        Name(writable: true),
        Description(writable: true),
        IsHidden(writable: false),
        new("detail", "Detail", o => o.Detail ?? ""),
        Expression(writable: true),
        new("ordinal", "Ordinal", o => IntBag(o, PropertyBagKeys.Ordinal), Writable: true, Diffable: true)
    ];

    // Secret-bearing fields (connection strings, accounts, passwords, credentials) are
    // deliberately absent: secrets are never accepted via argv (docs/cli-ux-guidelines.md).
    // Provider-only and structured-only tokens are trimmed from hints applier-side.
    private static readonly IReadOnlyList<PropertyDescriptor> DataSource =
    [
        Name(writable: true),
        Description(writable: true),
        IsHidden(writable: false),
        new("detail", "Detail", o => o.Detail ?? ""),
        Expression(writable: false),
        new("maxConnections", "MaxConnections", o => IntBag(o, PropertyBagKeys.MaxConnections), Writable: true, Diffable: true),
        new("impersonationMode", "ImpersonationMode", o => Bag(o, PropertyBagKeys.ImpersonationMode), Writable: true, Diffable: true),
        new("isolation", "Isolation", o => Bag(o, PropertyBagKeys.Isolation), Writable: true, Diffable: true),
        new("timeout", "Timeout", o => IntBag(o, PropertyBagKeys.Timeout), Writable: true),
        new("contextExpression", "ContextExpression", o => Bag(o, PropertyBagKeys.ContextExpression), Writable: true, Diffable: true)
    ];

    // The model root uses this property contract for set hints and 'get .' read-back.
    // compatibilityLevel stays out of diff (it has no per-kind bag identity); the semantic scalars diff normally.
    private static readonly IReadOnlyList<PropertyDescriptor> Model =
    [
        Name(writable: false),
        Description(writable: true),
        IsHidden(writable: false),
        new("detail", "Detail", o => o.Detail ?? ""),
        Expression(writable: false),
        new("compatibilityLevel", "CompatibilityLevel", o => IntBag(o, PropertyBagKeys.CompatibilityLevel), Writable: true),
        new("compatibilityMode", "CompatibilityMode", o => Bag(o, PropertyBagKeys.CompatibilityMode)),
        new("databaseName", "DatabaseName", o => Bag(o, PropertyBagKeys.DatabaseName)),
        new("databaseId", "DatabaseId", o => Bag(o, PropertyBagKeys.DatabaseId)),
        new("defaultPowerBIDataSourceVersion", "DefaultPowerBIDataSourceVersion", o => Bag(o, PropertyBagKeys.DefaultPowerBIDataSourceVersion)),
        new("culture", "Culture", o => Bag(o, PropertyBagKeys.Culture), Writable: true, Diffable: true),
        new("collation", "Collation", o => Bag(o, PropertyBagKeys.Collation), Writable: true, Diffable: true),
        new("discourageImplicitMeasures", "DiscourageImplicitMeasures", o => BoolBag(o, PropertyBagKeys.DiscourageImplicitMeasures), Writable: true, Diffable: true),
        new("discourageCompositeModels", "DiscourageCompositeModels", o => BoolBag(o, PropertyBagKeys.DiscourageCompositeModels), Writable: true, Diffable: true),
        // TOM's setter validates DiscourageReportMeasures against the internal-only
        // compatibility sentinel (Int32.MaxValue), so no real model can ever set it;
        // it stays a read-only field.
        new("discourageReportMeasures", "DiscourageReportMeasures", o => BoolBag(o, PropertyBagKeys.DiscourageReportMeasures)),
        new("defaultMode", "DefaultMode", o => Bag(o, PropertyBagKeys.DefaultMode), Writable: true, Diffable: true, Default: "Import"),
        new("defaultDataView", "DefaultDataView", o => Bag(o, PropertyBagKeys.DefaultDataView), Writable: true, Diffable: true, Default: "Full"),
        new("maxParallelismPerQuery", "MaxParallelismPerQuery", o => IntBag(o, PropertyBagKeys.MaxParallelismPerQuery), Writable: true, Diffable: true),
        new("maxParallelismPerRefresh", "MaxParallelismPerRefresh", o => IntBag(o, PropertyBagKeys.MaxParallelismPerRefresh), Writable: true, Diffable: true, Default: -1),
        new("sourceQueryCulture", "SourceQueryCulture", o => Bag(o, PropertyBagKeys.SourceQueryCulture), Writable: true, Diffable: true),
        new("forceUniqueNames", "ForceUniqueNames", o => BoolBag(o, PropertyBagKeys.ForceUniqueNames), Writable: true, Diffable: true)
    ];

    private static readonly IReadOnlyList<PropertyDescriptor> Generic =
    [
        Name(writable: false),
        Description(writable: false),
        IsHidden(writable: false),
        new("detail", "Detail", o => o.Detail ?? ""),
        Expression(writable: false)
    ];

    /// <summary>The fallback descriptors every kind can answer; used for mixed-kind listings.</summary>
    public static IReadOnlyList<PropertyDescriptor> GenericDescriptors => Generic;

    public static IReadOnlyList<PropertyDescriptor> For(ModelObjectKind kind) => kind switch
    {
        ModelObjectKind.Table => Table,
        ModelObjectKind.RefreshPolicy => RefreshPolicy,
        ModelObjectKind.Measure => Measure,
        // Calculated columns project the same property surface as data columns.
        ModelObjectKind.Column or ModelObjectKind.CalculatedColumn => Column,
        ModelObjectKind.Hierarchy => Hierarchy,
        ModelObjectKind.Level => Level,
        ModelObjectKind.Partition => Partition,
        ModelObjectKind.Relationship => Relationship,
        ModelObjectKind.Role => Role,
        ModelObjectKind.RoleMember => RoleMember,
        ModelObjectKind.Kpi => Kpi,
        ModelObjectKind.TablePermission => TablePermission,
        ModelObjectKind.Expression => NamedExpression,
        ModelObjectKind.Function => Function,
        ModelObjectKind.CalculationItem => CalculationItem,
        ModelObjectKind.DataSource => DataSource,
        ModelObjectKind.Model => Model,
        _ => Generic
    };

    /// <summary>
    /// Projects the object's full property set, ordered and keyed by JSON key. Annotations from
    /// the property bag are appended after the descriptors as <c>annotation:&lt;name&gt;</c>
    /// entries (name-ordered), then translations as <c>translation:&lt;culture&gt;/&lt;property&gt;</c>,
    /// the token <c>set</c> takes. Both appear in JSON and text output, while CSV stays limited to
    /// the fixed descriptor columns.
    /// </summary>
    public static IReadOnlyDictionary<string, object?> Project(ModelObject obj)
    {
        var properties = new Dictionary<string, object?>();
        foreach (var descriptor in For(obj.Kind))
            properties[descriptor.JsonKey] = descriptor.Value(obj);

        if (obj.Properties is null)
            return properties;

        foreach (var (key, value) in obj.Properties
                     .Where(p => p.Key.StartsWith(PropertyBagKeys.AnnotationPrefix, StringComparison.Ordinal))
                     .OrderBy(p => p.Key, StringComparer.Ordinal))
            properties[$"annotation:{key[PropertyBagKeys.AnnotationPrefix.Length..]}"] = value;

        foreach (var (key, value) in obj.Properties
                     .Where(p => p.Key.StartsWith(PropertyBagKeys.TranslationPrefix, StringComparison.Ordinal))
                     .OrderBy(p => p.Key, StringComparer.Ordinal))
        {
            // The bag carries the TOM property name (DisplayFolder); set and get use displayFolder.
            var spec = key[PropertyBagKeys.TranslationPrefix.Length..];
            var slash = spec.LastIndexOf('/');
            properties[$"translation:{spec[..(slash + 1)]}{char.ToLowerInvariant(spec[slash + 1])}{spec[(slash + 2)..]}"] = value;
        }

        return properties;
    }

    /// <summary>The find/replace scope tokens, in the order find documents them.</summary>
    public static IReadOnlyList<string> SearchScopes { get; } =
        [NamesScope, ExpressionsScope, DescriptionsScope, FormatStringsScope, DisplayFoldersScope];

    /// <summary>
    /// JSON keys of the properties the mutator can set on this kind, for error hints: exactly the
    /// catalog's writable descriptors, so kinds that model none (the generic fallback) yield an
    /// empty list — the mutator stays the authority for what is settable.
    /// </summary>
    public static IReadOnlyList<string> WritableTokens(ModelObjectKind kind)
        => For(kind).Where(d => d.Writable).Select(d => d.JsonKey).ToList();

    /// <summary>Writable fields for this particular object. Some setters apply only to a
    /// calculated column, calculation-group table or a particular partition or source type.</summary>
    public static IEnumerable<string> WritableTokens(ModelObject obj)
    {
        var columnType = Bag(obj, PropertyBagKeys.ColumnType);
        foreach (var descriptor in For(obj.Kind))
        {
            var key = descriptor.JsonKey;
            var writable = (obj.Kind, key) switch
            {
                (ModelObjectKind.Calendar or ModelObjectKind.Perspective, "name" or "description") => true,
                (ModelObjectKind.Culture, "name") => true,
                (ModelObjectKind.Table, "precedence") => Bag(obj, PropertyBagKeys.Precedence).Length > 0,
                (ModelObjectKind.CalculatedColumn, "expression") => columnType == "Calculated",
                (ModelObjectKind.Column or ModelObjectKind.CalculatedColumn, "sourceColumn") => columnType is "Data" or "CalculatedTableColumn",
                (ModelObjectKind.Partition, "retainDataTillForceCalculate") => Bag(obj, PropertyBagKeys.PartitionSourceType) == "Calculated",
                (ModelObjectKind.Partition, "expression") => Bag(obj, PropertyBagKeys.PartitionSourceType) == "M",
                (ModelObjectKind.DataSource, "impersonationMode" or "isolation" or "timeout") =>
                    obj.Properties?.ContainsKey(PropertyBagKeys.ImpersonationMode) == true,
                (ModelObjectKind.DataSource, "contextExpression") => obj.Properties?.ContainsKey(PropertyBagKeys.ContextExpression) == true,
                (ModelObjectKind.RoleMember, "identityProvider" or "memberType") => Bag(obj, PropertyBagKeys.MemberType).Length > 0,
                _ => descriptor.Writable
            };
            if (writable)
                yield return key;
        }
    }

    /// <summary>Canonicalizes a data-type name; <c>Unknown</c> and empty mean "absent" and map to <c>""</c>.</summary>
    public static string NormalizeDataType(string? raw)
        => raw?.Trim().ToLowerInvariant() switch
        {
            null or "" or "unknown" => "",
            "int64" => "Int64",
            "decimal" => "Decimal",
            "double" => "Double",
            "string" => "String",
            "boolean" or "bool" => "Boolean",
            "datetime" => "DateTime",
            _ => raw.Trim()
        };

    private static PropertyDescriptor Name(bool writable)
        => new("name", "Name", o => o.Name, Writable: writable, Searchable: true, SearchScope: NamesScope);

    private static PropertyDescriptor Description(bool writable)
        => new("description", "Description", o => o.Description ?? "", Writable: writable, Searchable: true, SearchScope: DescriptionsScope);

    private static PropertyDescriptor IsHidden(bool writable)
        => new("isHidden", "Hidden", o => o.Hidden, Writable: writable);

    private static PropertyDescriptor Expression(bool writable)
        => new("expression", "Expression", o => o.Expression ?? "", Writable: writable, Searchable: true, SearchScope: ExpressionsScope);

    private static PropertyDescriptor FormatString()
        => new("formatString", "FormatString", o => Bag(o, PropertyBagKeys.FormatString), Writable: true, Searchable: true, SearchScope: FormatStringsScope, Diffable: true);

    private static PropertyDescriptor DisplayFolder()
        => new("displayFolder", "DisplayFolder", o => Bag(o, PropertyBagKeys.DisplayFolder), Writable: true, Searchable: true, SearchScope: DisplayFoldersScope, Diffable: true);

    private static PropertyDescriptor DataType(bool diffable, bool writable = false)
        => new("dataType", "DataType", o => NormalizeDataType(o.Property(PropertyBagKeys.DataType) ?? o.Detail), Writable: writable, Diffable: diffable);

    private static string Bag(ModelObject obj, string key)
        => obj.Property(key) ?? "";

    private static bool BoolBag(ModelObject obj, string key)
        => Bag(obj, key) == "true";

    private static int IntBag(ModelObject obj, string key)
        => int.TryParse(Bag(obj, key), out var parsed) ? parsed : 0;

    private static int Count(ModelObject obj, params ModelObjectKind[] kinds)
        => obj.Children.Count(c => kinds.Contains(c.Kind));
}
