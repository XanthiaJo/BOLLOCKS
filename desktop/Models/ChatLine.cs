namespace Bollocks.Desktop.Models;

// One chat row — Kind is the server's derived class ('say'/'ai'/'sys'),
// which the view brushes on.
public sealed record ChatLine(string Name, string Text, string Kind);

public sealed record RoomRef(int Id, string Name);
