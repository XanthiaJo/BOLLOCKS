package io.github.xanthiajo.bollocks.server;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;

import java.io.File;
import java.io.FileNotFoundException;

/**
 * Minimal ContentProvider standing in for androidx's FileProvider — the
 * only consumer is the package installer, and the only files it may read
 * live under filesDir/updates/ (basename only, no traversal).
 */
public class ApkFileProvider extends ContentProvider {

    public static Uri uriFor(android.content.Context ctx, File apk) {
        return Uri.parse("content://" + ctx.getPackageName() + ".apkfiles/" + apk.getName());
    }

    @Override public boolean onCreate() { return true; }

    @Override public String getType(Uri uri) {
        return "application/vnd.android.package-archive";
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File dir = new File(getContext().getFilesDir(), "updates");
        File f = new File(dir, new File(uri.getPath()).getName());
        try {
            if (!f.getCanonicalPath().startsWith(dir.getCanonicalPath() + File.separator))
                throw new FileNotFoundException("outside updates dir");
        } catch (java.io.IOException e) {
            throw new FileNotFoundException(e.getMessage());
        }
        return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override public Cursor query(Uri u, String[] p, String s, String[] a, String o) { return null; }
    @Override public Uri insert(Uri u, ContentValues v) { return null; }
    @Override public int update(Uri u, ContentValues v, String s, String[] a) { return 0; }
    @Override public int delete(Uri u, String s, String[] a) { return 0; }
}
