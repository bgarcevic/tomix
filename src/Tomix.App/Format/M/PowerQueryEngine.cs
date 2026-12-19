using System.Text.Json;
using System.Text.Json.Serialization;
using Jint;
using Jint.Constraints;
using Jint.Native;

namespace Tomix.App.Format.M;

/// <summary>
/// Runs the embedded offline M engine (<see cref="PowerQueryEngineBundle"/>) in-process under Jint,
/// a pure .NET JavaScript interpreter: no Node, no network, no native dependencies. The bundle is
/// evaluated lazily on first use (about half a second) and the engine is reused, with calls
/// serialized because a Jint engine is single-threaded.
/// </summary>
/// <remarks>
/// Every call is bounded by a time budget and the caller's token. A timeout or an engine failure
/// comes back as an <see cref="PowerQueryErrorKind.Internal"/> error, never an exception; genuine
/// cancellation (Ctrl-C) rethrows so the command exits through the cancellation path. After any
/// interrupted or failed call the engine is discarded and rebuilt on the next one, so a half-run
/// script cannot leave state behind.
/// </remarks>
internal sealed class PowerQueryEngine : IDisposable
{
    internal static readonly TimeSpan DefaultTimeout = TimeSpan.FromSeconds(30);

    // Counts nested calls of one function definition. Real queries stay far below this; the
    // stack-overflow guard catches recursion the count cannot see.
    private const int MaxRecursionDepth = 1000;

    private const int EngineThreadStackSize = 256 * 1024 * 1024;

    private static readonly Lazy<PowerQueryEngine> SharedEngine = new(() => new PowerQueryEngine());

    private readonly Func<string> _loadBundle;
    private readonly TimeSpan _timeout;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private Runtime? _runtime;

    public PowerQueryEngine(TimeSpan? timeout = null)
        : this(PowerQueryEngineBundle.Load, timeout)
    {
    }

    /// <summary>
    /// The process-wide engine, created on first use: the bundle is evaluated only when M is
    /// actually formatted or checked, and the cost is paid once however many expressions follow.
    /// </summary>
    public static PowerQueryEngine Shared => SharedEngine.Value;

    internal PowerQueryEngine(Func<string> loadBundle, TimeSpan? timeout = null)
    {
        _loadBundle = loadBundle;
        _timeout = timeout ?? DefaultTimeout;
    }

    public async Task<PowerQueryFormatResult> FormatAsync(
        string text,
        PowerQueryFormatOptions options,
        CancellationToken cancellationToken)
    {
        var request = JsonSerializer.Serialize(
            new PowerQueryFormatRequest(text, options.IndentationLiteral, options.NewlineLiteral, options.MaxWidth),
            PowerQueryJsonContext.Default.PowerQueryFormatRequest);

        var (json, failure) = await CallAsync(runtime => runtime.Invoke(runtime.Format, request), cancellationToken);
        if (failure is not null)
            return new PowerQueryFormatResult(false, null, failure);

        var result = JsonSerializer.Deserialize(json!, PowerQueryJsonContext.Default.PowerQueryFormatResult);
        return result is { Ok: true, Text: not null } or { Ok: false, Error: not null }
            ? result
            : new PowerQueryFormatResult(false, null, UnexpectedResponse(json!));
    }

    public async Task<PowerQueryDiagnoseResult> DiagnoseAsync(string text, CancellationToken cancellationToken)
    {
        var request = JsonSerializer.Serialize(new PowerQueryDiagnoseRequest(text), PowerQueryJsonContext.Default.PowerQueryDiagnoseRequest);

        var (json, failure) = await CallAsync(runtime => runtime.Invoke(runtime.Diagnose, request), cancellationToken);
        if (failure is not null)
            return new PowerQueryDiagnoseResult([failure]);

        var result = JsonSerializer.Deserialize(json!, PowerQueryJsonContext.Default.PowerQueryDiagnoseResult);
        return result?.Errors is not null
            ? result
            : new PowerQueryDiagnoseResult([UnexpectedResponse(json!)]);
    }

