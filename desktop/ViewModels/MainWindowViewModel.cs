using System.Collections.ObjectModel;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using Avalonia.Media;
using Avalonia.Threading;
using Bollocks.Desktop.Models;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;

namespace Bollocks.Desktop.ViewModels;

public partial class MainWindowViewModel : ViewModelBase
{
    private const int MaxLogLines = 5000;
    private static readonly IBrush Green = new SolidColorBrush(Color.Parse("#4a7c3a"));
    private static readonly IBrush Amber = new SolidColorBrush(Color.Parse("#c9a227"));
    private static readonly IBrush Red = new SolidColorBrush(Color.Parse("#dd2e44"));

    private readonly ServerProcess _server = new();
    private readonly DispatcherTimer _uptimeTimer = new() { Interval = TimeSpan.FromSeconds(1) };

    public ObservableCollection<LogLine> Log { get; } = new();

    [ObservableProperty] private string _status = "starting…";
    [ObservableProperty] private IBrush _statusBrush = Amber;
    [ObservableProperty] private string _url = "";
    [ObservableProperty] private string _version = "";
    [ObservableProperty] private bool _isLive;
    [ObservableProperty] private bool _canRestart;
    [ObservableProperty] private string _lanUrl = "";
    [ObservableProperty] private bool _hasLanUrl;

    // info panel fields
    [ObservableProperty] private string _processInfo = "—";
    [ObservableProperty] private string _uptime = "—";
    [ObservableProperty] private string _serverBinary = "—";
    [ObservableProperty] private string _dataDir = "—";

    // --- chat monitor (Console/Chat tabs on the left pane) ---
    private const int MaxChatLines = 500;
    private ApiClient? _api;
    private CancellationTokenSource? _chatCts;

    public ObservableCollection<RoomRef> Rooms { get; } = new();
    public ObservableCollection<ChatLine> ChatLines { get; } = new();

    // --- launch chooser: start an instance or connect to one ---
    [ObservableProperty] private bool _showChooser = true;
    [ObservableProperty] private string _connectUrl = "";
    [ObservableProperty] private string _connectPort = "8100";
    [ObservableProperty] private string _connectUser = "";
    [ObservableProperty] private string _connectPassword = "";
    [ObservableProperty] private string _chooserError = "";

    [ObservableProperty] private bool _consoleTab = true;
    [ObservableProperty] private string _remoteUrl = "";
    [ObservableProperty] private string _remoteUser = "";
    [ObservableProperty] private string _remotePassword = "";
    [ObservableProperty] private bool _chatAuthed;
    [ObservableProperty] private string _chatError = "";
    [ObservableProperty] private RoomRef? _selectedRoom;
    [ObservableProperty] private string _sysText = "";

    public MainWindowViewModel()
    {
        _server.Line += line => Dispatcher.UIThread.Post(() =>
        {
            Log.Add(line);
            if (Log.Count > MaxLogLines) Log.RemoveAt(0);
        });
        _server.StateChanged += s => Dispatcher.UIThread.Post(() => ApplyState(s));
        _uptimeTimer.Tick += (_, _) => TickUptime();
    }

    // Nothing happens until a choice is made — the app never attaches on
    // its own; Connect takes an explicit URL, Start spawns fresh.
    public Task StartAsync()
    {
        Status = "start a server, or connect to one";
        return Task.CompletedTask;
    }

    [RelayCommand]
    private async Task StartInstanceAsync()
    {
        ShowChooser = false;
        await _server.RestartAsync(); // kill any child we spawned, spawn fresh
    }

