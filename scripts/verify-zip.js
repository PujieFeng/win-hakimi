'use strict';
const fs = require('fs');
const path = require('path');
const { readZip, extractZipEntry } = require('../src/zip');

const officialPath = process.argv[2] || 'cache/Antigravity-2.39.0-arm64.zip';
const builtPath = process.argv[3] || 'dist/哈基米-2.39.0-arm64.zip';
const official = readZip(officialPath);
const built = readZip(builtPath);
const changed = new Set([
  'Antigravity.app/Contents/Info.plist',
  'Antigravity.app/Contents/Resources/app.asar',
  'Antigravity.app/Contents/Resources/bin/language_server',
]);

if (official.entries.length !== built.entries.length) throw new Error('entry count mismatch');
let same = 0;
for (let i = 0; i < official.entries.length; i++) {
  const a = official.entries[i];
  const b = built.entries[i];
  if (a.name !== b.name) throw new Error(`name mismatch at ${i}: ${a.name} != ${b.name}`);
  if (changed.has(a.name)) continue;
  const aOff = a.localOffset + 30 + a.nameBuf.length + a.extra.length;
  const bOff = b.localOffset + 30 + b.nameBuf.length + b.extra.length;
  const aData = official.buf.subarray(aOff, aOff + a.compressedSize);
  const bData = built.buf.subarray(bOff, bOff + b.compressedSize);
  if (!aData.equals(bData)) throw new Error(`compressed bytes changed: ${a.name}`);
  same++;
}

const plist = extractZipEntry(builtPath, 'Antigravity.app/Contents/Info.plist').toString('utf8');
const asar = extractZipEntry(builtPath, 'Antigravity.app/Contents/Resources/bin/language_server');
console.log(JSON.stringify({ entries: official.entries.length, unchanged: same, changed: [...changed], lsBytes: asar.length, plistHasHakimi: plist.includes('哈基米') }, null, 2));