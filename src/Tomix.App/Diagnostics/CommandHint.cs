namespace Tomix.App.Diagnostics;

/// <summary>Shell quoting for copyable commands in diagnostics and CLI output.</summary>
public static class CommandHint
{
    /// <summary>Quotes a command argument literally for the host shell used by <c>tx</c> hints.</summary>
    public static string QuoteToken(string token)
    {
        if (token.Length > 0 && token.All(c => char.IsAsciiLetterOrDigit(c)
            || c is '_' or '-' or '.' or '/' or ':' or '='))
            return token;

        // Single quotes suppress variable and command expansion in both PowerShell and POSIX
        // shells. Their embedded-quote escaping differs, so use the host platform's syntax.
        return OperatingSystem.IsWindows()
            ? "'" + token.Replace("'", "''") + "'"
            : "'" + token.Replace("'", "'\\''") + "'";
    }
}
