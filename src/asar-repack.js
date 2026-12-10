'use strict';

/**
 * Lossless ASAR repacker for the cross-platform builder.
 *
 * The upstream Electron `asar` writer walks a directory on disk. That is a poor
 * fit for Windows: an official `app.asar` contains symlink nodes, and creating
 * Windows symlinks requires Developer Mode or an elevated token. Instead we:
 *
 *   1. extract a temporary tree (symlinks are skipped, see asar-engine.js),
 *   2. run the upstream injection/patch logic against that tree,
 *   3. rebuild the archive from the ORIGINAL header tree, reading only the
 *      files that actually exist on disk and preserving every `link` and
 *      `unpacked` node byte-for-byte at the metadata level.
 *
 * The result is byte-different where we patched it, but structurally identical
 * everywhere else, including executable bits and unpacked entries.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const {
  readAsarHeader,
  extractFile,
  assertNotOfficialAntigravityApp,
} = require('../vendor/hakimi/payload/dist/asar-engine');

function toPosix(rel) {
  return rel.split(path.sep).join('/');
}

function readDiskTree(workDir, rel, chunks, state, skipNames = null) {
  const abs = path.join(workDir, ...rel.split('/'));
  const entries = fs
    .readdirSync(abs, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const files = {};
  for (const entry of entries) {
    // Never let a temp-tree artifact leak into the shipped archive.
    if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;
    // `extractAll` materializes unpacked payloads in a sibling directory. They
    // are metadata-only nodes inside the archive and must not be duplicated.
    if (entry.name === 'app.asar.unpacked') continue;
    if (skipNames && skipNames.has(entry.name)) continue;
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    files[entry.name] = buildNode(workDir, childRel, null, chunks, state);
  }
  return files;
}

function buildNode(workDir, rel, origNode, chunks, state) {
  const abs = path.join(workDir, ...rel.split('/'));

  if (origNode && origNode.files) {
    const files = {};
    const seen = new Set();
    for (const name of Object.keys(origNode.files)) {
      seen.add(name);
      files[name] = buildNode(workDir, rel ? `${rel}/${name}` : name, origNode.files[name], chunks, state);
    }
    // Files created by the patcher (payload modules, dist/hakimi-*.js, ...).
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
      const diskFiles = readDiskTree(workDir, rel, chunks, state, seen);
      for (const name of Object.keys(diskFiles)) {
        if (!seen.has(name)) files[name] = diskFiles[name];
      }
    }
    return { files };
  }

  // Symlinks are metadata-only in ASAR. Preserve the original target verbatim.
  if (origNode && origNode.link) {
    return { link: origNode.link };
  }

  // Unpacked files live next to the ASAR, not inside it. Keep the node exactly
  // as shipped and never duplicate the payload into the archive.
  if (origNode && origNode.unpacked) {
    // Preserve every metadata field Electron may rely on (integrity, size,
    // executable). Only the payload lives outside app.asar.
    return { ...origNode };
  }

  let buf;
  let mode = 0;
  try {
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
      return { files: readDiskTree(workDir, rel, chunks, state) };
    }
    buf = fs.readFileSync(abs);
    mode = stat.mode;
  } catch {
    // Link targets skipped on Windows, or an unpacked file that has no on-disk
    // copy. Fall back to the original archive so nothing is silently lost.
    buf = extractFile(state.srcAsar, rel);
  }

  const node = { size: buf.length, offset: String(state.nextOffset) };
  const executable = Boolean((origNode && origNode.executable) || (mode & 0o111) !== 0);
  if (executable) node.executable = true;
  state.nextOffset += buf.length;
  chunks.push(buf);
  return node;
}

function writeAtomic(filePath, buffer) {
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, buffer);
  try {
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      fs.rmSync(filePath, { force: true });
      fs.renameSync(tmp, filePath);
    } catch {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {}
      throw err;
    }
  }
}

function repackAsarFromWorkDir({ srcAsar, workDir, destAsar }) {
  assertNotOfficialAntigravityApp(destAsar, 'write enhanced ASAR');
  const { header } = readAsarHeader(srcAsar);
  const chunks = [];
  const state = { srcAsar, nextOffset: 0 };
  const files = buildNode(workDir, '', header || {}, chunks, state);
  const headerObj = { files: files.files || files };
  const headerBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
  const alignedLen = (headerBuf.length + 3) & ~3;
  const pad = Buffer.alloc(alignedLen - headerBuf.length, 0);
  const picklePayload = 4 + alignedLen;
  const headerSizeField = 4 + picklePayload;
  const pre = Buffer.alloc(16);
  pre.writeUInt32LE(4, 0);
  pre.writeUInt32LE(headerSizeField, 4);
  pre.writeUInt32LE(picklePayload, 8);
  pre.writeUInt32LE(headerBuf.length, 12);
  const out = Buffer.concat([pre, headerBuf, pad, ...chunks], 8 + headerSizeField + state.nextOffset);
  writeAtomic(destAsar, out);
  return {
    destAsar,
    headerSha256: crypto.createHash('sha256').update(headerBuf).digest('hex'),
    bytes: out.length,
  };
}

module.exports = { repackAsarFromWorkDir };