    // Connect = probe the URL for a BOLLOCKS server, then unlock it with
    // the admin password (/api/shell/login). Both gates live here so a
    // failed connect never lands on a dead view.
    [RelayCommand]
    private async Task ConnectInstanceAsync()
    {
        var url = ConnectUrl.Trim();
        if (url.Length == 0) { ChooserError = "enter a server address"; return; }
        url = NormalizeAddress(url, ConnectPort);
        ChooserError = "";
        try
        {
            var api = new ApiClient(url);
            if (await api.PingAsync() is not { } ver)
            { ChooserError = "no BOLLOCKS server answering there"; return; }
            if (await api.ShellLoginAsync(ConnectUser.Trim(), ConnectPassword) is { } err)
            { ChooserError = $"server found — {err}"; return; }
            _api = api;
            RemoteUrl = url;
            _server.AttachRemote(url, ver);
            ShowChooser = false;
            ConsoleTab = false; // nothing to watch on the console — the chat is the view
            await LoadRoomsAsync();
        }
        catch (Exception e) { ChooserError = e.Message; }
    }

    // Header escape hatch — back to the chooser (an attached remote is just
    // forgotten; a spawned child is left running until the window closes).
    [RelayCommand]
    private void SwitchServer() => ShowChooser = true;

    public void Shutdown() { _uptimeTimer.Stop(); _chatCts?.Cancel(); _server.Dispose(); }

    [RelayCommand] private void ShowConsole() => ConsoleTab = true;
    [RelayCommand] private void ShowChat() => ConsoleTab = false;

    // Connect to another server — the admin password alone unlocks it
    // (blank URL = this server, which needs no password when we spawned
    // it; an attached one is password-gated like a remote).
    [RelayCommand]
    private async Task ConnectRemoteAsync()
    {
        var url = RemoteUrl.Trim();
        if (url.Length == 0)
        {
            if (_server.ShellKey is { } key && Url.Length > 0)
            { _api = new ApiClient(Url, key); await LoadRoomsAsync(); return; }
            url = Url; // attached — falls through to the password gate
        }
        if (url.Length == 0) { ChatError = "server isn't up"; return; }
        url = NormalizeAddress(url, "");
        ChatError = "";
        try
        {
            var api = new ApiClient(url);
            if (await api.ShellLoginAsync(RemoteUser.Trim(), RemotePassword) is { } err)
            { ChatError = err; return; }
            _api = api;
            await LoadRoomsAsync();
        }
        catch (Exception e) { ChatError = e.Message; }
    }

    // Bare host → scheme + the port box; an explicit host:port wins.
    private static string NormalizeAddress(string url, string port)
    {
        if (!url.Contains("://")) url = "http://" + url;
        if (!System.Text.RegularExpressions.Regex.IsMatch(url, @":\d+(/|$)"))
            url += ":" + (port.Trim().Length > 0 ? port.Trim() : "8100");
        return url.TrimEnd('/');
    }

    private async Task LoadRoomsAsync()
    {
        _chatCts?.Cancel();
        Rooms.Clear();
        ChatLines.Clear();
        SelectedRoom = null;
        try
        {
            foreach (var r in await _api!.RoomsAsync()) Rooms.Add(r);
            ChatAuthed = true;
            ChatError = "";
            SelectedRoom ??= Rooms.FirstOrDefault();
        }
        catch (Exception e) { ChatError = e.Message; ChatAuthed = false; }
    }

    partial void OnSelectedRoomChanged(RoomRef? value)
    {
        if (value is { } r && _api?.Authed == true) _ = LoadRoomAsync(r.Id);
    }

    private async Task LoadRoomAsync(int room)
    {
        _chatCts?.Cancel();
        _chatCts = new();
        var ct = _chatCts.Token;
        try
        {
            var history = await _api!.MessagesAsync(room, ct);
            Dispatcher.UIThread.Post(() =>
            {
                ChatLines.Clear();
                foreach (var m in history) ChatLines.Add(m);
            });
        }
        catch (OperationCanceledException) { return; }
        catch (Exception e) { ChatError = $"load: {e.Message}"; return; }
        _ = Task.Run(async () =>
        {
            try
            {
                await foreach (var m in _api!.StreamAsync(room, ct))
                    Dispatcher.UIThread.Post(() =>
                    {
                        ChatLines.Add(m);
                        while (ChatLines.Count > MaxChatLines) ChatLines.RemoveAt(0);
                    });
            }
            catch (OperationCanceledException) { }
            catch (Exception e) { Dispatcher.UIThread.Post(() => ChatError = $"stream: {e.Message}"); }
        }, ct);
    }

