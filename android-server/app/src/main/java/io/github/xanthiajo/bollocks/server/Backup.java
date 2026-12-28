package io.github.xanthiajo.bollocks.server;

import android.content.ContentResolver;
import android.content.Context;
import android.net.Uri;
import android.provider.DocumentsContract;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

/**
 * Export/import of rt/data — the whole server state — as one zip in
 * user-picked shared storage (SAF, no permissions, no androidx). This
 * is the layer hasFragileUserData can't cover: migrating phones, or an
 * uninstall where the keep-data box was missed.
 *
 * SQLite consistency: the db must not be written mid-copy, so callers
 * refuse while the server runs — a torn live copy is worse than none.
 */
public final class Backup {

    private Backup() {}

    interface Logger { void log(String line); }

    /** Write rt/data as a zip into the SAF tree the user picked. */
    static void exportTree(Context ctx, Uri treeUri, Logger log) throws IOException {
        File data = new File(ServerRuntime.rtDir(ctx), "data");
        if (!data.isDirectory()) throw new IOException("no server data yet — start the server once first");
        ContentResolver cr = ctx.getContentResolver();
        String stamp = new SimpleDateFormat("yyyyMMdd-HHmm", Locale.US).format(new Date());
        Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, DocumentsContract.getTreeDocumentId(treeUri));
        Uri doc = DocumentsContract.createDocument(cr, kids, "application/zip", "bollocks-data-" + stamp + ".zip");
        if (doc == null) throw new IOException("the picked folder refused the new file");
        int files = 0;
        try (OutputStream os = cr.openOutputStream(doc);
             ZipOutputStream z = new ZipOutputStream(os)) {
            files = zipInto(z, data, "");
        }
        log.log("backup written — " + files + " files (bollocks-data-" + stamp + ".zip)");
    }

    private static int zipInto(ZipOutputStream z, File dir, String prefix) throws IOException {
        int n = 0;
        byte[] buf = new byte[65536];
        for (File f : dir.listFiles()) {
            String name = prefix + f.getName();
            if (f.isDirectory()) { n += zipInto(z, f, name + "/"); continue; }
            z.putNextEntry(new ZipEntry(name));
            try (FileInputStream in = new FileInputStream(f)) {
                for (int r; (r = in.read(buf)) > 0; ) z.write(buf, 0, r);
            }
            z.closeEntry();
            n++;
        }
        return n;
    }

    /** Replace rt/data with the zip's contents. Extracts beside the target
        first and swaps, so a truncated/corrupt archive can't half-apply. */
    static void importZip(Context ctx, Uri docUri, Logger log) throws IOException {
        File rt = ServerRuntime.rtDir(ctx);
        File data = new File(rt, "data");
        File stage = new File(rt, "data.restore");
        deleteRecursive(stage);
        stage.mkdirs();
        int files = 0;
        byte[] buf = new byte[65536];
        try (InputStream is = ctx.getContentResolver().openInputStream(docUri);
             ZipInputStream z = new ZipInputStream(is)) {
            for (ZipEntry e; (e = z.getNextEntry()) != null; ) {
                // no zip-slip: entries are our own flat-relative names, but
                // a foreign-crafted archive is one tap away — confine anyway
                File out = new File(stage, e.getName());
                if (!out.getCanonicalPath().startsWith(stage.getCanonicalPath() + File.separator)) continue;
                if (e.isDirectory()) { out.mkdirs(); continue; }
                out.getParentFile().mkdirs();
                try (OutputStream o = new java.io.FileOutputStream(out)) {
                    for (int r; (r = z.read(buf)) > 0; ) o.write(buf, 0, r);
                }
                files++;
            }
        }
        if (files == 0) { deleteRecursive(stage); throw new IOException("that archive is empty or not a zip"); }
        File old = new File(rt, "data.prerestore");
        deleteRecursive(old);
        if (data.exists() && !data.renameTo(old)) throw new IOException("could not move the existing data aside");
        if (!stage.renameTo(data)) {
            if (old.exists()) old.renameTo(data); // roll the original back
            throw new IOException("could not swap the restored data in");
        }
        deleteRecursive(old);
        log.log("restore complete — " + files + " files; start the server to pick up where the backup left off");
    }

    static void deleteRecursive(File f) {
        if (!f.exists()) return;
        if (f.isDirectory()) for (File k : f.listFiles()) deleteRecursive(k);
        f.delete();
    }
}
