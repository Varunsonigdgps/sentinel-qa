using System.Data;
using System.Text.Json;
using System.Text.RegularExpressions;
using Sentinel.Api.Data;
using Sentinel.Api.Services;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddSingleton(new Db(builder.Configuration.GetConnectionString("SentinelQA")
    ?? throw new InvalidOperationException("Connection string 'SentinelQA' is missing.")));
builder.Services.AddSingleton<RunnerService>();
builder.Services.ConfigureHttpJsonOptions(o =>
    o.SerializerOptions.DictionaryKeyPolicy = JsonNamingPolicy.CamelCase);

var app = builder.Build();

if (app.Configuration.GetValue("Database:AutoMigrate", true))
{
    await DbInitializer.RunAsync(app.Configuration.GetConnectionString("SentinelQA")!,
        Path.Combine(AppContext.BaseDirectory, "schema.sql"), app.Logger);
}

// API data changes constantly: never let the browser cache it.
app.Use(async (ctx, next) =>
{
    if (ctx.Request.Path.StartsWithSegments("/api")) ctx.Response.Headers.CacheControl = "no-store";
    await next();
});
app.UseDefaultFiles();   // serves wwwroot/index.html (dashboard) and wwwroot/demo/index.html
app.UseStaticFiles();

var screenshotDir = Path.Combine(app.Environment.WebRootPath, "screenshots");
Directory.CreateDirectory(screenshotDir);

string[] variants = ["v1", "v2", "custom"];
string[] labKeys = ["email", "password", "login-btn", "search-box", "load-recs", "coupon-input", "apply-coupon", "checkout-btn"];
string[] reservedIds = ["login-section", "shop-section", "login-error", "welcome", "product-list", "recs-list",
                        "coupon-status", "cart-total", "cart-count", "order-confirmation", "variant-tag"];
var idPattern = new Regex("^[A-Za-z][A-Za-z0-9_-]{0,59}$");
var classPattern = new Regex("^[A-Za-z0-9_ -]{0,120}$");
string[] resultStatuses = ["passed", "failed", "healed"];

var api = app.MapGroup("/api");

// ------------------------------------------------------------------ runs (written by the runner)

api.MapPost("/runs", async (StartRunRequest req, Db db) =>
{
    var variant = req.AppVariant ?? "v1";
    if (!variants.Contains(variant)) return Results.BadRequest(new { error = "appVariant must be v1, v2 or custom" });

    var runId = await db.ScalarAsync(
        "INSERT INTO dbo.TestRuns (TriggeredBy, Browser, AppVariant) OUTPUT INSERTED.RunId VALUES (@TriggeredBy, @Browser, @AppVariant)",
        new { TriggeredBy = req.TriggeredBy ?? "cli", Browser = req.Browser ?? "chrome", AppVariant = variant });
    return Results.Created($"/api/runs/{runId}", new { runId });
});

api.MapPost("/runs/{runId:int}/results", async (int runId, AddResultRequest req, Db db) =>
{
    if (string.IsNullOrWhiteSpace(req.TestName) || !resultStatuses.Contains(req.Status))
        return Results.BadRequest(new { error = "testName is required and status must be passed, failed or healed" });

    string? screenshotFile = null;
    if (!string.IsNullOrEmpty(req.ScreenshotBase64))
    {
        var safeName = Regex.Replace(req.TestName, "[^A-Za-z0-9_-]", "_");
        if (safeName.Length > 60) safeName = safeName[..60];
        screenshotFile = $"run{runId}_{safeName}_{Guid.NewGuid().ToString("N")[..8]}.png";
        await File.WriteAllBytesAsync(Path.Combine(screenshotDir, screenshotFile), Convert.FromBase64String(req.ScreenshotBase64));
    }

    await db.ExecuteAsync("""
        INSERT INTO dbo.TestResults (RunId, TestName, Status, DurationMs, Attempts, ErrorType, ErrorMessage, RootCause, ScreenshotFile, ConsoleErrors)
        VALUES (@RunId, @TestName, @Status, @DurationMs, @Attempts, @ErrorType, @ErrorMessage, @RootCause, @ScreenshotFile, @ConsoleErrors)
        """,
        new { RunId = runId, req.TestName, req.Status, req.DurationMs, Attempts = Math.Max(1, req.Attempts),
              req.ErrorType, req.ErrorMessage, req.RootCause, ScreenshotFile = screenshotFile, req.ConsoleErrors });
    return Results.NoContent();
});

api.MapPost("/runs/{runId:int}/healing", async (int runId, HealingRequest req, Db db) =>
{
    await db.ExecuteAsync("""
        INSERT INTO dbo.HealingEvents (RunId, TestName, LocatorKey, OldLocator, NewLocator, Confidence)
        VALUES (@RunId, @TestName, @LocatorKey, @OldLocator, @NewLocator, @Confidence)
        """,
        new { RunId = runId, req.TestName, req.LocatorKey, req.OldLocator, req.NewLocator, req.Confidence });
    return Results.NoContent();
});

