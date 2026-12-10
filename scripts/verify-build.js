'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { extractZipEntry } = require('../src/zip');
const { computeAsarHeaderSha256, builtinAsar } = require('../vendor/hakimi/payload/dist/asar-engine');
const { readAsarIntegrityHash } = require('../src/plist');

function resolveBuild(input) {
  const abs = path.resolve(input);
  if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
    const zip = fs.readdirSync(abs).find((name) => name.endsWith('.zip'));
    if (!zip) throw new Error(`no .zip found in ${abs}`);
    return { zipPath: path.join(abs, zip), infoPath: path.join(abs, 'build-info.json') };
  }
  return {
    zipPath: abs,
    infoPath: path.join(path.dirname(abs), 'build-info.json'),
  };
}

const args = process.argv.slice(2);
let officialPath;
let built;
if (args.length === 0) {
  officialPath = path.resolve('cache/Antigravity-2.39.0-arm64.zip');
  built = resolveBuild('dist');
} else if (args.length === 1) {
  officialPath = path.resolve('cache/Antigravity-2.39.0-arm64.zip');
  built = resolveBuild(args[0]);
} else {
  officialPath = path.resolve(args[0]);
  built = resolveBuild(args[1]);
}
if (args[2]) built.infoPath = path.resolve(args[2]);

const builtPath = built.zipPath;
const builtInfo = JSON.parse(fs.readFileSync(built.infoPath, 'utf8'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-verify-'));
try {
  const plist = extractZipEntry(builtPath, 'Antigravity.app/Contents/Info.plist').toString('utf8');
  const asarPath = path.join(tmp, 'app.asar');
  fs.writeFileSync(asarPath, extractZipEntry(builtPath, 'Antigravity.app/Contents/Resources/app.asar'));
  const headerHash = computeAsarHeaderSha256(asarPath);
  const declared = readAsarIntegrityHash(plist);
  if (declared !== headerHash) throw new Error(`plist hash ${declared} != asar ${headerHash}`);
  if (headerHash !== builtInfo.asarHeaderSha256) throw new Error('build-info header hash mismatch');

  const lsOfficial = extractZipEntry(officialPath, 'Antigravity.app/Contents/Resources/bin/language_server');
  const lsBuilt = extractZipEntry(builtPath, 'Antigravity.app/Contents/Resources/bin/language_server');
  if (lsOfficial.length !== lsBuilt.length) throw new Error('LS size changed');
  let wordDiffs = 0;
  let diffOffset = -1;
  for (let off = 0; off < lsOfficial.length; off += 4) {
    if (lsOfficial.readUInt32LE(off) !== lsBuilt.readUInt32LE(off)) {
      wordDiffs++;
      diffOffset = off;
    }
  }
  if (wordDiffs !== 1) throw new Error(`expected exactly 1 changed instruction word in LS, got ${wordDiffs}`);
  const patchedWord = lsBuilt.readUInt32LE(diffOffset);
  if (patchedWord !== builtInfo.regionUnlock.patchedWord) throw new Error('patched word mismatch');
  console.log(JSON.stringify({
    plistHash: declared,
    headerHash,
    lsWordDiffs: wordDiffs,
    lsDiffOffset: diffOffset,
    patchedWord: '0x' + patchedWord.toString(16),
  }, null, 2));

  const extractDir = path.join(tmp, 'asar');
  builtinAsar.extractAll(asarPath, extractDir);
  const updater = fs.readFileSync(path.join(extractDir, 'dist', 'updater.js'), 'utf8');
  const main = fs.readFileSync(path.join(extractDir, 'dist', 'main.js'), 'utf8');
  const preload = fs.readFileSync(path.join(extractDir, 'dist', 'preload.js'), 'utf8');
  console.log(JSON.stringify({
    updaterDisabled: updater.includes('updateAvailable: false'),
    meterInMain: main.includes('hakimi-network') || main.includes('agMeter'),
    preloadMeter: preload.includes('hakimi') || preload.includes('AG_METER'),
    payloadFiles: fs.readdirSync(path.join(extractDir, 'dist')).filter((n) => n.startsWith('hakimi-')).slice(0, 20),
  }, null, 2));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}