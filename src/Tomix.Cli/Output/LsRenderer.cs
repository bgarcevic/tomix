using System.Text;
using System.Text.RegularExpressions;
using Spectre.Console;
using Tomix.App.Dax;
using Tomix.App.Get;
using Tomix.App.M;
using Tomix.Core.Models;
using Tomix.Core.Paths;
using Tomix.Core.Properties;

namespace Tomix.Cli.Output;

internal sealed partial class LsRenderer
{
    private const int MaxCollapsedDetail = 80;
    private const int MeasureExpressionPreviewLines = 3;

    public static void Render(GetListResult data, bool pathsOnly, bool noMultiline)
    {
        if (data.Objects.Count == 0)
        {
            if (pathsOnly)
                return;

            AnsiConsole.MarkupLine(Styling.Muted("No objects found."));
            StdErr.MarkupLine(Styling.Guidance("  → Try: tx get, tx get --type table, or tx get \"Sa*\""));
            return;
        }

        if (pathsOnly)
        {
            foreach (var obj in data.Objects)
                AnsiConsole.WriteLine(obj.Path);

            return;
        }

        var allTables = data.Objects.Count > 0 && data.Objects.All(o => o.Kind == ModelObjectKind.Table);

        if (allTables)
        {
            AnsiConsole.MarkupLine(Styling.Title($"Tables ({data.Objects.Count})"));
            RenderTables(data.Objects);
        }
        else
        {
            RenderGrouped(data.Objects, noMultiline, data.MeasureNames);
        }
    }

    /// <summary>The JSON contract: one flat row per object, <c>type</c> and <c>path</c> first.</summary>
    public static IReadOnlyList<IReadOnlyDictionary<string, object?>> ToReferenceJson(GetListResult data)
        => data.Objects.Select(ToReferenceJson).ToList();

    private static IReadOnlyDictionary<string, object?> ToReferenceJson(GetListObject obj)
    {
        var row = new Dictionary<string, object?>
        {
            ["type"] = obj.Kind.ToString(),
            ["path"] = obj.Path
        };
        foreach (var (key, value) in obj.Projected)
            row[key] = value;
        return row;
    }

    public static void RenderCsv(GetListResult data)
    {
        var objects = data.Objects;

        // Homogeneous results get their kind's full catalog columns. Mixed kinds fall back to
        // the generic descriptors; their values come from GetListObject's own fields because each
        // row's Projected dictionary is keyed by its OWN kind's catalog (a Column projection
        // has "dataType", not "detail").
        var homogeneous = objects.Count > 0 && objects.All(o => o.Kind == objects[0].Kind);

        PropertyCsvRenderer.Write(
            homogeneous ? ModelPropertyCatalog.For(objects[0].Kind) : ModelPropertyCatalog.GenericDescriptors,
            objects.Select(o => (
                (IReadOnlyList<object?>)[o.Path],
                homogeneous ? o.Projected : GenericProjection(o))),
            "Path");
    }

    private static IReadOnlyDictionary<string, object?> GenericProjection(GetListObject obj)
        => new Dictionary<string, object?>
        {
            ["name"] = obj.Name,
            ["description"] = obj.Description ?? "",
            ["isHidden"] = obj.Hidden,
            ["detail"] = obj.Detail ?? "",
            ["expression"] = obj.Expression ?? ""
        };

    private static void RenderTables(IReadOnlyList<GetListObject> objects)
    {
        var table = NewTable("Name", "Columns", "Measures", "Partitions", "Hidden", "Description");

        foreach (var o in objects)
        {
            table.AddRow(RowCells(o,
                o.Name,
                Count(o, ModelObjectKind.Column, ModelObjectKind.CalculatedColumn),
                Count(o, ModelObjectKind.Measure),
                Count(o, ModelObjectKind.Partition),
                BoolText(o.Hidden),
                o.Description ?? ""));
        }

        AnsiConsole.Write(table);
    }

    /// <summary>
    /// Styles one table row: a hidden object's whole row is muted so hidden objects read at a
    /// glance (the grey "True" cell alone was too easy to miss). Cells are plain text — the
    /// helper applies the single style pass, so markup-producing values must not be passed in.
    /// An expression cell goes through <see cref="ExpressionCell"/> instead.
    /// </summary>
    private static string[] RowCells(GetListObject o, params string[] cells)
        => o.Hidden
            ? cells.Select(Styling.Muted).ToArray()
            : cells.Select(Styling.MarkupEscape).ToArray();

