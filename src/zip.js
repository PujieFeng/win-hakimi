'use strict';

/**
 * Minimal, dependency-free ZIP reader/rewriter used to patch an official
 * Antigravity.zip without ever extracting its macOS bundle.
 *
 * Why not shell out to `unzip`/`7z`? Because the bundle contains symlinks and
 * executable bits. Rebuilding the archive on Windows would lose them. This
 * module rewrites only the ZIP entries we actually changed and copies every
 * other compressed payload byte-for-byte, preserving external attributes
 * (including symlink modes), timestamps, names and archive comments.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const EOCD_SIG = 0x06054b50;
const EOCD64_SIG = 0x06064b50;
const EOCD64_LOCATOR_SIG = 0x07064b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

function u16(buf, off) {
  return buf.readUInt16LE(off);
}
function u32(buf, off) {
  return buf.readUInt32LE(off);
}
function u64(buf, off) {
  return Number(buf.readBigUInt64LE(off));
}

function findEocd(buf) {
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  throw new Error('Not a ZIP archive: end-of-central-directory record not found');
}

function parseZip64Extra(extra, needUncompressed, needCompressed, needOffset) {
  const result = { uncompressed: null, compressed: null, offset: null };
  let p = 0;
  while (p + 4 <= extra.length) {
    const id = u16(extra, p);
    const size = u16(extra, p + 2);
    if (id === 0x0001) {
      let q = p + 4;
      if (needUncompressed && q + 8 <= p + 4 + size) {
        result.uncompressed = u64(extra, q);
        q += 8;
      }
      if (needCompressed && q + 8 <= p + 4 + size) {
        result.compressed = u64(extra, q);
        q += 8;
      }
      if (needOffset && q + 8 <= p + 4 + size) {
        result.offset = u64(extra, q);
        q += 8;
      }
    }
    p += 4 + size;
  }
  return result;
}

function splitExtra(extra) {
  const fields = [];
  let p = 0;
  while (p + 4 <= extra.length) {
    const id = u16(extra, p);
    const size = u16(extra, p + 2);
    if (p + 4 + size > extra.length) break;
    if (id !== 0x0001) fields.push(Buffer.from(extra.subarray(p, p + 4 + size)));
    p += 4 + size;
  }
  return Buffer.concat(fields);
}

function readZip(filePath) {
  const buf = fs.readFileSync(filePath);
  const eocd = findEocd(buf);
  let totalEntries = u16(buf, eocd + 10);
  let cdSize = u32(buf, eocd + 12);
  let cdOffset = u32(buf, eocd + 16);
  let comment = buf.subarray(eocd + 22, eocd + 22 + u16(buf, eocd + 20));

  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locator = eocd - 20;
    if (locator >= 0 && buf.readUInt32LE(locator) === EOCD64_LOCATOR_SIG) {
      const eocd64 = u64(buf, locator + 8);
      if (buf.readUInt32LE(eocd64) === EOCD64_SIG) {
        totalEntries = u64(buf, eocd64 + 32);
        cdSize = u64(buf, eocd64 + 40);
        cdOffset = u64(buf, eocd64 + 48);
      }
    }
  }

  if (cdOffset + cdSize > buf.length) throw new Error('Corrupt ZIP: central directory out of range');
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (buf.readUInt32LE(p) !== CENTRAL_SIG) throw new Error(`Corrupt ZIP: bad central directory at ${p}`);
    const flags = u16(buf, p + 8);
    const method = u16(buf, p + 10);
    const time = u16(buf, p + 12);
    const date = u16(buf, p + 14);
    const crc = u32(buf, p + 16);
    let compressedSize = u32(buf, p + 20);
    let uncompressedSize = u32(buf, p + 24);
    const nameLen = u16(buf, p + 28);
    const extraLen = u16(buf, p + 30);
    const commentLen = u16(buf, p + 32);
    const internalAttr = u16(buf, p + 36);
    const externalAttr = u32(buf, p + 38);
    let localOffset = u32(buf, p + 42);
    const nameBuf = buf.subarray(p + 46, p + 46 + nameLen);
    const name = nameBuf.toString(flags & 0x800 ? 'utf8' : 'utf8');
    const extra = buf.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
    const entryComment = buf.subarray(p + 46 + nameLen + extraLen, p + 46 + nameLen + extraLen + commentLen);

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      const z = parseZip64Extra(
        extra,
        uncompressedSize === 0xffffffff,
        compressedSize === 0xffffffff,
        localOffset === 0xffffffff
      );
      if (z.uncompressed != null) uncompressedSize = z.uncompressed;
      if (z.compressed != null) compressedSize = z.compressed;
      if (z.offset != null) localOffset = z.offset;
    }

    entries.push({
      name,
      flags,
      method,
      time,
      date,
      crc,
      compressedSize,
      uncompressedSize,
      internalAttr,
      externalAttr,
      localOffset,
      comment: Buffer.from(entryComment),
      extra: Buffer.from(extra),
      nameBuf: Buffer.from(nameBuf),
      isDirectory: name.endsWith('/'),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }

  return { buf, entries, comment: Buffer.from(comment) };
}

function readLocalData(archive, entry) {
  const { buf } = archive;
  const lo = entry.localOffset;
  if (buf.readUInt32LE(lo) !== LOCAL_SIG) throw new Error(`Corrupt ZIP: bad local header for ${entry.name}`);
  const nameLen = u16(buf, lo + 26);
  const extraLen = u16(buf, lo + 28);
  const start = lo + 30 + nameLen + extraLen;
  const end = start + entry.compressedSize;
  if (end > buf.length) throw new Error(`Corrupt ZIP: truncated entry ${entry.name}`);
  return buf.subarray(start, end);
}

function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function deflateBuffer(buf) {
  if (buf.length === 0) return { method: 0, data: Buffer.alloc(0) };
  const compressed = zlib.deflateRawSync(buf, { level: 6 });
  if (compressed.length < buf.length) return { method: 8, data: compressed };
  return { method: 0, data: buf };
}

function buildLocalHeader(entry, method, crc, compressedSize, uncompressedSize) {
  const extra = splitExtra(entry.extra);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(LOCAL_SIG, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(entry.flags & ~0x0008, 6);
  header.writeUInt16LE(method, 8);
  header.writeUInt16LE(entry.time, 10);
  header.writeUInt16LE(entry.date, 12);
  header.writeUInt32LE(crc >>> 0, 14);
  header.writeUInt32LE(compressedSize >>> 0, 18);
  header.writeUInt32LE(uncompressedSize >>> 0, 22);
  header.writeUInt16LE(entry.nameBuf.length, 26);
  header.writeUInt16LE(extra.length, 28);
  return Buffer.concat([header, entry.nameBuf, extra]);
}

function buildCentralHeader(entry, method, crc, compressedSize, uncompressedSize, localOffset) {
  const extra = splitExtra(entry.extra);
  const header = Buffer.alloc(46);
  header.writeUInt32LE(CENTRAL_SIG, 0);
  header.writeUInt16LE(0x031e, 4); // made by UNIX, ZIP 3.0
  header.writeUInt16LE(20, 6);
  header.writeUInt16LE(entry.flags & ~0x0008, 8);
  header.writeUInt16LE(method, 10);
  header.writeUInt16LE(entry.time, 12);
  header.writeUInt16LE(entry.date, 14);
  header.writeUInt32LE(crc >>> 0, 16);
  header.writeUInt32LE(compressedSize >>> 0, 20);
  header.writeUInt32LE(uncompressedSize >>> 0, 24);
  header.writeUInt16LE(entry.nameBuf.length, 28);
  header.writeUInt16LE(extra.length, 30);
  header.writeUInt16LE(entry.comment.length, 32);
  header.writeUInt16LE(0, 34);
  header.writeUInt16LE(entry.internalAttr, 36);
  header.writeUInt32LE(entry.externalAttr >>> 0, 38);
  header.writeUInt32LE(localOffset >>> 0, 42);
  return Buffer.concat([header, entry.nameBuf, extra, entry.comment]);
}

function writeAll(fd, buf) {
  let off = 0;
  while (off < buf.length) {
    const n = fs.writeSync(fd, buf, off, buf.length - off);
    if (n <= 0) throw new Error('Failed to write output ZIP');
    off += n;
  }
}

/**
 * Rewrite `srcZip` to `destZip`, replacing the uncompressed contents of the
 * given entries. Every other entry's compressed bytes are copied verbatim.
 *
 * @param {string} srcZip
 * @param {string} destZip
 * @param {Map<string, Buffer>} replacements
 * @returns {{replaced: string[], missing: string[], sha256: string, size: number}}
 */
