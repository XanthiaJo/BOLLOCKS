package io.github.xanthiajo.bollocks;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Background badge refresh — the site's badge.js only polls while the
 * WebView lives, so this JobService re-asks /api/rooms/unread on the
 * JobScheduler's ~15min cadence (doze can stretch it). It replays the
 * token + per-device seen map that badge.js mirrors into prefs via
 * BOLLOCKS.syncSession — the shell keeps its own auth copy because a
 * JobService can't reach WebView localStorage. The count is "did the
 * idle rooms chatter since I last looked", not real-time — and the
 * notification updates even while the app is dead.
 */
public class BadgeJobService extends JobService {

    private static final int JOB_BADGE = 1;
    private static final long PERIOD_MS = 15 * 60 * 1000; // platform minimum

    static void schedule(Context ctx) {
        JobScheduler js = ctx.getSystemService(JobScheduler.class);
        js.schedule(new JobInfo.Builder(JOB_BADGE, new ComponentName(ctx, BadgeJobService.class))
                .setPeriodic(PERIOD_MS)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true) // rescheduled by the system after reboot
                .build());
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

        HttpURLConnection c = (HttpURLConnection) new URL(url + "/api/rooms/unread").openConnection();
        c.setRequestMethod("POST");
        c.setRequestProperty("Content-Type", "application/json");
        c.setRequestProperty("Authorization", "Bearer " + token);
        c.setConnectTimeout(10000);
        c.setReadTimeout(10000);
        c.setDoOutput(true);
        byte[] body = ("{\"seen\":" + p.getString(MainActivity.KEY_SEEN, "{}") + "}").getBytes(StandardCharsets.UTF_8);
        try (OutputStream os = c.getOutputStream()) { os.write(body); }
        if (c.getResponseCode() != 200) return;

        java.io.ByteArrayOutputStream buf = new java.io.ByteArrayOutputStream();
        try (java.io.InputStream in = c.getInputStream()) {
            byte[] chunk = new byte[4096];
            for (int n; (n = in.read(chunk)) > 0; ) buf.write(chunk, 0, n);
        }
        int total = new JSONObject(buf.toString(StandardCharsets.UTF_8)).optInt("total", 0);
        MainActivity.postBadge(this, total);
    }
}