api.MapPost("/runs/{runId:int}/finish", async (int runId, Db db) =>
{
    var run = await db.QuerySingleAsync("dbo.usp_FinishRun", new { RunId = runId }, CommandType.StoredProcedure);
    return run is null ? Results.NotFound() : Results.Ok(run);
});

// ------------------------------------------------------------------ fingerprints (self-healing memory)

api.MapGet("/fingerprints", async (Db db) =>
    Results.Ok(await db.QueryAsync("SELECT LocatorKey, Strategy, Locator, Fingerprint, UpdatedAt FROM dbo.ElementFingerprints ORDER BY LocatorKey")));

api.MapPut("/fingerprints/{key}", async (string key, FingerprintRequest req, Db db) =>
{
    await db.ExecuteAsync("dbo.usp_UpsertFingerprint",
        new { LocatorKey = key, Strategy = req.Strategy ?? "css", req.Locator, req.Fingerprint },
        CommandType.StoredProcedure);
    return Results.NoContent();
});

// ------------------------------------------------------------------ reads (used by the dashboard)

api.MapGet("/runs", async (int? limit, Db db) =>
    Results.Ok(await db.QueryAsync(
        "SELECT TOP (@Limit) * FROM dbo.TestRuns ORDER BY RunId DESC",
        new { Limit = Math.Clamp(limit ?? 25, 1, 200) })));

api.MapGet("/runs/{runId:int}", async (int runId, Db db) =>
{
    var run = await db.QuerySingleAsync("SELECT * FROM dbo.TestRuns WHERE RunId = @RunId", new { RunId = runId });
    if (run is null) return Results.NotFound();
    var results = await db.QueryAsync("SELECT * FROM dbo.TestResults WHERE RunId = @RunId ORDER BY ResultId", new { RunId = runId });
    var healing = await db.QueryAsync("SELECT * FROM dbo.HealingEvents WHERE RunId = @RunId ORDER BY HealingId", new { RunId = runId });
    return Results.Ok(new { run, results, healing });
});

api.MapGet("/flaky", async (Db db) =>
    Results.Ok(await db.QueryAsync(
        "SELECT * FROM dbo.vw_TestFlakiness ORDER BY FlakinessPct DESC, PassRatePct ASC, TestName")));

api.MapGet("/healing", async (int? limit, Db db) =>
    Results.Ok(await db.QueryAsync(
        "SELECT TOP (@Limit) h.*, r.AppVariant FROM dbo.HealingEvents h JOIN dbo.TestRuns r ON r.RunId = h.RunId ORDER BY h.HealingId DESC",
        new { Limit = Math.Clamp(limit ?? 50, 1, 500) })));

api.MapGet("/stats", async (Db db) =>
{
    var totals = await db.QuerySingleAsync("""
        SELECT COUNT(*) AS Runs,
               ISNULL(SUM(TotalTests), 0) AS Executions,
               ISNULL(SUM(Passed), 0) AS Passed,
               ISNULL(SUM(Failed), 0) AS Failed,
               ISNULL(SUM(Healed), 0) AS Healed,
               (SELECT COUNT(*) FROM dbo.HealingEvents) AS HealingEvents,
               (SELECT COUNT(*) FROM dbo.ElementFingerprints) AS Fingerprints
        FROM dbo.TestRuns WHERE Status <> N'running'
        """);
    var recent = await db.QueryAsync("""
        SELECT RunId, AppVariant, Passed, Failed, Healed, StartedAt
        FROM (SELECT TOP 20 * FROM dbo.TestRuns WHERE Status <> N'running' ORDER BY RunId DESC) t
        ORDER BY RunId
        """);
    return Results.Ok(new { totals, recent });
});

// ------------------------------------------------------------------ trigger a run from the dashboard

api.MapPost("/trigger", (TriggerRequest req, RunnerService runner, HttpContext http) =>
{
    var variant = req.Variant ?? "v1";
    if (!variants.Contains(variant)) return Results.BadRequest(new { error = "variant must be v1, v2 or custom" });
    var threshold = req.Threshold ?? 0.6;
    if (threshold is < 0.3 or > 0.95) return Results.BadRequest(new { error = "threshold must be between 0.30 and 0.95" });
    var attempts = req.Attempts ?? 2;
    if (attempts is < 1 or > 3) return Results.BadRequest(new { error = "attempts must be 1, 2 or 3" });

    // The runner calls back on the port this server listens on inside its own machine or container.
    var baseUrl = $"http://localhost:{http.Connection.LocalPort}";
    return runner.TryStart(variant, threshold, attempts, baseUrl, out var error)
        ? Results.Accepted("/api/trigger", new { started = true, variant })
        : Results.Conflict(new { error });
});

api.MapGet("/trigger", (RunnerService runner) => Results.Ok(new
{
    running = runner.IsRunning,
    variant = runner.Variant,
    runId = runner.RunId,
    startedAt = runner.StartedAt,
    exitCode = runner.ExitCode,
    frame = runner.Frame is { } f ? new { f.Version, f.TestName, f.Note } : null,
    output = runner.Output(),
}));

