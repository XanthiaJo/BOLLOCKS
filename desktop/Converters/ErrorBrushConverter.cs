using System.Globalization;
using Avalonia.Data.Converters;
using Avalonia.Media;

namespace Bollocks.Desktop.Converters;

public sealed class ErrorBrushConverter : IValueConverter
{
    public static readonly ErrorBrushConverter Instance = new();
    private static readonly IBrush ErrBrush = new SolidColorBrush(Color.Parse("#e05555"));
    private static readonly IBrush OkBrush = new SolidColorBrush(Color.Parse("#cccccc"));

    public object Convert(object? value, Type targetType, object? parameter, CultureInfo culture)
        => value is true ? ErrBrush : OkBrush;

    public object ConvertBack(object? value, Type targetType, object? parameter, CultureInfo culture)
        => throw new NotSupportedException();
}
