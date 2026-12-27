using Microsoft.AnalysisServices.Tabular;
using Tomix.Core.Models;
using Tomix.Core.Properties;

namespace Tomix.Provider.Tom;

public static class TomModelSummarizer
{
    private const string PropDataType = "DataType";
    private const string PropColumnType = PropertyBagKeys.ColumnType;
    private const string PropIsKey = PropertyBagKeys.IsKey;
    private const string PropIsAvailableInMdx = PropertyBagKeys.IsAvailableInMDX;
    private const string PropSummarizeBy = "SummarizeBy";
    private const string PropFormatString = "FormatString";
    private const string PropDisplayFolder = "DisplayFolder";
    private const string PropDataCategory = "DataCategory";
    private const string PropSortByColumn = "SortByColumn";
    private const string PropTableDataCategory = "TableDataCategory";
    private const string PropTableHasRls = "TableHasRls";
    private const string PropTableIsCalc = "TableIsCalc";
    private const string PropFromColumn = PropertyBagKeys.FromColumn;
    private const string PropToColumn = PropertyBagKeys.ToColumn;
    private const string PropFromTable = "FromTable";
    private const string PropToTable = "ToTable";
    private const string PropFromCardinality = PropertyBagKeys.FromCardinality;
    private const string PropToCardinality = PropertyBagKeys.ToCardinality;
    private const string PropCrossFilteringBehavior = PropertyBagKeys.CrossFilteringBehavior;
    private const string PropIsActive = PropertyBagKeys.IsActive;
    private const string PropSecurityFilteringBehavior = PropertyBagKeys.SecurityFilteringBehavior;
    private const string PropRelyOnReferentialIntegrity = PropertyBagKeys.RelyOnReferentialIntegrity;
    private const string PropJoinOnDateBehavior = PropertyBagKeys.JoinOnDateBehavior;
    private const string PropPartitionMode = "PartitionMode";
    private const string PropPartitionDataView = "DataView";
    private const string PropPartitionQueryGroup = "QueryGroup";
    private const string PropRlsExpression = PropertyBagKeys.RlsExpression;
    private const string PropMemberId = PropertyBagKeys.MemberId;
    private const string PropIdentityProvider = PropertyBagKeys.IdentityProvider;
    private const string PropMemberType = PropertyBagKeys.MemberType;
    private const string PropUsedInRelationships = "UsedInRelationships";
    private const string PropDetailRowsExpression = "DetailRowsExpression";
    private const string PropFormatStringExpression = "FormatStringExpression";
    private const string PropLineageTag = "LineageTag";
    private const string PropKpi = "KPI";
    private const string PropKpiTargetExpression = PropertyBagKeys.KpiTargetExpression;
    private const string PropKpiStatusExpression = PropertyBagKeys.KpiStatusExpression;
    private const string PropKpiTrendExpression = PropertyBagKeys.KpiTrendExpression;
    private const string PropKpiTargetFormatString = PropertyBagKeys.KpiTargetFormatString;
    private const string PropObjectType = "ObjectType";
    private const string PropUsedInHierarchies = "UsedInHierarchies";
    private const string PropUsedInVariations = "UsedInVariations";
    private const string PropAlternateOf = "AlternateOf";
    private const string PropRowLevelSecurity = "RowLevelSecurity";
    private const string PropPerspectives = "Perspectives";
    private const string PropTableObjectType = "TableObjectType";
    private const string PropRefreshPolicy = "RefreshPolicy";
    private const string PropDataSourceName = "DataSourceName";
    private const string PropDataSourceType = "DataSourceType";

    public static ModelSummary Summarize(Database database, string name)
    {
        var model = database.Model;
        return new ModelSummary(
            Name: name,
            CompatibilityLevel: database.CompatibilityLevel,
            Tables: model.Tables.Count,
            Columns: model.Tables.Sum(t => t.Columns.Count),
            Measures: model.Tables.Sum(t => t.Measures.Count),
            Relationships: model.Relationships.Count,
            Roles: model.Roles.Count);
    }

    public static ModelSnapshot Snapshot(Database database, string name) => Snapshot(database, name, ids: null);

