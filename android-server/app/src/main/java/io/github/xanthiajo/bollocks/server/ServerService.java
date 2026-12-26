package io.github.xanthiajo.bollocks.server;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;

/**
 * Foreground service owning the Node child — Android kills background
 * processes ruthlessly, so a persistent notification + partial wake lock
 * keep the server alive while the screen is off. The activity just
 * attaches a listener to watch; the process is owned here.
 */
public class ServerService extends Service {

    public static final int PORT = 8100;
    public static final String ACTION_STOP = "stop";
    private static final String CHANNEL = "server";
    private static final int NOTIF_ID = 42;

    /** Activity hooks — plain statics, no androidx broadcast plumbing. */
    public interface Listener {
        void onLog(String line, boolean err);
        void onState(boolean running, String detail);
    }
    public static volatile Listener listener;
    public static volatile boolean running = false;

    private Process proc;
    private volatile boolean stopped;
    private PowerManager.WakeLock wakeLock;

    @Override public IBinder onBind(Intent i) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) { stopServer(); return START_NOT_STICKY; }
        startServer();
        return START_STICKY;
    }

    private synchronized void startServer() {
        if (proc != null) return;
        stopped = false;
        goForeground();
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bollocks:server");
        wakeLock.acquire();

        new Thread(() -> {
            int fastDeaths = 0;
            String endState = "stopped";
            while (!stopped) {
                Process p;
                try {
                    emit("extracting runtime…", false);
                    ServerRuntime.ensureExtracted(this);
                    emit("starting node on :" + PORT, false);
                    p = ServerRuntime.spawn(this, PORT);
                    proc = p;
                } catch (Exception e) {
                    emit("spawn failed: " + e.getMessage(), true);
                    endState = "failed — see log";
                    break;
                }
                long t0 = System.currentTimeMillis();
                running = true;
                state(true, "running on :" + PORT);
                pump(p.getInputStream(), false);
                pump(p.getErrorStream(), true);
                try { p.waitFor(); } catch (InterruptedException ignored) {}
                running = false;
                if (stopped) break;
                int code = p.exitValue();
                // exit(0) is the server's own /api/update/pull completing —
                // the tarball is already overlaid on rt/app, so a respawn
                // picks the new code up. Crashes get the same restart, but
                // a crash-loop gives up after three sub-10s deaths.
                fastDeaths = System.currentTimeMillis() - t0 < 10_000 ? fastDeaths + 1 : 0;
                if (fastDeaths >= 3) {
                    emit("repeated early exits — giving up", true);
                    break;
                }
                emit("— process exited (" + code + "), restarting", true);
            }
            proc = null;
            running = false;
            state(false, endState);
            stopSelf();
        }, "bollocks-server").start();
    }

    private void pump(InputStream in, boolean err) {
        new Thread(() -> {
            try (BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
                for (String l; (l = r.readLine()) != null; ) emit(l, err);
            } catch (Exception ignored) {}
        }, err ? "srv-err" : "srv-out").start();
    }

    private synchronized void stopServer() {
        stopped = true;
        Process p = proc;
        proc = null;
        if (p != null) {
            p.destroy();
            try { if (!p.waitFor(2, java.util.concurrent.TimeUnit.SECONDS)) p.destroyForcibly(); }
            catch (InterruptedException ignored) { p.destroyForcibly(); }
        }
        running = false;
        state(false, "stopped");
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        stopSelf();
    }

    private void goForeground() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26)
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "BOLLOCKS server", NotificationManager.IMPORTANCE_LOW));
        Intent open = new Intent(this, MainActivity.class);
        Notification n = new Notification.Builder(this, CHANNEL)
                .setContentTitle("B.O.L.L.O.C.K.S. server running")
                .setContentText("Serving http://localhost:" + PORT)
                .setSmallIcon(android.R.drawable.stat_sys_upload)
                .setContentIntent(PendingIntent.getActivity(this, 0, open,
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
                .setOngoing(true)
                .build();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTIF_ID, n);
        }
    }

    private void emit(String line, boolean err) {
        Listener l = listener;
        if (l != null) l.onLog(line, err);
    }

    private void state(boolean on, String detail) {
        Listener l = listener;
        if (l != null) l.onState(on, detail);
    }
}
