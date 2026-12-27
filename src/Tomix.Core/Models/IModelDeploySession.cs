using System.Text.Json.Serialization;

namespace Tomix.Core.Models;

public interface IModelDeploySession
{
    Task<ModelDeployResult> DeployAsync(
        ModelDeployRequest request,
        CancellationToken cancellationToken);

    /// <summary>
    /// Generates the deployment script. When <see cref="ModelDeployRequest.Options"/> preserves
    /// any target-owned objects, this reads the target database so the script matches what
    /// <see cref="DeployAsync"/> would execute; otherwise it is generated offline.
    /// </summary>
    Task<string> GenerateScriptAsync(
        ModelDeployRequest request,
        CancellationToken cancellationToken);

    /// <summary>
    /// Reads the target once and returns both sides of the deploy as snapshots: the target's
    /// current state and the exact model <see cref="DeployAsync"/> would leave behind under the
    /// request's <see cref="ModelDeployRequest.Options"/>. Comparing the two is what makes a dry
    /// run honest about preservation — it reports only the changes the deploy actually makes.
    /// </summary>
    Task<ModelDeployPlan> GeneratePlanAsync(
        ModelDeployRequest request,
        CancellationToken cancellationToken);
}

/// <summary>
/// The two sides of a planned deploy, produced from a single read of the target.
/// <paramref name="Target"/> is null exactly when <paramref name="TargetExists"/> is false — the
/// deploy creates the database and ships the full source model, so there is nothing to diff.
/// <paramref name="TargetName"/> is the database the deploy writes: the requested name, or the
/// source model's own name when none was given.
/// </summary>
public sealed record ModelDeployPlan(
    bool TargetExists,
    ModelSnapshot? Target,
    ModelSnapshot Planned,
    string? TargetName = null);

/// <summary>
/// Controls which aspects of an existing target database are overwritten by a deploy.
/// Every flag defaults to <c>false</c>, meaning the target's current objects are preserved.
/// Preservation only applies when the target database already exists; a first deploy always
/// ships the full source model.
/// </summary>
public sealed record ModelDeployOptions(
    bool DeployConnections = false,
    bool DeployPartitions = false,
    bool DeploySharedExpressions = false,
    bool DeployRoles = false,
    bool DeployRoleMembers = false,
    bool DeployPolicyPartitions = false)
{
    /// <summary>Power Query parameter values to substitute into the outgoing definition for this deployment.</summary>
    [JsonIgnore]
    public IReadOnlyDictionary<string, string>? MirrorParameters { get; init; }

    /// <summary>Just-cleared overrides whose primary expressions should deploy even when other target expressions are preserved.</summary>
    [JsonIgnore]
    public IReadOnlyList<string>? RestoredMirrorParameters { get; init; }

    /// <summary>Preserve everything the target owns (the safe default for promotion deploys).</summary>
    public static ModelDeployOptions Preserve { get; } = new();

    /// <summary>Overwrite all deployable objects, including incremental-refresh partitions.
    /// In-place deployment retains the existing model's culture and collation.</summary>
    public static ModelDeployOptions Full { get; } = new(
        DeployConnections: true,
        DeployPartitions: true,
        DeploySharedExpressions: true,
        DeployRoles: true,
        DeployRoleMembers: true,
        DeployPolicyPartitions: true);

    /// <summary>True when any aspect is preserved, requiring the target database to be read.</summary>
    public bool RequiresTargetRead =>
        !(DeployConnections && DeployPartitions && DeploySharedExpressions
          && DeployRoles && DeployRoleMembers && DeployPolicyPartitions);
}

/// <param name="RollbackOnError">Check the deployed model before it is committed and undo the
/// deploy when the server reports an object in an error state, so a broken model never reaches
/// the target (ADR 0005).</param>
public sealed record ModelDeployRequest(
    string Server,
    string? Database,
    bool CreateOnly,
    bool Force,
    ModelDeployOptions? Options = null,
    bool RollbackOnError = false)
{
    /// <summary>Effective options; a null <see cref="Options"/> means preserve-by-default.</summary>
    public ModelDeployOptions EffectiveOptions => Options ?? ModelDeployOptions.Preserve;
}

/// <summary>
/// <paramref name="Validation"/> is the server's post-deploy view of the deployed objects; null
/// when the provider does not inspect them. <paramref name="ValidationError"/> says why the
/// inspection could not run after a deploy that did — the deploy itself still succeeded, unless
/// <paramref name="Status"/> is <see cref="RolledBack"/>.
/// </summary>
public sealed record ModelDeployResult(
    string Server,
    string Database,
    string Status,
    long DurationMs,
    DeployValidation? Validation = null,
    string? ValidationError = null)
{
    /// <summary>A successful deployment retained existing destination locale settings that differed from the source.</summary>
    [JsonIgnore]
    public string? LocaleWarning { get; init; }

    /// <summary>The status of a deploy that <see cref="ModelDeployRequest.RollbackOnError"/>
    /// undid: the target holds what it held before.</summary>
    public const string RolledBack = "rolled-back";
}