    // The monitor's voice is the narrator — posts `/sys <text>` (server
    // gates to room owner / admin; a refusal shows in ChatError).
    [RelayCommand]
    private async Task SendSysAsync()
    {
        if (_api?.Authed != true || SelectedRoom is null || string.IsNullOrWhiteSpace(SysText)) return;
        try
        {
            var err = await _api.SaySysAsync(SelectedRoom.Id, SysText.Trim());
            if (err is null) { SysText = ""; ChatError = ""; }
            else ChatError = err;
        }
        catch (Exception e) { ChatError = e.Message; }
    }

    [RelayCommand]
    private void OpenBrowser()
    {
        if (Url.Length == 0) return;
        try { Process.Start(new ProcessStartInfo(Url) { UseShellExecute = true }); } catch { /* no opener */ }
    }

    [RelayCommand]
    private async Task RestartAsync()
    {
        CanRestart = false;
        Log.Clear();
        await _server.RestartAsync();
    }

    private void TickUptime()
    {
        if (_server.StartedUtc is { } t && _server.State == ServerState.Running)
        {
            var d = DateTime.UtcNow - t;
            Uptime = d.TotalHours >= 1
                ? $"{(int)d.TotalHours}h {d.Minutes:00}m {d.Seconds:00}s"
                : $"{d.Minutes}m {d.Seconds:00}s";
        }
    }

    // The UDP-connect trick picks the outward-facing IPv4 without sending
    // traffic — reliable on multi-NIC machines where Dns.GetHostEntry is not.
    private static string? LanIp()
    {
        try
        {
            using var s = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp);
            s.Connect(IPAddress.Parse("192.0.2.1"), 80); // TEST-NET-1, never reached
            return ((IPEndPoint)s.LocalEndPoint!).Address.ToString();
        }
        catch { return null; }
    }

    private void ApplyState(ServerState s)
    {
        Status = s switch
        {
            ServerState.Starting => "starting…",
            ServerState.Running => "running",
            ServerState.Attached => "already running elsewhere — not managed by this window",
            ServerState.Exited => $"exited (code {_server.ExitCode})",
            _ => "failed to start",
        };
        StatusBrush = s switch
        {
            ServerState.Starting => Amber,
            ServerState.Running or ServerState.Attached => Green,
            _ => Red,
        };
        IsLive = s is ServerState.Running or ServerState.Attached;
        if (IsLive && _server.TargetUrl is { } tu)
        {
            Url = tu;
            var ip = LanIp();
            // The Wi-Fi share link only means something for a server this
            // machine hosts — attached remotes keep their own address.
            LanUrl = s == ServerState.Running && ip is not null ? $"http://{ip}:{_server.Port}" : "";
            HasLanUrl = LanUrl.Length > 0;
        }
        // A spawned child trusts the shell key — the chat tab just works.
        // An attached server is unlocked through the chooser's connect
        // (or the chat tab's Connect row later).
        if (s == ServerState.Running && _server.ShellKey is { } key)
        {
            _api = new ApiClient(Url, key);
            _ = LoadRoomsAsync();
        }
        else if (s == ServerState.Attached)
        {
            if (_api?.BaseUrl != Url) _api = new ApiClient(Url);
            ChatAuthed = _api.Authed;
            if (RemoteUrl.Length == 0) RemoteUrl = Url;
        }
        Version = _server.Version is { } v ? $"v{v}" : "";
        CanRestart = s is ServerState.Running or ServerState.Exited or ServerState.Failed;

        ProcessInfo = _server.ProcessId is int pid ? $"pid {pid}" : "—";
        ServerBinary = _server.ServerPath ?? "—";
        DataDir = _server.DataDir ?? "—";
        if (s == ServerState.Running) _uptimeTimer.Start(); else { _uptimeTimer.Stop(); Uptime = "—"; }
    }
}
