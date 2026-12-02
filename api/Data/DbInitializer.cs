using System.Text.RegularExpressions;
using Microsoft.Data.SqlClient;

namespace Sentinel.Api.Data;

/// <summary>
/// Creates or upgrades the SentinelQA database on startup by running schema.sql
/// (which is idempotent). Retries while SQL Server is still starting, which matters
/// in Docker where the database container boots alongside the app.
/// </summary>
public static class DbInitializer
{
    public static async Task RunAsync(string connectionString, string schemaPath, ILogger logger,
                                      int maxAttempts = 40, CancellationToken ct = default)
    {
        var script = await File.ReadAllTextAsync(schemaPath, ct);
        var batches = Regex.Split(script, @"^\s*GO\s*$", RegexOptions.Multiline | RegexOptions.IgnoreCase)
                           .Where(b => !string.IsNullOrWhiteSpace(b))
                           .ToList();
        // Connect to master: the script itself creates the database and switches to it.
        var master = new SqlConnectionStringBuilder(connectionString) { InitialCatalog = "master" }.ConnectionString;

        for (var attempt = 1; ; attempt++)
        {
            try
            {
                await using var conn = new SqlConnection(master);
                await conn.OpenAsync(ct);
                foreach (var batch in batches)
                {
                    await using var cmd = new SqlCommand(batch, conn) { CommandTimeout = 120 };
                    await cmd.ExecuteNonQueryAsync(ct);
                }
                logger.LogInformation("Database schema is up to date ({Count} batches).", batches.Count);
                return;
            }
            catch (SqlException ex) when (attempt < maxAttempts)
            {
                logger.LogWarning("SQL Server not ready (attempt {Attempt}/{Max}): {Message}", attempt, maxAttempts, ex.Message);
                await Task.Delay(TimeSpan.FromSeconds(3), ct);
            }
        }
    }
}
