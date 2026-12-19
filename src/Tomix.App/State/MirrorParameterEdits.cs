using Tomix.Core.M;
using Tomix.Core.Models;

namespace Tomix.App.State;

/// <summary>Changes to the overrides for one reviewed mirror. Validate against the same
/// primary definition that will be sent, before saving either the model or the settings.</summary>
public sealed record MirrorParameterEdits(IReadOnlyDictionary<string, string> Set, IReadOnlyList<string> Clear)
{
    public static IEnumerable<MirrorParameter> Parameters(ModelSnapshot snapshot)
    {
        foreach (var obj in snapshot.Objects)
        {
            if (obj.Kind == ModelObjectKind.Expression && obj.Detail == "M"
                && MirrorParameter.Parse(obj.Name, obj.Expression) is { } parameter)
                yield return parameter;
        }
    }

    public IReadOnlyDictionary<string, string> Apply(IReadOnlyDictionary<string, string> stored, ModelSnapshot snapshot)
    {
        var catalog = Catalog(snapshot);
        var values = new Dictionary<string, string>(stored, StringComparer.Ordinal);
        foreach (var name in Clear)
        {
            if (!values.Remove(name) && !catalog.ContainsKey(name))
                throw new ArgumentException($"No saved override or supported Power Query parameter named '{name}' was found.");
        }

        foreach (var (name, value) in Set)
            values[name] = value;

        Validate(values, catalog);
        return values;
    }

    public static void Validate(IReadOnlyDictionary<string, string> values, ModelSnapshot snapshot)
        => Validate(values, Catalog(snapshot));

    private static Dictionary<string, MirrorParameter> Catalog(ModelSnapshot snapshot)
        => Parameters(snapshot).ToDictionary(parameter => parameter.Name, StringComparer.Ordinal);

    private static void Validate(IReadOnlyDictionary<string, string> values, Dictionary<string, MirrorParameter> catalog)
    {
        foreach (var (name, value) in values)
        {
            if (!catalog.TryGetValue(name, out var parameter))
                throw new ArgumentException($"The primary has no supported Power Query parameter named '{name}'.");
            parameter.ReplaceValue(value);
        }
    }
}
