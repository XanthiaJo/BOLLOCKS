// Minimal .tar.gz extractor — node has zlib but no tar reader, and
// shelling out to `tar` isn't portable (the Android host APK has no tar
// at all; the spawn env's PATH is only rt/node/bin). Handles what GitHub
// release tarballs actually contain: ustar dirs/files, pax `path=`
// overrides, GNU longname records. Links are materialized as copies of
// their target — the overlay consumer wants real files.
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';

const str = (b, off, len) => {
    const end = b.indexOf(0, off);
    return b.toString('utf8', off, (end === -1 || end > off + len) ? off + len : end);
};
const oct = (b, off, len) => parseInt(str(b, off, len).trim() || '0', 8);

/** Extract a .tar.gz buffer into `dest`, dropping `strip` leading path
    segments per entry (like tar --strip-components). */
export function untarGz(buf, dest, { strip = 0 } = {}) {
    const data = zlib.gunzipSync(buf);
    const files = new Map();   // extracted rel path → absolute target
    const pending = [];        // [type, rel, link] to materialize at the end
    let off = 0, longName = null, paxPath = null;
    while (off + 512 <= data.length) {
        const h = data.subarray(off, off + 512);
        if (h[0] === 0) break;                       // end-of-archive pad
        const size = oct(h, 124, 12);
        const type = String.fromCharCode(h[156] || 48);
        const mode = oct(h, 100, 8);
        const prefix = str(h, 345, 155);
        const full = paxPath || longName || (prefix ? prefix + '/' : '') + str(h, 0, 100);
        const link = str(h, 157, 100);
        longName = paxPath = null;
        off += 512;
        const body = data.subarray(off, off + size);
        off += Math.ceil(size / 512) * 512;
        if (type === 'L') { longName = body.toString('utf8').replace(/\0+$/, ''); continue; }
        if (type === 'x' || type === 'g') {          // pax extended headers
            const m = /(?:^|\n)\d+ path=([^\n]+)/.exec(body.toString('utf8'));
            if (m && type === 'x') paxPath = m[1];
            continue;
        }
        const rel = full.split('/').slice(strip).join('/');
        if (!rel || rel.split('/').some(s => s === '..')) continue; // no traversal
        const target = path.join(dest, rel);
        if (type === '5') { fs.mkdirSync(target, { recursive: true }); continue; }
        if (type !== '0' && type !== '\0' && type !== '1' && type !== '2') continue; // skip fifos/devices/etc
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (type === '1' || type === '2') {          // hard or sym link
            // The target is relative to the entry's own directory, not
            // the archive root — resolve against it before stripping.
            const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(full), link));
            const src = files.get(resolved.split('/').slice(strip).join('/'));
            if (src) fs.copyFileSync(src, target);
            else pending.push([rel, link, path.posix.dirname(full)]);
            continue;
        }
        fs.writeFileSync(target, body, { mode: mode & 0o777 || 0o644 });
        files.set(rel, target);
    }
    // Links whose target came after them — resolve now (or skip if the
    // target never landed in the archive).
    for (const [rel, link, dir] of pending) {
        const resolved = path.posix.normalize(path.posix.join(dir, link));
        const src = files.get(resolved.split('/').slice(strip).join('/'));
        if (src) {
            const target = path.join(dest, rel);
            fs.copyFileSync(src, target);
            files.set(rel, target);
        }
    }
}
