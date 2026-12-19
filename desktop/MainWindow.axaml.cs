using System.Collections.Specialized;
using Avalonia.Controls;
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
        Opened += async (_, _) => await vm.StartAsync();
        Closing += (_, _) => vm.Shutdown();
    }
}
