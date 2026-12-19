using Tomix.Core.M;

namespace Tomix.Core.Tests;

public sealed class MirrorParameterTests
{
    [Theory]
    [InlineData("Text", "x\"#(cr)\ny", "\"x\"\"#(#)(cr)#(000A)y\"")]
    [InlineData("Text", "", "\"\"")]
    [InlineData("Number", "-1.000000000000000001e-30", "-1.000000000000000001e-30")]
    [InlineData("Whole Number", "9223372036854775807", "9223372036854775807")]
    [InlineData("Logical", "TRUE", "true")]
    [InlineData("Date", "2024-02-29", "#date(2024, 2, 29)")]
    [InlineData("Time", "02:08:03.1234", "#time(2, 8, 3.1234)")]
    [InlineData("DateTime", "2024-12-01T04:05", "#datetime(2024, 12, 1, 4, 5, 0)")]
    [InlineData("DateTimeZone", "2024-12-01T04:05:06-03:30", "#datetimezone(2024, 12, 1, 4, 5, 6, -3, -30)")]
    [InlineData("DateTimeZone", "2024-12-01T04:05:06Z", "#datetimezone(2024, 12, 1, 4, 5, 6, 0, 0)")]
    [InlineData("Duration", "-2.03:05:10.1", "#duration(-2, -3, -5, -10.1)")]
    [InlineData("Any", "true", "true")]
    [InlineData("Any", "\"true\"", "\"true\"")]
    public void ReplacesOnlyTheValueAndRetainsNestedMetadata(string type, string input, string expected)
    {
        var metadata = $"meta [ List = {{ [Type=\"Other\", IsParameterQuery=false] }}, /* = */ Type = \"{type}\", IsParameterQuery = true ]";
        var parameter = MirrorParameter.Parse("Test", "#datetime(2024,1,1,0,0,0) " + metadata);
        Assert.NotNull(parameter);
        Assert.Equal("#datetime(2024,1,1,0,0,0)", parameter.Expression);
        Assert.Equal(expected + " " + metadata, parameter.ReplaceValue(input));
    }

    [Theory]
    [InlineData("123 // meta [IsParameterQuery=true, Type=\"Number\"]")]
    [InlineData("123 meta [Other=[IsParameterQuery=true, Type=\"Number\"]]")]
    [InlineData("123 meta [IsParameterQuery=false, Type=\"Number\"]")]
    [InlineData("123 meta [IsParameterQuery=true, Type=\"Binary\"]")]
    [InlineData("123 meta [IsParameterQuery=true, Type=\"Number\"] + 1")]
    public void ExcludesOtherNamedExpressions(string expression)
        => Assert.Null(MirrorParameter.Parse("Test", expression));

    [Theory]
    [InlineData("Number", "1 + Secret()")]
    [InlineData("Number", "1\0")]
    [InlineData("Whole Number", "1.5")]
    [InlineData("Date", "2023-02-29")]
    [InlineData("DateTimeZone", "2024-01-01T00:00:00")]
    [InlineData("Duration", "unlimited")]
    [InlineData("Logical", "yes")]
    [InlineData("Any", "[true]")]
    public void RejectsInvalidValuesWithoutEchoingTheInput(string type, string input)
    {
        var param = MirrorParameter.Parse("Test", $"0 meta [Type=\"{type}\", IsParameterQuery=true]")!;
        var error = Assert.Throws<ArgumentException>(() => param.ReplaceValue(input));
        Assert.DoesNotContain(input, error.Message);
    }
}
