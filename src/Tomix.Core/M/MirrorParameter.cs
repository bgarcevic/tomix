using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Tomix.Core.M;

/// <summary>A Power Query parameter has a value and a metadata record. Only the value
/// changes for a mirror. Other named expressions and unsupported parameter types are excluded.</summary>
public sealed partial record MirrorParameter(string Name, string Type, string Expression, string Metadata)
{
    private static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;
    private static readonly string[] Times = ["HH:mm", "HH:mm:ss", "HH:mm:ss.FFFFFFF"];
    private static readonly string[] DateTimes = Times.Select(time => "yyyy-MM-dd'T'" + time).ToArray();
    private static readonly string[] ZonedTimes = DateTimes.SelectMany(time => new[] { time + "zzz", time + "'Z'" }).ToArray();

    public static MirrorParameter? Parse(string name, string? expression)
    {
        if (string.IsNullOrWhiteSpace(expression))
            return null;

        var spans = MLanguage.Classify(expression).Where(s => s.Classification != MTextClassification.Comment).ToArray();
        string Token(int i) => expression.Substring(spans[i].Start, spans[i].Length);
        // Power Query emits a terminal 'meta [ ... ]'. Match its top-level fields only:
        // comments, quoted text and nested suggested-values records may contain the same words.
        if (spans.Length < 7 || Token(spans.Length - 1) != "]")
            return null;
        var depth = 0;
        var meta = -1;
        string? type = null;
        var isParameter = false;
        for (var i = 0; i < spans.Length; i++)
        {
            var token = Token(i);
            if (depth == 0 && token == "meta" && i > 0 && i + 1 < spans.Length && Token(i + 1) == "[")
                meta = i;
            if (meta >= 0 && depth == 1 && i + 3 < spans.Length && (Token(i - 1) is "[" or ",")
                && Token(i + 1) == "=" && Token(i + 3) is "," or "]")
            {
                var value = Token(i + 2);
                if (token is "IsParameterQuery" or "#\"IsParameterQuery\"")
                    isParameter = value == "true";
                if (token is "Type" or "#\"Type\"" && spans[i + 2].Classification == MTextClassification.StringLiteral)
                    type = value.Trim('"');
            }
            if (token is "(" or "[" or "{")
                depth++;
            else if (token is ")" or "]" or "}")
                depth--;
            if (depth < 0 || (meta >= 0 && i > meta && depth == 0 && i != spans.Length - 1))
                return null;
        }

        return depth == 0 && isParameter && type?.ToLowerInvariant() is
            "text" or "number" or "decimal number" or "whole number" or "logical" or "true/false" or
            "date" or "time" or "datetime" or "datetimezone" or "duration" or "any"
            ? new(name, type, expression[..spans[meta].Start].Trim(), expression[spans[meta].Start..])
            : null;
    }

    public string ReplaceValue(string value)
    {
        var literal = Type.ToLowerInvariant() switch
        {
            "text" => Quote(value),
            "whole number" when long.TryParse(value, NumberStyles.Integer, Invariant, out var integer) => integer.ToString(Invariant),
            "number" or "decimal number" => Number(value),
            "logical" or "true/false" when bool.TryParse(value, out var logical) => logical ? "true" : "false",
            "date" when DateOnly.TryParseExact(value, "yyyy-MM-dd", Invariant, DateTimeStyles.None, out var date) =>
                FormattableString.Invariant($"#date({date.Year}, {date.Month}, {date.Day})"),
            "time" when TimeOnly.TryParseExact(value, Times, Invariant, DateTimeStyles.None, out var time) =>
                FormattableString.Invariant($"#time({time.Hour}, {time.Minute}, {Seconds(time.Ticks)})"),
            "datetime" when DateTime.TryParseExact(value, DateTimes, Invariant, DateTimeStyles.None, out var dt) =>
                $"#datetime({DateTimeParts(dt)})",
            "datetimezone" when DateTimeOffset.TryParseExact(value, ZonedTimes, Invariant, DateTimeStyles.AssumeUniversal, out var dt) =>
                FormattableString.Invariant($"#datetimezone({DateTimeParts(dt.DateTime)}, {dt.Offset.Hours}, {dt.Offset.Minutes})"),
            "duration" when TimeSpan.TryParseExact(value, "c", Invariant, out var duration) =>
                FormattableString.Invariant($"#duration({duration.Days}, {duration.Hours}, {duration.Minutes}, {Seconds(duration.Ticks)})"),
            "any" => AnyLiteral(value),
            _ => null
        };
        return literal is null
            ? throw new ArgumentException($"Enter a valid {Type} value for Power Query parameter '{Name}'.")
            : literal + " " + Metadata;
    }

    private static string DateTimeParts(DateTime dt) =>
        FormattableString.Invariant($"{dt.Year}, {dt.Month}, {dt.Day}, {dt.Hour}, {dt.Minute}, {Seconds(dt.Ticks)}");

    private static string Seconds(long ticks) =>
        ((ticks % TimeSpan.TicksPerMinute) / (decimal)TimeSpan.TicksPerSecond).ToString("0.#######", Invariant);

    [GeneratedRegex(@"\A[+-]?(?:[0-9]+|[0-9]*\.[0-9]+)(?:[eE][+-]?[0-9]+)?\z", RegexOptions.CultureInvariant)]
    private static partial Regex NumberLiteral();

    private static string? Number(string value)
    {
        var raw = value.Trim();
        // Keep the exact decimal digits. A round trip through double can silently change a large integer.
        return NumberLiteral().IsMatch(raw) && double.TryParse(raw, NumberStyles.Float, Invariant, out var number) && double.IsFinite(number)
            ? raw.TrimStart('+')
            : null;
    }

    private static string? AnyLiteral(string value)
    {
        try
        {
            using var json = JsonDocument.Parse(value);
            var scalar = json.RootElement;
            return scalar.ValueKind switch
            {
                JsonValueKind.String => Quote(scalar.GetString()!),
                JsonValueKind.Number => Number(scalar.GetRawText()),
                JsonValueKind.True => "true",
                JsonValueKind.False => "false",
                JsonValueKind.Null => "null",
                _ => null
            };
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static string Quote(string value)
    {
        var literal = new StringBuilder("\"");
        for (var i = 0; i < value.Length; i++)
        {
            var c = value[i];
            switch (c)
            {
                case '"': literal.Append("\"\""); break;
                case '#' when i + 1 < value.Length && value[i + 1] == '(': literal.Append("#(#)"); break;
                case var control when char.IsControl(control) || control is '\u2028' or '\u2029':
                    literal.Append("#(").Append(((int)control).ToString("X4", Invariant)).Append(')');
                    break;
                default: literal.Append(c); break;
            }
        }
        return literal.Append('"').ToString();
    }
}
