'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const { parsePe64, analyzePeRegion } = require('../src/pe-region-unlock');

const ROOT = path.resolve(__dirname, '..');
const BUILDER = path.join(ROOT, 'src', 'win-builder.js');
const OFFICIAL = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Antigravity');
const OFFICIAL_LS = path.join(OFFICIAL, 'resources', 'bin', 'language_server.exe');
const BUILT_239 = path.join(ROOT, 'dist-win', '哈基米-2.39.0-x64');
const BUILT_239_LS = path.join(BUILT_239, 'resources', 'bin', 'language_server.exe');

test('win-builder --help documents Windows x64 and --from-exe', () => {
  const result = spawnSync(process.execPath, [BUILDER, '--help'], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Windows x64/);
  assert.match(result.stdout, /--from-exe/);
  assert.match(result.stdout, /--from-app/);
});

test('official Windows language server parses as PE64', { skip: !fs.existsSync(OFFICIAL_LS) }, () => {
  const pe = parsePe64(fs.readFileSync(OFFICIAL_LS));
  assert.equal(pe.format, 'PE64');
  assert.equal(pe.arch, 'x86-64');
  assert.ok(pe.textOff > 0);
  assert.ok(pe.textSize > 0);
});

test('official Windows language server has an unpatched region branch', { skip: !fs.existsSync(OFFICIAL_LS) }, () => {
  const result = analyzePeRegion(fs.readFileSync(OFFICIAL_LS));
  assert.ok(result.fn.name.endsWith('authclient.ValidateAndOnboardAccount'));
  assert.equal(result.analysis.status, 'unpatched');
  assert.equal(result.analysis.currentBytes[0], 0x0f);
  assert.equal(result.analysis.patchedBytes[0], 0x90);
});

test('built 2.39 language server has the patched branch', { skip: !fs.existsSync(BUILT_239_LS) }, () => {
  const result = analyzePeRegion(fs.readFileSync(BUILT_239_LS));
  assert.equal(result.analysis.status, 'patched');
  assert.equal(result.analysis.branchOffset, 54989037);
  assert.equal(result.analysis.currentBytes.subarray(0, 4).toString('hex'), '90e911ff');
});

test('win-builder dry-run emits a JSON plan without writing output', { skip: !fs.existsSync(OFFICIAL) }, () => {
  const out = path.join(os.tmpdir(), `hakimi-dry-${process.pid}`);
  const result = spawnSync(
    process.execPath,
    [BUILDER, '--from-app', OFFICIAL, '--out', out, '--dry-run', '--json'],
    { encoding: 'utf8' }
  );
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.ok, true);
  assert.equal(plan.dryRun, true);
  assert.equal(plan.platform, 'win32-x64');
  assert.match(plan.outputZip, /哈基米-.*-x64\.zip$/);
  assert.equal(fs.existsSync(plan.outputZip), false);
  assert.equal(fs.existsSync(plan.outputDir), false);
});