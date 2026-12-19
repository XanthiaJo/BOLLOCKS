namespace Bollocks.Desktop.Models;

// One console line from the server child; Err lines render red in the view.
public sealed record LogLine(string Text, bool Err);