    /// <summary>
    /// The expression cell of a grouped table: DAX renders syntax-highlighted — with the
    /// model's measure names resolving bracketed references to their own role — and so does M
    /// (partitions, shared expressions), while other text stays escaped plain, and a hidden
    /// object mutes the whole cell like the rest of its row. The cell shows <c>Expression ?? Detail</c>, so text that did not come from the
    /// object's expression (a partition's mode, a role's RLS summary) never highlights, even
    /// for a DAX-bearing kind. A preview note ("... (+2 lines)") rides in
    /// <paramref name="suffix"/> so it escapes plain inside a highlighted cell.
    /// </summary>
    private static string ExpressionCell(
        GetListObject o,
        string text,
        IReadOnlySet<string>? measureNames,
        string? suffix = null)
        => o.Hidden
            ? Styling.Muted(text + suffix)
            : Styling.ExpressionMarkup(
                HighlightLanguage(o),
                text,
                measureNames,
                suffix);

    private static ExpressionLanguage HighlightLanguage(GetListObject o)
    {
        if (o.Expression is null)
            return ExpressionLanguage.Plain;
        if (DaxExpressions.IsDaxExpression(o.Kind, o.Detail))
            return ExpressionLanguage.Dax;
        return MExpressions.IsMExpression(o.Kind, o.Detail) ? ExpressionLanguage.M : ExpressionLanguage.Plain;
    }

    private static void RenderGrouped(
        IReadOnlyList<GetListObject> objects,
        bool noMultiline,
        IReadOnlySet<string>? measureNames)
    {
        var groups = objects
            .GroupBy(o => GroupKey(o.Kind))
            .OrderBy(g => KindOrder(g.Key))
            .Select(g => (Kind: g.Key, Items: (IReadOnlyList<GetListObject>)g.ToList()))
            .ToList();

        var first = true;
        foreach (var (kind, items) in groups)
        {
            if (!first)
                AnsiConsole.WriteLine();
            first = false;

            AnsiConsole.MarkupLine(Styling.Title($"{KindPlural(kind)} ({items.Count})"));

            switch (kind)
            {
                case ModelObjectKind.Column:
                    RenderColumns(items);
                    break;
                case ModelObjectKind.Measure:
                    RenderMeasures(items, noMultiline, measureNames);
                    break;
                case ModelObjectKind.Hierarchy:
                    RenderHierarchies(items);
                    break;
                case ModelObjectKind.Partition:
                    RenderPartitions(items, noMultiline, measureNames);
                    break;
                case ModelObjectKind.Level:
                    RenderLevels(items);
                    break;
                default:
                    RenderGeneric(items, noMultiline, measureNames);
                    break;
            }
        }
    }

    private static void RenderColumns(IReadOnlyList<GetListObject> objects)
    {
        var table = NewTable("Name", "SourceColumn", "DataType", "Description", "Hidden");

        foreach (var o in objects)
        {
            table.AddRow(RowCells(o,
                o.Name,
                o.SourceColumn ?? "",
                ColumnDataTypeDisplay(o),
                o.Description ?? "",
                BoolText(o.Hidden)));
        }

        AnsiConsole.Write(table);
    }

    private static void RenderMeasures(
        IReadOnlyList<GetListObject> objects,
        bool noMultiline,
        IReadOnlySet<string>? measureNames)
    {
        var table = NewTable("Name", "Description", "Hidden", "Expression", "FormatString");

        foreach (var o in objects)
        {
            var lines = ExpressionLines(o, noMultiline);
            var hidden = lines.Count - MeasureExpressionPreviewLines;
            var shown = string.Join("\n", lines.Take(MeasureExpressionPreviewLines));
            var suffix = hidden > 0
                ? $"\n... (+{hidden} {(hidden == 1 ? "line" : "lines")})"
                : null;
            table.AddRow(
            [
                .. RowCells(o, o.Name, o.Description ?? "", BoolText(o.Hidden)),
                ExpressionCell(o, shown, measureNames, suffix),
                .. RowCells(o, Projected(o, "formatString"))
            ]);
        }

        AnsiConsole.Write(table);
    }

