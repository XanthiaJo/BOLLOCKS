package io.github.xanthiajo.bollocks;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;

/**
 * BOLLOCKS is a WebView shell around a self-hosted server. The server
 * address is entered once (SharedPreferences), then the app is just a
 * fullscreen browser: login, chat, SSE, file upload — all the site's own UI.
 * LAN/plain-HTTP is expected (usesCleartextTraffic in the manifest) and
 * self-signed certs are accepted — this is a personal wrapper, not a store app.
 */
public class MainActivity extends Activity {

    static final String PREFS = "bollocks";
    static final String KEY_URL = "server_url";
    private static final String KEY_URLS = "server_urls"; // newline-joined recents, most-recent-first
    static final String KEY_TOKEN = "badge_token"; // badge.js mirrors its session for the job
    static final String KEY_SEEN = "badge_seen";   // and the per-device mp_seen read-map
    static final String KEY_LAST = "badge_last";   // last poll's unread map — the job diffs against it
    static final String KEY_FG = "app_fg";         // job skips its alert while the app is on screen
    private static final int MAX_RECENTS = 5;
    private static final int REQ_FILE = 1;
    private static final int REQ_PERMS = 2;
    private static final int REQ_NOTIFY = 3;
    private static final String CHAN_UNREAD = "unread";
    private static final String CHAN_ALERT = "chat";
    private static final int NOTIF_UNREAD = 1;
    private static final int NOTIF_ALERT = 2;

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private PermissionRequest pendingPerm;
    private int pendingBadge = -1;
    private boolean notifyAsked; // ask once — the page polls setBadge every minute

