using System.Globalization;
using Avalonia.Data.Converters;
using Avalonia.Media;

namespace Bollocks.Desktop.Converters;

// Chat-line brush by message kind — mirrors the web chat's sys-vs-speech
// tinting (sys lines are dimmer, 'say' is human speech, 'ai' is a card).
public sealed class KindBrushConverter : IValueConverter
{
    public static readonly KindBrushConverter Instance = new();
    private static readonly IBrush SysBrush = new SolidColorBrush(Color.Parse("#789"));
    private static readonly IBrush AiBrush = new SolidColorBrush(Color.Parse("#cde"));
    private static readonly IBrush SayBrush = new SolidColorBrush(Color.Parse("#efd"));

    public object Convert(object? value, Type targetType, object? parameter, CultureInfo culture)
        => (value as string) switch { "sys" => SysBrush, "ai" => AiBrush, _ => SayBrush };

    public object ConvertBack(object? value, Type targetType, object? parameter, CultureInfo culture)
        => throw new NotSupportedException();
}
