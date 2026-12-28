package io.github.xanthiajo.bollocks.server;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.net.Inet4Address;
import java.net.NetworkInterface;
import java.util.Collections;

/**
 * The phone hosts the chat: a foreground service runs the bundled Node
 * server, and this screen is its console — status dot, LAN URL, live log
 * tail, Start/Stop and Open-in-browser. Same idea as the desktop shell,
 * zero androidx, code-built UI in the app's dark palette.
 */
public class MainActivity extends Activity implements ServerService.Listener {

    // mirrors public/css/layout.css :root tokens
    private static final int BG = Color.rgb(0x1a, 0x1b, 0x1e);
    private static final int SURFACE = Color.rgb(0x14, 0x15, 0x17);
    private static final int DEEP = Color.rgb(0x0d, 0x0e, 0x10);
    private static final int TEXT = Color.rgb(0xdd, 0xdd, 0xdd);
    private static final int MUTED = Color.rgb(0x99, 0xaa, 0xbb);
    private static final int FAINT = Color.rgb(0x55, 0x66, 0x77);
    private static final int AI = Color.rgb(0x77, 0xaa, 0xcc);
    private static final int OK = Color.rgb(0x4a, 0x7c, 0x3a);
    private static final int ERR = Color.rgb(0xff, 0x72, 0x85);
    private static final int AMBER = Color.rgb(0xc9, 0xa2, 0x27);
    private static final int MAX_LINES = 400;
    private static final int REQ_BACKUP_TREE = 7;
    private static final int REQ_RESTORE_ZIP = 8;

