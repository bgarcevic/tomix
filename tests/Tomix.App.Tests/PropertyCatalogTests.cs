using Tomix.Core.Models;
using Tomix.Core.Properties;

namespace Tomix.App.Tests;

public sealed class PropertyCatalogTests
{
    private static readonly ModelObjectKind[] AllKinds = Enum.GetValues<ModelObjectKind>();

    [Fact]
    public void For_EveryKind_JsonKeysAreUniqueAndCamelCase()
    {
        foreach (var kind in AllKinds)
        {
            var keys = ModelPropertyCatalog.For(kind).Select(d => d.JsonKey).ToList();
            Assert.Equal(keys.Count, keys.Distinct(StringComparer.OrdinalIgnoreCase).Count());
            Assert.All(keys, k =>
            {
                Assert.True(char.IsLower(k[0]), $"'{k}' must be camelCase");
                Assert.DoesNotContain(' ', k);
            });
        }
    }

    [Theory]
    [InlineData(ModelObjectKind.Measure, "formatString", "", true)]
    [InlineData(ModelObjectKind.Measure, "formatString", "0.0", false)]
    [InlineData(ModelObjectKind.Measure, "isHidden", false, true)]
    [InlineData(ModelObjectKind.Measure, "isHidden", true, false)]
    [InlineData(ModelObjectKind.Column, "encodingHint", "Default", true)]
    [InlineData(ModelObjectKind.Column, "encodingHint", "Hash", false)]
    [InlineData(ModelObjectKind.Column, "displayOrdinal", 0, true)]
    // Declared engine defaults win over the empty-value rule.
    [InlineData(ModelObjectKind.Column, "isNullable", true, true)]
    [InlineData(ModelObjectKind.Column, "isNullable", false, false)]
    [InlineData(ModelObjectKind.Column, "tableDetailPosition", -1, true)]
    [InlineData(ModelObjectKind.Column, "tableDetailPosition", 0, false)]
    [InlineData(ModelObjectKind.Relationship, "crossFilteringBehavior", "OneDirection", true)]
    [InlineData(ModelObjectKind.Relationship, "crossFilteringBehavior", "BothDirections", false)]
    [InlineData(ModelObjectKind.Relationship, "isActive", false, false)]
    [InlineData(ModelObjectKind.Relationship, "securityFilteringBehavior", "", true)]
    public void IsDefault_RecognizesEmptyAndDeclaredDefaults(ModelObjectKind kind, string key, object value, bool expected)
    {
        var descriptor = ModelPropertyCatalog.For(kind).Single(d => d.JsonKey == key);

        Assert.Equal(expected, descriptor.IsDefault(value));
    }

    [Fact]
    public void IsDefault_EmptyListIsDefault()
    {
        var descriptor = ModelPropertyCatalog.For(ModelObjectKind.RefreshPolicy).Single(d => d.JsonKey == "policyPartitions");

        Assert.True(descriptor.IsDefault(Array.Empty<string>()));
        Assert.False(descriptor.IsDefault(new[] { "2024" }));
    }

    [Fact]
    public void For_EveryKind_HeadersAreUnique()
    {
        foreach (var kind in AllKinds)
        {
            var headers = ModelPropertyCatalog.For(kind).Select(d => d.Header).ToList();
            Assert.Equal(headers.Count, headers.Distinct(StringComparer.OrdinalIgnoreCase).Count());
        }
    }

    [Fact]
    public void Project_ToleratesNullAndEmptyPropertyBags()
    {
        foreach (var kind in AllKinds)
            foreach (var bag in new IReadOnlyDictionary<string, string>?[] { null, new Dictionary<string, string>() })
            {
                var obj = Leaf(kind) with { Properties = bag };
                foreach (var (key, value) in ModelPropertyCatalog.Project(obj))
                {
                    Assert.True(value is "" or false or 0 || key == "name" ||
                        (kind == ModelObjectKind.RefreshPolicy && value is System.Collections.ICollection { Count: 0 }),
                        $"{kind}.{key} projected {value ?? "null"} from an absent bag; expected \"\"/false/0");
                }
            }
    }

    [Fact]
    public void Project_PreservesDescriptorOrder()
    {
        var obj = Leaf(ModelObjectKind.Measure);
        Assert.Equal(
            ModelPropertyCatalog.For(ModelObjectKind.Measure).Select(d => d.JsonKey),
            ModelPropertyCatalog.Project(obj).Keys);
    }

