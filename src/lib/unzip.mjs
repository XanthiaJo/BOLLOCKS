// Minimal ZIP reader — locate `name` in the central directory and return
// its bytes. Handles store (0) and deflate (8): the two methods the
// release artifacts (Info-ZIP / python shutil) use. Returns null when the
// entry is absent, the file isn't a zip, or the method is exotic.
import { inflateRawSync } from 'node:zlib';
import { Buffer } from 'node:buffer';

export function unzipEntry(buf, name) {
    // End-of-central-directory is the last record; scan back for its
    // signature (a trailing comment of up to 64K may follow it).
    let eocd = -1;
    for (let i = buf.length - 22; i >= 0 && i >= buf.length - 22 - 65536; i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return null;
    const count = buf.readUInt16LE(eocd + 10);
    let off = buf.readUInt32LE(eocd + 16);
    for (let i = 0; i < count; i++) {
        if (buf.readUInt32LE(off) !== 0x02014b50) return null;
        const method = buf.readUInt16LE(off + 10);
        const size = buf.readUInt32LE(off + 20);          // compressed size
        const nlen = buf.readUInt16LE(off + 28);
        const elen = buf.readUInt16LE(off + 30);
        const clen = buf.readUInt16LE(off + 32);
        const lho = buf.readUInt32LE(off + 42);           // local header offset
        const entry = buf.toString('utf8', off + 46, off + 46 + nlen);
        if (entry === name) {
            if (buf.readUInt32LE(lho) !== 0x04034b50) return null;
            const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
            const data = buf.subarray(start, start + size);
            if (method === 0) return Buffer.from(data);
            if (method === 8) return inflateRawSync(data);
            return null;
        }
        off += 46 + nlen + elen + clen;
    }
    return null;
}
