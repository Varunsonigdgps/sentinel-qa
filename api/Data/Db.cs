using System.Data;
using Microsoft.Data.SqlClient;

namespace Sentinel.Api.Data;

/// <summary>
/// Minimal ADO.NET helper over Microsoft SQL Server. Every value goes through
/// SqlParameter, never string concatenation, so queries are safe from SQL injection.
/// </summary>
public sealed class Db(string connectionString)
{
    public async Task<List<Dictionary<string, object?>>> QueryAsync(
        string sql, object? parameters = null, CommandType type = CommandType.Text)
    {
        await using var conn = new SqlConnection(connectionString);
        await using var cmd = Build(conn, sql, parameters, type);
        await conn.OpenAsync();
        await using var reader = await cmd.ExecuteReaderAsync();

        var rows = new List<Dictionary<string, object?>>();
        while (await reader.ReadAsync())
        {
            var row = new Dictionary<string, object?>(reader.FieldCount);
            for (var i = 0; i < reader.FieldCount; i++)
            {
                var value = reader.IsDBNull(i) ? null : reader.GetValue(i);
                // SQL Server stores UTC; mark it so JSON carries a trailing 'Z'.
                if (value is DateTime dt) value = DateTime.SpecifyKind(dt, DateTimeKind.Utc);
                row[reader.GetName(i)] = value;
            }
            rows.Add(row);
        }
        return rows;
    }

    public async Task<Dictionary<string, object?>?> QuerySingleAsync(
        string sql, object? parameters = null, CommandType type = CommandType.Text)
        => (await QueryAsync(sql, parameters, type)).FirstOrDefault();

    public async Task<object?> ScalarAsync(string sql, object? parameters = null)
    {
        await using var conn = new SqlConnection(connectionString);
        await using var cmd = Build(conn, sql, parameters, CommandType.Text);
        await conn.OpenAsync();
        var value = await cmd.ExecuteScalarAsync();
        return value is DBNull ? null : value;
    }

    public async Task<int> ExecuteAsync(string sql, object? parameters = null, CommandType type = CommandType.Text)
    {
        await using var conn = new SqlConnection(connectionString);
        await using var cmd = Build(conn, sql, parameters, type);
        await conn.OpenAsync();
        return await cmd.ExecuteNonQueryAsync();
    }

    private static SqlCommand Build(SqlConnection conn, string sql, object? parameters, CommandType type)
    {
        var cmd = new SqlCommand(sql, conn) { CommandType = type, CommandTimeout = 30 };
        if (parameters is null) return cmd;
        foreach (var prop in parameters.GetType().GetProperties())
            cmd.Parameters.AddWithValue("@" + prop.Name, prop.GetValue(parameters) ?? DBNull.Value);
        return cmd;
    }
}