    private static void RenderHierarchies(IReadOnlyList<GetListObject> objects)
    {
        var table = NewTable("Name", "Levels", "Hidden");
        var showDescription = objects.Any(o => !string.IsNullOrEmpty(o.Description));
        if (showDescription)
            table.AddColumn(new TableColumn("Description") { Alignment = Justify.Left });

        foreach (var obj in objects)
        {
            var cells = new List<string>
            {
                obj.Name,
                Count(obj, ModelObjectKind.Level),
                BoolText(obj.Hidden)
            };
            if (showDescription)
                cells.Add(obj.Description ?? "");
            table.AddRow(RowCells(obj, cells.ToArray()));
        }

        AnsiConsole.Write(table);
    }

    private static void RenderPartitions(
        IReadOnlyList<GetListObject> objects,
        bool noMultiline,
        IReadOnlySet<string>? measureNames)
    {
        var showDescription = objects.Any(o => !string.IsNullOrEmpty(o.Description));
        var showExpression = objects.Any(o => !string.IsNullOrEmpty(o.Expression ?? o.Detail));
        var exprLines = objects.ToDictionary(o => o, o => ExpressionLines(o, noMultiline));

        var table = new Table()
            .Border(Styling.Border)
            .BorderStyle(Palette.Muted)
            .AddColumn(new TableColumn(Styling.Bold("Name")) { Alignment = Justify.Left })
            .AddColumn(new TableColumn(Styling.Bold("Mode")) { Alignment = Justify.Left });

        if (showExpression)
            table.AddColumn(new TableColumn(Styling.Bold("Expression")) { Alignment = Justify.Left });
        if (showDescription)
            table.AddColumn(new TableColumn(Styling.Bold("Description")) { Alignment = Justify.Left });

        foreach (var obj in objects)
        {
            var rows = new List<string>
            {
                Styling.MarkupEscape(obj.Name),
                Styling.MarkupEscape(obj.Detail ?? "")
            };

            if (showExpression)
            {
                var lines = exprLines[obj];
                rows.Add(ExpressionCell(obj, string.Join("\n", lines), measureNames));
            }
            if (showDescription)
                rows.Add(Styling.MarkupEscape(obj.Description ?? ""));

            table.AddRow(rows.ToArray());
        }

        AnsiConsole.Write(table);
    }

    private static void RenderLevels(IReadOnlyList<GetListObject> objects)
    {
        var showDescription = objects.Any(o => !string.IsNullOrEmpty(o.Description));

        var table = NewTable("Ordinal", "Name", "Column");
        if (showDescription)
            table.AddColumn(new TableColumn("Description") { Alignment = Justify.Left });

        foreach (var obj in objects)
        {
            var rows = new List<string>
            {
                Styling.MarkupEscape(obj.Projected.GetValueOrDefault("ordinal")?.ToString() ?? ""),
                Styling.MarkupEscape(obj.Name),
                Styling.MarkupEscape(QualifiedColumn(obj))
            };
            if (showDescription)
                rows.Add(Styling.MarkupEscape(obj.Description ?? ""));
            table.AddRow(rows.ToArray());
        }

        AnsiConsole.Write(table);
    }

    private static string QualifiedColumn(GetListObject level)
    {
        if (string.IsNullOrEmpty(level.Detail) || ObjectPath.Parse(level.Path) is not [var table, ..])
            return level.Detail ?? "";

        return $"'{table.Text.Replace("'", "''", StringComparison.Ordinal)}'[{level.Detail.Replace("]", "]]", StringComparison.Ordinal)}]";
    }

    private static void RenderGeneric(
        IReadOnlyList<GetListObject> objects,
        bool noMultiline,
        IReadOnlySet<string>? measureNames)
    {
        var showDescription = objects.Any(o => !string.IsNullOrEmpty(o.Description));
        var detailLines = objects.ToDictionary(o => o, o => DetailLines(o, noMultiline));

        var table = NewTable("Name", "Detail");
        if (showDescription)
            table.AddColumn(new TableColumn("Description") { Alignment = Justify.Left });

        foreach (var obj in objects)
        {
            var lines = detailLines[obj];
            var rows = new List<string>
            {
                Styling.MarkupEscape(obj.Name),
                ExpressionCell(obj, string.Join("\n", lines), measureNames)
            };
            if (showDescription)
                rows.Add(Styling.MarkupEscape(obj.Description ?? ""));
            table.AddRow(rows.ToArray());
        }

        AnsiConsole.Write(table);
    }

    private static Table NewTable(params string[] headers)
        => Styling.NewTable(headers);