    /// <summary>A snapshot whose objects carry their IDs from <paramref name="ids"/> (a live
    /// session's), or none when it is <c>null</c>.</summary>
    internal static ModelSnapshot Snapshot(Database database, string name, TomObjectIdMap? ids)
    {
        var model = database.Model;

        var relIndex = BuildRelationshipIndex(model);
        var rlsIndex = BuildRlsIndex(model);
        var hierarchyUsage = BuildHierarchyUsageIndex(model);
        var perspectiveMembership = BuildPerspectiveMembershipIndex(model);

        var objects = new List<ModelObject>();
        foreach (var table in model.Tables)
            objects.Add(BuildTable(table, relIndex, rlsIndex, hierarchyUsage, perspectiveMembership, ids));

        objects.AddRange(model.Relationships.Select(r => BuildRelationship(r, ids)));
        objects.AddRange(model.Roles.Select(r => BuildRole(r, ids)));
        objects.AddRange(model.Perspectives.Select(p =>
            Leaf(p.Name, ModelObjectKind.Perspective, $"Perspectives/{Segment(p.Name)}", detail: null,
                description: Desc(p.Description), id: ids?.GetOrAdd(p))));
        objects.AddRange(model.Cultures.Select(c =>
            Leaf(c.Name, ModelObjectKind.Culture, $"Cultures/{Segment(c.Name)}", detail: null, id: ids?.GetOrAdd(c))));
        objects.AddRange(model.DataSources.Select(d => BuildDataSource(d, ids)));
        objects.AddRange(model.Expressions.Select(e => BuildNamedExpression(e, ids)));
        objects.AddRange(model.Functions.Select(f => BuildFunction(f, ids)));

        var modelProps = new Dictionary<string, string>
        {
            // The snapshot display name can come from the file or folder when the database is unnamed.
            [PropertyBagKeys.DatabaseName] = database.Name ?? "",
            [PropertyBagKeys.DatabaseId] = database.ID ?? "",
            [PropertyBagKeys.CompatibilityMode] = database.CompatibilityMode.ToString(),
            [PropertyBagKeys.DefaultPowerBIDataSourceVersion] = model.DefaultPowerBIDataSourceVersion.ToString(),
            [PropertyBagKeys.CompatibilityLevel] = database.CompatibilityLevel.ToString(),
            [PropertyBagKeys.Culture] = model.Culture ?? "",
            [PropertyBagKeys.Collation] = model.Collation ?? "",
            [PropertyBagKeys.DiscourageImplicitMeasures] = model.DiscourageImplicitMeasures.ToString().ToLowerInvariant(),
            [PropertyBagKeys.DiscourageCompositeModels] = model.DiscourageCompositeModels.ToString().ToLowerInvariant(),
            [PropertyBagKeys.DiscourageReportMeasures] = model.DiscourageReportMeasures.ToString().ToLowerInvariant(),
            [PropertyBagKeys.DefaultMode] = model.DefaultMode.ToString(),
            [PropertyBagKeys.DefaultDataView] = model.DefaultDataView.ToString(),
            [PropertyBagKeys.MaxParallelismPerQuery] = model.MaxParallelismPerQuery.ToString(),
            [PropertyBagKeys.MaxParallelismPerRefresh] = model.MaxParallelismPerRefresh.ToString(),
            [PropertyBagKeys.SourceQueryCulture] = model.SourceQueryCulture ?? "",
            [PropertyBagKeys.ForceUniqueNames] = model.ForceUniqueNames.ToString().ToLowerInvariant()
        };
        AddAnnotations(modelProps, model.Annotations);
        AddTranslations(modelProps, model, model);

        return new ModelSnapshot(name, database.CompatibilityLevel, objects, modelProps, model.Description)
        {
            RootId = ids?.GetOrAdd(model)
        };
    }

