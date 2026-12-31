package io.github.xanthiajo.bollocks;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

/**
 * Background badge refresh — the site's badge.js only polls while the
 * WebView lives, so this JobService re-asks /api/rooms/unread on the
 * JobScheduler's ~15min cadence (doze can stretch it). It replays the
 * token + per-device seen map that badge.js mirrors into prefs via
 * BOLLOCKS.syncSession — the shell keeps its own auth copy because a
 * JobService can't reach WebView localStorage. The count is "did the
 * idle rooms chatter since I last looked", not real-time — and the
 * notification updates even while the app is dead.
 *
 * Two notification paths: the silent carrier always mirrors the count
 * (that's what launchers badge from), and when a room's count has grown
 * since the previous poll a real alert fires on the "chat" channel —
 * skipped while the app is foreground (you're watching them land) and
 * on the very first poll (baseline, not news).
 */
public class BadgeJobService extends JobService {

    private static final int JOB_BADGE = 1;
    private static final long PERIOD_MS = 15 * 60 * 1000; // platform minimum

    static void schedule(Context ctx) {
        // Unguarded JobScheduler calls can kill the launch — schedule()
        // throws SecurityException/IllegalArgumentException on some ROMs
        // and the service itself can be null — so the badge job is
        // best-effort; the foreground setBadge path still works without it.
        try {
            JobScheduler js = ctx.getSystemService(JobScheduler.class);
            if (js == null) return;
            js.schedule(new JobInfo.Builder(JOB_BADGE, new ComponentName(ctx, BadgeJobService.class))
                    .setPeriodic(PERIOD_MS)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPersisted(true) // rescheduled by the system after reboot
                    .build());
        } catch (Exception ignored) { /* ROM refused the job — badge is cosmetic */ }
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        new Thread(() -> {
            try { refresh(); } catch (Exception ignored) { /* offline/server down — next period */ }
            jobFinished(params, false);
        }).start();
        return true; // work runs off the main thread
    }

    @Override
    public boolean onStopJob(JobParameters params) { return false; }

    private void refresh() throws Exception {
        SharedPreferences p = getSharedPreferences(MainActivity.PREFS, MODE_PRIVATE);
        String url = p.getString(MainActivity.KEY_URL, null);
        String token = p.getString(MainActivity.KEY_TOKEN, "");
        if (url == null || token.isEmpty()) return; // never connected / logged out

        String resp = http(url + "/api/rooms/unread", "POST", token,
                "{\"seen\":" + p.getString(MainActivity.KEY_SEEN, "{}") + "}");
        if (resp == null) return;
        JSONObject unread = new JSONObject(resp);
        int total = unread.optInt("total", 0);
        MainActivity.postBadge(this, total);

        // Diff against the previous poll — growth means messages landed
        // while the app was closed. Store first so a later failure still
        // re-baselines rather than re-alerting the same batch forever.
        JSONObject rooms = unread.optJSONObject("rooms");
        String lastJson = p.getString(MainActivity.KEY_LAST, null);
        p.edit().putString(MainActivity.KEY_LAST, rooms != null ? rooms.toString() : "{}").apply();
        if (rooms == null || lastJson == null || p.getBoolean(MainActivity.KEY_FG, false)) return;

        JSONObject last = new JSONObject(lastJson);
        List<String> grew = new ArrayList<>();
        int fresh = 0;
        for (Iterator<String> it = rooms.keys(); it.hasNext();) {
            String id = it.next();
            int delta = rooms.optInt(id) - last.optInt(id);
            if (delta > 0) { fresh += delta; grew.add(id); }
        }
        if (fresh == 0) return; // counts only shrank — user read elsewhere

        MainActivity.postAlert(this, alertText(url, token, fresh, grew));
    }

    // "3 new messages in Tavern" / "7 new messages in Tavern, Dungeon".
    // Room names cost one extra GET — fall back to bare counts if it fails.
    private String alertText(String url, String token, int fresh, List<String> grew) {
        String text = fresh + " new message" + (fresh == 1 ? "" : "s");
        JSONObject names = roomNames(url, token);
        if (names != null) {
            List<String> where = new ArrayList<>();
            for (String id : grew) where.add(names.optString(id, "a room"));
            text += " in " + String.join(", ", where);
        } else if (grew.size() > 1) {
            text += " in " + grew.size() + " rooms";
        }
        return text;
    }

    private JSONObject roomNames(String url, String token) {
        try {
            String resp = http(url + "/api/rooms", "GET", token, null);
            if (resp == null) return null;
            JSONArray rs = new JSONObject(resp).optJSONArray("rooms");
            if (rs == null) return null;
            JSONObject names = new JSONObject();
            for (int i = 0; i < rs.length(); i++) {
                JSONObject r = rs.optJSONObject(i);
                if (r != null) names.put(String.valueOf(r.optInt("id")), r.optString("name"));
            }
            return names;
        } catch (Exception e) { return null; }
    }

    private static String http(String url, String method, String token, String body) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setRequestMethod(method);
            c.setRequestProperty("Authorization", "Bearer " + token);
            c.setConnectTimeout(10000);
            c.setReadTimeout(10000);
            if (body != null) {
                c.setRequestProperty("Content-Type", "application/json");
                c.setDoOutput(true);
                try (OutputStream os = c.getOutputStream()) {
                    os.write(body.getBytes(StandardCharsets.UTF_8));
                }
            }
            if (c.getResponseCode() != 200) return null;
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            try (InputStream in = c.getInputStream()) {
                byte[] chunk = new byte[4096];
                for (int n; (n = in.read(chunk)) > 0; ) buf.write(chunk, 0, n);
            }
            return buf.toString(StandardCharsets.UTF_8);
        } catch (Exception e) { return null; }
    }
}
