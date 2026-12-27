using Tomix.Core.Diagnostics;
using Tomix.Core.Models;
using Tomix.Core.Results;

namespace Tomix.App.Refresh;

/// <summary>
/// One refresh against a session already open on its remote target (see
/// <see cref="RefreshModelHandler.OpenAsync"/>). <see cref="PreviewAsync"/> and
/// <see cref="ApplyAsync"/> share that session, so previewing and then applying connects once.
/// </summary>
public sealed class RefreshOperation : IAsyncDisposable
{
    private readonly TomixResult<RefreshModelResult>? _failure;
    private readonly IModelSession? _session;
    private readonly ModelReference? _target;
    private readonly RefreshModelRequest? _request;
    private readonly IReadOnlyList<TomixDiagnostic> _notices = [];
    private RefreshPolicyInfo? _policy;

    /// <param name="notices">Diagnostics every successful result carries, such as which target was chosen.</param>
    internal RefreshOperation(IModelSession session, ModelReference target, RefreshModelRequest request, IReadOnlyList<TomixDiagnostic>? notices = null)
    {
        _session = session;
        _target = target;
        _request = request;
        _notices = notices ?? [];
    }

    private RefreshOperation(TomixResult<RefreshModelResult> failure) => _failure = failure;

    internal static RefreshOperation Failed(TomixResult<RefreshModelResult> failure) => new(failure);

    /// <summary>The validation or connection failure, when the refresh cannot proceed.</summary>
    public TomixResult<RefreshModelResult>? Failure => _failure;

    /// <summary>
    /// The TMSL the refresh would send, or for <c>--policy-only</c> a validated operation summary
    /// (the table and its policy are checked; exact partition changes are decided on execution).
    /// </summary>
    public Task<TomixResult<RefreshModelResult>> PreviewAsync(CancellationToken cancellationToken)
        => Task.FromResult(Preview());

    private TomixResult<RefreshModelResult> Preview()
    {
        if (_failure is not null)
            return _failure;

        var target = _target!;
        var request = _request!;
        try
        {
            if (request.PolicyOnly)
            {
                var policy = GetPolicy();
                return Ok(new RefreshModelResult(target.Value, target.Database,
                    "policyOnly", 0, [], null, null,
                    PolicyPreview: new PolicyOnlyPreview(policy.Table, EffectiveDate, request.MaxParallelism)));
            }

            var script = ((IModelRefreshSession)_session!).GenerateRefreshScript(SessionRequest);
            return Ok(new RefreshModelResult(
                target.Value, target.Database, RefreshModelHandler.NormalizeType(request.RefreshType), 0,
                Array.Empty<RefreshTableResult>(), null, script));
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return RefreshModelHandler.MapFailure(ex, target, request.PolicyOnly);
        }
    }

    /// <summary>Runs the refresh, or for <c>--policy-only</c> applies the deployed policy without loading data.</summary>
    public async Task<TomixResult<RefreshModelResult>> ApplyAsync(
        IProgress<RefreshProgress>? progress,
        TextWriter? traceWriter,
        CancellationToken cancellationToken)
    {
        if (_failure is not null)
            return _failure;

        var target = _target!;
        var request = _request!;
        try
        {
            if (request.PolicyOnly)
            {
                var policy = GetPolicy();
                var applied = await ((IRefreshPolicyApplySession)_session!).ApplyRefreshPolicyAsync(
                    new RefreshPolicyApplyRequest(policy.Table, EffectiveDate, Refresh: false, request.MaxParallelism),
                    cancellationToken).ConfigureAwait(false);
                return Ok(new RefreshModelResult(applied.Server, applied.Database,
                    "policyOnly", applied.DurationMs, [], null, null, PolicyApplication: applied));
            }

            return Ok(await RefreshDataAsync((IModelRefreshSession)_session!, SessionRequest, progress, traceWriter, cancellationToken).ConfigureAwait(false));
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return RefreshModelHandler.MapFailure(ex, target, request.PolicyOnly);
        }
    }

    internal static async Task<RefreshModelResult> RefreshDataAsync(IModelRefreshSession session, ModelRefreshRequest request,
        IProgress<RefreshProgress>? progress, TextWriter? traceWriter, CancellationToken cancellationToken)
    {
        var result = await session.RefreshAsync(request, progress, traceWriter, cancellationToken).ConfigureAwait(false);
        return new RefreshModelResult(result.Server, result.Database, result.RefreshType, result.DurationMs, result.Tables,
            result.Totals, Script: null, Phases: result.Phases);
    }

    private TomixResult<RefreshModelResult> Ok(RefreshModelResult result)
        => TomixResult<RefreshModelResult>.Ok(result, diagnostics: _notices);

    private DateOnly EffectiveDate => _request!.EffectiveDate ?? DateOnly.FromDateTime(DateTime.Today);

    private ModelRefreshRequest SessionRequest => new(
        Database: _target!.Database,
        RefreshType: _request!.RefreshType,
        Tables: _request.Tables,
        Partitions: _request.Partitions,
        ApplyRefreshPolicy: _request.ApplyRefreshPolicy,
        EffectiveDate: _request.EffectiveDate,
        MaxParallelism: _request.MaxParallelism);

    /// <summary>The deployed policy for the one --policy-only table, read once per operation.</summary>
    private RefreshPolicyInfo GetPolicy()
    {
        if (_policy is not null)
            return _policy;

        var table = _request!.Tables![0];
        return _policy = ((IRefreshPolicyMutationSession)_session!).GetRefreshPolicy(table)
            ?? throw new RefreshPolicyNotFoundException($"Table '{table}' has no refresh policy. Save a policy on the deployed model first.");
    }

    public ValueTask DisposeAsync() => _session?.DisposeAsync() ?? ValueTask.CompletedTask;
}
