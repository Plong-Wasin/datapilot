using System.Text;
using System.Text.Json;
using DataPilot.SqlParser;
using Microsoft.AspNetCore.Server.Kestrel.Core;

var builder = WebApplication.CreateSlimBuilder(args);
// Four bytes for each of the 100,000 characters the guard accepts.
builder.WebHost.ConfigureKestrel((KestrelServerOptions options) => options.Limits.MaxRequestBodySize = 400_000);
// Request text is customer SQL: it is never logged.
builder.Logging.SetMinimumLevel(LogLevel.Warning);

var app = builder.Build();
// Each parse reserves a large stack, so only a few run at once.
var slots = new SemaphoreSlim(Math.Max(2, Environment.ProcessorCount));
var utf8 = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);
var json = new JsonSerializerOptions(JsonSerializerDefaults.Web) { MaxDepth = Parser.MaxTreeDepth * 2 + 10 };

app.MapGet("/health", () => Results.Text("ok"));

app.MapPost("/parse", async (HttpRequest request, CancellationToken cancellation) =>
{
    string sql;
    try
    {
        using var reader = new StreamReader(request.Body, utf8);
        sql = await reader.ReadToEndAsync(cancellation);
    }
    catch (DecoderFallbackException)
    {
        return Results.BadRequest();
    }
    catch (Microsoft.AspNetCore.Http.BadHttpRequestException error)
    {
        return Results.StatusCode(error.StatusCode);
    }

    await slots.WaitAsync(cancellation);
    try
    {
        return Results.Json(Parser.Parse(sql), json);
    }
    finally
    {
        slots.Release();
    }
});

app.Run();

public partial class Program;
