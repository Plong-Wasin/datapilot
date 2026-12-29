using System.Collections;
using System.Collections.Concurrent;
using System.Globalization;
using System.Reflection;
using System.Text.Json.Nodes;
using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace DataPilot.SqlParser;

public sealed record ParseError(string Message, int Line, int Column, int Offset);

/// <summary>
/// Either a tree or a list of errors. BatchSeparators counts GO tokens, which the tree does not show.
/// </summary>
public sealed record ParseResult(JsonNode? Tree, IReadOnlyList<ParseError> Errors, int BatchSeparators);

/// <summary>
/// Turns T-SQL text into ScriptDom's tree. It reports what the text says and decides nothing.
/// </summary>
public static class Parser
{
    public const int MaxTokens = 20_000;
    public const int MaxNesting = 60;
    public const int MaxTreeDepth = 600;

    /// <summary>ScriptDom and the serializer recurse, and a .NET stack overflow ends the process.</summary>
    private const int StackSize = 256 * 1024 * 1024;

    private static readonly ConcurrentDictionary<Type, PropertyInfo[]> Properties = new();

    /// <summary>Positions and the token stream describe the text, not the tree.</summary>
    private static readonly HashSet<string> Positions =
    [
        nameof(TSqlFragment.ScriptTokenStream), nameof(TSqlFragment.FirstTokenIndex),
        nameof(TSqlFragment.LastTokenIndex), nameof(TSqlFragment.StartOffset),
        nameof(TSqlFragment.FragmentLength), nameof(TSqlFragment.StartLine),
        nameof(TSqlFragment.StartColumn),
    ];

    public static ParseResult Parse(string sql)
    {
        ParseResult? result = null;
        Exception? failure = null;
        var thread = new Thread(
            () =>
            {
                try { result = ParseHere(sql); }
                catch (Exception error) { failure = error; }
            },
            StackSize);
        thread.Start();
        thread.Join();
        return result ?? throw new InvalidOperationException("The statement could not be parsed.", failure);
    }

    private static ParseResult ParseHere(string sql)
    {
        // Quoted identifiers on: the connector sets the same, so the server reads the same text.
        var parser = new TSql160Parser(initialQuotedIdentifiers: true);
        var tokens = parser.GetTokenStream(new StringReader(sql), out var lexical);
        if (lexical.Count > 0) return Failed(lexical);
        if (TooComplex(tokens) is { } limit) return Failed(limit);
        if (Ambiguous(tokens) is { } character) return new ParseResult(null, [character], 0);

        var fragment = parser.Parse(tokens, out var errors);
        if (errors.Count > 0) return Failed(errors);

        try
        {
            return new ParseResult(
                Node(fragment, 1),
                [],
                tokens.Count(token => token.TokenType == TSqlTokenType.Go));
        }
        catch (TooDeepException)
        {
            return Failed("The statement is nested too deeply.");
        }
    }

    /// <summary>
    /// Refuses before parsing what could exhaust the parser: its time grows steeply with nesting.
    /// </summary>
    private static string? TooComplex(IList<TSqlParserToken> tokens)
    {
        var words = 0;
        // Counted apart, so that a stray END cannot make room for more parentheses.
        var parentheses = 0;
        var cases = 0;
        foreach (var token in tokens)
        {
            switch (token.TokenType)
            {
                case TSqlTokenType.WhiteSpace:
                case TSqlTokenType.SingleLineComment:
                case TSqlTokenType.MultilineComment:
                    continue;
                case TSqlTokenType.LeftParenthesis:
                    parentheses++;
                    break;
                case TSqlTokenType.RightParenthesis:
                    parentheses = Math.Max(0, parentheses - 1);
                    break;
                case TSqlTokenType.Case:
                    cases++;
                    break;
                case TSqlTokenType.End:
                    cases = Math.Max(0, cases - 1);
                    break;
            }

            if (++words > MaxTokens) return "The statement is too long.";
            if (parentheses + cases > MaxNesting) return "The statement is nested too deeply.";
        }

        return null;
    }

