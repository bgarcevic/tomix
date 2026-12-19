using Tomix.App.Diagnostics;
using Tomix.App.Models;
using Tomix.App.State;
using Tomix.Core.Authentication;
using Tomix.Core.Diagnostics;
using Tomix.Core.Models;
using Tomix.Core.Results;

namespace Tomix.App.Query;

/// <summary>
/// Resolves the query target (primary if remote, else the remote workspace-mode secondary),
/// opens a query-capable session, and executes the DAX/DMV query.
/// Mirrors <see cref="Refresh.RefreshModelHandler"/>. Validation is a leading-keyword
/// pre-check (EVALUATE/DEFINE/SELECT) and, once the session is open, the reference pre-flight
/// (<see cref="QueryPreflight"/>); the server remains the authority on syntax.
/// </summary>
public sealed class QueryModelHandler
{
    private static readonly string[] ValidLeadingKeywords = ["DEFINE", "EVALUATE", "SELECT"];

    private readonly IReadOnlyList<IModelProvider> _providers;
    private readonly Func<CliConnectionState?> _resolveSession;

    public QueryModelHandler(IEnumerable<IModelProvider> providers, Func<CliConnectionState?> resolveSession)
    {
        _providers = providers.ToList();
        _resolveSession = resolveSession;
    }

    /// <param name="traceWriter">Optional raw XMLA trace dump sink (from <c>--trace &lt;path&gt;</c>),
    /// threaded to the provider like <see cref="Refresh.RefreshModelHandler"/> so the App layer stays
    /// free of console/Spectre concerns. Null disables the raw dump.</param>
    public async Task<TomixResult<QueryModelResult>> HandleAsync(
        QueryModelRequest request,
        TextWriter? traceWriter,
        CancellationToken cancellationToken)
    {
        if (Validate(request) is { } invalid)
            return invalid;

        var target = ResolveTarget(request);
        if (target is null || !target.IsRemote)
            return TomixResult<QueryModelResult>.Fail(
                "TOMIX_QUERY_NO_REMOTE_TARGET",
                "No live model to query. Queries execute on a deployed model or a local instance, not on TMDL/BIM files.",
                exitCode: 2,
                hint: "Use -s <workspace> -d <model>, connect to a local instance with -s localhost:<port>, or deploy the local model first ('tx deploy').");

        var provider = _providers.ResolveSingleProvider(target);
        if (provider is null)
            return TomixResult<QueryModelResult>.Fail(
                "TOMIX_NO_PROVIDER",
                $"No provider can open remote endpoint: {target.Value}",
                exitCode: 2);

        return await ExecuteAsync(target, request, traceWriter,
            () => QueryConnection.OpenAsync(provider, target, cancellationToken), cancellationToken);
    }

    /// <summary>Queries the server held by this session, using its resolved database and credentials.
    /// XMLA evaluates the saved definition. A dirty session's draft metadata cannot validate that version.</summary>
    public static Task<TomixResult<QueryModelResult>> HandleSessionAsync(
        IModelSessionSource source, ModelReference target, string query, int maxRows, CancellationToken cancellationToken)
        => HandleSessionAsync(source, target, query, maxRows, trace: false, cancellationToken);

    public static Task<TomixResult<QueryModelResult>> HandleSessionAsync(
        IModelSessionSource source, ModelReference target, string query, int maxRows, bool trace, CancellationToken cancellationToken)
    {
        var request = new QueryModelRequest(null, null, null, null, query, null, maxRows, NoValidate: false, Trace: trace);
        if (Validate(request) is { } invalid)
            return Task.FromResult(invalid);
        if (!target.IsRemote)
            return Task.FromResult(TomixResult<QueryModelResult>.Fail("TOMIX_QUERY_NO_REMOTE_TARGET",
                "This file-backed session has no query target.", exitCode: 2,
                hint: "Enable workspace mode for the local model, or open a server and database."));

        return ModelSessionRunner.RunAsync(source, target, session =>
            ExecuteAsync(target, request, null, () => Task.FromResult(QueryConnection.Borrow(session)), cancellationToken),
            cancellationToken);
    }

