using System.Collections.Specialized;
using Avalonia.Controls;
using Avalonia.Input.Platform;
using Bollocks.Desktop.ViewModels;

namespace Bollocks.Desktop;

public partial class MainWindow : Window
{
    public MainWindow()
    {
        InitializeComponent();
        var vm = new MainWindowViewModel();
        DataContext = vm;
        // Auto-scroll is a pure view concern — it stays in code-behind.
        vm.Log.CollectionChanged += (_, e) =>
        {
            if (e.Action == NotifyCollectionChangedAction.Add && Log.Items.Count > 0)
                Log.ScrollIntoView(Log.Items[^1]!);
        };
        vm.ChatLines.CollectionChanged += (_, e) =>
        {
            if (e.Action == NotifyCollectionChangedAction.Add && ChatList.Items.Count > 0)
                ChatList.ScrollIntoView(ChatList.Items[^1]!);
        };
        Opened += async (_, _) => await vm.StartAsync();
        Closing += (_, _) => vm.Shutdown();
    }

    // Clipboard is a view concern — the VM exposes LanUrl, the view copies it.
    private async void CopyLan_Click(object? sender, Avalonia.Interactivity.RoutedEventArgs e)
    {
        if (DataContext is not MainWindowViewModel vm || vm.LanUrl.Length == 0 || Clipboard is null)
            return;
        await Clipboard.SetTextAsync(vm.LanUrl);
        if (sender is Button b)
        {
            var orig = b.Content;
            b.Content = "copied";
            await Task.Delay(1200);
            b.Content = orig;
        }
    }
}
