#!/usr/bin/env node
'use strict';

const path = require('path');
const {
  analyzeAgyCli,
  applyAgyCliUnlock,
} = require(path.join(__dirname, '..', 'vendor', 'hakimi', 'payload', 'dist', 'meter-cli-unlock.js'));

const USAGE = 'Usage: node scripts/cli-unlock.js [--analyze|--apply] [--binary <path>] [--strict] [--json]';

function parseArgs(argv) {
  const opts = {
    action: 'analyze',
    binaryPath: null,
    strict: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--analyze') opts.action = 'analyze';
    else if (a === '--apply') opts.action = 'apply';
    else if (a === '--binary') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error('--binary 需要文件路径');
      opts.binaryPath = value;
    } else if (a === '--strict') opts.strict = true;
    else if (a === '--json') opts.json = true;
    else if (a === '-h' || a === '--help') {
      console.log('Google Antigravity agy CLI 地区解锁（Windows PE64 x86-64 / macOS ARM64 / Linux ELF64）');
      console.log(USAGE);
      process.exit(0);
    } else if (!a.startsWith('--') && !opts.binaryPath) {
      opts.binaryPath = a;
    } else {
      throw new Error(`未知参数: ${a}`);
    }
  }
  return opts;
}

if (require.main === module) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }

  const res = opts.action === 'apply'
    ? applyAgyCliUnlock(opts)
    : analyzeAgyCli(opts.binaryPath || null, opts);

  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
  } else if (opts.action === 'apply') {
    if (!res.ok) {
      console.error(`❌ agy CLI 地区解锁失败: ${res.error}`);
      if (/EACCES|EPERM|EBUSY/i.test(String(res.error || ''))) {
        console.error('💡 提示: 请关闭所有 agy 进程；若仍失败，尝试以管理员身份运行，或把 agy 放到用户可写目录。');
      }
      process.exit(1);
    }
    console.log(`✅ ${res.message}`);
    if (res.targetPath) console.log(`  目标文件: ${res.targetPath}`);
    if (res.backupPath) console.log(`  备份文件: ${res.backupPath}`);
    if (res.brokenSymlinks && res.brokenSymlinks.length) {
      for (const b of res.brokenSymlinks) {
        console.log(`⚠️  发现失效软链接: ${b.path} -> ${b.target || 'unknown'}`);
      }
    }
    if (!res.found) {
      console.log('💡 提示: 如 agy 位于自定义路径，可传 --binary <path> 或设置 AGY_CLI_BIN=<path>');
    }
  } else {
    if (!res.found) {
      console.log(`[not_found] ${res.message}`);
      if (res.brokenSymlinks && res.brokenSymlinks.length) {
        for (const b of res.brokenSymlinks) {
          console.log(`  broken symlink: ${b.path} -> ${b.target || 'unknown'}`);
        }
      }
    } else {
      const targetMeta = res.format && res.arch ? `${res.format} ${res.arch}` : 'unknown';
      console.log(`[${res.status}] ${res.realPath} (${targetMeta}; regionUnlock=${res.regionUnlock?.status || 'missing'})`);
      if (res.reason) console.log(`  ${res.reason}`);
    }
  }
  process.exit(res.ok ? 0 : 1);
}

module.exports = {
  parseArgs,
};