    private static TomixResult<QueryModelResult>? Validate(QueryModelRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.Query))
            return TomixResult<QueryModelResult>.Fail(
                "TOMIX_QUERY_REQUIRED",
                "No query to execute.",
                exitCode: 2,
                hint: "Pass the query positionally: tx query \"EVALUATE ...\", or use --query, --file query.dax, or pipe it on stdin.");

        if (!request.NoValidate)
        {
            var keyword = FirstSignificantToken(request.Query);
            if (!ValidLeadingKeywords.Contains(keyword, StringComparer.OrdinalIgnoreCase))
                return TomixResult<QueryModelResult>.Fail(
                    "TOMIX_QUERY_INVALID",
                    keyword.Length == 0
                        ? "The query contains no statement."
                        : $"The query starts with '{keyword}', which is not a query statement.",
                    exitCode: 2,
                    hint: "DAX queries must start with EVALUATE or DEFINE; DMV queries with SELECT. Use --no-validate to send the text as-is.");
        }

        return null;
    }

    private static async Task<TomixResult<QueryModelResult>> ExecuteAsync(
        ModelReference target, QueryModelRequest request, TextWriter? traceWriter,
        Func<Task<QueryConnection?>> open, CancellationToken cancellationToken)
    {
        try
        {
            await using var connection = await open().ConfigureAwait(false);
            if (connection is null)
                return TomixResult<QueryModelResult>.Fail(
                    "TOMIX_QUERY_UNSUPPORTED",
                    $"Provider session does not support queries: {target.Value}",
                    exitCode: 2,
                    hint: "Queries are only supported on live models connected via XMLA (-s <workspace> -d <model>).");

            // Query-only connections and live drafts have no matching saved metadata for preflight.
            var warnings = new List<TomixDiagnostic>();
            if (!request.NoValidate && connection.Session is { } session)
            {
                var preflight = await PreflightAsync(session, request.Query!, cancellationToken).ConfigureAwait(false);
                if (preflight.Misses.Count > 0)
                    return Blocked(preflight.Misses);
                warnings.AddRange(preflight.Warnings);
            }

            var result = await connection.Queries.ExecuteQueryAsync(
                new ModelQueryRequest(
                    request.Query!,
                    request.Parameters,
                    request.Limit,
                    Trace: request.Trace,
                    ClearCache: request.Cold,
                    Runs: request.Runs < 1 ? 1 : request.Runs),
                traceWriter,
                cancellationToken).ConfigureAwait(false);

            if (result.CacheClearError is { } clearError)
                warnings.Add(new TomixDiagnostic(
                    Code: "TOMIX_QUERY_COLD_UNAVAILABLE",
                    Severity: DiagnosticSeverity.Warning,
                    Message: $"--cold could not clear the cache, so every run was warm: {clearError}",
                    Hint: "Clearing the cache needs write access to the model (workspace Admin, Member or Contributor)."));

            if (result.TraceError is { } traceError)
                warnings.Add(new TomixDiagnostic(
                    Code: "TOMIX_QUERY_TRACE_UNAVAILABLE",
                    Severity: DiagnosticSeverity.Warning,
                    Message: $"--trace could not capture server timings: {traceError}",
                    Hint: "Tracing needs write access to the model (workspace Admin, Member or Contributor) and is unavailable on shared capacity."));

            return TomixResult<QueryModelResult>.Ok(new QueryModelResult(
                result.Server,
                result.Database,
                result.Columns,
                result.Rows,
                result.Rows.Count,
                result.Truncated,
                result.DurationMs,
                Timings: result.Runs is { Count: > 0 } ? result.Runs[0].Timings : null,
                Benchmark: QueryBenchmark.Compute(result.Runs)),
                diagnostics: warnings);
        }
        catch (ModelConnectionException ex)
        {
            return ProviderConnectionGuard.ConnectionFailure<QueryModelResult>(target, ex);
        }
        catch (AuthenticationRequiredException ex)
        {
            return TomixResult<QueryModelResult>.Fail(
                "TOMIX_AUTH_REQUIRED",
                ex.Message,
                exitCode: 1,
                hint: "Run 'tx auth login' to authenticate, or use --auth spn for service principal.");
        }
        catch (InvalidOperationException ex)
        {
            return TomixResult<QueryModelResult>.Fail(
                "TOMIX_QUERY_FAILED",
                ex.Message,
                exitCode: 1,
                hint: "Verify the query syntax and that you have read permissions on the dataset.");
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            var msg = ex.InnerException?.Message ?? ex.Message;
            return TomixResult<QueryModelResult>.Fail(
                "TOMIX_QUERY_FAILED",
                $"Query against '{target.Database ?? target.Value}' failed: {msg}",
                exitCode: 1);
        }
    }

    private sealed record PreflightOutcome(
        IReadOnlyList<QueryPreflight.Miss> Misses,
        IReadOnlyList<TomixDiagnostic> Warnings);

    /// <summary>
    /// Runs <see cref="QueryPreflight"/> against the open session's metadata. The check only
    /// guards the query: when it cannot run, the query is sent anyway with a warning.
    /// </summary>
    private static async Task<PreflightOutcome> PreflightAsync(
        IModelSession session,
        string query,
        CancellationToken cancellationToken)
    {
        try
        {
            var snapshot = await session.GetSnapshotAsync(cancellationToken).ConfigureAwait(false);
            return new PreflightOutcome(QueryPreflight.Check(query, snapshot), []);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return new PreflightOutcome([],
            [
                new TomixDiagnostic(
                    Code: "TOMIX_QUERY_PREFLIGHT_SKIPPED",
                    Severity: DiagnosticSeverity.Warning,
                    Message: $"Reference check skipped, the query was sent unchecked: {ex.Message}",
                    Hint: null)
            ]);
        }
    }

    /// <summary>One error per unknown reference, each with its own did-you-mean.</summary>
    private static TomixResult<QueryModelResult> Blocked(IReadOnlyList<QueryPreflight.Miss> misses)
    {
        const string Escape = "Use --no-validate to send the query as-is.";
        var diagnostics = misses
            .Select(miss => new TomixDiagnostic(
                Code: "TOMIX_QUERY_UNKNOWN_REFERENCE",
                Severity: DiagnosticSeverity.Error,
                Message: $"Line {miss.Line}: {miss.Message}",
                Hint: miss.Hint is null ? Escape : $"{miss.Hint} {Escape}",
                Line: miss.Line))
            .ToList();
        return new TomixResult<QueryModelResult>(Success: false, Data: null, diagnostics, ExitCode: 2);
    }

    /// <summary>
    /// Pure target resolution: primary reference if remote, otherwise the workspace-mode
    /// secondary when it is remote, otherwise null. Honors explicit --server/--database.
    /// </summary>
    internal static ModelReference? ResolveTarget(
        QueryModelRequest request,
        ActiveModelResolver resolver)
        => ResolveTarget(request.Model, request.Database, request.Server, resolver);

    /// <summary>Shared with <see cref="Test.TestRunHandler"/>, which targets the same live endpoint.</summary>
    internal static ModelReference? ResolveTarget(
        string? model,
        string? database,
        string? server,
        ActiveModelResolver resolver)
    {
        var primary = resolver.ResolveReference(model, database, server);
        if (primary.IsRemote)
            return primary;

        // The mirror fallback only applies when the local primary IS the session's primary
        // model — an explicit unrelated local source must not query the session's mirror.
        var secondary = resolver.ResolveSyncTarget(primary);
        if (secondary is null || !secondary.IsRemote)
            return null;

        return secondary;
    }

    private ModelReference? ResolveTarget(QueryModelRequest request)
        => ResolveTarget(request, new ActiveModelResolver(_resolveSession));

    /// <summary>
    /// Returns the first keyword-like token, skipping whitespace and DAX/DMV comments
    /// (<c>//</c>, <c>--</c>, and <c>/* */</c>). Empty when the query holds no code.
    /// </summary>
    internal static string FirstSignificantToken(string query)
    {
        var i = 0;
        while (i < query.Length)
        {
            var c = query[i];
            if (char.IsWhiteSpace(c))
            {
                i++;
                continue;
            }

            if (c == '/' && i + 1 < query.Length && query[i + 1] == '/')
            {
                i = SkipToLineEnd(query, i);
                continue;
            }

            if (c == '-' && i + 1 < query.Length && query[i + 1] == '-')
            {
                i = SkipToLineEnd(query, i);
                continue;
            }

            if (c == '/' && i + 1 < query.Length && query[i + 1] == '*')
            {
                var close = query.IndexOf("*/", i + 2, StringComparison.Ordinal);
                if (close < 0)
                    return string.Empty;
                i = close + 2;
                continue;
            }

            var start = i;
            while (i < query.Length && char.IsLetter(query[i]))
                i++;
            return query[start..i];
        }

        return string.Empty;
    }

    private static int SkipToLineEnd(string query, int index)
    {
        var newline = query.IndexOf('\n', index);
        return newline < 0 ? query.Length : newline + 1;
    }
}
