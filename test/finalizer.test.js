'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SCRIPT = path.join(__dirname, '..', 'mac', 'finalize.command');

test('finalizer never signs with --deep or outer --options runtime', () => {
  const s = fs.readFileSync(SCRIPT, 'utf8');
  assert.doesNotMatch(s, /--deep/);
  // language_server is the only place allowed to use --options runtime.
  const runtimeLines = s.split('\n').filter((l) => l.includes('--options runtime'));
  assert.ok(runtimeLines.length >= 1);
  for (const l of runtimeLines) {
    assert.match(l, /LS_ENT|language_server|\$LS/, 'runtime option must target language_server only');
  }
});

test('finalizer guards official bundle paths and has an atomic install', () => {
  const s = fs.readFileSync(SCRIPT, 'utf8');
  assert.match(s, /OFFICIAL_APP="\/Applications\/Antigravity\.app"/);
  assert.match(s, /OFFICIAL_ORIG="\/Applications\/Antigravity\.app\.orig"/);
  assert.match(s, /assert_not_official "\$APP"/);
  assert.match(s, /mktemp -d "\/Applications\/\.hakimi-stage/);
  assert.match(s, /mv "\$BUNDLE" "\$APP"/);
  assert.match(s, /trap cleanup EXIT/);
});

test('finalizer copies build meta before signing and verifies after', () => {
  const s = fs.readFileSync(SCRIPT, 'utf8');
  const meta = s.indexOf('hakimi-build-meta.json');
  const sign = s.indexOf('sign_ls ||');
  assert.ok(meta > 0 && sign > meta, 'meta must be written before codesign');
  assert.match(s, /codesign --verify --strict/);
  assert.match(s, /snapshot_official/);
  assert.match(s, /shasum -a 256/);
});

test('finalizer refuses to run while the target is alive', () => {
  const s = fs.readFileSync(SCRIPT, 'utf8');
  assert.match(s, /pgrep -f "\$APP\/Contents\/MacOS\/Antigravity"/);
  assert.match(s, /pgrep -f "\$APP\/Contents\/Resources\/bin\/language_server"/);
  assert.match(s, /请先完全退出/);
});