package io.github.xanthiajo.bollocks.server;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.function.Consumer;

/**
 * Checks GitHub for a newer bollocks-server-*-android.apk release asset,
 * downloads it, and hands it to the package installer. The install only
 * goes through when the new APK carries this build's signing key — an
 * asset built by a different keystore is refused by the installer.
 */
final class ApkUpdate {

    private ApkUpdate() {}

    /** Latest stable release → [tag, apk url] if it beats VERSION_NAME and
        ships a server APK, else null. Always calls back, on a worker. */
    static void checkLatest(Consumer<String[]> cb) {
        new Thread(() -> {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(
                        "https://api.github.com/repos/XanthiaJo/BOLLOCKS/releases/latest").openConnection();
                c.setRequestProperty("Accept", "application/vnd.github+json");
                c.setRequestProperty("User-Agent", "BOLLOCKS");
                if (c.getResponseCode() != 200) { cb.accept(null); return; }
                JSONObject r = new JSONObject(readAll(c.getInputStream()));
                c.disconnect();
                String tag = r.getString("tag_name");
                if (!newer(tag, BuildConfig.VERSION_NAME)) { cb.accept(null); return; }
                JSONArray assets = r.getJSONArray("assets");
                for (int i = 0; i < assets.length(); i++) {
                    JSONObject a = assets.getJSONObject(i);
                    if (a.getString("name").matches("bollocks-server-.+-android\\.apk")) {
                        cb.accept(new String[]{tag, a.getString("browser_download_url")});
                        return;
                    }
                }
                cb.accept(null);
            } catch (Exception e) {
                cb.accept(null);
            }
        }, "apk-check").start();
    }

    /** vX.Y.Z(-beta.N) vs X.Y.Z — numeric field compare. */
    private static boolean newer(String tag, String ver) {
        String[] a = tag.replaceFirst("^v", "").split("[.-]");
        String[] b = ver.split("[.-]");
        for (int i = 0; i < Math.max(a.length, b.length); i++) {
            int x = i < a.length && a[i].matches("\\d+") ? Integer.parseInt(a[i]) : 0;
            int y = i < b.length && b[i].matches("\\d+") ? Integer.parseInt(b[i]) : 0;
            if (x != y) return x > y;
        }
        return false;
    }

    /** Download url → filesDir/updates/, then fire the install intent. */
    static void install(Activity act, String url) {
        toast(act, "Downloading update…");
        new Thread(() -> {
            try {
                File dir = new File(act.getFilesDir(), "updates");
                dir.mkdirs();
                File apk = new File(dir, "bollocks-server.apk");
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setRequestProperty("User-Agent", "BOLLOCKS");
                c.setInstanceFollowRedirects(true);
                if (c.getResponseCode() >= 400) throw new IllegalStateException("HTTP " + c.getResponseCode());
                try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(apk)) {
                    byte[] buf = new byte[65536];
                    for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
                }
                c.disconnect();
                act.runOnUiThread(() -> launchInstaller(act, apk));
            } catch (Exception e) {
                toast(act, "download failed: " + e.getMessage());
            }
        }, "apk-update").start();
    }

    private static void launchInstaller(Context ctx, File apk) {
        // API 26+: the app needs its unknown-sources toggle before it may
        // trigger installs — send the user to that settings page once; the
        // next tap gets the real install prompt.
        if (Build.VERSION.SDK_INT >= 26 && !ctx.getPackageManager().canRequestPackageInstalls()) {
            toast(ctx, "Allow BOLLOCKS server to install updates, then tap again");
            ctx.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + ctx.getPackageName())));
            return;
        }
        Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".apkfiles", apk);
        ctx.startActivity(new Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK));
    }

    private static String readAll(InputStream in) throws Exception {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    private static void toast(Context ctx, String msg) {
        if (ctx instanceof Activity) ((Activity) ctx).runOnUiThread(
                () -> Toast.makeText(ctx, msg, Toast.LENGTH_LONG).show());
        else Toast.makeText(ctx, msg, Toast.LENGTH_LONG).show();
    }
}