    private static ModelObject BuildTable(
        Table table,
        Dictionary<string, HashSet<RelationshipEntry>> relIndex,
        Dictionary<string, List<string>> rlsIndex,
        Dictionary<string, List<string>> hierarchyUsage,
        Dictionary<string, List<string>> perspectiveMembership,
        TomObjectIdMap? ids)
    {
        var path = Segment(table.Name);
        var children = new List<ModelObject>();
        var isCalcGroup = table.CalculationGroup is not null;

        var tableProps = new Dictionary<string, string>
        {
            [PropDataCategory] = table.DataCategory ?? "",
            [PropLineageTag] = table.LineageTag ?? "",
            [PropTableHasRls] = rlsIndex.ContainsKey(table.Name).ToString().ToLowerInvariant(),
            [PropTableIsCalc] = (table.Partitions.Any(p => p.SourceType == PartitionSourceType.Calculated)).ToString().ToLowerInvariant(),
            [PropTableObjectType] = isCalcGroup ? "CalculationGroup" : "Table",
            [PropRowLevelSecurity] = rlsIndex.TryGetValue(table.Name, out var rls) ? string.Join("\n", rls) : "",
            [PropPerspectives] = perspectiveMembership.TryGetValue(table.Name, out var persp) ? string.Join("\n", persp) : "",
            [PropRefreshPolicy] = TomRefreshPolicyManager.Summarize(table),
            [PropertyBagKeys.RefreshPolicySourceExpression] = (table.RefreshPolicy as BasicRefreshPolicy)?.SourceExpression ?? "",
            [PropertyBagKeys.RefreshPolicyPollingExpression] = (table.RefreshPolicy as BasicRefreshPolicy)?.PollingExpression ?? "",
            [PropertyBagKeys.NoSelectionExpression] = table.CalculationGroup?.NoSelectionExpression?.Expression ?? "",
            [PropertyBagKeys.MultipleOrEmptySelectionExpression] = table.CalculationGroup?.MultipleOrEmptySelectionExpression?.Expression ?? "",
            [PropertyBagKeys.Precedence] = table.CalculationGroup?.Precedence.ToString() ?? "",
            [PropertyBagKeys.DefaultDetailRowsExpression] = table.DefaultDetailRowsDefinition?.Expression ?? "",
            [PropertyBagKeys.IsPrivate] = table.IsPrivate.ToString().ToLowerInvariant(),
            [PropertyBagKeys.ExcludeFromModelRefresh] = table.ExcludeFromModelRefresh.ToString().ToLowerInvariant(),
            [PropertyBagKeys.ExcludeFromAutomaticAggregations] = table.ExcludeFromAutomaticAggregations.ToString().ToLowerInvariant(),
            [PropertyBagKeys.AlternateSourcePrecedence] = table.AlternateSourcePrecedence.ToString(),
            [PropertyBagKeys.ShowAsVariationsOnly] = table.ShowAsVariationsOnly.ToString().ToLowerInvariant(),
            [PropertyBagKeys.SystemManaged] = table.SystemManaged.ToString().ToLowerInvariant(),
            [PropertyBagKeys.DirectLakeIndexingBehavior] = table.DirectLakeIndexingBehavior.ToString(),
            [PropertyBagKeys.SourceLineageTag] = table.SourceLineageTag ?? "",
            [PropObjectType] = "Table"
        };
        AddAnnotations(tableProps, table.Annotations);
        AddTranslations(tableProps, table, table.Model);

        foreach (var column in table.Columns.Where(c => c.Type != ColumnType.RowNumber))
            children.Add(BuildColumn(column, path, relIndex, hierarchyUsage, ids));

        children.AddRange(table.Measures.Select(m => BuildMeasure(m, path, ids)));

        children.AddRange(table.Hierarchies.Select(h => BuildHierarchy(h, path, ids)));

        if (isCalcGroup)
            children.AddRange(table.CalculationGroup!.CalculationItems.Select(ci => BuildCalculationItem(ci, path, ids)));

        children.AddRange(table.Calendars.Select(c => BuildCalendar(c, path, ids)));

        foreach (var partition in table.Partitions)
            children.Add(BuildPartition(partition, path, ids));

        if (table.RefreshPolicy is BasicRefreshPolicy)
            children.Add(new ModelObject("RefreshPolicy", ModelObjectKind.RefreshPolicy,
                $"{path}/RefreshPolicy", "incremental refresh policy", null, null, false, null, [],
                PolicyInfo: new TomRefreshPolicyManager((Database)table.Model.Database).Get(table.Name),
                Id: ids?.GetOrAdd(table.RefreshPolicy)));

        var tableDetail = table.Partitions.Any(p => p.SourceType == PartitionSourceType.Calculated)
            ? "calculated"
            : "regular";

        return new ModelObject(
            table.Name,
            ModelObjectKind.Table,
            path,
            Detail: tableDetail,
            Expression: null,
            Description: Desc(table.Description),
            Hidden: table.IsHidden,
            SourceColumn: null,
            Children: children,
            Properties: tableProps,
            Id: ids?.GetOrAdd(table));
    }

