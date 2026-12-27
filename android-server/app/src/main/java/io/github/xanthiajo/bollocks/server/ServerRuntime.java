package io.github.xanthiajo.bollocks.server;

import android.content.Context;
import android.content.res.AssetManager;
import android.os.Build;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Map;

/**
 * Extracts the bundled runtime (a bionic Node binary + its shared libs +
 * the app source) into the app-private dir and spawns it. Everything lives
 * under filesDir/rt — no permissions needed, Play-safe.
 *
 * Since Android 10, untrusted_app with targetSdk ≥ 29 loses the SELinux
 * `execute_no_trans` permission on app_data_file — a direct execve of the
 * extracted binary fails with error=13 (EACCES) no matter how it is
 * chmodded. `execute` (mapping/loading) is still allowed, so node is
 * spawned THROUGH the system dynamic linker: execve runs /system/bin/
 * linker64 (a system file — allowed), which then maps node from our
 * private dir — the same load path a dlopen would take.
 */
final class ServerRuntime {

    private ServerRuntime() {}

    static File rtDir(Context ctx) { return new File(ctx.getFilesDir(), "rt"); }

    /** Copy assets/node + assets/app into rt/ — only when the marker is stale. */
    static void ensureExtracted(Context ctx) throws IOException {
        File rt = rtDir(ctx);
        File marker = new File(rt, ".ver-" + BuildConfig.VERSION_NAME);
        if (marker.exists()) return;
        AssetManager am = ctx.getAssets();
        copyTree(am, "node", new File(rt, "node"));
        copyTree(am, "app", new File(rt, "app"));
        File node = new File(rt, "node/bin/node");
        node.setExecutable(true, true);
        // marker written last — a crash mid-extract retries cleanly
        marker.getParentFile().mkdirs();
        marker.createNewFile();
    }

    private static void copyTree(AssetManager am, String assetPath, File dst) throws IOException {
        String[] kids = am.list(assetPath);
        if (kids == null || kids.length == 0) {
            // leaf — copy the file itself
            dst.getParentFile().mkdirs();
            try (InputStream in = am.open(assetPath); OutputStream out = new FileOutputStream(dst)) {
                byte[] buf = new byte[65536];
                for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            }
            dst.setExecutable(true, false);
            return;
        }
        dst.mkdirs();
        for (String k : kids) copyTree(am, assetPath + "/" + k, new File(dst, k));
    }

    /** rt/cacerts.pem = concatenation of the device's system trust store —
        Android ships hashed per-cert files, OpenSSL wants a bundle file. */
    private static File writeCaBundle(File rt) {
        File src = new File("/system/etc/security/cacerts").isDirectory()
                ? new File("/system/etc/security/cacerts")
                : new File("/apex/com.android.conscrypt/cacerts");
        if (!src.isDirectory()) return null;
        File out = new File(rt, "cacerts.pem");
        try (OutputStream o = new FileOutputStream(out)) {
            byte[] buf = new byte[16384];
            for (File f : src.listFiles()) {
                if (!f.isFile()) continue;
                try (InputStream in = new FileInputStream(f)) {
                    for (int n; (n = in.read(buf)) > 0; ) o.write(buf, 0, n);
                }
            }
        } catch (IOException e) { return null; }
        return out;
    }

    /** Spawn node running the bundled app source; env mirrors a normal host. */
    static Process spawn(Context ctx, int port) throws IOException {
        File rt = rtDir(ctx);
        File node = new File(rt, "node/bin/node");
        File appDir = new File(rt, "app");
        File data = new File(rt, "data");
        File tmp = new File(rt, "tmp");
        data.mkdirs(); tmp.mkdirs();

        // spawn via the dynamic linker — see class javadoc (error=13 on
        // direct exec of app-private files, targetSdk ≥ 29).
        String linker = Build.SUPPORTED_64_BIT_ABIS.length > 0 ? "/system/bin/linker64" : "/system/bin/linker";
        ProcessBuilder pb = new ProcessBuilder(linker, node.getAbsolutePath(), "src/server.js");
        pb.directory(appDir);
        Map<String, String> env = pb.environment();
        // The Termux build has no compiled-in CA store — without one every
        // TLS fetch fails (UNABLE_TO_GET_ISSUER_CERT_LOCALLY), which breaks
        // the server's own update check/pull. Concatenate Android's hashed
        // system certs into a PEM bundle and point node at it. Rewritten
        // each spawn so OS cert changes are picked up.
        File ca = writeCaBundle(rt);
        if (ca != null) env.put("SSL_CERT_FILE", ca.getAbsolutePath());
        env.put("HOME", rt.getAbsolutePath());
        env.put("TMPDIR", tmp.getAbsolutePath());
        env.put("LD_LIBRARY_PATH", new File(rt, "node/lib").getAbsolutePath());
        env.put("PATH", new File(rt, "node/bin").getAbsolutePath());
        env.put("PORT", String.valueOf(port));
        env.put("BOLLOCKS_DATA", data.getAbsolutePath());
        env.put("BOLLOCKS_NO_OPEN", "1"); // the app's own button opens the browser
        env.put("GIT_SHA", BuildConfig.GIT_SHA);
        return pb.start();
    }
}
