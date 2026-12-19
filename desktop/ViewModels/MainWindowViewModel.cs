using System.Collections.ObjectModel;
using System.Diagnostics;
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

    // tabs — mirrors the app's .tabs bar; new sections get a bool + row here
    [ObservableProperty] private bool _isConsoleTab = true;
    [ObservableProperty] private bool _isInfoTab;

    // info tab fields
    [ObservableProperty] private string _processInfo = "—";
    [ObservableProperty] private string _uptime = "—";
    [ObservableProperty] private string _serverBinary = "—";
    [ObservableProperty] private string _dataDir = "—";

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

    public void Shutdown() { _uptimeTimer.Stop(); _server.Dispose(); }

    [RelayCommand]
    private void SelectTab(string tab)
    {
        IsConsoleTab = tab == "console";
        IsInfoTab = tab == "info";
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
            Url = $"http://localhost:{p}";
        Version = _server.Version is { } v ? $"v{v}" : "";
        CanRestart = s is ServerState.Running or ServerState.Exited or ServerState.Failed;

        ProcessInfo = _server.ProcessId is int pid ? $"pid {pid}" : "—";
        ServerBinary = _server.ServerPath ?? "—";
        DataDir = _server.DataDir ?? "—";
        if (s == ServerState.Running) _uptimeTimer.Start(); else { _uptimeTimer.Stop(); Uptime = "—"; }
    }
}