    /// <summary>
    /// The first character this lexer and the server's may read differently. To the server a
    /// currency symbol starts a money value, so <c>where£--1</c> is no comment there. Outside
    /// strings, quoted names and comments only letters, marks and digits are left beyond ASCII.
    /// </summary>
    private static ParseError? Ambiguous(IList<TSqlParserToken> tokens)
    {
        foreach (var token in tokens)
        {
            if (token.Text is null || token.TokenType
                is TSqlTokenType.AsciiStringLiteral or TSqlTokenType.UnicodeStringLiteral
                or TSqlTokenType.QuotedIdentifier or TSqlTokenType.AsciiStringOrQuotedIdentifier
                or TSqlTokenType.SingleLineComment or TSqlTokenType.MultilineComment) continue;
            foreach (var c in token.Text)
            {
                if (char.IsAscii(c) || char.IsLetter(c) || char.IsDigit(c) || IsMark(c)) continue;
                var message = $"The character U+{(int)c:X4} can only stand in a string or a quoted name.";
                return new ParseError(message, token.Line, token.Column, token.Offset);
            }
        }

        return null;
    }

    private static bool IsMark(char c) => char.GetUnicodeCategory(c)
        is UnicodeCategory.NonSpacingMark or UnicodeCategory.SpacingCombiningMark;

    private static ParseResult Failed(IList<Microsoft.SqlServer.TransactSql.ScriptDom.ParseError> errors) =>
        new(null, [.. errors.Select(e => new ParseError(e.Message, e.Line, e.Column, e.Offset))], 0);

    /// <summary>Line 0 marks a limit of this service rather than a mistake in the text.</summary>
    private static ParseResult Failed(string message) => new(null, [new ParseError(message, 0, 0, 0)], 0);

    private sealed class TooDeepException : Exception;

    /// <summary>
    /// Every property that is set. Absent means null, an empty list or false; enums are always sent.
    /// A value of a kind not handled here is marked, so that no reader can miss it.
    /// </summary>
    private static JsonObject Node(TSqlFragment fragment, int depth)
    {
        if (depth > MaxTreeDepth) throw new TooDeepException();

        var node = new JsonObject { ["$type"] = fragment.GetType().Name };
        foreach (var property in Properties.GetOrAdd(fragment.GetType(), Readable))
        {
            var value = Value(property.GetValue(fragment), depth);
            if (value is not null) node[property.Name] = value;
        }

        return node;
    }

    private static JsonNode? Value(object? value, int depth) => value switch
    {
        null => null,
        TSqlFragment child => Node(child, depth + 1),
        string text => JsonValue.Create(text),
        bool flag => flag ? JsonValue.Create(true) : null,
        Enum choice => JsonValue.Create(choice.ToString()),
        int number => JsonValue.Create(number),
        IEnumerable items => List(items, depth),
        _ => new JsonObject { ["$unsupported"] = value.GetType().Name },
    };

    private static JsonArray? List(IEnumerable items, int depth)
    {
        var list = new JsonArray();
        foreach (var item in items) list.Add(Value(item, depth));
        return list.Count == 0 ? null : list;
    }

    /// <summary>Public properties, the most derived one where a subclass hides a name.</summary>
    private static PropertyInfo[] Readable(Type type) =>
    [
        .. type.GetProperties(BindingFlags.Public | BindingFlags.Instance)
            .Where(p => p.CanRead && p.GetIndexParameters().Length == 0 && !Positions.Contains(p.Name))
            .GroupBy(p => p.Name)
            .Select(group => group.OrderByDescending(p => Depth(p.DeclaringType)).First()),
    ];

    private static int Depth(Type? type) => type is null ? 0 : 1 + Depth(type.BaseType);
}
