'use strict';

const https = require('https');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');

const OFFICIAL_MANIFEST_URL =
  'https://antigravity-hub-auto-updater-974169037036.us-central1.run.app/manifest/latest-arm64-mac.yml';

const ALLOWED_HOSTS = [
  'storage.googleapis.com',
  'antigravity-hub-auto-updater-974169037036.us-central1.run.app',
];

function assertOfficialUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl));
  } catch {
    throw new Error(`Invalid update URL: ${rawUrl}`);
  }
  if (u.protocol !== 'https:') throw new Error(`Refusing non-HTTPS update URL: ${rawUrl}`);
  const allowed =
    ALLOWED_HOSTS.includes(u.hostname) ||
    /^antigravity-hub-auto-updater-[a-z0-9-]+\.(?:us-central1\.)?run\.app$/i.test(u.hostname) ||
    /^(?:[a-z0-9-]+\.)?googleapis\.com$/i.test(u.hostname);
  if (!allowed) throw new Error(`Refusing untrusted update host: ${u.hostname}`);
  return u;
}

/**
 * Parse the small YAML manifest published by Antigravity's official updater.
 * Supports both the full form (files[]) and the minimal form (version + sha512
 * + path only), because Google has shipped both over time.
 */
function parseManifest(text, sourceUrl = OFFICIAL_MANIFEST_URL) {
  const raw = String(text || '').replace(/\r\n/g, '\n');
  const lines = raw.split('\n');
  let version = null;
  let topSha512 = null;
  let topPath = null;
  let topSize = null;
  const files = [];
  let current = null;
  let inFiles = false;

  const setFileField = (key, value) => {
    if (!current) return;
    if (key === 'url') current.url = value;
    else if (key === 'sha512') current.sha512 = value;
    else if (key === 'path') current.path = value;
    else if (key === 'size') current.size = Number(value);
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // List item starts a new files[] entry: "  - url: ..."
    const item = line.match(/^(\s*)-\s*([A-Za-z0-9_-]+):\s*(.*)$/);
    if (item) {
      if (!inFiles) continue;
      if (current) files.push(current);
      current = {};
      setFileField(item[2], item[3].trim());
      continue;
    }

    // Indented key inside a list item: "    sha512: ..."
    const indented = line.match(/^(\s+)([A-Za-z0-9_-]+):\s*(.*)$/);
    if (indented && inFiles) {
      setFileField(indented[2], indented[3].trim());
      continue;
    }

    // Top-level key.
    const top = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!top) continue;
    const key = top[1];
    const value = top[2].trim();
    if (key === 'files') {
      inFiles = true;
      continue;
    }
    inFiles = false;
    if (key === 'version') version = value;
    else if (key === 'sha512') topSha512 = value;
    else if (key === 'path') topPath = value;
    else if (key === 'size') topSize = Number(value);
  }
  if (current) files.push(current);

  // Some manifests use `files:\n  - url: ...` with indentation; the loop above
  // already handles it. If not, fall back to the top-level sha512/path.
  if (files.length === 0 && topSha512) {
    files.push({ url: null, sha512: topSha512, path: topPath, size: topSize });
  }
  for (const f of files) {
    if (f.sha512 && !f.sha512.includes('=')) {
      // Normalize URL-safe base64, which Google occasionally emits.
      f.sha512 = f.sha512.replace(/-/g, '+').replace(/_/g, '/');
      while (f.sha512.length % 4) f.sha512 += '=';
    }
    if (f.url) assertOfficialUrl(f.url);
  }
  if (!version) throw new Error(`Official manifest has no version: ${sourceUrl}`);
  if (files.length === 0 || !files[0].sha512) {
    throw new Error(`Official manifest has no SHA-512 digest: ${sourceUrl}`);
  }
  return { version, files, raw, sourceUrl };
}

function fetchText(url, { timeoutMs = 60000, retries = 3 } = {}) {
  assertOfficialUrl(url);
  const attempt = (n) =>
    new Promise((resolve, reject) => {
      const u = new URL(url);
      const mod = u.protocol === 'https:' ? https : http;
      const req = mod.get(
        u,
        {
          headers: {
            'user-agent': 'win-hakimi/0.1 (+https://github.com/cli117/antigravity-hakimi)',
            accept: 'text/yaml,text/plain,*/*',
          },
          timeout: timeoutMs,
        },
        (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            resolve(fetchText(new URL(res.headers.location, u).toString(), { timeoutMs, retries }));
            return;
          }
          if (res.statusCode !== 200) {
            res.resume();
            reject(new Error(`HTTP ${res.statusCode} fetching ${url}`));
            return;
          }
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        }
      );
      req.on('timeout', () => req.destroy(new Error(`Timed out fetching ${url}`)));
      req.on('error', reject);
    }).catch((err) => {
      if (n > 1) return new Promise((r) => setTimeout(r, 1500)).then(() => attempt(n - 1));
      throw err;
    });
  return attempt(retries);
}

async function fetchOfficialManifest(options = {}) {
  const url = options.url || OFFICIAL_MANIFEST_URL;
  const text = await fetchText(url, options);
  return parseManifest(text, url);
}

function sha512Base64File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (c) => hash.update(c));
    stream.on('end', () => resolve(hash.digest('base64')));
  });
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (c) => hash.update(c));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

module.exports = {
  OFFICIAL_MANIFEST_URL,
  ALLOWED_HOSTS,
  assertOfficialUrl,
  parseManifest,
  fetchText,
  fetchOfficialManifest,
  sha512Base64File,
  sha256File,
};