#!/usr/bin/env node
'use strict';

/**
 * Windows x64 builder for the enhanced Antigravity client (哈基米).
 *
 * The official Windows distribution is a portable-ish directory:
 *   Antigravity.exe
 *   resources/app.asar
 *   resources/app.asar.unpacked/
 *   resources/bin/language_server.exe
 *
 * We copy that directory to a private staging folder, patch the ASAR and the
 * language server there, rename only the entry executable, and ship a zip.
 * The official install is never written to.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { readAsarHeader } = require('../vendor/hakimi/payload/dist/asar-engine');
const { packHakimiAsar } = require('../vendor/hakimi/payload/dist/hakimi-asar-packer');
const { repackAsarFromWorkDir } = require('./asar-repack');
const { applyRegionUnlock, isOfficialWindowsInstall } = require('./pe-region-unlock');

const APP_NAME = '哈基米';
const BUILDER_VERSION = '0.3.0';
const DEFAULT_SOURCE = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Antigravity');

function parseArgs(argv) {
  const out = {
    out: 'dist-win',
    work: 'work-win',
    displayName: APP_NAME,
    keepWork: false,
    dryRun: false,
    json: false,
    allowUnpatched: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--json') out.json = true;
    else if (arg === '--keep-work') out.keepWork = true;
    else if (arg === '--allow-unpatched') out.allowUnpatched = true;
    else if (arg.startsWith('--')) {
      const key = arg.slice(2).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : '';
      out[key] = value;
    } else {
      out.source = arg;
    }
  }
  return out;
}

function log(args, message) {
  if (!args.json) process.stdout.write(`${message}\n`);
}

function printHelp() {
  process.stdout.write(
    [
      'win-hakimi — 在 Windows x64 上构建增强版 Antigravity（哈基米）',
      '',
      '用法:',
      '  node src/win-builder.js [--from-app <官方安装目录> | --from-exe <官方安装包>] [--out dist-win]',
      '',
      '选项:',
      '  --from-app <dir>   官方 Antigravity 安装目录（默认 %LOCALAPPDATA%\\Programs\\Antigravity）',
      '  --from-exe <exe>   官方 Antigravity-x64.exe 安装包（用 7-Zip 只读解包，不运行）',
      '  --out <dir>        输出目录（默认 dist-win）',
      '  --work <dir>       临时工作目录（默认 work-win）',
      '  --display-name <s> 显示名称（默认 哈基米）',
      '  --allow-unpatched  地区解锁失败时仍继续（不推荐）',
      '  --keep-work        保留临时工作目录',
      '  --dry-run          只打印计划，不写 dist-win（--from-exe 会临时解包后清理）',
      '  --json             机器可读输出',
      '',
      '说明: 只会读取官方安装目录；所有修改都发生在输出目录的副本里。',
    ].join('\n') + '\n'
  );
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function readAsarFile(asarPath, rel) {
  const { header, dataOffset } = readAsarHeader(asarPath);
  const parts = String(rel).split('/');
  let node = header;
  for (const part of parts) {
    if (!node || !node.files || !node.files[part]) throw new Error(`ASAR entry not found: ${rel}`);
    node = node.files[part];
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

function find7z() {
  const candidates = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'NVIDIA Corporation', 'NVIDIA app', '7z.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', '7-Zip', '7z.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', '7-Zip', '7z.exe'),
    'C:\\Program Files\\7-Zip\\7z.exe',
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  try {
    const found = execFileSync('where.exe', ['7z.exe'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split(/\r?\n/)[0]
      .trim();
    if (found && fs.existsSync(found)) return found;
  } catch {}
  return null;
}

function findExtractedApp(root) {
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift();
    if (
      fs.existsSync(path.join(dir, 'Antigravity.exe')) &&
      fs.existsSync(path.join(dir, 'resources', 'app.asar')) &&
      fs.existsSync(path.join(dir, 'resources', 'bin', 'language_server.exe'))
    ) {
      return dir;
    }
    if (depth >= 4) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
    }
  }
  return null;
}

function extractOfficialInstaller(installer, workRoot) {
  const sevenZip = find7z();
  if (!sevenZip) {
    throw new Error('解包官方安装包需要 7-Zip（未找到 7z.exe）；也可改用 --from-app 指定已安装目录');
  }
  const extractRoot = fs.mkdtempSync(path.join(workRoot, 'installer-'));
  execFileSync(sevenZip, ['x', '-y', '-bso0', '-bsp0', `-o${extractRoot}`, installer], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  let appDir = findExtractedApp(extractRoot);
  const nested = [];
  const stack = [extractRoot];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (/^app-(?:64|x64)\.7z$/i.test(entry.name)) nested.push(full);
    }
  }
  for (const payload of nested) {
    const payloadRoot = path.join(path.dirname(payload), 'app-payload');
    execFileSync(sevenZip, ['x', '-y', '-bso0', '-bsp0', `-o${payloadRoot}`, payload], {
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    appDir = appDir || findExtractedApp(payloadRoot);
  }
  if (!appDir) {
    throw new Error(`安装包解包后找不到完整应用目录: ${extractRoot}`);
  }
  return appDir;
}

function assertPristineAsar(asarPath) {
  if (!fs.existsSync(asarPath)) throw new Error(`ASAR 不存在: ${asarPath}`);
  const pkg = JSON.parse(readAsarFile(asarPath, 'package.json').toString('utf8'));
  for (const key of ['hakimi-build-meta.json', 'hakimi-builder.js']) {
    try {
      readAsarFile(asarPath, key);
      throw new Error(`源目录看起来已经是哈基米产物（包含 ${key}），请使用官方原版`);
    } catch (error) {
      if (String(error.message).includes('看起来已经是哈基米产物')) throw error;
    }
  }
  if (pkg.hakimi || /hakimi/i.test(String(pkg.description || ''))) {
    throw new Error('源 package.json 已被修改，请使用官方原版');
  }
}

function copyDirectory(source, dest) {
  if (fs.existsSync(dest)) {
    try {
      fs.rmSync(dest, { recursive: true, force: true });
    } catch (error) {
      if (error.code === 'EPERM' || error.code === 'EBUSY') {
        throw new Error(`输出目录被占用: ${dest}\n请先退出正在运行的 哈基米.exe，再重新构建`);
      }
      throw error;
    }
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(source, dest, { recursive: true, force: true, dereference: false, errorOnExist: false });
}

function writeInstallFiles(stage) {
  fs.writeFileSync(
    path.join(stage, 'install.cmd'),
    [
      '@echo off',
      'setlocal',
      'powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"',
      'if errorlevel 1 pause',
      'endlocal',
      '',
    ].join('\r\n'),
    'ascii'
  );

  const ps1 = [
    "$ErrorActionPreference = 'Stop'",
    '$source = $PSScriptRoot',
    "$target = Join-Path $env:LOCALAPPDATA 'Programs\\Hakimi'",
    "$running = Get-Process -Name '哈基米' -ErrorAction SilentlyContinue",
    'if ($running) { throw "请先退出正在运行的 哈基米.exe，再执行安装" }',
    'if ($source -ne $target) {',
    '  New-Item -ItemType Directory -Force -Path $target | Out-Null',
    '  & robocopy $source $target /E /NFL /NDL /NJH /NJS /NP | Out-Null',
    '  if ($LASTEXITCODE -ge 8) { throw "复制文件失败，robocopy 退出码 $LASTEXITCODE" }',
    '}',
    "$exe = Join-Path $target '哈基米.exe'",
    'if (-not (Test-Path -LiteralPath $exe)) {',
    "  $exe = (Get-ChildItem -LiteralPath $target -Filter '*.exe' | Where-Object { $_.Name -ne 'elevate.exe' } | Select-Object -First 1).FullName",
    '}',
    'if (-not $exe) { throw "找不到 哈基米.exe" }',
    "$desktop = [Environment]::GetFolderPath('Desktop')",
    "$shortcut = Join-Path $desktop '哈基米.lnk'",
    '$shell = New-Object -ComObject WScript.Shell',
    '$link = $shell.CreateShortcut($shortcut)',
    '$link.TargetPath = $exe',
    '$link.WorkingDirectory = $target',
    '$link.IconLocation = "$exe,0"',
    '$link.Save()',
    'Start-Process -FilePath $exe -WorkingDirectory $target',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(stage, 'install.ps1'), `\ufeff${ps1}`, 'utf8');

  const readme = [
    '哈基米（Windows x64）',
    '====================',
    '',
    '这是基于官方 Antigravity 2.x 构建的增强版客户端，与官方共用登录态、历史会话和用户数据。',
    '',
    '直接运行:',
    '  双击 哈基米.exe',
    '',
    '安装到本机（可选，不需要管理员权限）:',
    '  双击 install.cmd',
    '  会复制到 %LOCALAPPDATA%\\Programs\\Hakimi 并创建桌面快捷方式「哈基米」。',
    '',
    '与官方客户端的关系:',
    '  - 只修改本目录中的 app.asar 和 language_server.exe，官方安装目录不会被改动。',
    '  - 使用相同的用户数据目录，因此请不要同时运行官方 Antigravity 和哈基米。',
    '  - 首次读取已保存的登录凭据时，Windows 可能弹出一次凭据/安全提示。',
    '',
    '卸载:',
    '  退出哈基米，删除本目录（或 %LOCALAPPDATA%\\Programs\\Hakimi）即可。',
    '  用户数据位于 %APPDATA%\\Antigravity，如需彻底清除可一并删除。',
    '',
    '限制:',
    '  - 不提供自动更新；官方升级后请重新构建。',
    '  - 仅支持 Windows x64。',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(stage, 'README.txt'), `\ufeff${readme}`, 'utf8');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const startedAt = new Date().toISOString();
  const outRoot = path.resolve(args.out);
  const workRoot = path.resolve(args.work);
  fs.mkdirSync(workRoot, { recursive: true });

  let source;
  let sourceKind;
  let installerPath = null;
  if (args.fromExe) {
    installerPath = path.resolve(args.fromExe);
    if (!fs.existsSync(installerPath)) {
      throw new Error(`官方安装包不存在: ${installerPath}`);
    }
    source = extractOfficialInstaller(installerPath, workRoot);
    sourceKind = 'official-installer';
  } else {
    source = path.resolve(args.fromApp || args.source || DEFAULT_SOURCE);
    sourceKind = isOfficialWindowsInstall(source) ? 'official-install' : 'official-directory';
  }

  if (!fs.existsSync(source)) {
    throw new Error(`官方安装目录不存在: ${source}（可用 --from-app 或 --from-exe 指定）`);
  }
  assertPristineAsar(path.join(source, 'resources', 'app.asar'));
  const sourceExe = path.join(source, 'Antigravity.exe');
  const sourceAsar = path.join(source, 'resources', 'app.asar');
  const sourceLs = path.join(source, 'resources', 'bin', 'language_server.exe');
  for (const required of [sourceExe, sourceAsar, sourceLs]) {
    if (!fs.existsSync(required)) throw new Error(`不是完整的官方安装目录，缺少: ${required}`);
  }

  const pkg = JSON.parse(readAsarFile(sourceAsar, 'package.json').toString('utf8'));
  const version = String(pkg.version || 'unknown');
  const stage = path.join(outRoot, `${APP_NAME}-${version}-x64`);
  const zipPath = path.join(outRoot, `${APP_NAME}-${version}-x64.zip`);

  const plan = {
    ok: true,
    dryRun: Boolean(args.dryRun),
    builder: 'win-hakimi',
    platform: 'win32-x64',
    source,
    sourceKind,
    sourceVersion: version,
    outputDir: stage,
    outputZip: zipPath,
    displayName: args.displayName,
    patched: ['context-meter', 'zh-CN-ui', 'markdown-single-tilde', 'region-unlock', 'disabled-self-updater'],
  };

  if (args.dryRun) {
    if (args.fromExe && !args.keepWork) {
      const rel = path.relative(workRoot, source);
      const top = path.join(workRoot, rel.split(path.sep)[0]);
      if (!rel.startsWith('..') && path.basename(top).startsWith('installer-')) {
        fs.rmSync(top, { recursive: true, force: true });
      }
    }
    if (args.json) process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
    else {
      log(args, 'Windows x64 构建计划:');
      log(args, `  官方目录: ${source}`);
      log(args, `  官方版本: ${version}`);
      log(args, `  输出目录: ${stage}`);
      log(args, `  输出 ZIP: ${zipPath}`);
      log(args, '  不会写入官方安装目录');
    }
    return;
  }

  fs.mkdirSync(outRoot, { recursive: true });
  fs.mkdirSync(workRoot, { recursive: true });
  const work = fs.mkdtempSync(path.join(workRoot, 'build-'));
  log(args, `复制官方客户端到私有目录…`);
  copyDirectory(source, stage);

  try {
    const officialAsarHash = sha256File(sourceAsar);
    const officialLsHash = sha256File(sourceLs);
    const officialHeaderHash = readAsarHeader(sourceAsar).headerBuf
      ? crypto.createHash('sha256').update(readAsarHeader(sourceAsar).headerBuf).digest('hex')
      : null;

    // Do not let the staging copy keep the official ASAR if the patch fails midway.
    const workAsar = path.join(work, 'app.asar');
    fs.copyFileSync(path.join(stage, 'resources', 'app.asar'), workAsar);
    const patchedAsar = path.join(work, 'app.asar.patched');
    log(args, '注入 Context Meter / 中文界面 / Markdown 修复 / 禁用更新器…');
    const pack = packHakimiAsar({
      srcAsar: workAsar,
      destAsar: patchedAsar,
      payloadDistDir: path.join(__dirname, '..', 'vendor', 'hakimi', 'payload', 'dist'),
      stateDir: path.join(work, 'state'),
      clientLang: 'zh-CN',
      hasExplicitLang: true,
      skipConfig: true,
      disableSelfUpdate: true,
      repackImpl: repackAsarFromWorkDir,
    });
    const stagedAsar = path.join(stage, 'resources', 'app.asar');
    fs.copyFileSync(patchedAsar, stagedAsar);
    log(args, `  ASAR: ${(fs.statSync(stagedAsar).size / 1048576).toFixed(1)} MiB, header SHA-256 ${pack.sha256}`);

    const stagedLs = path.join(stage, 'resources', 'bin', 'language_server.exe');
    log(args, '对 language_server.exe 应用地区解锁…');
    const unlock = applyRegionUnlock(stagedLs);
    if (!unlock.ok) {
      if (!args.allowUnpatched) {
        throw new Error(`地区解锁失败: ${unlock.error || unlock.status}（可用 --allow-unpatched 跳过）`);
      }
      log(args, `  [警告] 地区解锁失败，按 --allow-unpatched 继续: ${unlock.error || unlock.status}`);
    } else {
      log(
        args,
        `  ${unlock.alreadyPatched ? '已是补丁状态' : '已应用'} ${unlock.fnName || ''} ` +
          `@ 0x${Number(unlock.branchOffset || 0).toString(16)}`
      );
    }

    const displayExe = path.join(stage, `${args.displayName}.exe`);
    if (path.resolve(displayExe) !== path.resolve(path.join(stage, 'Antigravity.exe'))) {
      fs.renameSync(path.join(stage, 'Antigravity.exe'), displayExe);
    }

    const asarSha256 = sha256File(stagedAsar);
    const lsSha256 = sha256File(stagedLs);
    const buildInfo = {
      schemaVersion: 1,
      builder: 'win-hakimi',
      builderVersion: BUILDER_VERSION,
      builtAt: new Date().toISOString(),
      startedAt,
      platform: 'win32-x64',
      officialVersion: version,
      officialApp: sourceKind === 'official-installer' ? path.basename(installerPath) : path.basename(source),
      sourceKind,
      officialAsarSha256: officialAsarHash,
      officialAsarHeaderSha256: officialHeaderHash,
      officialLanguageServerSha256: officialLsHash,
      officialExecutableSha256: sha256File(sourceExe),
      officialInstallerSha256: installerPath ? sha256File(installerPath) : null,
      officialInstallerSize: installerPath ? fs.statSync(installerPath).size : null,
      asarSha256,
      asarHeaderSha256: pack.sha256,
      languageServerSha256: lsSha256,
      regionUnlock: unlock.ok
        ? {
            applied: true,
            alreadyPatched: Boolean(unlock.alreadyPatched),
            function: unlock.fnName || null,
            branchOffset: unlock.branchOffset || null,
            cmpOffset: unlock.cmpOffset || null,
            targetOffset: unlock.targetOffset || null,
            currentBytes: unlock.currentBytes || null,
            patchedBytes: unlock.patchedBytes || null,
          }
        : { applied: false, error: unlock.error || unlock.status },
      displayName: args.displayName,
      entryExecutable: `${args.displayName}.exe`,
      patched: plan.patched,
    };
    fs.writeFileSync(path.join(stage, 'resources', 'hakimi-build-meta.json'), `${JSON.stringify(buildInfo, null, 2)}\n`, 'utf8');
    fs.writeFileSync(path.join(outRoot, 'build-info.json'), `${JSON.stringify(buildInfo, null, 2)}\n`, 'utf8');
    fs.writeFileSync(`${zipPath}.sha256`, `${crypto.createHash('sha256').update(fs.readFileSync(stagedAsar)).digest('hex')}  app.asar\n`, 'utf8');

    writeInstallFiles(stage);

    log(args, '压缩为 ZIP…');
    fs.rmSync(zipPath, { force: true });
    const sevenZip = find7z();
    if (sevenZip) {
      execFileSync(sevenZip, ['a', '-tzip', '-mx=1', '-r', zipPath, '.'], { cwd: stage, stdio: 'inherit' });
    } else {
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Compress-Archive -Path '${stage.replace(/'/g, "''")}\\*' -DestinationPath '${zipPath.replace(/'/g, "''")}' -CompressionLevel Fastest -Force`,
        ],
        { stdio: 'inherit' }
      );
    }

    const zipStat = fs.statSync(zipPath);
    const zipSha256 = sha256File(zipPath);
    buildInfo.zipSize = zipStat.size;
    buildInfo.zipSha256 = zipSha256;
    buildInfo.outputZip = path.basename(zipPath);
    fs.writeFileSync(path.join(outRoot, 'build-info.json'), `${JSON.stringify(buildInfo, null, 2)}\n`, 'utf8');
    const result = {
      ...plan,
      ok: true,
      version,
      size: zipStat.size,
      sha256: zipSha256,
      asarHeaderSha256: pack.sha256,
      asarSha256,
      languageServerSha256: lsSha256,
      regionUnlock: buildInfo.regionUnlock,
    };
    fs.writeFileSync(`${zipPath}.sha256`, `${zipSha256}  ${path.basename(zipPath)}\n`, 'utf8');
    log(args, `完成: ${zipPath}`);
    log(args, `  ${(zipStat.size / 1048576).toFixed(1)} MiB  SHA-256 ${zipSha256}`);
    if (args.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } finally {
    if (!args.keepWork) fs.rmSync(work, { recursive: true, force: true });
  }
}

try {
  main();
} catch (err) {
  process.stderr.write(`ERROR: ${err.stack || err.message}\n`);
  process.exitCode = 1;
}