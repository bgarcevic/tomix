using Tomix.App.Format.M;
using Tomix.Core.Dax;

namespace Tomix.App.Format;

/// <summary>A syntax issue in a draft. Start and length are UTF-16 code units in the supplied text.</summary>
public sealed record ExpressionDiagnostic(int Start, int Length, string Message, string Code);

/// <summary>Checks editor drafts offline, without opening a model or executing the expression.</summary>
public static class ExpressionDiagnostics
{
    public static async Task<IReadOnlyList<ExpressionDiagnostic>> AnalyzeAsync(
        string expression, string language, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (language == FormatterLanguages.Dax)
            return [.. DaxSyntaxCheck.Analyze(expression)
                .Select(issue => new ExpressionDiagnostic(issue.Start, issue.Length, issue.Message, issue.Code))];

        ArgumentOutOfRangeException.ThrowIfNotEqual(language, FormatterLanguages.PowerQuery);

        var result = await PowerQueryEngine.Shared.DiagnoseAsync(expression, cancellationToken);
        var issues = new List<ExpressionDiagnostic>(result.Errors.Count);
        foreach (var error in result.Errors)
        {
            if (error.Kind == PowerQueryErrorKind.Internal)
                throw new InvalidOperationException(error.Message);
            issues.Add(new ExpressionDiagnostic(error.Start ?? 0, error.Length ?? 0, error.Message,
                error.Code ?? (error.Kind == PowerQueryErrorKind.Lex ? "lex" : "parse")));
        }
        return issues;
    }
}
