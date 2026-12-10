#!/usr/bin/env node
'use strict';

/**
 * win-hakimi builder
 *
 * Fetches an official signed Antigravity ARM64 macOS zip, verifies Google's
 * SHA-512, and produces a patched zip for the macOS finalizer. The official
 * app bundle is never extracted or modified in place; only three entries are
 * rewritten and every other compressed byte is preserved.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const pkg = require('../package.json');
const { fetchOfficialManifest, sha512Base64File, sha256File } = require('./manifest');
const { downloadFile } = require('./downloader');
const { listZip, findBundlePrefix, extractEntriesToFiles, rewriteZip } = require('./zip');
const { applyRegionUnlock } = require('../vendor/hakimi/payload/dist/meter-region-unlock');
const { packHakimiAsar } = require('../vendor/hakimi/payload/dist/hakimi-asar-packer');
const { computeAsarHeaderSha256 } = require('../vendor/hakimi/payload/dist/asar-engine');
const { repackAsarFromWorkDir } = require('./asar-repack');
const plist = require('./plist');

const ROOT = path.resolve(__dirname, '..');
const VENDOR_DIST = path.join(ROOT, 'vendor', 'hakimi', 'payload', 'dist');
const DEFAULT_OUT = path.join(ROOT, 'dist');
const DEFAULT_CACHE = path.join(ROOT, 'cache');
const DEFAULT_WORK = path.join(ROOT, 'work');
const BUILDER_VERSION = pkg.version;
const APP_NAME = '哈基米';

function parseArgs(argv) {
  const args = {
    from: null,
    fromApp: null,
    manifest: null,
    out: DEFAULT_OUT,
    cache: DEFAULT_CACHE,
    work: DEFAULT_WORK,
    concurrency: 8,
    fetch: false,
    keepWork: false,
    allowUnpatched: false,
    displayName: APP_NAME,
    keepOfficialName: false,
    json: false,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v == null) throw new Error(`Missing value for ${a}`);
      return v;
    };
    switch (a) {
      case '--from':
        args.from = path.resolve(next());
        break;
      case '--from-app':
        args.fromApp = path.resolve(next());
        break;
      case '--manifest':
        args.manifest = next();
        break;
      case '--out':
        args.out = path.resolve(next());
        break;
      case '--cache':
        args.cache = path.resolve(next());
        break;
      case '--work':
        args.work = path.resolve(next());
        break;
      case '--concurrency':
        args.concurrency = Math.max(1, Math.min(8, Number(next()) || 8));
        break;
      case '--display-name':
        args.displayName = next();
        break;
      case '--keep-official-name':
        args.keepOfficialName = true;
        break;
      case '--fetch':
        args.fetch = true;
        break;
      case '--keep-work':
        args.keepWork = true;
        break;
      case '--allow-unpatched':
        args.allowUnpatched = true;
        break;
      case '--json':
        args.json = true;
        break;
      case '--dry-run':
        args.dryRun = true;
        break;
      case '-h':
      case '--help':
        args.help = true;
        break;
      default:
        throw new Error(`Unknown option: ${a}`);
    }
  }
  return args;
}

function log(args, ...parts) {
  if (!args.json) console.log(...parts);
}

function assertSafeOutput(target, label) {
  const n = path.resolve(target).replace(/\\/g, '/').toLowerCase();
  if (n.includes('/applications/antigravity.app') || n.includes('/applications/antigravity.app.orig')) {
    throw new Error(`Refusing to write ${label} into official Antigravity path: ${target}`);
  }
  if (/(^|\/)antigravity\.app(\/|$)/.test(n)) {
    throw new Error(`Refusing to write ${label} inside an Antigravity.app bundle: ${target}`);
  }
}

function rmSafe(target) {
  if (!fs.existsSync(target)) return;
  fs.rmSync(target, { recursive: true, force: true });
}

function zipVersionFromPlist(xml, fallback) {
  return (
    plist.readPlistString(xml, 'CFBundleShortVersionString') ||
    plist.readPlistString(xml, 'CFBundleVersion') ||
    fallback ||
    null
  );
}

function sourceFromLocalApp(args, work) {
  const app = args.fromApp;
  const asar = path.join(app, 'Contents', 'Resources', 'app.asar');
  const ls = path.join(app, 'Contents', 'Resources', 'bin', 'language_server');
  const info = path.join(app, 'Contents', 'Info.plist');
  for (const p of [asar, ls, info]) {
    if (!fs.existsSync(p)) throw new Error(`Local app is missing required file: ${p}`);
  }
  const outAsar = path.join(work, 'official-app.asar');
  const outLs = path.join(work, 'official-language_server');
  const outPlist = path.join(work, 'official-Info.plist');
  fs.copyFileSync(asar, outAsar);
  fs.copyFileSync(ls, outLs);
  fs.copyFileSync(info, outPlist);
  try {
    fs.chmodSync(outLs, 0o755);
  } catch {}
  const xml = fs.readFileSync(outPlist, 'utf8');
  return {
    kind: 'official-local-app',
    version: zipVersionFromPlist(xml, null),
    officialAsar: outAsar,
    officialLs: outLs,
    officialPlist: outPlist,
    sourceLabel: app,
    zipPath: null,
  };
}

function zipLocalApp(app, work) {
  if (process.platform !== 'darwin') return null;
  const zipPath = path.join(work, 'local-official-app.zip');
  execFileSync(
    'ditto',
    ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zipPath],
    { stdio: 'inherit', timeout: 30 * 60 * 1000 }
  );
  return zipPath;
}

function sourceFromLocalZip(args, work, zipPath) {
  const entries = listZip(zipPath);
  const prefix = findBundlePrefix(zipPath);
  const asarName = `${prefix}/Contents/Resources/app.asar`;
  const lsName =
    entries.find((e) => e.name === `${prefix}/Contents/Resources/bin/language_server`)?.name ||
    entries.find((e) => /\/Contents\/Resources\/bin\/language_server$/.test(e.name))?.name;
  const plistName =
    entries.find((e) => e.name === `${prefix}/Contents/Info.plist`)?.name ||
    entries.find((e) => /\/Contents\/Info\.plist$/.test(e.name))?.name;
  if (!lsName) throw new Error('Antigravity.zip has no language_server binary');
  if (!plistName) throw new Error('Antigravity.zip has no Contents/Info.plist');
  const outAsar = path.join(work, 'official-app.asar');
  const outLs = path.join(work, 'official-language_server');
  const outPlist = path.join(work, 'official-Info.plist');
  extractEntriesToFiles(zipPath, {
    [asarName]: outAsar,
    [lsName]: outLs,
    [plistName]: outPlist,
  });
  const xml = fs.readFileSync(outPlist, 'utf8');
  return {
    kind: 'official-local-zip',
    version: zipVersionFromPlist(xml, null),
    officialAsar: outAsar,
    officialLs: outLs,
    officialPlist: outPlist,
    sourceLabel: zipPath,
    zipPath,
    prefix,
    asarName,
    lsName,
    plistName,
  };
}

async function sourceFromOfficial(args, work) {
  const manifest = await fetchOfficialManifest({ url: args.manifest || undefined });
  const file = manifest.files[0];
  if (!file.url) throw new Error('Official manifest has no download URL');
  if (!Number.isFinite(file.size) || file.size <= 0) throw new Error('Official manifest has no usable size');
  if (args.dryRun) {
    // --dry-run must not download 200+ MB. Validate the signed manifest only.
    return {
      kind: 'official-feed-manifest',
      version: manifest.version,
      sourceLabel: manifest.sourceUrl,
      zipPath: null,
      zipUrl: file.url,
      officialSize: file.size,
      zipSha512: file.sha512,
      manifestUrl: manifest.sourceUrl,
    };
  }
  fs.mkdirSync(args.cache, { recursive: true });
  const cacheZip = path.join(args.cache, `Antigravity-${manifest.version}-arm64.zip`);
  let needDownload = args.fetch || !fs.existsSync(cacheZip) || fs.statSync(cacheZip).size !== file.size;
  if (!needDownload) {
    const got = await sha512Base64File(cacheZip);
    if (got !== file.sha512) {
      log(args, `  cache SHA-512 mismatch, re-downloading: ${cacheZip}`);
      needDownload = true;
    }
  }
  if (needDownload) {
    log(
      args,
      `  下载官方包 ${manifest.version} (${(file.size / 1048576).toFixed(1)} MiB)…`
    );
    const tmp = `${cacheZip}.download`;
    try {
      fs.rmSync(tmp, { force: true });
      await downloadFile(file.url, tmp, file.size, {
        concurrency: args.concurrency,
        onProgress: (done, total) => {
          if (!args.json) {
            process.stderr.write(
              `\r  ${(done / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MiB`
            );
          }
        },
      });
      const got = await sha512Base64File(tmp);
      if (got !== file.sha512) throw new Error('Downloaded official zip failed SHA-512 verification');
      fs.rmSync(cacheZip, { force: true });
      fs.renameSync(tmp, cacheZip);
      if (!args.json) process.stderr.write('\n');
    } catch (err) {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {}
      throw err;
    }
  }
  const got = await sha512Base64File(cacheZip);
  if (got !== file.sha512) throw new Error('Official zip SHA-512 mismatch');
  const src = sourceFromLocalZip(args, work, cacheZip);
  return { ...src, kind: 'official-feed', manifestUrl: manifest.sourceUrl, zipUrl: file.url, officialSize: file.size, zipSha512: file.sha512 };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(`win-hakimi ${BUILDER_VERSION}

用法:
  node src/builder.js [选项]

  --from <zip>            使用本地官方 Antigravity.zip（离线，只读）
  --from-app <dir>        使用本地 Antigravity.app（只读；需可读取三件套）
  --manifest <url>        覆盖官方更新清单地址
  --out <dir>             输出目录（默认 dist）
  --cache <dir>           官方包缓存目录（默认 cache）
  --work <dir>            临时工作目录（默认 work）
  --concurrency <1-8>     并行下载连接数（默认 8）
  --fetch                 即使缓存命中/哈希正确也重新下载
  --display-name <名字>   应用显示名（默认 哈基米）
  --keep-official-name    保留官方 CFBundleName/CFBundleDisplayName
  --allow-unpatched       地区解锁失败时仍继续构建（默认中止）
  --keep-work             保留临时文件
  --json                  机器可读输出
  --dry-run               只校验源，不构建

输出: 哈基米-<version>-arm64.zip + build-info.json + finalize.command
`);
    return;
  }

  fs.mkdirSync(args.out, { recursive: true });
  fs.mkdirSync(args.work, { recursive: true });
  assertSafeOutput(args.out, 'output');
  assertSafeOutput(args.work, 'work directory');

  const startedAt = new Date().toISOString();
  let source;
  if (args.fromApp) {
    if (process.platform === 'darwin') {
      log(args, '  只读打包本地 Antigravity.app 为临时 zip（ditto，不修改原包）…');
      const localZip = zipLocalApp(args.fromApp, args.work);
      source = { ...sourceFromLocalZip(args, args.work, localZip), kind: 'official-local-app' };
    } else {
      source = sourceFromLocalApp(args, args.work);
    }
  } else if (args.from) {
    if (!fs.existsSync(args.from)) throw new Error(`Local zip not found: ${args.from}`);
    source = sourceFromLocalZip(args, args.work, args.from);
  } else {
    source = await sourceFromOfficial(args, args.work);
  }

  log(args, `  源: ${source.kind} ${source.sourceLabel}`);
  log(args, `  官方版本: ${source.version || 'unknown'}`);

  if (args.dryRun) {
    const officialHash = source.officialAsar
      ? computeAsarHeaderSha256(source.officialAsar)
      : null;
    const report = {
      ok: true,
      dryRun: true,
      sourceKind: source.kind,
      version: source.version,
      officialAsarSha256: officialHash,
      zipUrl: source.zipUrl || null,
      officialSize: source.officialSize || null,
      officialZipSha512: source.zipSha512 || null,
    };
    if (args.json) console.log(JSON.stringify(report));
    else log(args, JSON.stringify(report, null, 2));
    return;
  }

  const officialAsarHash = computeAsarHeaderSha256(source.officialAsar);
  const plistXml = fs.readFileSync(source.officialPlist, 'utf8');
  const declaredAsarHash = plist.readAsarIntegrityHash(plistXml);
  if (declaredAsarHash && declaredAsarHash.toLowerCase() !== officialAsarHash.toLowerCase()) {
    log(
      args,
      `  [警告] Info.plist 声明的 ASAR 摘要与官方 app.asar 不一致: ${declaredAsarHash} != ${officialAsarHash}`
    );
  }

  // Region unlock is applied to a private copy, before signing.
  const patchedLs = path.join(args.work, 'language_server.patched');
  fs.copyFileSync(source.officialLs, patchedLs);
  try {
    fs.chmodSync(patchedLs, 0o755);
  } catch {}
  const unlock = applyRegionUnlock(patchedLs);
  if (!unlock.ok) {
    if (!args.allowUnpatched) {
      throw new Error(`地区解锁失败: ${unlock.error || unlock.status} (可使用 --allow-unpatched 跳过)`);
    }
    log(args, `  [警告] 地区解锁失败，按 --allow-unpatched 继续: ${unlock.error || unlock.status}`);
  } else {
    log(
      args,
      `  地区解锁: ${unlock.alreadyPatched ? '已是补丁状态' : '已应用'} ` +
        `${unlock.fnName || ''} @ 0x${Number(unlock.branchOffset || 0).toString(16)}`
    );
  }

  const patchedAsar = path.join(args.work, 'app.asar.patched');
  log(args, '  注入 Context Meter / 中文界面 / Markdown 修复 / 禁用上游更新器…');
  const pack = packHakimiAsar({
    srcAsar: source.officialAsar,
    destAsar: patchedAsar,
    payloadDistDir: VENDOR_DIST,
    stateDir: path.join(args.work, 'state'),
    clientLang: 'zh-CN',
    hasExplicitLang: true,
    skipConfig: true,
    disableSelfUpdate: true,
    repackImpl: repackAsarFromWorkDir,
  });
  log(
    args,
    `  ASAR: ${(fs.statSync(patchedAsar).size / 1048576).toFixed(1)} MiB, header SHA-256 ${pack.sha256}`
  );

  let patchedPlist = plist.updateAsarIntegrity(plistXml, pack.sha256);
  if (!args.keepOfficialName && args.displayName) {
    // Only the user-visible display name; keep CFBundleName/CFBundleIdentifier/
    // CFBundleExecutable byte-identical to official so Electron resolves the same
    // app name, userData directory, keychain service, and login/history state.
    patchedPlist = plist.setPlistString(patchedPlist, 'CFBundleDisplayName', args.displayName);
  }
  const plistOut = path.join(args.work, 'Info.plist.patched');
  fs.writeFileSync(plistOut, patchedPlist, 'utf8');

  const officialBuild =
    plist.readPlistString(plistXml, 'CFBundleVersion') ||
    (source.version ? String(source.version) : null);
  const zipSha256 = source.zipPath ? await sha256File(source.zipPath) : null;
  const asarSha256 = await sha256File(patchedAsar);
  const lsSha256 = await sha256File(patchedLs);

  const buildInfo = {
    schemaVersion: 1,
    builder: 'win-hakimi',
    builderVersion: BUILDER_VERSION,
    builtAt: new Date().toISOString(),
    startedAt,
    platform: 'darwin-arm64',
    officialVersion: source.version,
    antigravityVersion: source.version,
    officialBuild,
    hakimiVersion: BUILDER_VERSION,
    officialAsarSha256: officialAsarHash,
    officialZipSha256: zipSha256,
    officialZipSha512: source.zipSha512 || null,
    asarSha256,
    asarHeaderSha256: pack.sha256,
    languageServerSha256: lsSha256,
    regionUnlock: unlock.ok
      ? {
          applied: true,
          alreadyPatched: Boolean(unlock.alreadyPatched),
          function: unlock.fnName || null,
          branchOffset: unlock.branchOffset || null,
          currentWord: unlock.currentWord || null,
          patchedWord: unlock.patchedWord || null,
        }
      : { applied: false, error: unlock.error || unlock.status },
    displayName: args.keepOfficialName ? null : args.displayName,
    sourceKind: source.kind,
    sourceLabel: source.sourceLabel,
    sourceUrl: source.zipUrl || null,
    manifestUrl: source.manifestUrl || null,
    patched: [
      'context-meter',
      'zh-CN-ui',
      'markdown-single-tilde',
      'region-unlock',
      'disabled-self-updater',
    ],
  };

  if (source.zipPath) {
    assertSafeOutput(source.zipPath, 'official zip');
    const outZip = path.join(
      args.out,
      `${APP_NAME}-${source.version || 'unknown'}-arm64.zip`
    );
    assertSafeOutput(outZip, 'output zip');
    log(args, `  重写 ZIP（仅替换 3 个条目，其余字节原样保留）…`);
    const result = rewriteZip(source.zipPath, outZip, {
      [source.asarName]: fs.readFileSync(patchedAsar),
      [source.lsName]: fs.readFileSync(patchedLs),
      [source.plistName]: Buffer.from(patchedPlist, 'utf8'),
    });
    if (result.missing.length) throw new Error(`ZIP replacements missing: ${result.missing.join(', ')}`);
    buildInfo.outputZip = outZip;
    buildInfo.outputZipSha256 = result.sha256;
    buildInfo.outputZipSize = result.size;
    log(args, `  输出: ${outZip}`);
    log(args, `  SHA-256: ${result.sha256}`);
  } else {
    // Local .app source: write a staging directory. The user can package it
    // with ditto on macOS; we intentionally do not synthesize symlinks on
    // Windows or pretend a lossy tar is a valid .app.
    const stageDir = path.join(args.out, `${APP_NAME}-stage`);
    rmSafe(stageDir);
    fs.mkdirSync(path.join(stageDir, 'Contents', 'Resources', 'bin'), { recursive: true });
    fs.copyFileSync(patchedAsar, path.join(stageDir, 'Contents', 'Resources', 'app.asar'));
    fs.copyFileSync(patchedLs, path.join(stageDir, 'Contents', 'Resources', 'bin', 'language_server'));
    fs.writeFileSync(path.join(stageDir, 'Contents', 'Info.plist'), patchedPlist, 'utf8');
    buildInfo.outputStage = stageDir;
    log(args, `  输出暂存目录: ${stageDir}`);
    log(args, '  [提示] 本地 .app 源只生成三件套暂存；完整 .app 请用官方 zip 构建。');
  }

  const infoPath = path.join(args.out, 'build-info.json');
  fs.writeFileSync(infoPath, JSON.stringify(buildInfo, null, 2) + '\n', 'utf8');
  fs.writeFileSync(
    path.join(args.out, 'build-info.json.sha256'),
    `${await sha256File(infoPath)}  build-info.json\n`,
    'utf8'
  );

  const finalizerSrc = path.join(ROOT, 'mac', 'finalize.command');
  if (fs.existsSync(finalizerSrc)) {
    const finalizerDst = path.join(args.out, 'finalize.command');
    fs.copyFileSync(finalizerSrc, finalizerDst);
    try {
      fs.chmodSync(finalizerDst, 0o755);
    } catch {}
  }

  if (!args.keepWork) {
    try {
      fs.rmSync(args.work, { recursive: true, force: true });
    } catch {}
  }

  if (args.json) {
    console.log(JSON.stringify({ ok: true, ...buildInfo }, null, 2));
  } else {
    console.log('\n完成。将 dist 目录中的 zip、build-info.json、finalize.command 一起复制到 macOS；');
    console.log('在 macOS 上执行:  bash ./finalize.command');
  }
}

main().catch((err) => {
  console.error(`\n[构建失败] ${err.message}`);
  if (process.env.WIN_HAKIMI_DEBUG) console.error(err.stack);
  process.exit(1);
});