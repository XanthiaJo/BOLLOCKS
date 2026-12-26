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

    [ObservableProperty] private bool _consoleTab = true;
    [ObservableProperty] private string _chatHandle = "";
    [ObservableProperty] private string _chatPassword = "";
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

    public Task StartAsync() => _server.EnsureStartedAsync();

    public void Shutdown() { _uptimeTimer.Stop(); _chatCts?.Cancel(); _server.Dispose(); }

    [RelayCommand] private void ShowConsole() => ConsoleTab = true;
    [RelayCommand] private void ShowChat() => ConsoleTab = false;

    [RelayCommand]
    private async Task ChatLoginAsync()
    {
        if (_api is null) { ChatError = "server isn't up"; return; }
        ChatError = "";
        try
        {
            if (!await _api.LoginAsync(ChatHandle.Trim(), ChatPassword))
            { ChatError = "login failed — check handle/password"; return; }
            ChatAuthed = true;
            foreach (var r in await _api.RoomsAsync()) Rooms.Add(r);
            SelectedRoom ??= Rooms.FirstOrDefault();
        }
        catch (Exception e) { ChatError = e.Message; }
    }

    partial void OnSelectedRoomChanged(RoomRef? value)
    {
        if (value is { } r && _api is not null) _ = LoadRoomAsync(r.Id);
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
        if (_api is null || SelectedRoom is null || string.IsNullOrWhiteSpace(SysText)) return;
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
        if (IsLive && _server.Port is int p)
        {
            Url = $"http://localhost:{p}";
            _api ??= new ApiClient(Url);
            var ip = LanIp();
            LanUrl = ip is null ? "" : $"http://{ip}:{p}";
            HasLanUrl = LanUrl.Length > 0;
        }
        Version = _server.Version is { } v ? $"v{v}" : "";
        CanRestart = s is ServerState.Running or ServerState.Exited or ServerState.Failed;

        ProcessInfo = _server.ProcessId is int pid ? $"pid {pid}" : "—";
        ServerBinary = _server.ServerPath ?? "—";
        DataDir = _server.DataDir ?? "—";
        if (s == ServerState.Running) _uptimeTimer.Start(); else { _uptimeTimer.Stop(); Uptime = "—"; }
    }
}
