using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text.Json;

namespace Bollocks.Desktop.Models;

// Owns the hidden bollocks server child: probe for one already running,
// otherwise spawn the standalone binary next to this app and wait for it
// to answer, then kill it when the window closes. Pure supervisor — the
// view model consumes Line/StateChanged.
public sealed class ServerProcess : IDisposable
{
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(2) };

    private Process? _child;
    private CancellationTokenSource? _watch;

    public event Action<LogLine>? Line;
    public event Action<ServerState>? StateChanged;

    public ServerState State { get; private set; } = ServerState.Starting;
    public int? Port { get; private set; }
    public string? Version { get; private set; }
    public int ExitCode { get; private set; }
    public int? ProcessId { get; private set; }
    public DateTime? StartedUtc { get; private set; }
    public string? ServerPath { get; private set; }
    public string? DataDir { get; private set; }
    // Per-launch trust token handed to the spawned child — loopback
    // requests carrying it auth as the admin (the chat tab's login-free
    // monitor). Null in attach mode.
    public string? ShellKey { get; private set; }

    public async Task EnsureStartedAsync()
    {
        var preferred = int.TryParse(Environment.GetEnvironmentVariable("BOLLOCKS_DESKTOP_PORT"), out var p) ? p : 8100;
        if (await Probe(preferred))
        {
            Port = preferred; // already up — attach for display; never kill it
            ProcessId = null;
            SetState(ServerState.Attached);
            Emit($"a server is already listening on :{preferred} — this window shows info only", false);
            return;
        }
        await Spawn(FreePort(preferred));
    }

    public async Task RestartAsync()
    {
        Kill();
        SetState(ServerState.Starting);
        await Spawn(Port ?? FreePort(8100));
    }

    private async Task Spawn(int port)
    {
        string exe;
        try { exe = FindServerBinary(); }
        catch (Exception e) { Emit(e.Message, true); SetState(ServerState.Failed); return; }

        Port = port;
        var psi = new ProcessStartInfo(exe)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            WorkingDirectory = Path.GetDirectoryName(exe)!,
        };
        psi.Environment["PORT"] = port.ToString();
        psi.Environment["BOLLOCKS_NO_OPEN"] = "1"; // the window's Open button is the browser path
        ShellKey = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
        psi.Environment["BOLLOCKS_SHELL_KEY"] = ShellKey;
        _child = new Process { StartInfo = psi, EnableRaisingEvents = true };
        _child.OutputDataReceived += (_, a) => { if (a.Data is { } d) Emit(d, false); };
        _child.ErrorDataReceived += (_, a) => { if (a.Data is { } d) Emit(d, true); };
        _child.Exited += (_, _) =>
        {
            ExitCode = _child.ExitCode;
            Emit($"— server process exited (code {_child.ExitCode})", true);
            SetState(ServerState.Exited);
        };
        if (!_child.Start()) { SetState(ServerState.Failed); return; }
        _child.BeginOutputReadLine();
        _child.BeginErrorReadLine();
        ProcessId = _child.Id;
        StartedUtc = DateTime.UtcNow;
        ServerPath = exe;
        DataDir = Path.Combine(Path.GetDirectoryName(exe)!, "data");
        Emit($"spawned {Path.GetFileName(exe)} (pid {_child.Id}) on :{port}", false);

        // Watch in the background — callers aren't blocked on readiness.
        _watch?.Cancel();
        _watch = new CancellationTokenSource();
        var ct = _watch.Token;
        _ = Task.Run(async () =>
        {
            var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(20);
            while (DateTime.UtcNow < deadline && !ct.IsCancellationRequested)
            {
                if (_child.HasExited) return; // the Exited handler reports it
                if (await Probe(port)) { SetState(ServerState.Running); return; }
                await Task.Delay(250, ct).ContinueWith(_ => { });
            }
            if (!ct.IsCancellationRequested)
            {
                Emit("server did not answer on its port within 20s", true);
                SetState(ServerState.Failed);
            }
        }, ct);
    }

    private async Task<bool> Probe(int port)
    {
        try
        {
            var res = await Http.GetAsync($"http://localhost:{port}/api/version");
            if (!res.IsSuccessStatusCode) return false;
            var body = await res.Content.ReadAsStringAsync();
            Version = JsonDocument.Parse(body).RootElement.TryGetProperty("version", out var v)
                ? v.GetString() : null;
            return true;
        }
        catch { return false; }
    }

    private static string FindServerBinary()
    {
        var env = Environment.GetEnvironmentVariable("BOLLOCKS_SERVER");
        if (!string.IsNullOrEmpty(env)) return env;
        var stem = OperatingSystem.IsWindows() ? ".exe" : "";
        // "bollocks-server" is the packaged name — plain "bollocks" would
        // collide with the shell's own Bollocks.exe on Windows' FS.
        var path = Path.Combine(AppContext.BaseDirectory, "bollocks-server" + stem);
        if (!File.Exists(path)) path = Path.Combine(AppContext.BaseDirectory, "bollocks" + stem);
        if (!File.Exists(path))
            throw new FileNotFoundException("no server binary found next to the app (bollocks-server)");
        return path;
    }

    private static int FreePort(int preferred)
    {
        try
        {
            var l = new TcpListener(IPAddress.Loopback, preferred);
            l.Start(); l.Stop();
            return preferred;
        }
        catch (SocketException)
        {
            var l = new TcpListener(IPAddress.Loopback, 0);
            l.Start();
            var port = ((IPEndPoint)l.LocalEndpoint).Port;
            l.Stop();
            return port;
        }
    }

    private void Emit(string text, bool err) => Line?.Invoke(new LogLine(text, err));

    private void SetState(ServerState s) { State = s; StateChanged?.Invoke(s); }

    private void Kill()
    {
        _watch?.Cancel();
        try { _child?.Kill(entireProcessTree: true); } catch { /* already gone */ }
        _child?.Dispose();
        _child = null;
    }

    public void Dispose() => Kill();
}
