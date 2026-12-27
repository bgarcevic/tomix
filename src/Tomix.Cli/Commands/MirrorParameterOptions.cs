using System.CommandLine;
using System.CommandLine.Parsing;
using Tomix.App.State;
using Tomix.Cli.Output;

namespace Tomix.Cli.Commands;

internal sealed class MirrorParameterOptions
{
    private readonly Option<string[]> _set = new("--parameter")
    {
        Description = "Set a Power Query parameter override for the active remote mirror. Repeat for more parameters.",
        HelpName = "name=value",
        Arity = ArgumentArity.ZeroOrMore,
        AllowMultipleArgumentsPerToken = false
    };

    private readonly Option<string[]> _clear = new("--clear-parameter")
    {
        Description = "Remove a saved parameter override for the active remote mirror. Repeat for more parameters.",
        HelpName = "name",
        Arity = ArgumentArity.ZeroOrMore,
        AllowMultipleArgumentsPerToken = false
    };

    public static MirrorParameterOptions AddTo(Command command)
    {
        var options = new MirrorParameterOptions();
        command.Options.Add(options._set.In("Mirror parameters"));
        command.Options.Add(options._clear.In("Mirror parameters"));
        command.Validators.Add(result =>
        {
            try
            {
                options.Read(result);
            }
            catch (FormatException ex)
            {
                result.AddError(ex.Message);
            }
        });
        return options;
    }

    public MirrorParameterEdits? Read(ParseResult result) => Read(result.CommandResult);

    private MirrorParameterEdits? Read(CommandResult result)
        => Parse(Arguments(result.GetResult(_set)), Arguments(result.GetResult(_clear)));

    private static string[] Arguments(OptionResult? option)
    {
        if (option is null)
            return [];
        // ZeroOrMore lets the parser recognize a following option instead of
        // consuming it as a value. Require one argument per occurrence here.
        if (option.Tokens.Count < option.IdentifierTokenCount)
            throw new FormatException($"Each {option.Option.Name} requires an argument.");
        return option.Tokens.Select(token => token.Value).ToArray();
    }

    private static MirrorParameterEdits? Parse(string[] assignments, string[] clear)
    {
        if (assignments.Length == 0 && clear.Length == 0)
            return null;

        var values = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var assignment in assignments)
        {
            var equals = assignment.IndexOf('=');
            if (equals < 1 || string.IsNullOrWhiteSpace(assignment[..equals]))
                throw new FormatException("--parameter requires a parameter name and value written as NAME=VALUE.");
            var name = assignment[..equals];
            if (!values.TryAdd(name, assignment[(equals + 1)..]))
                throw new FormatException($"Parameter '{name}' was specified more than once.");
        }
        var seen = values.Keys.ToHashSet(StringComparer.Ordinal);
        foreach (var name in clear)
        {
            if (string.IsNullOrWhiteSpace(name) || name.Contains('='))
                throw new FormatException("--clear-parameter requires a parameter name without a value.");
            if (!seen.Add(name))
                throw new FormatException($"Parameter '{name}' was specified more than once.");
        }
        return new(values, clear);
    }
}
