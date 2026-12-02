using System.Diagnostics;
using System.Globalization;
using System.Text.RegularExpressions;

namespace Sentinel.Api.Services;

/// <summary>
/// Starts the Python Selenium runner as a child process when a run is triggered
/// from the website, keeps its live output, and holds the latest live-view frame.
/// Only one run at a time.
/// </summary>
public sealed partial class RunnerService(IConfiguration config, IWebHostEnvironment env, ILogger<RunnerService> logger)
{
    private readonly object _lock = new();
    private Process? _process;
    private readonly List<string> _output = [];

    public string? Variant { get; private set; }
    public DateTime? StartedAt { get; private set; }
    public int? ExitCode { get; private set; }
    public int? RunId { get; private set; }

    public LiveFrame? Frame { get; private set; }
    private int _frameVersion;

    public bool IsRunning
    {
        get { lock (_lock) return _process is { HasExited: false }; }
    }

    public bool TryStart(string variant, double threshold, int attempts, string apiBaseUrl, out string? error)
    {
        lock (_lock)
        {
            if (_process is { HasExited: false })
            {
                error = "A run is already in progress.";
                return false;
            }

            var workDir = Path.GetFullPath(Path.Combine(env.ContentRootPath,
                config["Runner:WorkingDirectory"] ?? "../runner"));
            var psi = new ProcessStartInfo
            {
                FileName = config["Runner:Python"] ?? "py",
                WorkingDirectory = workDir,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
            };
            foreach (var arg in new[] { "-m", "sentinel", "--api", apiBaseUrl, "--variant", variant,
                                        "--threshold", threshold.ToString("0.00", CultureInfo.InvariantCulture),
                                        "--attempts", attempts.ToString(CultureInfo.InvariantCulture),
                                        "--headless", "--live", "--triggered-by", "website" })
                psi.ArgumentList.Add(arg);
            psi.Environment["PYTHONUNBUFFERED"] = "1";
            psi.Environment["PYTHONIOENCODING"] = "utf-8";

            _output.Clear();
            ExitCode = null;
            RunId = null;
            Frame = null;
            Variant = variant;
            StartedAt = DateTime.UtcNow;

            var process = new Process { StartInfo = psi, EnableRaisingEvents = true };
            process.OutputDataReceived += (_, e) => Append(e.Data);
            process.ErrorDataReceived += (_, e) => Append(e.Data);
            process.Exited += (_, _) =>
            {
                lock (_lock) ExitCode = process.ExitCode;
                logger.LogInformation("Runner exited with code {Code}", process.ExitCode);
            };

            try
            {
                process.Start();
            }
            catch (Exception ex)
            {
                error = $"Could not start the Python runner ({psi.FileName}): {ex.Message}";
                return false;
            }
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            _process = process;
            error = null;
            return true;
        }
    }

    public string[] Output()
    {
        lock (_lock) return [.. _output];
    }

    public void SetFrame(string testName, string note, byte[] image)
    {
        lock (_lock)
        {
            var isPng = image.Length > 4 && image[0] == 0x89 && image[1] == 0x50;
            Frame = new LiveFrame(++_frameVersion, testName, note, image, isPng ? "image/png" : "image/jpeg", DateTime.UtcNow);
        }
    }

    private void Append(string? line)
    {
        if (line is null) return;
        lock (_lock)
        {
            if (RunId is null && RunStarted().Match(line) is { Success: true } m)
                RunId = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
            _output.Add(line);
            if (_output.Count > 500) _output.RemoveAt(0);
        }
    }

    [GeneratedRegex(@"^Run #(\d+) started")]
    private static partial Regex RunStarted();
}

public sealed record LiveFrame(int Version, string TestName, string Note, byte[] Image, string ContentType, DateTime At);
