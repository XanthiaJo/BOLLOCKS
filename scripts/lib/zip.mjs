// Minimal store-only ZIP writer (no compression) — enough for the SEA's
// read-only VFS mount, and dependency-free. Entries: [{ name, buf }].
import { crc32 } from 'node:zlib';

export function zipStore(entries) {
    const chunks = [], central = [];
    let offset = 0;
    for (const { name, buf } of entries) {
        const nameBuf = Buffer.from(name, 'utf8');
        const crc = crc32(buf);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);                 // version needed
        // flags 0, method 0 (store), mod time/date 0
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(buf.length, 18);        // compressed size
        local.writeUInt32LE(buf.length, 22);        // uncompressed size
        local.writeUInt16LE(nameBuf.length, 26);
        chunks.push(local, nameBuf, buf);
        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);                    // version made by
        cd.writeUInt16LE(20, 6);                    // version needed
        cd.writeUInt32LE(crc, 16);
        cd.writeUInt32LE(buf.length, 20);
        cd.writeUInt32LE(buf.length, 24);
        cd.writeUInt16LE(nameBuf.length, 28);
        cd.writeUInt32LE(offset, 42);               // local header offset
        central.push(cd, nameBuf);
        offset += 30 + nameBuf.length + buf.length;
    }
    const cdBuf = Buffer.concat(central);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...chunks, cdBuf, eocd]);
}