    private static ModelObject BuildColumn(
        Column column, string tablePath,
        Dictionary<string, HashSet<RelationshipEntry>> relIndex,
        Dictionary<string, List<string>> hierarchyUsage,
        TomObjectIdMap? ids)
    {
        var colPath = $"{tablePath}/{Segment(column.Name)}";
        var tableName = column.Table.Name;
        var fullyQualified = $"{tableName}[{column.Name}]";

        relIndex.TryGetValue(fullyQualified, out var rels);
        var usedInRels = rels?.Count > 0;
        hierarchyUsage.TryGetValue($"{tableName}|{column.Name}", out var hierarchies);

        var props = new Dictionary<string, string>
        {
            [PropDataType] = column.DataType.ToString(),
            [PropColumnType] = column.Type.ToString(),
            [PropIsKey] = column.IsKey.ToString().ToLowerInvariant(),
            [PropIsAvailableInMdx] = column.IsAvailableInMDX.ToString().ToLowerInvariant(),
            [PropSummarizeBy] = column.SummarizeBy.ToString(),
            [PropFormatString] = column.FormatString ?? "",
            [PropDisplayFolder] = column.DisplayFolder ?? "",
            [PropDataCategory] = column.DataCategory ?? "",
            [PropSortByColumn] = column.SortByColumn?.Name ?? "",
            [PropLineageTag] = column.LineageTag ?? "",
            [PropertyBagKeys.SourceLineageTag] = column.SourceLineageTag ?? "",
            [PropertyBagKeys.IsNullable] = column.IsNullable.ToString().ToLowerInvariant(),
            [PropertyBagKeys.IsUnique] = column.IsUnique.ToString().ToLowerInvariant(),
            [PropertyBagKeys.KeepUniqueRows] = column.KeepUniqueRows.ToString().ToLowerInvariant(),
            [PropertyBagKeys.EncodingHint] = column.EncodingHint.ToString(),
            [PropertyBagKeys.Alignment] = column.Alignment.ToString(),
            [PropertyBagKeys.TableDetailPosition] = column.TableDetailPosition.ToString(),
            [PropertyBagKeys.IsDefaultLabel] = column.IsDefaultLabel.ToString().ToLowerInvariant(),
            [PropertyBagKeys.IsDefaultImage] = column.IsDefaultImage.ToString().ToLowerInvariant(),
            [PropertyBagKeys.DisplayOrdinal] = column.DisplayOrdinal.ToString(),
            [PropertyBagKeys.SourceProviderType] = column.SourceProviderType ?? "",
            [PropertyBagKeys.IsDataTypeInferred] = column.IsDataTypeInferred.ToString().ToLowerInvariant(),
            [PropUsedInRelationships] = usedInRels.ToString().ToLowerInvariant(),
            [PropUsedInHierarchies] = hierarchies is not null ? string.Join("\n", hierarchies) : "",
            [PropUsedInVariations] = string.Join("\n", column.Variations.Select(v => v.Name)),
            [PropAlternateOf] = column.AlternateOf is not null ? "set" : "",
            [PropTableDataCategory] = column.Table.DataCategory ?? "",
            [PropObjectType] = column.Type == ColumnType.Calculated ? "CalculatedColumn" : "DataColumn"
        };
        AddAnnotations(props, column.Annotations);
        AddTranslations(props, column, column.Table.Model);

        if (column is CalculatedTableColumn ctc)
        {
            props[PropColumnType] = "CalculatedTableColumn";
            props[PropObjectType] = "CalculatedTableColumn";
        }

        return new ModelObject(
            column.Name,
            // Calculated columns (including calculated-table columns) are their own kind so
            // --type calculatedcolumn can filter them; "column" keeps matching both via
            // ModelObjectKindExtensions.Matches.
            column.Type == ColumnType.Calculated || column is CalculatedTableColumn
                ? ModelObjectKind.CalculatedColumn
                : ModelObjectKind.Column,
            colPath,
            Detail: ColumnDetail(column),
            Expression: column.Type == ColumnType.Calculated
                ? ((CalculatedColumn)column).Expression
                : null,
            Description: Desc(column.Description),
            Hidden: column.IsHidden,
            SourceColumn: column switch
            {
                DataColumn dataColumn => dataColumn.SourceColumn,
                CalculatedTableColumn tableColumn => tableColumn.SourceColumn,
                _ => null
            },
            Children: [],
            Properties: props,
            Id: ids?.GetOrAdd(column));
    }

    private static ModelObject BuildMeasure(Measure measure, string tablePath, TomObjectIdMap? ids)
    {
        var path = $"{tablePath}/{Segment(measure.Name)}";
        var props = new Dictionary<string, string>
        {
            [PropDataType] = measure.DataType.ToString(),
            [PropFormatString] = measure.FormatString ?? "",
            [PropDisplayFolder] = measure.DisplayFolder ?? "",
            [PropDetailRowsExpression] = measure.DetailRowsDefinition?.Expression ?? "",
            [PropFormatStringExpression] = measure.FormatStringDefinition?.Expression ?? "",
            [PropKpi] = measure.KPI is null ? "" : "Present",
            [PropKpiTargetExpression] = measure.KPI?.TargetExpression ?? "",
            [PropKpiStatusExpression] = measure.KPI?.StatusExpression ?? "",
            [PropKpiTrendExpression] = measure.KPI?.TrendExpression ?? "",
            [PropLineageTag] = measure.LineageTag ?? "",
            [PropertyBagKeys.DataCategory] = measure.DataCategory ?? "",
            [PropertyBagKeys.IsSimpleMeasure] = measure.IsSimpleMeasure.ToString().ToLowerInvariant(),
            [PropertyBagKeys.SourceLineageTag] = measure.SourceLineageTag ?? "",
            [PropObjectType] = "Measure"
        };
        AddAnnotations(props, measure.Annotations);
        AddTranslations(props, measure, measure.Table.Model);

        return new ModelObject(
            measure.Name,
            ModelObjectKind.Measure,
            path,
            Detail: null,
            Expression: measure.Expression,
            Description: Desc(measure.Description),
            Hidden: measure.IsHidden,
            SourceColumn: null,
            Children: measure.KPI is null ? [] : [BuildKpi(measure.KPI, path, ids)],
            Properties: props,
            Id: ids?.GetOrAdd(measure));
    }