    /// <summary>
    /// The free names of each text: what it refers to without binding it itself (queries,
    /// parameters, library functions), with quoted identifiers unquoted. One result per text, in
    /// order; a text that does not parse, or a failed call, comes back as an error for that text.
    /// Texts go to the engine in chunks so each call stays well inside the time budget.
    /// </summary>
    public async Task<IReadOnlyList<PowerQueryReferencesResult>> ReferencesAsync(
        IReadOnlyList<string> texts,
        CancellationToken cancellationToken)
    {
        const int ChunkSize = 50;
        var results = new List<PowerQueryReferencesResult>(texts.Count);
        foreach (var chunk in texts.Chunk(ChunkSize))
        {
            var request = JsonSerializer.Serialize(new PowerQueryReferencesRequest(chunk), PowerQueryJsonContext.Default.PowerQueryReferencesRequest);
            var (json, failure) = await CallAsync(runtime => runtime.Invoke(runtime.References, request), cancellationToken);
            var response = failure is null
                ? JsonSerializer.Deserialize(json!, PowerQueryJsonContext.Default.PowerQueryReferencesResponse)
                : null;
            if (response?.Results is { } chunkResults && chunkResults.Count == chunk.Length)
            {
                results.AddRange(chunkResults);
                continue;
            }

            var error = failure ?? response?.Error ?? UnexpectedResponse(json!);
            results.AddRange(chunk.Select(_ => new PowerQueryReferencesResult(false, null, error)));
        }

        return results;
    }

    /// <summary>The bundled formatter and parser versions, or <see langword="null"/> if the engine fails to load.</summary>
    public async Task<PowerQueryEngineVersion?> GetVersionAsync(CancellationToken cancellationToken)
    {
        var (json, failure) = await CallAsync(runtime => runtime.Version, cancellationToken);
        return failure is null
            ? JsonSerializer.Deserialize(json!, PowerQueryJsonContext.Default.PowerQueryEngineVersion)
            : null;
    }

    public void Dispose()
    {
        Discard();
        _gate.Dispose();
    }

    private async Task<(string? Json, PowerQueryEngineError? Failure)> CallAsync(
        Func<Runtime, string> operation,
        CancellationToken cancellationToken)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            return await RunWithLargeStack(() => Call(operation, cancellationToken));
        }
        finally
        {
            _gate.Release();
        }
    }

    // Interpreted frames are large: on a default 1 MB stack the parser runs out at about 100
    // levels of nesting, while Node manages about 200-500. The stack is reserved, not committed,
    // so a generous size costs address space only.
    private static Task<T> RunWithLargeStack<T>(Func<T> work)
    {
        var completion = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        var thread = new Thread(
            () =>
            {
                try
                {
                    completion.SetResult(work());
                }
                catch (Exception ex)
                {
                    completion.SetException(ex);
                }
            },
            EngineThreadStackSize)
        {
            IsBackground = true,
            Name = "tx Power Query engine"
        };
        thread.Start();
        return completion.Task;
    }

    private (string? Json, PowerQueryEngineError? Failure) Call(
        Func<Runtime, string> operation,
        CancellationToken cancellationToken)
    {
        var runtime = _runtime ??= new Runtime();
        var loading = !runtime.IsLoaded;
        runtime.Deadline.Begin(_timeout, cancellationToken);
        try
        {
            if (loading)
                runtime.Load(_loadBundle());

            return (operation(runtime), null);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            Discard();
            throw;
        }
        catch (TimeoutException)
        {
            Discard();
            return (null, Internal($"The Power Query engine timed out after {_timeout.TotalSeconds:0.###} seconds."));
        }
        catch (Exception ex)
        {
            Discard();
            return (null, Internal(loading
                ? $"The offline Power Query engine failed to load: {ex.Message}"
                : $"The offline Power Query engine failed: {ex.Message}"));
        }
        finally
        {
            runtime.Deadline.End();
        }
    }

    private void Discard()
    {
        _runtime?.Dispose();
        _runtime = null;
    }

    private static PowerQueryEngineError Internal(string message)
        => new(PowerQueryErrorKind.Internal, null, message, null, null, null, null);

    private static PowerQueryEngineError UnexpectedResponse(string json)
        => Internal($"The offline Power Query engine returned an unexpected response: {json}");

    private sealed class Runtime : IDisposable
    {
        private readonly Engine _engine;

        public Runtime()
        {
            Deadline = new OperationDeadlineConstraint();
            _engine = new Engine(options =>
            {
                options.Constraint(Deadline);
                options.LimitRecursion(MaxRecursionDepth);
                // M comes from models tx did not write: deep nesting must become a catchable
                // RangeError, not a native stack overflow that ends the process.
                options.Constraints.StackOverflowGuard = true;
            });
        }

        public OperationDeadlineConstraint Deadline { get; }

        public bool IsLoaded { get; private set; }

        public JsValue Format { get; private set; } = JsValue.Undefined;

        public JsValue Diagnose { get; private set; } = JsValue.Undefined;

        public JsValue References { get; private set; } = JsValue.Undefined;

        public string Version { get; private set; } = "";

        public void Load(string bundle)
        {
            _engine.Execute(bundle, PowerQueryEngineBundle.ResourceName);

            var global = _engine.GetValue(PowerQueryEngineBundle.GlobalName);
            if (!global.IsObject())
                throw new InvalidOperationException($"the bundle did not define globalThis.{PowerQueryEngineBundle.GlobalName}.");

            var api = global.AsObject();
            Format = api.Get("format");
            Diagnose = api.Get("diagnose");
            References = api.Get("references");
            Version = api.Get("version").AsString();
            IsLoaded = true;
        }

        // The engine's operations are async functions that never reject, so the promise has
        // settled by the time Invoke returns.
        public string Invoke(JsValue function, string requestJson)
            => _engine.Invoke(function, requestJson).UnwrapIfPromise().AsString();

        public void Dispose() => _engine.Dispose();
    }
}

