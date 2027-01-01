package io.github.xanthiajo.bollocks;

import android.app.NotificationManager;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;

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
 * Two notification shapes: the silent carrier mirrors the total count
 * (that's what launchers badge from — it doubles as the group summary),
 * and one child per room with unread mail rides under it on the "chat"
 * channel. Children update silently while their count holds, re-ping
 * when it grows, and each can be swiped away or tapped open on its room.
 * A swipe (DismissReceiver) or app-open (onResume) acknowledges a room
 * at its current count — it returns only when it grows past that, and
 * the summary rides the same rule so a wiped tray stays wiped.
 * Children don't post while the app is foreground (you're watching them
 * land) and the first poll is baseline state, not news.
 */
public class BadgeJobService extends JobService {

    private static final int JOB_BADGE = 1;
    private static final long PERIOD_MS = 15 * 60 * 1000; // platform minimum

    static void schedule(Context ctx) {
        // Unguarded JobScheduler calls can kill the launch — schedule()
        // throws SecurityException/IllegalArgumentException on some ROMs
        // (a missing manifest permission is one) and the service itself
        // can be null — so the badge job is best-effort; the foreground
        // setBadge path still works without it. Failures are logged, not
        // rethrown — a swallowed SecurityException once hid a dead job.
        try {
            JobScheduler js = ctx.getSystemService(JobScheduler.class);
            if (js == null) return;
            int r = js.schedule(new JobInfo.Builder(JOB_BADGE, new ComponentName(ctx, BadgeJobService.class))
                    .setPeriodic(PERIOD_MS)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPersisted(true) // rescheduled by the system after reboot
                    .build());
            if (r != JobScheduler.RESULT_SUCCESS)
                Log.e("BadgeJobService", "schedule refused: " + r);
        } catch (Exception e) { Log.e("BadgeJobService", "schedule failed", e); }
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
        JSONObject rooms = unread.optJSONObject("rooms");
        String lastJson = p.getString(MainActivity.KEY_LAST, null);
        p.edit().putString(MainActivity.KEY_LAST, rooms != null ? rooms.toString() : "{}").apply();

        // A room read anywhere drops to 0 — cancel its child and clear
        // the acknowledgment so it notifies fresh next time.
        NotificationManager nm = getSystemService(NotificationManager.class);
        JSONObject ack = new JSONObject(p.getString(MainActivity.KEY_ACK, "{}"));
        for (Iterator<String> it = ack.keys(); it.hasNext();) {
            String id = it.next();
            if (rooms == null || rooms.optInt(id) <= 0) {
                nm.cancel(MainActivity.NOTIF_ROOM_BASE + Integer.parseInt(id));
                it.remove();
            }
        }

        // The summary rides the same acknowledgment as the children:
        // every room at-or-below its acknowledged count means the tray
        // stays empty — it returns when a room grows past its ack.
        // A missing rooms map can't be judged, so the old unconditional
        // carrier stands in that case. Exactly one fresh room → the
        // summary names it, so the collapsed tray says where the mail is.
        boolean fresh = total > 0;
        String freshRoom = null;
        int freshCount = 0, freshRooms = 0;
        if (rooms != null) {
            fresh = false;
            for (Iterator<String> it = rooms.keys(); it.hasNext();) {
                String id = it.next();
                int c = rooms.optInt(id);
                if (c > ack.optInt(id)) { fresh = true; freshRooms++; freshRoom = id; freshCount = c; }
            }
        }
        JSONObject names = fresh ? roomNames(url, token) : null; // one GET, shared with the children
        String singleName = freshRooms == 1 && names != null ? names.optString(freshRoom, "") : null;
        if (singleName != null && singleName.isEmpty()) singleName = null;
        MainActivity.postBadge(this, fresh ? total : 0, singleName, freshCount);

        // Per-room children — the unread map IS the tray.
        if (rooms != null && !p.getBoolean(MainActivity.KEY_FG, false)) {
            JSONObject last = lastJson != null ? new JSONObject(lastJson) : new JSONObject();
            for (Iterator<String> it = rooms.keys(); it.hasNext();) {
                String id = it.next();
                int count = rooms.optInt(id);
                int notif = MainActivity.NOTIF_ROOM_BASE + Integer.parseInt(id);
                if (count <= 0) { nm.cancel(notif); ack.remove(id); continue; }
                if (count <= ack.optInt(id)) continue; // acknowledged — stays gone until growth
                // First poll is baseline state, not news — silent update.
                boolean grew = lastJson != null && count > last.optInt(id);
                MainActivity.postRoom(this, Integer.parseInt(id), count,
                        names != null ? names.optString(id, null) : null, grew);
            }
        }
        p.edit().putString(MainActivity.KEY_ACK, ack.toString()).apply();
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