    private static ModelObject BuildKpi(KPI kpi, string measurePath, TomObjectIdMap? ids)
        => new(
            "KPI",
            ModelObjectKind.Kpi,
            $"{measurePath}/KPI",
            Detail: null,
            Expression: kpi.StatusExpression,
            Description: Desc(kpi.Description),
            Hidden: false,
            SourceColumn: null,
            Children: [],
            Properties: new Dictionary<string, string>
            {
                [PropKpiTargetExpression] = kpi.TargetExpression ?? "",
                [PropKpiStatusExpression] = kpi.StatusExpression ?? "",
                [PropKpiTrendExpression] = kpi.TrendExpression ?? "",
                [PropKpiTargetFormatString] = kpi.TargetFormatString ?? "",
                [PropertyBagKeys.StatusGraphic] = kpi.StatusGraphic ?? "",
                [PropertyBagKeys.TrendGraphic] = kpi.TrendGraphic ?? "",
                [PropertyBagKeys.StatusDescription] = kpi.StatusDescription ?? "",
                [PropertyBagKeys.TargetDescription] = kpi.TargetDescription ?? "",
                [PropertyBagKeys.TrendDescription] = kpi.TrendDescription ?? "",
                [PropObjectType] = "KPI"
            },
            Id: ids?.GetOrAdd(kpi));

    private static ModelObject BuildHierarchy(Hierarchy hierarchy, string tablePath, TomObjectIdMap? ids)
    {
        var path = $"{tablePath}/{Segment(hierarchy.Name)}";
        var props = new Dictionary<string, string>
        {
            [PropDisplayFolder] = hierarchy.DisplayFolder ?? "",
            [PropertyBagKeys.HideMembers] = hierarchy.HideMembers.ToString(),
            [PropLineageTag] = hierarchy.LineageTag ?? "",
            [PropertyBagKeys.SourceLineageTag] = hierarchy.SourceLineageTag ?? ""
        };
        AddAnnotations(props, hierarchy.Annotations);
        AddTranslations(props, hierarchy, hierarchy.Table.Model);
        var levels = hierarchy.Levels
            .OrderBy(l => l.Ordinal)
            .Select(l => new ModelObject(
                l.Name,
                ModelObjectKind.Level,
                $"{path}/{Segment(l.Name)}",
                Detail: l.Column?.Name,
                Expression: null,
                Description: Desc(l.Description),
                Hidden: false,
                SourceColumn: null,
                Children: [],
                Properties: LevelProperties(l),
                Id: ids?.GetOrAdd(l)))
            .ToList();

        return new ModelObject(
            hierarchy.Name,
            ModelObjectKind.Hierarchy,
            path,
            Detail: $"{levels.Count} levels",
            Expression: null,
            Description: Desc(hierarchy.Description),
            Hidden: hierarchy.IsHidden,
            SourceColumn: null,
            Children: levels,
            Properties: props,
            Id: ids?.GetOrAdd(hierarchy));
    }

    private static ModelObject BuildPartition(Partition partition, string tablePath, TomObjectIdMap? ids)
    {
        var (dataSourceName, dataSourceType) = PartitionDataSource(partition);
        var props = new Dictionary<string, string>
        {
            [PropertyBagKeys.PartitionSourceType] = partition.SourceType.ToString(),
            [PropPartitionMode] = partition.Mode.ToString(),
            [PropPartitionDataView] = partition.DataView.ToString(),
            [PropPartitionQueryGroup] = partition.QueryGroup?.Name ?? "",
            [PropertyBagKeys.RetainDataTillForceCalculate] =
                partition.Source is CalculatedPartitionSource { RetainDataTillForceCalculate: true } ? "true" : "false",
            [PropDataSourceName] = dataSourceName,
            [PropDataSourceType] = dataSourceType,
            [PropObjectType] = "Partition"
        };

        return new ModelObject(
            partition.Name,
            ModelObjectKind.Partition,
            $"{tablePath}/{Segment(partition.Name)}",
            Detail: PartitionDetail(partition),
            Expression: PartitionExpression(partition),
            Description: Desc(partition.Description),
            Hidden: false,
            SourceColumn: null,
            Children: [],
            Properties: props,
            Id: ids?.GetOrAdd(partition));
    }

