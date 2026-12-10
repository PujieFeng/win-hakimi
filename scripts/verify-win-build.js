#!/usr/bin/env node
'use strict';

// Read-only verification for a built Windows staging directory.
// Usage: node scripts/verify-win-build.js [dist-win/哈基米-<ver>-x64]

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { readAsarHeader } = require('../vendor/hakimi/payload/dist/asar-engine');
const { analyzePeRegion } = require('../src/pe-region-unlock');

function readAsarEntry(asarPath, rel) {
  const { header, dataOffset } = readAsarHeader(asarPath);
  let node = header;
  for (const part of String(rel).split('/')) {
    node = node && node.files && node.files[part];
    if (!node) throw new Error(`ASAR entry not found: ${rel}`);
  }
  if (node.files || node.link || node.unpacked) throw new Error(`ASAR entry is not inline: ${rel}`);
  const fd = fs.openSync(asarPath, 'r');
  try {
    const buf = Buffer.alloc(node.size);
    fs.readSync(fd, buf, 0, node.size, dataOffset + Number(node.offset));
    return buf;
  } finally {
    fs.closeSync(fd);
  }
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function main() {
  const input = process.argv[2] || path.join('dist-win', '哈基米-2.39.0-x64');
  const dir = path.resolve(input);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error(`不是构建目录: ${dir}`);
  }
  const asarPath = path.join(dir, 'resources', 'app.asar');
  const lsPath = path.join(dir, 'resources', 'bin', 'language_server.exe');
  const metaPath = path.join(dir, 'resources', 'hakimi-build-meta.json');
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const { header, headerBuf } = readAsarHeader(asarPath);
  const headerSha = sha256(headerBuf);
  const asarSha = sha256(fs.readFileSync(asarPath));

  const mainJs = readAsarEntry(asarPath, 'dist/main.js').toString('utf8');
  const preloadJs = readAsarEntry(asarPath, 'dist/preload.js').toString('utf8');
  const updaterJs = readAsarEntry(asarPath, 'dist/updater.js').toString('utf8');
  const iconExists = Boolean(header.files && header.files['icon.png'] && header.files['icon.png'].size > 0);

  const lsBuf = fs.readFileSync(lsPath);
  const pe = analyzePeRegion(lsBuf);
  const branchOffset = pe && pe.analysis ? pe.analysis.branchOffset : null;
  const patchedAt = branchOffset === null ? null : lsBuf.subarray(branchOffset, branchOffset + 6).toString('hex');

  const checks = {
    asarHeaderMatches: headerSha === meta.asarHeaderSha256,
    asarFileMatches: asarSha === meta.asarSha256,
    updaterDisabled: updaterJs.includes('updateAvailable: false') && !updaterJs.includes('squirrel'),
    updaterBridge: updaterJs.includes('getHostUpdateStatus') || updaterJs.includes('initAutoUpdater'),
    meterInPreload: /ag-context-meter|context-meter|meter-main/i.test(preloadJs),
    networkHookInMain: /hakimi-network/i.test(mainJs),
    chineseInPreload: /zh-CN|i18n|中文/.test(preloadJs),
    markdownFix: /singleTilde|markdownFixReady/.test(preloadJs) || /singleTilde|markdownFixReady/.test(mainJs),
    meterIcon: Boolean(iconExists),
    regionUnlockApplied: Boolean(pe && pe.analysis && pe.analysis.ok && pe.analysis.status === 'patched'),
    regionUnlockOffsetMatches:
      !meta.regionUnlock || !meta.regionUnlock.branchOffset || meta.regionUnlock.branchOffset === branchOffset,
    entryExecutable: fs.existsSync(path.join(dir, meta.entryExecutable || '哈基米.exe')),
  };
  const ok = Object.values(checks).every(Boolean);
  const report = {
    ok,
    dir,
    version: meta.officialVersion,
    checks,
    asarHeaderSha256: headerSha,
    asarSha256: asarSha,
    languageServerSha256: sha256(fs.readFileSync(lsPath)),
    branchOffset,
    patchedBytes: patchedAt,
    analyzeStatus: pe && pe.analysis && (pe.analysis.error || pe.analysis.status),
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!ok) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  process.stderr.write(`ERROR: ${error.stack || error.message}\n`);
  process.exitCode = 1;
}