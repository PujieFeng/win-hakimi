'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const {
  detectAgyCliBinary,
  analyzeAgyCli,
} = require(path.join(ROOT, 'vendor', 'hakimi', 'payload', 'dist', 'meter-cli-unlock.js'));
const {
  getVSCodeAgyBinaryPath,
  resolveRequestedBinaryPath,
  parseArgs,
  runVSCodeAntigravityRegionUnlock,
} = require(path.join(ROOT, 'scripts', 'vscode-unlock.js'));

const BUILT_239_LS = path.join(ROOT, 'dist-win', '哈基米-2.39.0-x64', 'resources', 'bin', 'language_server.exe');

function writePeStub(filePath) {
  const buf = Buffer.alloc(0x100);
  buf.write('MZ', 0, 'latin1');
  buf.writeUInt32LE(0x80, 0x3c);
  buf.write('PE\0\0', 0x80, 'latin1');
  fs.writeFileSync(filePath, buf);
}

test('detectAgyCliBinary finds the VSCode agy.exe under the home directory', { skip: process.platform !== 'win32' }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-agy-home-'));
  const binDir = path.join(home, '.gemini', 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const target = path.join(binDir, 'agy.exe');
  writePeStub(target);
  try {
    const result = detectAgyCliBinary({ homeDir: home });
    assert.equal(result.found, true);
    assert.equal(path.resolve(result.binaryPath), path.resolve(target));
    assert.equal(result.realPath, fs.realpathSync(target));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('PE analyzer is wired into analyzeAgyCli for agy.exe-compatible binaries', { skip: !fs.existsSync(BUILT_239_LS) }, () => {
  const result = analyzeAgyCli(BUILT_239_LS);
  assert.equal(result.ok, true);
  assert.equal(result.found, true);
  assert.equal(result.format, 'PE64');
  assert.equal(result.arch, 'x86-64');
  assert.equal(result.status, 'patched');
  assert.equal(result.regionUnlock.status, 'patched');
  assert.ok(Number.isInteger(result.checksumOffset));
});

test('VSCode unlock resolves the default Windows backend path', () => {
  assert.equal(
    getVSCodeAgyBinaryPath({ homeDir: 'C:\\Users\\tester', platform: 'win32' }),
    path.join('C:\\Users\\tester', '.gemini', 'bin', 'agy.exe')
  );
  assert.equal(
    getVSCodeAgyBinaryPath({ homeDir: '/home/tester', platform: 'linux' }),
    path.join('/home/tester', '.gemini', 'bin', 'agy')
  );
  assert.equal(
    resolveRequestedBinaryPath({ homeDir: 'C:\\Users\\tester', binaryPath: '~\\.gemini\\bin\\agy.exe' }),
    path.resolve('C:\\Users\\tester\\.gemini\\bin\\agy.exe')
  );
});

test('VSCode unlock parser accepts analyze/apply and binary overrides', () => {
  assert.deepEqual(parseArgs(['--analyze', '--json']), {
    action: 'analyze', binaryPath: null, json: true, help: false,
  });
  assert.deepEqual(parseArgs(['--apply', '--binary', 'D:\\agy.exe']), {
    action: 'apply', binaryPath: 'D:\\agy.exe', json: false, help: false,
  });
});

test('VSCode unlock reports not_found without throwing', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-vscode-home-'));
  try {
    const result = runVSCodeAntigravityRegionUnlock({ homeDir: home, platform: process.platform });
    assert.equal(result.ok, true);
    assert.equal(result.found, false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});