    private static ModelObject BuildRelationship(Relationship relationship, TomObjectIdMap? ids)
    {
        var path = $"Relationships/{Segment(relationship.Name)}";

        if (relationship is not SingleColumnRelationship single)
            return Leaf(relationship.Name, ModelObjectKind.Relationship, path, detail: null, id: ids?.GetOrAdd(relationship));

        var name = $"{single.FromColumn.Table.Name}[{single.FromColumn.Name}] -> " +
                   $"{single.ToColumn.Table.Name}[{single.ToColumn.Name}]";
        var detail = $"{name} ({Cardinality(single)}, {(single.IsActive ? "active" : "inactive")})";

        var props = new Dictionary<string, string>
        {
            [PropFromColumn] = single.FromColumn.Table.Name + "[" + single.FromColumn.Name + "]",
            [PropToColumn] = single.ToColumn.Table.Name + "[" + single.ToColumn.Name + "]",
            [PropFromTable] = single.FromColumn.Table.Name,
            [PropToTable] = single.ToColumn.Table.Name,
            [PropFromCardinality] = single.FromCardinality.ToString(),
            [PropToCardinality] = single.ToCardinality.ToString(),
            [PropCrossFilteringBehavior] = single.CrossFilteringBehavior.ToString(),
            [PropIsActive] = single.IsActive.ToString().ToLowerInvariant(),
            [PropSecurityFilteringBehavior] = single.SecurityFilteringBehavior.ToString(),
            [PropRelyOnReferentialIntegrity] = single.RelyOnReferentialIntegrity.ToString().ToLowerInvariant(),
            [PropJoinOnDateBehavior] = single.JoinOnDateBehavior.ToString(),
            [PropObjectType] = "Relationship"
        };
        AddAnnotations(props, single.Annotations);

        return new ModelObject(
            name,
            ModelObjectKind.Relationship,
            path,
            Detail: detail,
            Expression: null,
            Description: null,
            Hidden: false,
            SourceColumn: null,
            Children: [],
            Properties: props,
            Id: ids?.GetOrAdd(relationship));
    }

    private static ModelObject BuildRole(ModelRole role, TomObjectIdMap? ids)
    {
        var path = $"Roles/{Segment(role.Name)}";
        var children = role.Members
            .Select(m => BuildRoleMember(m, path, ids))
            .ToList();

        children.AddRange(role.TablePermissions.Select(tp => BuildTablePermission(tp, path, ids)));

        var rlsExpressions = new List<string>();
        foreach (var tp in role.TablePermissions)
        {
            if (!string.IsNullOrWhiteSpace(tp.FilterExpression))
                rlsExpressions.Add($"{tp.Table.Name}: {tp.FilterExpression}");
        }

        var props = new Dictionary<string, string>
        {
            [PropRlsExpression] = string.Join("\n", rlsExpressions),
            [PropObjectType] = "ModelRole"
        };
        AddAnnotations(props, role.Annotations);

        return new ModelObject(
            role.Name,
            ModelObjectKind.Role,
            path,
            Detail: role.ModelPermission.ToString(),
            Expression: null,
            Description: Desc(role.Description),
            Hidden: false,
            SourceColumn: null,
            Children: children,
            Properties: props,
            Id: ids?.GetOrAdd(role));
    }

    private static ModelObject BuildRoleMember(ModelRoleMember member, string rolePath, TomObjectIdMap? ids)
    {
        // Identity-provider fields exist only on external members; Windows members surface
        // them as empty, matching what set accepts for each member kind.
        var props = new Dictionary<string, string>
        {
            [PropMemberId] = member.MemberID ?? "",
            [PropIdentityProvider] = member is ExternalModelRoleMember external ? external.IdentityProvider ?? "" : "",
            [PropMemberType] = member is ExternalModelRoleMember typed ? typed.MemberType.ToString() : "",
            [PropObjectType] = "ModelRoleMember"
        };
        AddAnnotations(props, member.Annotations);

        return new ModelObject(
            member.MemberName,
            ModelObjectKind.RoleMember,
            $"{rolePath}/{Segment(member.MemberName)}",
            Detail: null,
            Expression: null,
            Description: null,
            Hidden: false,
            SourceColumn: null,
            Children: [],
            Properties: props,
            Id: ids?.GetOrAdd(member));
    }

    private static ModelObject BuildTablePermission(TablePermission permission, string rolePath, TomObjectIdMap? ids)
        => new(
            permission.Name,
            ModelObjectKind.TablePermission,
            $"{rolePath}/{Segment(permission.Name)}",
            Detail: permission.MetadataPermission.ToString().ToLowerInvariant(),
            Expression: string.IsNullOrWhiteSpace(permission.FilterExpression) ? null : permission.FilterExpression,
            Description: null,
            Hidden: false,
            SourceColumn: null,
            Children: [],
            Properties: new Dictionary<string, string> { [PropObjectType] = "TablePermission" },
            Id: ids?.GetOrAdd(permission));

    private static ModelObject BuildCalculationItem(CalculationItem item, string tablePath, TomObjectIdMap? ids)
        => new(
            item.Name,
            ModelObjectKind.CalculationItem,
            $"{tablePath}/{Segment(item.Name)}",
            Detail: null,
            Expression: item.Expression,
            Description: Desc(item.Description),
            Hidden: false,
            SourceColumn: null,
            Children: [],
            Properties: new Dictionary<string, string>
            {
                [PropertyBagKeys.Ordinal] = item.Ordinal.ToString(),
                [PropFormatStringExpression] = item.FormatStringDefinition?.Expression ?? "",
                [PropObjectType] = "CalculationItem"
            },
            Id: ids?.GetOrAdd(item));

