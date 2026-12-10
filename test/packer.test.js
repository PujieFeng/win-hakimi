'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { builtinAsar, computeAsarHeaderSha256 } = require('../vendor/hakimi/payload/dist/asar-engine');
const {
  packHakimiAsar,
} = require('../vendor/hakimi/payload/dist/hakimi-asar-packer');
const { repackAsarFromWorkDir } = require('../src/asar-repack');

const VENDOR = path.join(__dirname, '..', 'vendor', 'hakimi', 'payload', 'dist');

function makeFakeOfficial(dir) {
  const files = {
    'package.json': JSON.stringify({
      name: 'antigravity',
      version: '2.39.0',
      main: 'dist/main.js',
    }),
    'dist/main.js': `'use strict';\nconsole.log('official');\n`,
    'dist/preload.js': `'use strict';\n// base preload\n`,
    'dist/utils.js': [
      '"use strict";',
      'function createWindow(url, storageManager, options) {',
      '    const win = {};',
      '    void win.loadURL(url);',
      '    return win;',
      '}',
      'const showOrCreateWindow = (port) => {',
      '    const wins = [];',
      '    if (wins.length > 0) {',
      '        wins[0].focus();',
      '    } else {',
      '        createWindow(`${constants_1.WINDOW_ORIGIN}:${port}/`);',
      '    }',
      '};',
      'function setupNodeWrapper(env) {',
      '    return env;',
      '}',
      '',
    ].join('\n'),
    'dist/updater.js': `'use strict';\nexports.updater = true;\n`,
    'dist/wcvBrowserRegistry.js': `'use strict';\nexports.registry = true;\n`,
    'dist/extensionHostProcess.js': `'use strict';\n`,
    'dist/extensionHostStarter.js': `'use strict';\n`,
  };
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
}

test('packs an official-like ASAR with local payload and disabled self-updater', () => {
  const tmp = path.join(os.tmpdir(), `win-hakimi-packer-${process.pid}-${Date.now()}`);
  fs.mkdirSync(path.join(tmp, 'src', 'dist'), { recursive: true });
  makeFakeOfficial(path.join(tmp, 'src'));
  const srcAsar = path.join(tmp, 'official.asar');
  builtinAsar.createPackageWithOptions(path.join(tmp, 'src'), srcAsar, {});
  assert.ok(fs.existsSync(srcAsar));

  const destAsar = path.join(tmp, 'patched.asar');
  const result = packHakimiAsar({
    srcAsar,
    destAsar,
    payloadDistDir: VENDOR,
    stateDir: path.join(tmp, 'state'),
    clientLang: 'zh-CN',
    hasExplicitLang: true,
    skipConfig: true,
    disableSelfUpdate: true,
    repackImpl: repackAsarFromWorkDir,
  });
  assert.ok(result.ok);
  assert.equal(result.sha256, computeAsarHeaderSha256(destAsar));
  assert.equal(result.inspect.updaterReady, true);
  assert.ok(fs.existsSync(destAsar));

  // Re-open the result and check that the updater was replaced, not wrapped.
  const extract = path.join(tmp, 'check');
  builtinAsar.extractAll(destAsar, extract);
  const updater = fs.readFileSync(path.join(extract, 'dist', 'updater.js'), 'utf8');
  assert.match(updater, /getHostUpdateStatus|initAutoUpdater/);
  assert.match(updater, /updateAvailable: false/);
  const main = fs.readFileSync(path.join(extract, 'dist', 'main.js'), 'utf8');
  assert.match(main, /hakimi-network/);
  fs.rmSync(tmp, { recursive: true, force: true });
});