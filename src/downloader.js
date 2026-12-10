'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function findCurl() {
  if (process.env.CURL_PATH) return process.env.CURL_PATH;
  if (process.platform === 'win32') {
    const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'curl.exe');
    if (fs.existsSync(system)) return system;
  }
  return 'curl';
}

function runCurl(args, timeoutMs = 60 * 60 * 1000) {
  return new Promise((resolve) => {
    const child = spawn(findCurl(), args, {
      windowsHide: true,
      stdio: 'ignore',
    });
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, error: err.message });
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code: code == null ? -1 : code, signal: signal || null });
    });
  });
}

function fileSize(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return -1;
  }
}

async function downloadChunk(url, dir, index, start, end, expected) {
  const out = path.join(dir, `part${String(index).padStart(3, '0')}`);
  const log = path.join(dir, `part${String(index).padStart(3, '0')}.log`);
  const want = expected;
  for (let attempt = 1; attempt <= 5; attempt++) {
    const have = fileSize(out);
    if (have === want) return { ok: true, out };
    // Restart the range from scratch. Resuming a range against a CDN that
    // rewrites/ignores Range headers risks silently corrupting the archive.
    try {
      fs.rmSync(out, { force: true });
    } catch {}
    const args = [
      '--fail',
      '--location',
      '--http1.1',
      '--silent',
      '--show-error',
      '--connect-timeout',
      '30',
      '--max-time',
      '3600',
      '--retry',
      '4',
      '--retry-all-errors',
      '--retry-delay',
      '2',
      '--range',
      `${start}-${end}`,
      '--output',
      out,
      url,
    ];
    const res = await runCurl(args);
    if (fileSize(out) === want) return { ok: true, out };
    if (res.code !== 0 || fileSize(out) !== want) {
      try {
        fs.appendFileSync(
          log,
          `attempt ${attempt}: exit=${res.code} signal=${res.signal || ''} have=${fileSize(out)} want=${want}\n`
        );
      } catch {}
      // Full restart is more reliable than repeatedly resuming a server that
      // ignored the range and wrote the whole body.
      try {
        fs.rmSync(out, { force: true });
      } catch {}
      await new Promise((r) => setTimeout(r, 800 * attempt));
    }
  }
  return { ok: false, out, have: fileSize(out), want };
}

async function concatParts(parts, dest) {
  const tmp = `${dest}.tmp-${process.pid}-${Date.now()}`;
  const fd = fs.openSync(tmp, 'w');
  try {
    for (const part of parts) {
      const buf = fs.readFileSync(part);
      let off = 0;
      while (off < buf.length) {
        const n = fs.writeSync(fd, buf, off, buf.length - off);
        if (n <= 0) throw new Error('Failed to write archive part');
        off += n;
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.rmSync(dest, { force: true });
    fs.renameSync(tmp, dest);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
    throw err;
  }
}

/**
 * Range download with a small number of independent curl processes. Google
 * Storage occasionally throttles a single connection to ~70-100 KB/s; a few
 * ranges in parallel reach roughly 300-600 KB/s without hammering the CDN.
 */
async function downloadFile(url, dest, totalSize, options = {}) {
  if (!Number.isFinite(totalSize) || totalSize <= 0) throw new Error('Invalid download size');
  const concurrency = Math.max(1, Math.min(8, options.concurrency || 8));
  const partDir = `${dest}.parts-${process.pid}`;
  fs.rmSync(partDir, { recursive: true, force: true });
  fs.mkdirSync(partDir, { recursive: true });

  const chunkSize = Math.ceil(totalSize / concurrency);
  const jobs = [];
  for (let i = 0; i < concurrency; i++) {
    const start = i * chunkSize;
    if (start >= totalSize) break;
    const end = Math.min(totalSize - 1, start + chunkSize - 1);
    jobs.push({ i, start, end, expected: end - start + 1 });
  }

  const progress = setInterval(() => {
    let done = 0;
    for (const j of jobs) {
      const s = fileSize(path.join(partDir, `part${String(j.i).padStart(3, '0')}`));
      if (s > 0) done += Math.min(s, j.expected);
    }
    if (options.onProgress) options.onProgress(done, totalSize);
    else if (process.stderr.isTTY) {
      process.stderr.write(`\r  download ${(done / 1048576).toFixed(1)} / ${(totalSize / 1048576).toFixed(1)} MiB`);
    }
  }, 2000);
  progress.unref();

  try {
    let results = await Promise.all(
      jobs.map((j) => downloadChunk(url, partDir, j.i, j.start, j.end, j.expected))
    );
    if (results.some((r) => !r.ok)) {
      // Retry the failed ranges once with fewer connections; some CDNs are
      // sensitive to concurrent range requests.
      const failed = jobs.filter((j, idx) => !results[idx].ok);
      for (const j of failed) {
        const r = await downloadChunk(url, partDir, j.i, j.start, j.end, j.expected);
        if (!r.ok) throw new Error(`Download incomplete for range ${j.start}-${j.end}`);
      }
    }
    const parts = jobs.map((j) => path.join(partDir, `part${String(j.i).padStart(3, '0')}`));
    await concatParts(parts, dest);
    return { ok: true, path: dest, size: fs.statSync(dest).size };
  } finally {
    clearInterval(progress);
    if (!options.keepParts) {
      try {
        fs.rmSync(partDir, { recursive: true, force: true });
      } catch {}
    }
    if (process.stderr.isTTY) process.stderr.write('\n');
  }
}

module.exports = { findCurl, runCurl, downloadFile, fileSize, downloadChunk };