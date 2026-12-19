using System.Globalization;
using Microsoft.AnalysisServices.Tabular;
using CompatibilityMode = Microsoft.AnalysisServices.CompatibilityMode;

namespace Tomix.Provider.Tom;

internal static class TomModelPropertyChoices
{
    // File models have no server to advertise its levels. These are the release levels
    // for AS and the public (non-preview) Power BI levels recognized by TOM 19.118.3.
    private static readonly int[] AnalysisServicesLevels = [1200, 1400, 1500, 1600, 1700];
    private static readonly int[] PowerBiLevels =
    [
        1200, 1400, 1450, 1455, 1460, 1465, 1470, 1475, 1480, 1500, 1510, 1520, 1530, 1535, 1540,
        1545, 1550, 1560, 1561, 1562, 1563, 1564, 1565, 1566, 1567, 1568, 1569, 1570, 1571, 1572,
        1600, 1601, 1602, 1603, 1604, 1605, 1606, 1607, 1608, 1609, 1700, 1701, 1702, 1703, 1704,
        1705, 1706, 1707, 1708
    ];
    private static readonly string[] BooleanChoices = ["false", "true"];
    private static readonly string[] DataViews = [nameof(DataViewType.Full), nameof(DataViewType.Sample)];

    public static IReadOnlyDictionary<string, IReadOnlyList<string>> For(Database database, int[]? serverLevels, bool onPremisesOrFile)
    {
        var current = database.CompatibilityLevel;
        var powerBi = database.CompatibilityMode == CompatibilityMode.PowerBI;
        var available = serverLevels ?? (database.CompatibilityMode switch
        {
            CompatibilityMode.PowerBI => PowerBiLevels,
            CompatibilityMode.AnalysisServices => AnalysisServicesLevels,
            _ => []
        });
        var modes = new List<string> { nameof(ModeType.Import), nameof(ModeType.DirectQuery) };
        if (database.CompatibilityMode == CompatibilityMode.AnalysisServices && onPremisesOrFile && current >= 1455)
            modes.Add(nameof(ModeType.Dual));
        if (powerBi && current >= 1604)
            modes.Add(nameof(ModeType.DirectLake));

        return new Dictionary<string, IReadOnlyList<string>>
        {
            // An empty server advertisement offers no upgrades. Preserve newer current
            // levels even when they are absent from this client's offline metadata.
            ["compatibilityLevel"] = available.Where(n => (serverLevels is null || n >= current) && n is >= 1200 and < 1_000_000)
                .Append(current).Distinct().Order().Select(n => n.ToString(CultureInfo.InvariantCulture)).ToArray(),
            ["defaultMode"] = modes,
            ["defaultDataView"] = DataViews,
            ["discourageImplicitMeasures"] = current >= 1470 ? BooleanChoices : [],
            ["discourageCompositeModels"] = current >= 1560 ? BooleanChoices : [],
            ["forceUniqueNames"] = current >= 1465 ? BooleanChoices : []
        };
    }
}