    [Theory]
    [InlineData(ModelObjectKind.RefreshPolicy,
        "name,mode,rollingWindowGranularity,rollingWindowPeriods,incrementalGranularity,incrementalPeriods,incrementalPeriodsOffset,sourceExpression,pollingExpression,policyPartitions,issues")]
    [InlineData(ModelObjectKind.Table,
        "name,description,isHidden,dataCategory,lineageTag,columns,measures,hierarchies,partitions,refreshPolicy,refreshPolicySourceExpression,refreshPolicyPollingExpression,noSelectionExpression,multipleOrEmptySelectionExpression,defaultDetailRowsExpression,isPrivate,excludeFromModelRefresh,excludeFromAutomaticAggregations,alternateSourcePrecedence,showAsVariationsOnly,systemManaged,directLakeIndexingBehavior,sourceLineageTag,precedence,expression")]
    [InlineData(ModelObjectKind.Measure,
        "name,description,isHidden,expression,formatString,displayFolder,dataType,detailRowsExpression,formatStringExpression,kpi,kpiTargetExpression,kpiStatusExpression,kpiTrendExpression,lineageTag,dataCategory,isSimpleMeasure,sourceLineageTag")]
    [InlineData(ModelObjectKind.Kpi,
        "name,description,targetExpression,statusExpression,trendExpression,targetFormatString,statusGraphic,trendGraphic,statusDescription,targetDescription,trendDescription")]
    [InlineData(ModelObjectKind.Column,
        "name,description,sourceColumn,expression,dataType,isHidden,formatString,displayFolder,sortByColumn,summarizeBy,lineageTag,sourceLineageTag,dataCategory,isKey,isNullable,isUnique,isAvailableInMDX,keepUniqueRows,encodingHint,alignment,tableDetailPosition,isDefaultLabel,isDefaultImage,displayOrdinal,sourceProviderType,isDataTypeInferred")]
    [InlineData(ModelObjectKind.Partition,
        "name,description,expression,mode,dataView,queryGroup,retainDataTillForceCalculate")]
    [InlineData(ModelObjectKind.Relationship,
        "name,fromColumn,toColumn,fromCardinality,toCardinality,crossFilteringBehavior,isActive,securityFilteringBehavior,relyOnReferentialIntegrity,joinOnDateBehavior")]
    [InlineData(ModelObjectKind.Role,
        "name,description,modelPermission,rlsExpression,members")]
    [InlineData(ModelObjectKind.RoleMember,
        "name,description,isHidden,detail,expression,memberId,identityProvider,memberType")]
    [InlineData(ModelObjectKind.TablePermission,
        "name,metadataPermission,filterExpression")]
    [InlineData(ModelObjectKind.Hierarchy,
        "name,description,isHidden,detail,expression,displayFolder,hideMembers,lineageTag,sourceLineageTag")]
    [InlineData(ModelObjectKind.Level,
        "name,description,isHidden,detail,expression,ordinal,lineageTag,sourceLineageTag")]
    [InlineData(ModelObjectKind.Expression,
        "name,description,expression,kind,remoteParameterName,lineageTag,sourceLineageTag")]
    [InlineData(ModelObjectKind.Function,
        "name,description,isHidden,expression,lineageTag,sourceLineageTag")]
    [InlineData(ModelObjectKind.CalculationItem,
        "name,description,isHidden,detail,expression,ordinal")]
    [InlineData(ModelObjectKind.DataSource,
        "name,description,isHidden,detail,expression,maxConnections,impersonationMode,isolation,timeout,contextExpression")]
    [InlineData(ModelObjectKind.Model,
        "name,description,isHidden,detail,expression,compatibilityLevel,compatibilityMode,databaseName,databaseId,defaultPowerBIDataSourceVersion,culture,collation,discourageImplicitMeasures,discourageCompositeModels,discourageReportMeasures,defaultMode,defaultDataView,maxParallelismPerQuery,maxParallelismPerRefresh,sourceQueryCulture,forceUniqueNames")]
    public void For_PinsThePropertyContractPerKind(ModelObjectKind kind, string expectedKeys)
    {
        Assert.Equal(expectedKeys.Split(','), ModelPropertyCatalog.For(kind).Select(d => d.JsonKey));
    }

    [Theory]
    [InlineData(null, "")]
    [InlineData("", "")]
    [InlineData("Unknown", "")]
    [InlineData("unknown", "")]
    [InlineData("int64", "Int64")]
    [InlineData("Int64", "Int64")]
    [InlineData("DECIMAL", "Decimal")]
    [InlineData("bool", "Boolean")]
    [InlineData("dateTime", "DateTime")]
    [InlineData("Variant", "Variant")]
    public void NormalizeDataType_CanonicalizesKnownNames(string? raw, string expected)
    {
        Assert.Equal(expected, ModelPropertyCatalog.NormalizeDataType(raw));
    }