    private static ModelObject BuildCalendar(Calendar calendar, string tablePath, TomObjectIdMap? ids)
        => new(
            calendar.Name,
            ModelObjectKind.Calendar,
            $"{tablePath}/{Segment(calendar.Name)}",
            Detail: null,
            Expression: null,
            Description: Desc(calendar.Description),
            Hidden: false,
            SourceColumn: null,
            Children: [],
            Properties: new Dictionary<string, string> { [PropObjectType] = "Calendar" },
            Id: ids?.GetOrAdd(calendar));

    private static ModelObject BuildDataSource(DataSource dataSource, TomObjectIdMap? ids)
    {
        // Provider-only and structured-only fields surface as empty on the other kind,
        // matching what set accepts for each source (the hint follows the same split).
        var props = new Dictionary<string, string>
        {
            [PropDataSourceType] = dataSource is StructuredDataSource ? "Structured" : "Provider",
            [PropertyBagKeys.MaxConnections] = dataSource.MaxConnections.ToString(),
            [PropObjectType] = "DataSource"
        };
        if (dataSource is ProviderDataSource provider)
        {
            props[PropertyBagKeys.ImpersonationMode] = provider.ImpersonationMode.ToString();
            props[PropertyBagKeys.Isolation] = provider.Isolation.ToString();
            props[PropertyBagKeys.Timeout] = provider.Timeout.ToString();
        }
        if (dataSource is StructuredDataSource structured)
            props[PropertyBagKeys.ContextExpression] = structured.ContextExpression ?? "";

        return new(
            dataSource.Name,
            ModelObjectKind.DataSource,
            $"DataSources/{Segment(dataSource.Name)}",
            Detail: null,
            Expression: null,
            Description: Desc(dataSource.Description),
            Hidden: false,
            SourceColumn: null,
            Children: [],
            Properties: props,
            Id: ids?.GetOrAdd(dataSource));
    }

    private static ModelObject BuildNamedExpression(NamedExpression expression, TomObjectIdMap? ids)
    {
        var props = new Dictionary<string, string>
        {
            [PropertyBagKeys.ExpressionKind] = expression.Kind.ToString(),
            [PropertyBagKeys.RemoteParameterName] = expression.RemoteParameterName ?? "",
            [PropLineageTag] = expression.LineageTag ?? "",
            [PropertyBagKeys.SourceLineageTag] = expression.SourceLineageTag ?? "",
            [PropObjectType] = "NamedExpression"
        };
        AddAnnotations(props, expression.Annotations);

        return new ModelObject(
            expression.Name,
            ModelObjectKind.Expression,
            $"Expressions/{Segment(expression.Name)}",
            Detail: expression.Kind.ToString(),
            Expression: expression.Expression,
            Description: Desc(expression.Description),
            Hidden: false,
            SourceColumn: null,
            Children: [],
            Properties: props,
            Id: ids?.GetOrAdd(expression));
    }

    private static ModelObject BuildFunction(Function function, TomObjectIdMap? ids)
    {
        var props = new Dictionary<string, string>
        {
            [PropLineageTag] = function.LineageTag ?? "",
            [PropertyBagKeys.SourceLineageTag] = function.SourceLineageTag ?? "",
            [PropObjectType] = "Function"
        };
        AddAnnotations(props, function.Annotations);

        return new ModelObject(
            function.Name,
            ModelObjectKind.Function,
            $"Functions/{Segment(function.Name)}",
            Detail: null,
            Expression: function.Expression,
            Description: Desc(function.Description),
            Hidden: function.IsHidden,
            SourceColumn: null,
            Children: [],
            Properties: props,
            Id: ids?.GetOrAdd(function));
    }

    private static (string Name, string Type) PartitionDataSource(Partition partition)
        => partition.Source is QueryPartitionSource { DataSource: { } ds }
            ? (ds.Name, ds is StructuredDataSource ? "Structured" : "Provider")
            : ("", "");

    private static Dictionary<string, string> LevelProperties(Level level)
    {
        var props = new Dictionary<string, string>
        {
            [PropertyBagKeys.Ordinal] = level.Ordinal.ToString(),
            [PropLineageTag] = level.LineageTag ?? "",
            [PropertyBagKeys.SourceLineageTag] = level.SourceLineageTag ?? "",
            [PropObjectType] = "Level"
        };
        AddTranslations(props, level, level.Hierarchy.Table.Model);
        return props;
    }

    private static void AddAnnotations(Dictionary<string, string> props, IEnumerable<Annotation> annotations)
    {
        foreach (var annotation in annotations)
            props[$"Annotation:{annotation.Name}"] = annotation.Value ?? "";
    }

    private static readonly TranslatedProperty[] TranslatedProperties =
        [TranslatedProperty.Caption, TranslatedProperty.Description, TranslatedProperty.DisplayFolder];

