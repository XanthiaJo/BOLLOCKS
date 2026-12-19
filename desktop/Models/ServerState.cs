namespace Bollocks.Desktop.Models;

public enum ServerState
{
    Starting,
    Running,   // spawned by this window — killed on close
    Attached,  // a server already answered on the port — we manage nothing
    Exited,    // our child died
    Failed,    // never made it up
}