    [Fact]
    public void Project_ReadsBagValuesAndCounts()
    {
        var column = Leaf(ModelObjectKind.Column) with
        {
            Name = "Amount",
            SourceColumn = "amount_src",
            Properties = new Dictionary<string, string>
            {
                [PropertyBagKeys.DataType] = "int64",
                [PropertyBagKeys.FormatString] = "#,0",
                [PropertyBagKeys.SortByColumn] = "SortKey"
            }
        };
        var table = Leaf(ModelObjectKind.Table) with { Name = "Sales", Children = [column] };

        var projected = ModelPropertyCatalog.Project(column);
        Assert.Equal("Int64", projected["dataType"]);
        Assert.Equal("#,0", projected["formatString"]);
        Assert.Equal("SortKey", projected["sortByColumn"]);
        Assert.Equal("", projected["displayFolder"]);
        Assert.Equal("amount_src", projected["sourceColumn"]);

        var tableProjected = ModelPropertyCatalog.Project(table);
        Assert.Equal(1, tableProjected["columns"]);
        Assert.Equal(0, tableProjected["measures"]);
    }

    [Fact]
    public void Project_AppendsAnnotationsAfterDescriptors_NameOrdered()
    {
        var measure = Leaf(ModelObjectKind.Measure) with
        {
            Properties = new Dictionary<string, string>
            {
                [PropertyBagKeys.FormatString] = "#,0",
                [$"{PropertyBagKeys.AnnotationPrefix}Zeta"] = "z",
                [$"{PropertyBagKeys.AnnotationPrefix}Alpha"] = "a"
            }
        };

        var keys = ModelPropertyCatalog.Project(measure).Keys.ToList();
        var descriptorKeys = ModelPropertyCatalog.For(ModelObjectKind.Measure).Select(d => d.JsonKey).ToList();

        Assert.Equal([.. descriptorKeys, "annotation:Alpha", "annotation:Zeta"], keys);
        Assert.Equal("a", ModelPropertyCatalog.Project(measure)["annotation:Alpha"]);
        // Non-annotation bag keys must not leak into the projection as extra entries.
        Assert.DoesNotContain(keys, k => k.Contains("FormatString", StringComparison.Ordinal));
    }

    [Fact]
    public void Project_AppendsTranslationsAfterAnnotations_InSetSyntax()
    {
        // The projected key is the same token `set --set` takes, so get output can be pasted back.
        var measure = Leaf(ModelObjectKind.Measure) with
        {
            Properties = new Dictionary<string, string>
            {
                [$"{PropertyBagKeys.TranslationPrefix}sv-SE/Caption"] = "Intäkt",
                [$"{PropertyBagKeys.TranslationPrefix}da-DK/DisplayFolder"] = "Nøgletal",
                [$"{PropertyBagKeys.TranslationPrefix}da-DK/Caption"] = "Omsætning",
                [$"{PropertyBagKeys.AnnotationPrefix}Alpha"] = "a"
            }
        };

        var projected = ModelPropertyCatalog.Project(measure);
        var descriptorKeys = ModelPropertyCatalog.For(ModelObjectKind.Measure).Select(d => d.JsonKey).ToList();

        Assert.Equal(
            [
                .. descriptorKeys, "annotation:Alpha",
                "translation:da-DK/caption", "translation:da-DK/displayFolder", "translation:sv-SE/caption"
            ],
            projected.Keys.ToList());
        Assert.Equal("Omsætning", projected["translation:da-DK/caption"]);
    }

    [Fact]
    public void Relationship_ActiveStateIsFirstClassInDiff()
    {
        Assert.True(ModelPropertyCatalog.For(ModelObjectKind.Relationship).Single(p => p.JsonKey == "isActive").Diffable);
    }

    [Fact]
    public void Project_RelationshipAndRole_ReadBagAndDetail()
    {
        var relationship = Leaf(ModelObjectKind.Relationship) with
        {
            Properties = new Dictionary<string, string>
            {
                [PropertyBagKeys.FromColumn] = "Sales[CustomerId]",
                [PropertyBagKeys.ToColumn] = "Customers[Id]",
                [PropertyBagKeys.FromCardinality] = "Many",
                [PropertyBagKeys.ToCardinality] = "One",
                [PropertyBagKeys.CrossFilteringBehavior] = "OneDirection",
                [PropertyBagKeys.IsActive] = "true",
                [PropertyBagKeys.SecurityFilteringBehavior] = "BothDirections",
                [PropertyBagKeys.RelyOnReferentialIntegrity] = "false",
                [PropertyBagKeys.JoinOnDateBehavior] = "DatePartOnly"
            }
        };
        var projected = ModelPropertyCatalog.Project(relationship);
        Assert.Equal("Sales[CustomerId]", projected["fromColumn"]);
        Assert.Equal("One", projected["toCardinality"]);
        Assert.Equal(true, projected["isActive"]);
        Assert.Equal("BothDirections", projected["securityFilteringBehavior"]);
        Assert.Equal(false, projected["relyOnReferentialIntegrity"]);
        Assert.Equal("DatePartOnly", projected["joinOnDateBehavior"]);

        var member = Leaf(ModelObjectKind.RoleMember);
        var role = Leaf(ModelObjectKind.Role) with
        {
            Detail = "Read",
            Children = [member],
            Properties = new Dictionary<string, string>
            {
                [PropertyBagKeys.RlsExpression] = "Sales: [Region] = \"EU\""
            }
        };
        var roleProjected = ModelPropertyCatalog.Project(role);
        Assert.Equal("Read", roleProjected["modelPermission"]);
        Assert.Equal("Sales: [Region] = \"EU\"", roleProjected["rlsExpression"]);
        Assert.Equal(1, roleProjected["members"]);
    }