    // One keyed lookup per culture and property, so a model without cultures pays nothing.
    private static void AddTranslations(Dictionary<string, string> props, MetadataObject obj, Model? model)
    {
        if (model is null)
            return;

        foreach (var culture in model.Cultures)
            foreach (var property in TranslatedProperties)
                if (culture.ObjectTranslations[obj, property] is { Value.Length: > 0 } translation)
                    props[$"{PropertyBagKeys.TranslationPrefix}{culture.Name}/{property}"] = translation.Value;
    }

    private static Dictionary<string, List<string>> BuildHierarchyUsageIndex(Model model)
    {
        var index = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);

        foreach (var table in model.Tables)
            foreach (var hierarchy in table.Hierarchies)
                foreach (var level in hierarchy.Levels)
                {
                    if (level.Column is null) continue;
                    var key = $"{table.Name}|{level.Column.Name}";
                    if (!index.TryGetValue(key, out var list))
                        index[key] = list = [];
                    list.Add(hierarchy.Name);
                }

        return index;
    }

    private static Dictionary<string, List<string>> BuildPerspectiveMembershipIndex(Model model)
    {
        var index = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);

        foreach (var perspective in model.Perspectives)
            foreach (PerspectiveTable perspectiveTable in perspective.PerspectiveTables)
            {
                if (!index.TryGetValue(perspectiveTable.Name, out var list))
                    index[perspectiveTable.Name] = list = [];
                list.Add(perspective.Name);
            }

        return index;
    }

    private static Dictionary<string, HashSet<RelationshipEntry>> BuildRelationshipIndex(Model model)
    {
        var index = new Dictionary<string, HashSet<RelationshipEntry>>();

        foreach (var rel in model.Relationships)
        {
            if (rel is not SingleColumnRelationship single) continue;

            var fromKey = $"{single.FromColumn.Table.Name}[{single.FromColumn.Name}]";
            var toKey = $"{single.ToColumn.Table.Name}[{single.ToColumn.Name}]";
            var entry = new RelationshipEntry(
                single.FromColumn.Table.Name, single.FromColumn.Name,
                single.ToColumn.Table.Name, single.ToColumn.Name,
                single.FromCardinality.ToString(), single.ToCardinality.ToString(),
                single.CrossFilteringBehavior.ToString(), single.IsActive);

            AddToIndex(index, fromKey, entry);
            AddToIndex(index, toKey, entry);
        }

        return index;
    }

    private static void AddToIndex(Dictionary<string, HashSet<RelationshipEntry>> index, string key, RelationshipEntry entry)
    {
        if (!index.TryGetValue(key, out var set))
        {
            set = [];
            index[key] = set;
        }
        set.Add(entry);
    }

    private static Dictionary<string, List<string>> BuildRlsIndex(Model model)
    {
        var index = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);

        foreach (var role in model.Roles)
        {
            foreach (var tp in role.TablePermissions)
            {
                if (string.IsNullOrWhiteSpace(tp.FilterExpression)) continue;
                if (!index.TryGetValue(tp.Table.Name, out var list))
                {
                    list = [];
                    index[tp.Table.Name] = list;
                }
                list.Add(tp.FilterExpression);
            }
        }

        return index;
    }

    private static string ColumnDetail(Column column)
    {
        var type = column.DataType.ToString().ToLowerInvariant();
        return column.Type == ColumnType.Calculated ? $"{type}, calculated" : type;
    }

    private static string PartitionDetail(Partition partition)
        => partition.SourceType == PartitionSourceType.Calculated
            ? "calculated"
            : partition.Mode.ToString().ToLowerInvariant();

    private static string? PartitionExpression(Partition partition) => partition.Source switch
    {
        MPartitionSource m => m.Expression,
        CalculatedPartitionSource c => c.Expression,
        _ => null
    };

    private static string Cardinality(SingleColumnRelationship r) =>
        (r.FromCardinality, r.ToCardinality) switch
        {
            (RelationshipEndCardinality.Many, RelationshipEndCardinality.One) => "many-to-one",
            (RelationshipEndCardinality.One, RelationshipEndCardinality.Many) => "one-to-many",
            (RelationshipEndCardinality.One, RelationshipEndCardinality.One) => "one-to-one",
            (RelationshipEndCardinality.Many, RelationshipEndCardinality.Many) => "many-to-many",
            _ => $"{r.FromCardinality}-to-{r.ToCardinality}"
        };

    private static ModelObject Leaf(
        string name, ModelObjectKind kind, string path, string? detail,
        string? description = null, bool hidden = false, ObjectId? id = null)
        => new(name, kind, path, detail, Expression: null, description, hidden, SourceColumn: null, Children: [], Id: id);

    private static string? Desc(string? description)
        => string.IsNullOrWhiteSpace(description) ? null : description.Trim();

    private static string Segment(string name)
        => name.Contains('/') ? $"'{name.Replace("'", "''", StringComparison.Ordinal)}'" : name;

    private sealed record RelationshipEntry(
        string FromTable, string FromColumn,
        string ToTable, string ToColumn,
        string FromCardinality, string ToCardinality,
        string CrossFilteringBehavior, bool IsActive);
}
