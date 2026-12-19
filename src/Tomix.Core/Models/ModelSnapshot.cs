namespace Tomix.Core.Models;

/// <summary>
/// A provider-agnostic, navigable view of a model. <see cref="Objects"/> holds the top-level
/// nodes (tables plus the model-level collections: relationships, roles, perspectives, cultures);
/// each node exposes its children, so an object path can be resolved without any provider types.
/// </summary>
public sealed record ModelSnapshot(
    string Name,
    int CompatibilityLevel,
    IReadOnlyList<ModelObject> Objects,
    IReadOnlyDictionary<string, string>? Properties = null,
    string? Description = null)
{
    /// <summary>The model's identity in a live session.</summary>
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public ObjectId? RootId { get; init; }

    /// <summary>Projects database and model properties as the addressable model root at ".".</summary>
    public ModelObject GetRoot() => new(Name, ModelObjectKind.Model, ".", Detail: null, Expression: null,
        Description: Description, Hidden: false, SourceColumn: null, Children: Objects, Properties: Properties, Id: RootId);
}