function rewriteZip(srcZip, destZip, replacements) {
  const archive = readZip(srcZip);
  const map =
    replacements instanceof Map ? replacements : new Map(Object.entries(replacements || {}));
  const remaining = new Set(map.keys());
  const replaced = [];
  const central = [];
  let offset = 0;

  const tmp = `${destZip}.tmp-${process.pid}-${Date.now()}`;
  const fd = fs.openSync(tmp, 'w');
  try {
    for (const entry of archive.entries) {
      let method = entry.method;
      let crc = entry.crc;
      let compressedSize = entry.compressedSize;
      let uncompressedSize = entry.uncompressedSize;
      let payload = null;

      if (map.has(entry.name)) {
        const data = map.get(entry.name);
        const deflated = deflateBuffer(data);
        method = deflated.method;
        payload = deflated.data;
        crc = crc32(data);
        compressedSize = payload.length;
        uncompressedSize = data.length;
        remaining.delete(entry.name);
        replaced.push(entry.name);
      }

      const localHeader = buildLocalHeader(entry, method, crc, compressedSize, uncompressedSize);
      writeAll(fd, localHeader);
      if (payload) {
        writeAll(fd, payload);
      } else {
        // Copy the exact compressed bytes, preserving the original compression.
        writeAll(fd, readLocalData(archive, entry));
      }
      central.push({
        entry,
        method,
        crc,
        compressedSize,
        uncompressedSize,
        localOffset: offset,
      });
      offset += localHeader.length + compressedSize;
    }

    const centralOffset = offset;
    for (const c of central) {
      const h = buildCentralHeader(
        c.entry,
        c.method,
        c.crc,
        c.compressedSize,
        c.uncompressedSize,
        c.localOffset
      );
      writeAll(fd, h);
      offset += h.length;
    }
    const centralSize = offset - centralOffset;

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(EOCD_SIG, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(central.length & 0xffff, 8);
    eocd.writeUInt16LE(central.length & 0xffff, 10);
    eocd.writeUInt32LE(centralSize >>> 0, 12);
    eocd.writeUInt32LE(centralOffset >>> 0, 16);
    eocd.writeUInt16LE(archive.comment.length, 20);
    writeAll(fd, eocd);
    if (archive.comment.length) writeAll(fd, archive.comment);
  } finally {
    fs.closeSync(fd);
  }

  try {
    fs.renameSync(tmp, destZip);
  } catch (err) {
    try {
      fs.rmSync(destZip, { force: true });
      fs.renameSync(tmp, destZip);
    } catch {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {}
      throw err;
    }
  }

  const sha256 = require('crypto')
    .createHash('sha256')
    .update(fs.readFileSync(destZip))
    .digest('hex');

  return {
    replaced,
    missing: [...remaining],
    sha256,
    size: fs.statSync(destZip).size,
  };
}

function extractZipEntry(srcZip, name) {
  const archive = readZip(srcZip);
  const entry = archive.entries.find((e) => e.name === name);
  if (!entry) throw new Error(`ZIP entry not found: ${name}`);
  const compressed = readLocalData(archive, entry);
  const data = entry.method === 0 ? Buffer.from(compressed) : zlib.inflateRawSync(compressed);
  if (crc32(data) !== (entry.crc >>> 0)) throw new Error(`ZIP CRC mismatch for ${name}`);
  return data;
}

/**
 * Extract several entries with one pass over the archive. Each value may be a
 * destination path (Buffer written to disk) or `null` (return the Buffer).
 * Returns a Map of entry name -> Buffer for null destinations.
 */
function extractEntriesToFiles(srcZip, mapping) {
  const archive = readZip(srcZip);
  const out = new Map();
  for (const [name, dest] of Object.entries(mapping)) {
    const entry = archive.entries.find((e) => e.name === name);
    if (!entry) throw new Error(`ZIP entry not found: ${name}`);
    const compressed = readLocalData(archive, entry);
    const data = entry.method === 0 ? Buffer.from(compressed) : zlib.inflateRawSync(compressed);
    if (crc32(data) !== (entry.crc >>> 0)) throw new Error(`ZIP CRC mismatch for ${name}`);
    if (dest) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, data);
      if ((entry.externalAttr >>> 16) & 0o111) {
        try {
          fs.chmodSync(dest, ((entry.externalAttr >>> 16) & 0o777) | 0o600);
        } catch {}
      }
      out.set(name, { path: dest, size: data.length, entry });
    } else {
      out.set(name, { buffer: data, size: data.length, entry });
    }
  }
  return out;
}

function readZipEntryText(srcZip, name) {
  return extractZipEntry(srcZip, name).toString('utf8');
}

function findBundlePrefix(srcZip) {
  const entries = listZip(srcZip);
  const asar = entries.find((e) => /\/Contents\/Resources\/app\.asar$/.test(e.name));
  if (!asar) throw new Error('Antigravity.zip does not contain Antigravity.app/Contents/Resources/app.asar');
  const marker = '/Contents/Resources/app.asar';
  return asar.name.slice(0, -marker.length);
}

function listZip(srcZip) {
  return readZip(srcZip).entries.map((e) => ({
    name: e.name,
    size: e.uncompressedSize,
    compressedSize: e.compressedSize,
    method: e.method,
    isDirectory: e.isDirectory,
    externalAttr: e.externalAttr,
  }));
}

module.exports = {
  readZip,
  rewriteZip,
  extractZipEntry,
  extractEntriesToFiles,
  readZipEntryText,
  findBundlePrefix,
  listZip,
  crc32,
};