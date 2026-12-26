using System.Net.Http;
using System.Net.Http.Headers;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json;

namespace Bollocks.Desktop.Models;

// The monitor's session with the watched server — login + room reads +
// the SSE message stream + /sys posts. Works identically for a spawned
// child and a server it merely attached to.
public sealed class ApiClient
{
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(8) };
    private readonly string _base;
    private string _token = "";

    public ApiClient(string baseUrl) => _base = baseUrl.TrimEnd('/');
    public bool Authed => _token.Length > 0;

    public async Task<bool> LoginAsync(string handle, string password)
    {
        var res = await _http.PostAsync($"{_base}/api/login",
            new StringContent(JsonSerializer.Serialize(new { handle, password }), Encoding.UTF8, "application/json"));
        if (!res.IsSuccessStatusCode) return false;
        _token = JsonDocument.Parse(await res.Content.ReadAsStringAsync())
            .RootElement.GetProperty("token").GetString()!;
        return true;
    }

    private HttpRequestMessage Req(HttpMethod m, string p)
    {
        var r = new HttpRequestMessage(m, _base + p);
        if (Authed) r.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _token);
        return r;
    }

    public async Task<List<RoomRef>> RoomsAsync(CancellationToken ct = default)
    {
        var res = await _http.SendAsync(Req(HttpMethod.Get, "/api/rooms"), ct);
        res.EnsureSuccessStatusCode();
        var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync(ct));
        return doc.RootElement.GetProperty("rooms").EnumerateArray()
            .Select(r => new RoomRef(r.GetProperty("id").GetInt32(), r.GetProperty("name").GetString() ?? $"room {r.GetProperty("id").GetInt32()}"))
            .ToList();
    }

    public async Task<List<ChatLine>> MessagesAsync(int room, CancellationToken ct = default)
    {
        var res = await _http.SendAsync(Req(HttpMethod.Get, $"/api/room?id={room}"), ct);
        res.EnsureSuccessStatusCode();
        var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync(ct));
        return doc.RootElement.GetProperty("messages").EnumerateArray().Select(ToLine).ToList();
    }

    // Long-lived SSE read — yields a ChatLine per message event until the
    // token cancels (the stream's heartbeat/hb events are skipped).
    public async IAsyncEnumerable<ChatLine> StreamAsync(int room, [EnumeratorCancellation] CancellationToken ct)
    {
        var req = Req(HttpMethod.Get, $"/api/stream?room={room}&token={_token}");
        using var res = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
        res.EnsureSuccessStatusCode();
        using var reader = new StreamReader(await res.Content.ReadAsStreamAsync(ct));
        while (!ct.IsCancellationRequested && await reader.ReadLineAsync(ct) is { } line)
        {
            if (!line.StartsWith("data:")) continue;
            ChatLine? msg = null;
            try
            {
                var doc = JsonDocument.Parse(line[5..]);
                if (doc.RootElement.TryGetProperty("type", out var t) && t.GetString() == "message")
                    msg = ToLine(doc.RootElement.GetProperty("message"));
            }
            catch (JsonException) { /* hb / non-message events */ }
            if (msg is { } m) yield return m;
        }
    }

    // The composer narrates — posts `/sys <text>` (server-side owner/admin
    // gate applies; a refusal comes back as the error string).
    public async Task<string?> SaySysAsync(int room, string text, CancellationToken ct = default)
    {
        var req = Req(HttpMethod.Post, "/api/say");
        req.Content = new StringContent(JsonSerializer.Serialize(new { room, text = "/sys " + text }), Encoding.UTF8, "application/json");
        var res = await _http.SendAsync(req, ct);
        if (res.IsSuccessStatusCode) return null;
        var body = await res.Content.ReadAsStringAsync(ct);
        try { body = JsonDocument.Parse(body).RootElement.GetProperty("error").GetString() ?? body; }
        catch (JsonException) { /* raw error body */ }
        return $"{(int)res.StatusCode} {body}";
    }

    private static ChatLine ToLine(JsonElement m) => new(
        m.GetProperty("name").GetString() ?? "?",
        m.GetProperty("text").GetString() ?? "",
        m.GetProperty("kind").GetString() ?? "say");
}
