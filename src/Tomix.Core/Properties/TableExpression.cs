using Tomix.Core.Models;

namespace Tomix.Core.Properties;

/// <summary>A table's read-only expression shortcut. Only an explicit query needs to
/// distinguish an ambiguous source from an absent one.</summary>
public readonly record struct TableExpression(string Text, ModelObject? Partition, bool IsAmbiguous)
{
    public static TableExpression Resolve(ModelObject table)
    {
        var policy = table.Property(PropertyBagKeys.RefreshPolicySourceExpression);
        if (!string.IsNullOrWhiteSpace(policy))
            return new(policy, null, false);

        ModelObject? partition = null;
        foreach (var child in table.Children)
        {
            if (child.Kind != ModelObjectKind.Partition)
                continue;
            if (partition is not null)
                return new("", null, true);
            partition = child;
        }

        return new(partition?.Expression ?? "", partition, false);
    }
}
