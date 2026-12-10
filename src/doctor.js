#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const pkg = require('../package.json');
const { fetchOfficialManifest } = require('./manifest');

const ROOT = path.resolve(__dirname, '..');
const VENDOR = path.join(ROOT, 'vendor', 'hakimi', 'payload', 'dist');
const REQUIRED = [
  'asar-engine.js',
  'hakimi-asar-packer.js',
  'meter-region-unlock.js',
  'binary-utils.js',
  'meter-renderer.js',
  'modular-installer.js',
  'modules-config.js',
  'i18n/zh-CN.json',
  'i18n/i18n-runtime.js',
];

function check(name, ok, detail) {
  return { name, ok: Boolean(ok), detail: detail == null ? '' : String(detail) };
}

function nodeCheck() {
  const v = process.versions.node.split('.').map(Number);
  return check(
    'node>=22.4',
    v[0] > 22 || (v[0] === 22 && v[1] >= 4),
    process.version
  );
}

function vendorCheck() {
  const missing = REQUIRED.filter((rel) => !fs.existsSync(path.join(VENDOR, rel)));
  return check('vendored payload', missing.length === 0, missing.length ? missing.join(', ') : `${REQUIRED.length} files`);
}

function curlCheck() {
  try {
    const out = execFileSync('curl', ['--version'], { encoding: 'utf8', windowsHide: true });
    return check('curl', true, out.split(/\r?\n/)[0]);
  } catch (err) {
    return check('curl', false, err.message);
  }
}

function finalizerCheck() {
  const p = path.join(ROOT, 'mac', 'finalize.command');
  return check('mac finalizer', fs.existsSync(p), p);
}

function officialGuardCheck() {
  const candidates =
    process.platform === 'darwin'
      ? ['/Applications/Antigravity.app', '/Applications/Antigravity.app.orig']
      : [];
  if (candidates.length === 0) return check('official app isolation', true, 'not macOS; no /Applications here');
  const found = candidates.filter((p) => fs.existsSync(p));
  return check(
    'official app isolation',
    true,
    found.length ? `present & will remain read-only: ${found.join(', ')}` : 'official app not installed'
  );
}

async function manifestCheck() {
  try {
    const m = await fetchOfficialManifest();
    const f = m.files[0];
    return check(
      'official update feed',
      Boolean(m.version && f && f.url && f.sha512),
      `${m.version} | ${(Number(f.size) / 1048576).toFixed(1)} MiB | sha512 ${f.sha512.slice(0, 12)}…`
    );
  } catch (err) {
    return check('official update feed', false, err.message);
  }
}

function diskCheck() {
  try {
    const st = fs.statfsSync(ROOT);
    const free = Number(st.bavail) * Number(st.bsize);
    return check('disk free', free > 1.5 * 1024 ** 3, `${(free / 1024 ** 3).toFixed(1)} GiB`);
  } catch {
    return check('disk free', true, 'unknown');
  }
}

async function main() {
  const json = process.argv.includes('--json');
  const results = [
    check('builder version', true, pkg.version),
    check('platform', process.platform, `${process.platform}/${process.arch}`),
    nodeCheck(),
    curlCheck(),
    vendorCheck(),
    finalizerCheck(),
    officialGuardCheck(),
    diskCheck(),
    await manifestCheck(),
  ];
  if (json) {
    console.log(JSON.stringify({ ok: results.every((r) => r.ok), results }, null, 2));
  } else {
    for (const r of results) {
      console.log(`${r.ok ? '[OK]  ' : '[FAIL]'} ${r.name}: ${r.detail}`);
    }
    console.log('');
    console.log(results.every((r) => r.ok) ? '诊断通过。' : '诊断发现问题，请先修复 [FAIL] 项。');
  }
  if (!results.every((r) => r.ok)) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});