    private SharedPreferences prefs() { return getSharedPreferences(PREFS, MODE_PRIVATE); }
    private int dp(int v) { return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()); }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true);
        String url = prefs().getString(KEY_URL, null);
        if (url != null && recents().isEmpty()) remember(url); // migrate the single saved address
        if (url == null) showSetup(null); else showWeb(url);
    }

    private List<String> recents() {
        List<String> out = new ArrayList<>();
        for (String u : prefs().getString(KEY_URLS, "").split("\n"))
            if (!u.isEmpty() && !out.contains(u)) out.add(u);
        return out;
    }

    private void saveRecents(List<String> rs) {
        StringBuilder sb = new StringBuilder();
        for (String u : rs) { if (sb.length() > 0) sb.append('\n'); sb.append(u); }
        prefs().edit().putString(KEY_URLS, sb.toString()).apply();
    }

    private void remember(String url) {
        List<String> rs = recents();
        rs.remove(url);
        rs.add(0, url);
        while (rs.size() > MAX_RECENTS) rs.remove(rs.size() - 1);
        saveRecents(rs);
    }

    // The one place a server gets connected to — stores it as current
    // and bumps it to the top of the recents list.
    private void connect(String url) {
        url = normalize(url);
        prefs().edit().putString(KEY_URL, url).apply();
        remember(url);
        showWeb(url);
    }

    // --- Setup screen: first run, unreachable server, or "Change server" ---

    private void showSetup(String error) {
        int pad = dp(24);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        box.setPadding(pad, dp(48), pad, pad);

        TextView title = new TextView(this);
        title.setText("BOLLOCKS server");
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        title.setGravity(Gravity.CENTER);
        box.addView(title, new LinearLayout.LayoutParams(-1, -2));

        TextView hint = new TextView(this);
        hint.setText("Address of your BOLLOCKS server — the host:port it listens on.");
        hint.setGravity(Gravity.CENTER);
        hint.setPadding(0, dp(8), 0, dp(16));
        box.addView(hint, new LinearLayout.LayoutParams(-1, -2));

        if (error != null) {
            TextView err = new TextView(this);
            err.setText(error);
            err.setTextColor(0xFFFF7A7A);
            err.setGravity(Gravity.CENTER);
            err.setPadding(0, 0, 0, dp(8));
            box.addView(err, new LinearLayout.LayoutParams(-1, -2));
        }

        EditText input = new EditText(this);
        input.setHint("http://192.168.0.92:8100");
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setSingleLine();
        input.setText(prefs().getString(KEY_URL, ""));
        input.setSelection(input.getText().length());
        box.addView(input, new LinearLayout.LayoutParams(-1, -2));

        Button go = new Button(this);
        go.setText("Connect");
        LinearLayout.LayoutParams gp = new LinearLayout.LayoutParams(-2, -2);
        gp.topMargin = dp(16);
        box.addView(go, gp);
        go.setOnClickListener(v -> {
            String u = input.getText().toString().trim();
            if (u.isEmpty()) { input.setError("Enter the server address"); return; }
            connect(u);
        });

        // Recent servers — one tap connects (the WebView's localStorage is
        // per-origin, so a server you logged into before stays logged in).
        // Long-press removes an entry.
        List<String> rs = recents();
        if (!rs.isEmpty()) {
            TextView label = new TextView(this);
            label.setText("Recent — tap to connect, long-press to remove");
            label.setPadding(0, dp(20), 0, dp(4));
            box.addView(label, new LinearLayout.LayoutParams(-1, -2));
            for (String u : rs) {
                TextView item = new TextView(this);
                item.setText(u);
                item.setPadding(dp(12), dp(6), dp(12), dp(6));
                box.addView(item, new LinearLayout.LayoutParams(-1, -2));
                item.setOnClickListener(v -> connect(u));
                item.setOnLongClickListener(v -> {
                    rs.remove(u);
                    saveRecents(rs);
                    showSetup(error);
                    return true;
                });
            }
        }

        // "Back" only exists when there is something to go back to.
        String saved = prefs().getString(KEY_URL, null);
        if (saved != null) {
            TextView back = new TextView(this);
            back.setText("← back to " + saved);
            back.setPadding(0, dp(20), 0, 0);
            box.addView(back, new LinearLayout.LayoutParams(-2, -2));
            back.setOnClickListener(v -> connect(saved));
        }

        setContentView(box);
    }

    private static String normalize(String url) {
        if (!url.contains("://")) url = "http://" + url;
        while (url.endsWith("/")) url = url.substring(0, url.length() - 1);
        return url;
    }

    // --- WebView ---

    private void showWeb(String url) {
        // Idempotent — replaces the pending job; covers both a fresh
        // connect() and a saved-server cold start.
        BadgeJobService.schedule(this);
        FrameLayout root = new FrameLayout(this);

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true); // session token lives in localStorage
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(web, true);

        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        // Shell options live in the site's own nav (a gear icon left of the
        // account icon) — the page calls these via window.BOLLOCKS.
        web.addJavascriptInterface(new Object() {
            @android.webkit.JavascriptInterface
            public void changeServer() { runOnUiThread(() -> showSetup(null)); }

            @android.webkit.JavascriptInterface
            public void reload() { runOnUiThread(() -> web.reload()); }

            // The update popover offers an "Update app" action when a
            // release newer than this build ships a client APK — it hands
            // us the asset's download url.
            @android.webkit.JavascriptInterface
            public String apkVersion() { return BuildConfig.VERSION_NAME; }

            @android.webkit.JavascriptInterface
            public void updateApk(String url) { ApkUpdate.install(MainActivity.this, url); }

            // badge.js calls this with the unread total — Android has no
            // icon-badge API (navigator.setAppBadge is a WebView no-op), so
            // the count rides on a silent notification; launchers mirror
            // active notifications onto the icon.
            @android.webkit.JavascriptInterface
            public void setBadge(double n) { runOnUiThread(() -> postBadge(MainActivity.this, (int) n)); }

            // badge.js mirrors the session token + mp_seen map so the
            // background job can ask /api/rooms/unread while the page is dead.
            @android.webkit.JavascriptInterface
            public void syncSession(String token, String seenJson) {
                prefs().edit().putString(KEY_TOKEN, token).putString(KEY_SEEN, seenJson).apply();
            }
        }, "BOLLOCKS");
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));

        setContentView(root);
        web.loadUrl(url);
    }

    // n>0 posts/updates the carrier notification (badge count on supporting
    // launchers — Pixel, Samsung); n<=0 cancels it. Static so the background
    // BadgeJobService posts the same way while the activity is dead.
    static void postBadge(Context ctx, int n) {
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (n <= 0) { nm.cancel(NOTIF_UNREAD); return; } // cancelling needs no permission
        if (Build.VERSION.SDK_INT >= 33 &&
                ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            if (ctx instanceof MainActivity) ((MainActivity) ctx).askNotify(n);
            return;
        }
        postBadgeNotif(ctx, nm, n);
    }

    private void askNotify(int n) {
        if (!notifyAsked) {
            notifyAsked = true;
            pendingBadge = n;
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFY);
        }
    }

    private static void postBadgeNotif(Context ctx, NotificationManager nm, int n) {
        try {
            nm.createNotificationChannel(new NotificationChannel(
                    CHAN_UNREAD, "Unread messages", NotificationManager.IMPORTANCE_LOW));
            Notification notif = new Notification.Builder(ctx, CHAN_UNREAD)
                    .setSmallIcon(R.mipmap.ic_launcher)
                    .setContentTitle("BOLLOCKS")
                    .setContentText(n + " unread message" + (n == 1 ? "" : "s"))
                    .setNumber(n)
                    .setOnlyAlertOnce(true)
                    .setShowWhen(false)
                    .setContentIntent(PendingIntent.getActivity(ctx, 0,
                            new Intent(ctx, MainActivity.class),
                            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
                    .build();
            nm.notify(NOTIF_UNREAD, notif);
        } catch (Exception ignored) { /* badge is cosmetic — never crash the shell */ }
    }

    // A real heads-up (channel default: sound) fired by BadgeJobService
    // when the unread count grows between polls — "messages landed".
    // No setNumber: some launchers sum numbers across notifications and
    // the silent carrier already owns the count.
    static void postAlert(Context ctx, String text) {
        if (Build.VERSION.SDK_INT >= 33 &&
                ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            return; // a JobService can't ask — the next foreground setBadge will
        try {
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            nm.createNotificationChannel(new NotificationChannel(
                    CHAN_ALERT, "New messages", NotificationManager.IMPORTANCE_DEFAULT));
            nm.notify(NOTIF_ALERT, new Notification.Builder(ctx, CHAN_ALERT)
                    .setSmallIcon(R.mipmap.ic_launcher)
                    .setContentTitle("BOLLOCKS")
                    .setContentText(text)
                    .setAutoCancel(true)
                    .setContentIntent(PendingIntent.getActivity(ctx, 1,
                            new Intent(ctx, MainActivity.class),
                            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
                    .build());
        } catch (Exception ignored) { /* badge is cosmetic — never crash the shell */ }
    }

    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            return false; // every link stays inside the shell
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
            if (req.isForMainFrame())
                showSetup("Can't reach " + prefs().getString(KEY_URL, "the server"));
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.proceed(); // self-signed on LAN is fine for a personal shell
        }
    }

    private class Chrome extends WebChromeClient {
        // <input type=file> — avatar upload, card import.
        @Override
        public boolean onShowFileChooser(WebView wv, ValueCallback<Uri[]> cb, FileChooserParams params) {
            fileCallback = cb;
            Intent i = new Intent(Intent.ACTION_GET_CONTENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("*/*");
            startActivityForResult(Intent.createChooser(i, "Select file"), REQ_FILE);
            return true;
        }

        // getUserMedia — dictation mic, avatar camera. The page asks the
        // WebView; Android makes the app hold the runtime permission first.
        @Override
        public void onPermissionRequest(PermissionRequest req) {
            List<String> need = new ArrayList<>();
            for (String res : req.getResources()) {
                if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res) &&
                        checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED)
                    need.add(Manifest.permission.RECORD_AUDIO);
                if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res) &&
                        checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED)
                    need.add(Manifest.permission.CAMERA);
            }
            if (!need.isEmpty()) {
                pendingPerm = req;
                requestPermissions(need.toArray(new String[0]), REQ_PERMS);
                return;
            }
            req.grant(req.getResources());
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == REQ_FILE && fileCallback != null) {
            Uri[] uris = null;
            if (res == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null) {
                    uris = new Uri[clip.getItemCount()];
                    for (int i = 0; i < clip.getItemCount(); i++) uris[i] = clip.getItemAt(i).getUri();
                } else if (data.getData() != null) {
                    uris = new Uri[]{data.getData()};
                }
            }
            fileCallback.onReceiveValue(uris);
            fileCallback = null;
        }
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] results) {
        super.onRequestPermissionsResult(req, perms, results);
        if (req == REQ_PERMS && pendingPerm != null) {
            // Grant whatever the page asked for; Android-permission-less
            // resources just produce no frames, which is acceptable.
            pendingPerm.grant(pendingPerm.getResources());
            pendingPerm = null;
        }
        if (req == REQ_NOTIFY && pendingBadge >= 0) {
            int n = pendingBadge;
            pendingBadge = -1;
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
                postBadge(this, n);
        }
    }

    // While the app is on screen the user watches messages land live —
    // the job still recounts but skips its "new messages" alert.
    @Override
    protected void onResume() {
        super.onResume();
        prefs().edit().putBoolean(KEY_FG, true).apply();
        // Opening the app acknowledges everything outstanding — wipe both
        // notifications. The unread carrier re-syncs from the page's own
        // setBadge poll within a minute; the alert stays gone until the
        // count grows again.
        getSystemService(NotificationManager.class).cancelAll();
    }

    @Override
    protected void onPause() {
        super.onPause();
        prefs().edit().putBoolean(KEY_FG, false).apply();
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