internal sealed record PowerQueryFormatOptions(string IndentationLiteral, string NewlineLiteral, int MaxWidth);

[JsonConverter(typeof(JsonStringEnumConverter<PowerQueryErrorKind>))]
internal enum PowerQueryErrorKind
{
    Lex,
    Parse,
    Internal
}

/// <summary>
/// An engine error. <see cref="Code"/> names the upstream error (for example <c>expectedTokenKind</c>)
/// and is null for internal errors. <see cref="Line"/> and <see cref="Column"/> are 1-based, or null
/// when the error has no position; <see cref="EndLine"/> and <see cref="EndColumn"/> mark the
/// offending token's last character (inclusive), or are null when only the start is known.
/// </summary>
internal sealed record PowerQueryEngineError(
    PowerQueryErrorKind Kind,
    string? Code,
    string Message,
    int? Line,
    int? Column,
    int? EndLine,
    int? EndColumn,
    int? Start = null,
    int? Length = null);

/// <summary><see cref="Text"/> is set when <see cref="Ok"/>; otherwise <see cref="Error"/> is. Formatted text ends with a newline.</summary>
internal sealed record PowerQueryFormatResult(bool Ok, string? Text, PowerQueryEngineError? Error);

/// <summary>Empty <see cref="Errors"/> means the text lexes and parses.</summary>
internal sealed record PowerQueryDiagnoseResult(IReadOnlyList<PowerQueryEngineError> Errors);

/// <summary><see cref="Names"/> (sorted, ordinal) is set when <see cref="Ok"/>; otherwise <see cref="Error"/> is.</summary>
internal sealed record PowerQueryReferencesResult(bool Ok, IReadOnlyList<string>? Names, PowerQueryEngineError? Error);

internal sealed record PowerQueryReferencesResponse(IReadOnlyList<PowerQueryReferencesResult>? Results, PowerQueryEngineError? Error);

internal sealed record PowerQueryEngineVersion(string Formatter, string Parser);

internal sealed record PowerQueryFormatRequest(string Text, string IndentationLiteral, string NewlineLiteral, int MaxWidth);

internal sealed record PowerQueryDiagnoseRequest(string Text);

internal sealed record PowerQueryReferencesRequest(IReadOnlyList<string> Texts);

/// <summary>
/// Source-generated JSON metadata for the engine's request and response shapes, so the
/// bridge needs no runtime reflection (and works in trimmed and Native AOT builds).
/// </summary>
[JsonSourceGenerationOptions(JsonSerializerDefaults.Web)]
[JsonSerializable(typeof(PowerQueryFormatRequest))]
[JsonSerializable(typeof(PowerQueryDiagnoseRequest))]
[JsonSerializable(typeof(PowerQueryFormatResult))]
[JsonSerializable(typeof(PowerQueryDiagnoseResult))]
[JsonSerializable(typeof(PowerQueryReferencesRequest))]
[JsonSerializable(typeof(PowerQueryReferencesResponse))]
[JsonSerializable(typeof(PowerQueryEngineVersion))]
internal sealed partial class PowerQueryJsonContext : JsonSerializerContext;
