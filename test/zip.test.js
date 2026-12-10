'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const {
  readZip,
  rewriteZip,
  readZipEntryText,
  extractEntriesToFiles,
  findBundlePrefix,
  crc32,
} = require('../src/zip');

function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data || '', 'utf8');
    const comp = e.store ? data : zlib.deflateRawSync(data);
    const method = e.store ? 0 : 8;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const localFull = Buffer.concat([local, name, comp]);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(e.externalAttrs || 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(localFull);
    centrals.push(Buffer.concat([central, name]));
    offset += localFull.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

function temp(name) {
  return path.join(os.tmpdir(), `win-hakimi-${name}-${process.pid}-${Date.now()}`);
}

test('parses central directory and preserves symlink mode', () => {
  const buf = makeZip([
    { name: 'Antigravity.app/Contents/Resources/app.asar', data: 'ASAR', store: true },
    { name: 'Antigravity.app/Contents/Info.plist', data: '<plist/>', store: true },
    {
      name: 'Antigravity.app/Contents/Frameworks/Foo.framework/Versions/Current',
      data: 'A',
      store: true,
      externalAttrs: (0o120777 << 16) >>> 0,
    },
  ]);
  const p = temp('read.zip');
  fs.writeFileSync(p, buf);
  const entries = readZip(p).entries;
  assert.equal(entries.length, 3);
  assert.equal(findBundlePrefix(p), 'Antigravity.app');
  const link = entries.find((e) => e.name.endsWith('/Current'));
  assert.equal((link.externalAttr >>> 16) & 0o170000, 0o120000);
});

test('rewrites only requested entries and keeps the rest byte-identical', () => {
  const src = temp('src.zip');
  const dst = temp('dst.zip');
  fs.writeFileSync(
    src,
    makeZip([
      { name: 'Antigravity.app/Contents/Resources/app.asar', data: 'OLD' },
      { name: 'Antigravity.app/Contents/Resources/bin/language_server', data: 'BIN', store: true },
      { name: 'Antigravity.app/Contents/Info.plist', data: '<plist>old</plist>' },
      { name: 'Antigravity.app/Contents/Frameworks/Other', data: 'KEEP', store: true },
    ])
  );
  const result = rewriteZip(src, dst, {
    'Antigravity.app/Contents/Resources/app.asar': Buffer.from('NEW-ASAR'),
    'Antigravity.app/Contents/Info.plist': Buffer.from('<plist>new</plist>'),
  });
  assert.equal(result.missing.length, 0);
  const entries = readZip(dst).entries;
  assert.equal(entries.length, 4);
  assert.equal(readZipEntryText(dst, 'Antigravity.app/Contents/Resources/app.asar'), 'NEW-ASAR');
  assert.equal(readZipEntryText(dst, 'Antigravity.app/Contents/Info.plist'), '<plist>new</plist>');
  assert.equal(readZipEntryText(dst, 'Antigravity.app/Contents/Frameworks/Other'), 'KEEP');
  assert.equal(readZipEntryText(dst, 'Antigravity.app/Contents/Resources/bin/language_server'), 'BIN');
});

test('extracts selected entries preserving executable bits', () => {
  const src = temp('extract.zip');
  fs.writeFileSync(
    src,
    makeZip([
      {
        name: 'Antigravity.app/Contents/Resources/bin/language_server',
        data: 'MACHO',
        store: true,
        externalAttrs: (0o100755 << 16) >>> 0,
      },
    ])
  );
  const out = temp('ls.bin');
  extractEntriesToFiles(src, { 'Antigravity.app/Contents/Resources/bin/language_server': out });
  assert.equal(fs.readFileSync(out, 'utf8'), 'MACHO');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(out).mode & 0o777, 0o755);
  }
});

test('reports missing replacement names', () => {
  const src = temp('missing.zip');
  const dst = temp('missing-out.zip');
  fs.writeFileSync(src, makeZip([{ name: 'a', data: 'x' }]));
  const result = rewriteZip(src, dst, { nope: Buffer.from('y') });
  assert.deepEqual(result.missing, ['nope']);
});