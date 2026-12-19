package io.github.xanthiajo.bollocks.server;

import android.content.Context;
import android.content.res.AssetManager;
import android.os.Build;
import android.system.Os;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Map;

/**
 * Extracts the bundled runtime (a bionic Node binary + its shared libs +
 * the app source) into the app-private dir and spawns it. Everything lives
 * under filesDir/rt — no permissions needed, Play-safe, and exec is allowed
 * because the dir belongs to this app's uid.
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

    /** Spawn node running the bundled app source; env mirrors a normal host. */
    static Process spawn(Context ctx, int port) throws IOException {
        File rt = rtDir(ctx);
        File node = new File(rt, "node/bin/node");
        File appDir = new File(rt, "app");
        File data = new File(rt, "data");
        File tmp = new File(rt, "tmp");
        data.mkdirs(); tmp.mkdirs();

        ProcessBuilder pb = new ProcessBuilder(node.getAbsolutePath(), "src/server.js");
        pb.directory(appDir);
        Map<String, String> env = pb.environment();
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
