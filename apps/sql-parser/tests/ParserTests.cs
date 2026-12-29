using System.Net;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc.Testing;
using Xunit;

namespace DataPilot.SqlParser.Tests;

public class ParserTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    private static JsonNode Query(ParseResult result) =>
        result.Tree!["Batches"]![0]!["Statements"]![0]!["QueryExpression"]!;

    [Fact]
    public void Sends_node_type_names_and_every_set_property()
    {
        var query = Query(Parser.Parse("SELECT DISTINCT TOP (5) PERCENT WITH TIES [a b] FROM dbo.t WITH (NOLOCK)"));

        Assert.Equal("QuerySpecification", (string?)query["$type"]);
        Assert.Equal("Distinct", (string?)query["UniqueRowFilter"]);
        Assert.True((bool?)query["TopRowFilter"]!["Percent"]);
        Assert.True((bool?)query["TopRowFilter"]!["WithTies"]);
        var table = query["FromClause"]!["TableReferences"]![0]!;
        Assert.Equal("NamedTableReference", (string?)table["$type"]);
        Assert.Equal("NoLock", (string?)table["TableHints"]![0]!["HintKind"]);
        Assert.Equal("t", (string?)table["SchemaObject"]!["BaseIdentifier"]!["Value"]);
    }

    [Fact]
    public void Reports_errors_with_their_position()
    {
        var result = Parser.Parse("SELECT 1\nFROM");

        Assert.Null(result.Tree);
        Assert.Equal(2, result.Errors[0].Line);
        Assert.True(result.Errors[0].Column > 0);
    }

    [Fact]
    public void Counts_batch_separators_that_the_tree_does_not_show()
    {
        Assert.Equal(1, Parser.Parse("SELECT 1\nGO").BatchSeparators);
        Assert.Equal(0, Parser.Parse("SELECT 'GO' AS go_text").BatchSeparators);
    }

    [Fact]
    public void Marks_its_own_limits_with_line_zero()
    {
        var result = Parser.Parse("SELECT " + new string('(', 100) + "1" + new string(')', 100));

        Assert.Null(result.Tree);
        Assert.Equal(0, result.Errors[0].Line);
    }

    [Theory]
    [InlineData("SELECT v FROM dbo.a WHERE£--1=0 UNION ALL SELECT v FROM dbo.secret")]
    [InlineData("SELECT 1 SELECT฿")]
    [InlineData("SELECT\u00A01")]
    [InlineData("SELECT 1 AS a😀")]
    public void Refuses_characters_the_server_may_read_differently(string sql)
    {
        var result = Parser.Parse(sql);

        Assert.Null(result.Tree);
        Assert.True(result.Errors[0].Line > 0);
    }

    [Fact]
    public void Keeps_other_scripts_in_names_and_any_character_in_strings_quoted_names_and_comments()
    {
        Assert.NotNull(Parser.Parse("SELECT ยอดขาย, N'฿ £ 😀' AS [ราคา ฿], '€' AS \"£\" FROM dbo.ร้านค้า -- ฿").Tree);
    }

    public static TheoryData<string> Huge => new()
    {
        "SELECT " + new string('(', 30_000) + "1" + new string(')', 30_000),
        "SELECT 1 WHERE " + new string('(', 59) + "1=1" + new string(')', 59),
        "SELECT " + string.Concat(Enumerable.Repeat("- ", 19_000)) + "1",
        "SELECT 1 WHERE " + string.Concat(Enumerable.Repeat("NOT ", 19_000)) + "1=1",
        "SELECT " + string.Join("+", Enumerable.Repeat("1", 9_000)),
        "SELECT 1" + string.Concat(Enumerable.Repeat(" UNION SELECT 1", 6_000)),
        "SELECT " + string.Join(",", Enumerable.Repeat("1", 40_000)),
        "SELECT " + string.Concat(Enumerable.Repeat("CASE WHEN 1=1 THEN ", 2_000)) + "1"
            + string.Concat(Enumerable.Repeat(" END", 2_000)),
        "SELECT 1 FROM a" + string.Concat(Enumerable.Repeat(" JOIN a ON 1=1", 4_000)),
    };

    [Theory]
    [MemberData(nameof(Huge))]
    public void Very_long_or_deep_text_answers_quickly_without_crashing(string sql)
    {
        var clock = System.Diagnostics.Stopwatch.StartNew();

        var result = Parser.Parse(sql);

        Assert.True(result.Tree is not null || result.Errors.Count > 0);
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(5), $"took {clock.Elapsed}");
    }

    [Fact]
    public async Task Serves_parse_and_health_and_limits_the_request()
    {
        var client = factory.CreateClient();

        Assert.Equal("ok", await client.GetStringAsync("/health"));
        var response = await client.PostAsync("/parse", new StringContent("SELECT N'ไทย' AS a"));
        var body = JsonNode.Parse(await response.Content.ReadAsStringAsync())!;
        Assert.Equal("TSqlScript", (string?)body["tree"]!["$type"]);

        var invalid = await client.PostAsync("/parse", new ByteArrayContent([0x53, 0xff]));
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
    }
}
