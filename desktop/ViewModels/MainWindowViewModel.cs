using System.Collections.ObjectModel;
using System.Diagnostics;
using Avalonia.Media;
using Bollocks.Desktop.Models;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;

namespace Bollocks.Desktop.ViewModels;

public partial class MainWindowViewModel : ViewModelBase
{
    private const int MaxLogLines = 5000;
    private static readonly IBrush Green = new SolidColorBrush(Color.Parse("#4caf50"));
    private static readonly IBrush Amber = new SolidColorBrush(Color.Parse("#c9a227"));
    private static readonly IBrush Red = new SolidColorBrush(Color.Parse("#e05555"));

    private readonly ServerProcess _server = new();

    public ObservableCollection<LogLine> Log { get; } = new();

    [ObservableProperty] private string _status = "starting…";
    [ObservableProperty] private IBrush _statusBrush = Amber;
    [ObservableProperty] private string _url = "";
    [ObservableProperty] private string _version = "";
    [ObservableProperty] private bool _isLive;
    [ObservableProperty] private bool _canRestart;

    public MainWindowViewModel()
    {
        _server.Line += line => Avalonia.Threading.Dispatcher.UIThread.Post(() =>
        {
            Log.Add(line);
            if (Log.Count > MaxLogLines) Log.RemoveAt(0);
        });
        _server.StateChanged += s => Avalonia.Threading.Dispatcher.UIThread.Post(() => ApplyState(s));
    }

    public Task StartAsync() => _server.EnsureStartedAsync();

    public void Shutdown() => _server.Dispose();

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
    }
}