    [Fact]
    public void WritableTokens_MirrorTheCatalogedWritableDescriptors_ForEveryKind()
    {
        foreach (var kind in AllKinds)
            Assert.Equal(
                ModelPropertyCatalog.For(kind).Where(d => d.Writable).Select(d => d.JsonKey),
                ModelPropertyCatalog.WritableTokens(kind));
    }

    [Theory]
    [InlineData(ModelObjectKind.Table,
        "name,description,isHidden,dataCategory,lineageTag,isPrivate,excludeFromModelRefresh,excludeFromAutomaticAggregations,alternateSourcePrecedence,showAsVariationsOnly,systemManaged,directLakeIndexingBehavior,sourceLineageTag,precedence")]
    [InlineData(ModelObjectKind.Measure,
        "name,description,isHidden,expression,formatString,displayFolder,lineageTag,dataCategory,isSimpleMeasure,sourceLineageTag")]
    [InlineData(ModelObjectKind.Column,
        "name,description,sourceColumn,dataType,isHidden,formatString,displayFolder,sortByColumn,summarizeBy,lineageTag,sourceLineageTag,dataCategory,isKey,isNullable,isUnique,isAvailableInMDX,keepUniqueRows,encodingHint,alignment,tableDetailPosition,isDefaultLabel,isDefaultImage,displayOrdinal,sourceProviderType,isDataTypeInferred")]
    [InlineData(ModelObjectKind.Hierarchy,
        "name,description,isHidden,displayFolder,hideMembers,lineageTag,sourceLineageTag")]
    [InlineData(ModelObjectKind.Level,
        "name,description,ordinal,lineageTag,sourceLineageTag")]
    [InlineData(ModelObjectKind.Partition,
        "name,description,expression,mode,dataView,queryGroup,retainDataTillForceCalculate")]
    [InlineData(ModelObjectKind.Relationship,
        "name,fromCardinality,toCardinality,crossFilteringBehavior,isActive,securityFilteringBehavior,relyOnReferentialIntegrity,joinOnDateBehavior")]
    [InlineData(ModelObjectKind.Role,
        "name,description,modelPermission")]
    [InlineData(ModelObjectKind.RoleMember,
        "name,memberId,identityProvider,memberType")]
    [InlineData(ModelObjectKind.Expression,
        "name,description,expression,kind,remoteParameterName,lineageTag,sourceLineageTag")]
    [InlineData(ModelObjectKind.Function,
        "name,description,isHidden,expression,lineageTag,sourceLineageTag")]
    [InlineData(ModelObjectKind.CalculationItem,
        "name,description,expression,ordinal")]
    [InlineData(ModelObjectKind.DataSource,
        "name,description,maxConnections,impersonationMode,isolation,timeout,contextExpression")]
    [InlineData(ModelObjectKind.Model,
        "description,compatibilityLevel,culture,collation,discourageImplicitMeasures,discourageCompositeModels,defaultMode,defaultDataView,maxParallelismPerQuery,maxParallelismPerRefresh,sourceQueryCulture,forceUniqueNames")]
    [InlineData(ModelObjectKind.Kpi,
        "description,targetExpression,statusExpression,trendExpression,targetFormatString,statusGraphic,trendGraphic,statusDescription,targetDescription,trendDescription")]
    [InlineData(ModelObjectKind.TablePermission,
        "metadataPermission,filterExpression")]
    public void WritableTokens_PinTheHintVocabularyPerKind(ModelObjectKind kind, string expectedTokens)
    {
        Assert.Equal(expectedTokens.Split(','), ModelPropertyCatalog.WritableTokens(kind));
    }

    private static ModelObject Leaf(ModelObjectKind kind)
        => new(
            Name: "x",
            Kind: kind,
            Path: "x",
            Detail: null,
            Expression: null,
            Description: null,
            Hidden: false,
            SourceColumn: null,
            Children: []);
}
