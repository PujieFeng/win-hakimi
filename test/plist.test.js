'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  readPlistString,
  readAsarIntegrityHash,
  updateAsarIntegrity,
  setPlistString,
} = require('../src/plist');

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const HASH_C = 'c'.repeat(64);

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>com.google.antigravity</string>
  <key>CFBundleName</key>
  <string>Antigravity</string>
  <key>ElectronAsarIntegrity</key>
  <dict>
    <key>Resources/app.asar</key>
    <dict>
      <key>algorithm</key>
      <string>SHA256</string>
      <key>hash</key>
      <string>${HASH_A}</string>
    </dict>
  </dict>
</dict>
</plist>
`;

test('reads plist string values', () => {
  assert.equal(readPlistString(XML, 'CFBundleIdentifier'), 'com.google.antigravity');
  assert.equal(readPlistString(XML, 'CFBundleName'), 'Antigravity');
});

test('reads and updates ASAR integrity without touching identity', () => {
  assert.equal(readAsarIntegrityHash(XML), HASH_A);
  const out = updateAsarIntegrity(XML, HASH_B);
  assert.match(out, new RegExp(`<key>hash</key>\\s*<string>${HASH_B}</string>`));
  assert.match(out, /<string>com\.google\.antigravity<\/string>/);
  assert.equal(readAsarIntegrityHash(out), HASH_B);
});

test('inserts integrity block if absent', () => {
  const bare = XML.replace(/<key>ElectronAsarIntegrity<\/key>[\s\S]*?<\/dict>\s*<\/dict>/, '</dict>');
  const out = updateAsarIntegrity(bare, HASH_C);
  assert.match(out, /ElectronAsarIntegrity/);
  assert.match(out, new RegExp(`<string>${HASH_C}</string>`));
});

test('sets display name and escapes XML', () => {
  const out = setPlistString(XML, 'CFBundleDisplayName', '哈基米 & <Demo>');
  assert.match(out, /<key>CFBundleDisplayName<\/key>/);
  assert.match(out, /哈基米 &amp; &lt;Demo&gt;/);
  assert.equal(readPlistString(out, 'CFBundleDisplayName'), '哈基米 & <Demo>');
});

test('rejects malformed plist', () => {
  assert.throws(() => updateAsarIntegrity('<plist></plist>', HASH_A), /Malformed Info\.plist/);
  assert.equal(readPlistString('<plist>', 'X'), null);
});

test('writes stable UTF-8 on disk', () => {
  const p = path.join(os.tmpdir(), `plist-test-${process.pid}.plist`);
  fs.writeFileSync(p, XML);
  assert.equal(readPlistString(fs.readFileSync(p, 'utf8'), 'CFBundleName'), 'Antigravity');
});