    private View dot;
    private TextView status, url, log;
    private ScrollView scroll;
    private Button startStop, openBtn;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        buildUi();
        ServerService.listener = this;
        if (Build.VERSION.SDK_INT >= 33)
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        refresh();
        checkForUpdate(false);
    }

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    private void buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(BG);

        LinearLayout head = new LinearLayout(this);
        head.setOrientation(LinearLayout.VERTICAL);
        head.setPadding(dp(14), dp(12), dp(14), dp(12));
        head.setBackgroundColor(SURFACE);

        LinearLayout row1 = new LinearLayout(this);
        row1.setOrientation(LinearLayout.HORIZONTAL);
        row1.setGravity(android.view.Gravity.CENTER_VERTICAL);
        dot = new View(this);
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.OVAL);
        g.setColor(AMBER);
        dot.setBackground(g);
        LinearLayout.LayoutParams dotP = new LinearLayout.LayoutParams(dp(10), dp(10));
        dotP.setMargins(0, 0, dp(8), 0);
        row1.addView(dot, dotP);
        TextView title = new TextView(this);
        title.setText("B.O.L.L.O.C.K.S. server");
        title.setTextColor(TEXT);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setTextSize(16);
        row1.addView(title);
        status = new TextView(this);
        status.setTextColor(MUTED);
        status.setPadding(dp(10), 0, 0, 0);
        row1.addView(status);
        head.addView(row1);

        LinearLayout row2 = new LinearLayout(this);
        row2.setOrientation(LinearLayout.HORIZONTAL);
        row2.setGravity(android.view.Gravity.CENTER_VERTICAL);
        url = new TextView(this);
        url.setTextColor(AI);
        url.setTextSize(13);
        row2.addView(url, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        startStop = new Button(this);
        openBtn = new Button(this);
        openBtn.setText("Open");
        Button updBtn = new Button(this);
        updBtn.setText("Update");
        startStop.setOnClickListener(v -> toggle());
        openBtn.setOnClickListener(v -> openBrowser());
        updBtn.setOnClickListener(v -> checkForUpdate(true));
        row2.addView(startStop);
        row2.addView(openBtn);
        row2.addView(updBtn);
        head.addView(row2);

        LinearLayout row3 = new LinearLayout(this);
        row3.setOrientation(LinearLayout.HORIZONTAL);
        Button backupBtn = new Button(this);
        backupBtn.setText("Backup");
        Button restoreBtn = new Button(this);
        restoreBtn.setText("Restore");
        backupBtn.setOnClickListener(v -> backup());
        restoreBtn.setOnClickListener(v -> restore());
        row3.addView(backupBtn);
        row3.addView(restoreBtn);
        head.addView(row3);
        root.addView(head);

        scroll = new ScrollView(this);
        scroll.setBackgroundColor(DEEP);
        log = new TextView(this);
        log.setTypeface(Typeface.MONOSPACE);
        log.setTextSize(11);
        log.setTextColor(TEXT);
        log.setPadding(dp(8), dp(8), dp(8), dp(8));
        scroll.addView(log);
        root.addView(scroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));

        setContentView(root);
    }

    private void toggle() {
        Intent i = new Intent(this, ServerService.class);
        if (ServerService.running) {
            i.setAction(ServerService.ACTION_STOP);
            startService(i);
        } else {
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(i); else startService(i);
            setStatus("starting…", AMBER);
        }
    }

    private void openBrowser() {
        String lan = lanUrl();
        if (lan == null) return;
        try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(lan))); } catch (Exception ignored) {}
    }

    // The console's own updater: checks GitHub for a newer
    // bollocks-server-*-android.apk. On launch this only reports; the
    // Update button downloads + fires the install prompt. (The server
    // code inside updates separately via the site's update popover —
    // the tarball overlay lands and ServerService respawns node.)
    private void checkForUpdate(boolean install) {
        onLog("checking for app update…", false);
        ApkUpdate.checkLatest(hit -> runOnUiThread(() -> {
            if (hit == null) { if (install) onLog("app is up to date (" + BuildConfig.VERSION_NAME + ")", false); return; }
            if (install) { ApkUpdate.install(this, hit[1]); return; }
            onLog("app update available: " + hit[0] + " — tap Update", false);
        }));
    }

    // Backup/restore of rt/data via SAF — see Backup.java. Both refuse
    // while the server runs: copying a live SQLite db can tear, and a
    // restore under a running server would be overwritten from memory.
    private void backup() {
        if (ServerService.running) { onLog("stop the server first — a live backup can tear the database", false); return; }
        try {
            startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), REQ_BACKUP_TREE);
        } catch (Exception e) { onLog("no file picker on this device: " + e.getMessage(), true); }
    }

    private void restore() {
        if (ServerService.running) { onLog("stop the server first — restoring under a running server corrupts it", false); return; }
        try {
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("*/*"); // some pickers don't recognise application/zip and grey the file out
            i.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/zip", "application/octet-stream"});
            startActivityForResult(i, REQ_RESTORE_ZIP);
        } catch (Exception e) { onLog("no file picker on this device: " + e.getMessage(), true); }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (res != RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData();
        if (req == REQ_BACKUP_TREE) {
            onLog("writing backup…", false);
            new Thread(() -> {
                try { Backup.exportTree(this, uri, line -> runOnUiThread(() -> onLog(line, false))); }
                catch (Exception e) { runOnUiThread(() -> onLog("backup failed: " + e.getMessage(), true)); }
            }).start();
        } else if (req == REQ_RESTORE_ZIP) {
            onLog("restoring…", false);
            new Thread(() -> {
                try { Backup.importZip(this, uri, line -> runOnUiThread(() -> onLog(line, false))); }
                catch (Exception e) { runOnUiThread(() -> onLog("restore failed: " + e.getMessage(), true)); }
            }).start();
        }
    }

    private String lanUrl() {
        String ip = lanIp();
        return ip == null ? null : "http://" + ip + ":" + ServerService.PORT;
    }

    private static String lanIp() {
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (java.net.InetAddress a : Collections.list(ni.getInetAddresses()))
                    if (a instanceof Inet4Address && a.isSiteLocalAddress()) return a.getHostAddress();
            }
        } catch (Exception ignored) {}
        return null;
    }

    private void setStatus(String text, int color) {
        status.setText(text);
        ((GradientDrawable) dot.getBackground()).setColor(color);
        String lan = lanUrl();
        url.setText(lan != null ? lan : "");
    }

    private void refresh() {
        if (ServerService.running) setStatus("running", OK); else setStatus("stopped", ERR);
        String lan = lanUrl();
        url.setText(lan != null ? lan : "http://localhost:" + ServerService.PORT);
        startStop.setText(ServerService.running ? "Stop" : "Start");
    }

    @Override
    public void onLog(String line, boolean err) {
        runOnUiThread(() -> {
            String text = log.getText().toString();
            String[] lines = text.isEmpty() ? new String[0] : text.split("\n");
            if (lines.length >= MAX_LINES)
                text = text.substring(text.indexOf('\n') + 1);
            log.append((text.isEmpty() ? "" : "\n") + line);
            scroll.post(() -> scroll.fullScroll(View.FOCUS_DOWN));
        });
    }

    @Override
    public void onState(boolean on, String detail) {
        runOnUiThread(() -> {
            setStatus(detail, on ? OK : ERR);
            startStop.setText(on ? "Stop" : "Start");
        });
    }

    @Override
    protected void onDestroy() {
        if (ServerService.listener == this) ServerService.listener = null;
        super.onDestroy();
    }
}
