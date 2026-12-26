package io.github.xanthiajo.bollocks;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Downloads an APK release asset and hands it to the package installer.
 * The install only goes through when the new APK carries this build's
 * signing key — an asset built by a different keystore (e.g. a CI release
 * over a locally-sideloaded debug build) is refused by the installer.
 */
final class ApkUpdate {

    private ApkUpdate() {}

    /** Called from the WebView JS bridge — hop to a worker for the network. */
    static void install(Activity act, String url) {
        toast(act, "Downloading update…");
        new Thread(() -> {
            try {
                File dir = new File(act.getFilesDir(), "updates");
                dir.mkdirs();
                File apk = new File(dir, "bollocks.apk");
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

    private static void launchInstaller(Activity act, File apk) {
        // API 26+: the app needs its unknown-sources toggle before it may
        // trigger installs — send the user to that settings page once; the
        // next tap gets the real install prompt.
        if (Build.VERSION.SDK_INT >= 26 && !act.getPackageManager().canRequestPackageInstalls()) {
            toast(act, "Allow BOLLOCKS to install updates, then tap again");
            act.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + act.getPackageName())));
            return;
        }
        Uri uri = FileProvider.getUriForFile(act, act.getPackageName() + ".apkfiles", apk);
        act.startActivity(new Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK));
    }

    private static void toast(Activity act, String msg) {
        act.runOnUiThread(() -> Toast.makeText(act, msg, Toast.LENGTH_LONG).show());
    }
}