// ------------------------------------------------------------------ live view (highlighted screenshots)

api.MapPost("/live/frame", (FrameRequest req, RunnerService runner) =>
{
    if (string.IsNullOrEmpty(req.ImageBase64)) return Results.BadRequest(new { error = "imageBase64 is required" });
    runner.SetFrame(req.TestName ?? "", req.Note ?? "", Convert.FromBase64String(req.ImageBase64));
    return Results.NoContent();
});

api.MapGet("/live/frame", (RunnerService runner, HttpContext http) =>
{
    if (runner.Frame is not { } f) return Results.NotFound();
    http.Response.Headers.CacheControl = "no-store";
    return Results.File(f.Image, f.ContentType);
});

// ------------------------------------------------------------------ UI Lab (user-designed renames)

api.MapGet("/lab", async (Db db) =>
{
    var json = await db.ScalarAsync("SELECT Renames FROM dbo.LabSettings WHERE Id = 1") as string;
    return Results.Text($"{{\"renames\":{json ?? "{}"}}}", "application/json");
});

api.MapPut("/lab", async (JsonElement body, Db db) =>
{
    if (!body.TryGetProperty("renames", out var renames) || renames.ValueKind != JsonValueKind.Object)
        return Results.BadRequest(new { error = "Body must look like { \"renames\": { \"email\": { \"id\": \"...\" } } }" });

    var seenIds = new HashSet<string>(StringComparer.Ordinal);
    var clean = new Dictionary<string, Dictionary<string, string>>();
    foreach (var element in renames.EnumerateObject())
    {
        if (!labKeys.Contains(element.Name)) return Results.BadRequest(new { error = $"Unknown element '{element.Name}'" });
        if (element.Value.ValueKind != JsonValueKind.Object) return Results.BadRequest(new { error = $"'{element.Name}' must be an object" });

        string Get(string prop) => element.Value.TryGetProperty(prop, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString()!.Trim() : "";
        var (id, name, cls, text) = (Get("id"), Get("name"), Get("cls"), Get("text"));

        if (id.Length > 0)
        {
            if (!idPattern.IsMatch(id)) return Results.BadRequest(new { error = $"id '{id}' must start with a letter and use only letters, digits, - or _ (max 60)" });
            if (reservedIds.Contains(id)) return Results.BadRequest(new { error = $"id '{id}' is already used by another part of the page" });
            if (!seenIds.Add(id)) return Results.BadRequest(new { error = $"id '{id}' is used twice; ids must be unique" });
        }
        if (name.Length > 0 && !idPattern.IsMatch(name)) return Results.BadRequest(new { error = $"name '{name}' has invalid characters" });
        if (!classPattern.IsMatch(cls)) return Results.BadRequest(new { error = $"class list '{cls}' has invalid characters" });
        if (text.Length > 40) return Results.BadRequest(new { error = "Button text must be 40 characters or fewer" });

        var entry = new Dictionary<string, string>();
        if (id.Length > 0) entry["id"] = id;
        if (name.Length > 0) entry["name"] = name;
        if (cls.Length > 0) entry["cls"] = cls;
        if (text.Length > 0) entry["text"] = text;
        if (entry.Count > 0) clean[element.Name] = entry;
    }

    var json = JsonSerializer.Serialize(clean);
    await db.ExecuteAsync("""
        MERGE dbo.LabSettings AS t USING (SELECT 1 AS Id) AS s ON t.Id = s.Id
        WHEN MATCHED THEN UPDATE SET Renames = @Json, UpdatedAt = SYSUTCDATETIME()
        WHEN NOT MATCHED THEN INSERT (Id, Renames) VALUES (1, @Json);
        """, new { Json = json });
    return Results.Ok(new { renames = clean });
});

api.MapDelete("/data", async (Db db, RunnerService runner) =>
{
    if (runner.IsRunning) return Results.Conflict(new { error = "Wait for the current run to finish." });
    await db.ExecuteAsync("DELETE FROM dbo.TestRuns; DELETE FROM dbo.ElementFingerprints;");
    foreach (var f in Directory.EnumerateFiles(screenshotDir, "*.png")) File.Delete(f);
    return Results.NoContent();
});

app.Run();

// ------------------------------------------------------------------ request contracts

record StartRunRequest(string? AppVariant, string? TriggeredBy, string? Browser);
record AddResultRequest(string TestName, string Status, int DurationMs, int Attempts, string? ErrorType,
    string? ErrorMessage, string? RootCause, string? ConsoleErrors, string? ScreenshotBase64);
record HealingRequest(string TestName, string LocatorKey, string OldLocator, string NewLocator, decimal Confidence);
record FingerprintRequest(string? Strategy, string Locator, string Fingerprint);
record TriggerRequest(string? Variant, double? Threshold, int? Attempts);
record FrameRequest(string? TestName, string? Note, string? ImageBase64);