    private static string Count(GetListObject obj, params ModelObjectKind[] kinds)
        => kinds.Sum(kind => obj.ChildCounts.GetValueOrDefault(kind)).ToString();

    /// <summary>Plain "True"/"False" for <see cref="RowCells"/>; the row style provides the grey.</summary>
    private static string BoolText(bool value)
        => value ? "True" : "False";

    private static string ColumnDataTypeDisplay(GetListObject obj)
        => DataTypeDisplay(Projected(obj, "dataType"));

    private static string Projected(GetListObject obj, string jsonKey)
        => obj.Projected.GetValueOrDefault(jsonKey) as string ?? "";

    private static string DataTypeDisplay(string value)
        => value.Trim().ToLowerInvariant() switch
        {
            "int64" => "Integer / Whole Number (int64)",
            "decimal" => "Currency / Fixed Decimal Number (decimal)",
            "string" => "String / Text",
            "double" => "Decimal Number (double)",
            "boolean" or "bool" => "Boolean / True/False",
            "datetime" => "DateTime / Date/Time",
            _ => value
        };

    private static IReadOnlyList<string> ExpressionLines(GetListObject obj, bool noMultiline)
        => DetailLines(obj.Expression ?? obj.Detail ?? "", noMultiline);

    private static IReadOnlyList<string> DetailLines(GetListObject obj, bool noMultiline)
        => DetailLines(obj.Expression ?? obj.Detail ?? "", noMultiline);

    private static IReadOnlyList<string> DetailLines(string detail, bool noMultiline)
    {
        if (noMultiline)
            return [Collapse(detail)];

        var lines = detail
            .Replace("\r\n", "\n")
            .Replace('\r', '\n')
            .Replace("\t", "    ")
            .Split('\n')
            .Select(l => l.TrimEnd())
            .ToList();

        while (lines.Count > 0 && lines[0].Length == 0)
            lines.RemoveAt(0);
        while (lines.Count > 0 && lines[^1].Length == 0)
            lines.RemoveAt(lines.Count - 1);

        if (lines.Count == 0)
            return [""];

        var indent = lines.Where(l => l.Length > 0).Min(l => l.Length - l.TrimStart().Length);
        return indent == 0 ? lines : lines.Select(l => l.Length >= indent ? l[indent..] : l).ToList();
    }

    private static string Collapse(string text)
    {
        var single = Whitespace().Replace(text, " ").Trim();
        return single.Length > MaxCollapsedDetail
            ? single[..(MaxCollapsedDetail - 3)] + "..."
            : single;
    }

    /// <summary>
    /// Calculated columns render in the same "Columns" group as data columns — the split kind
    /// exists for --type filtering, not for a separate tree section.
    /// </summary>
    private static ModelObjectKind GroupKey(ModelObjectKind kind)
        => kind == ModelObjectKind.CalculatedColumn ? ModelObjectKind.Column : kind;

    private static int KindOrder(ModelObjectKind kind) => kind switch
    {
        ModelObjectKind.Column or ModelObjectKind.CalculatedColumn => 0,
        ModelObjectKind.Measure => 1,
        ModelObjectKind.Hierarchy => 2,
        ModelObjectKind.Level => 3,
        ModelObjectKind.Partition => 4,
        ModelObjectKind.Relationship => 5,
        ModelObjectKind.Role => 6,
        ModelObjectKind.RoleMember => 7,
        ModelObjectKind.Perspective => 8,
        ModelObjectKind.Culture => 9,
        _ => 10
    };

    private static string KindPlural(ModelObjectKind kind) => kind switch
    {
        ModelObjectKind.Column or ModelObjectKind.CalculatedColumn => "Columns",
        ModelObjectKind.Measure => "Measures",
        ModelObjectKind.Hierarchy => "Hierarchies",
        ModelObjectKind.Level => "Levels",
        ModelObjectKind.Partition => "Partitions",
        ModelObjectKind.Relationship => "Relationships",
        ModelObjectKind.Role => "Roles",
        ModelObjectKind.RoleMember => "Members",
        ModelObjectKind.Perspective => "Perspectives",
        ModelObjectKind.Culture => "Cultures",
        ModelObjectKind.Kpi => "KPIs",
        _ => kind.ToString() + "s"
    };

    [GeneratedRegex(@"\s+")]
    private static partial Regex Whitespace();
}
