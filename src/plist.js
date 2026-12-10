'use strict';

/**
 * Minimal Info.plist helpers for the Windows builder. The official bundle's
 * Info.plist is XML; macOS still accepts the XML form after our targeted edits.
 */

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function readPlistString(xml, key) {
  const re = new RegExp(
    `<key>\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*</key>\\s*<string>([\\s\\S]*?)</string>`
  );
  const m = String(xml).match(re);
  return m ? unescapeXml(m[1].trim()) : null;
}

function unescapeXml(value) {
  return String(value)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function readAsarIntegrityHash(xml) {
  const s = String(xml);
  const key = s.indexOf('<key>ElectronAsarIntegrity</key>');
  if (key < 0) return null;
  const entryMatch = s.slice(key).match(/<key>\s*Resources\/app\.asar\s*<\/key>/);
  if (!entryMatch) return null;
  const entry = key + entryMatch.index;
  const hashMatch = s.slice(entry).match(/<key>\s*hash\s*<\/key>/);
  if (!hashMatch) return null;
  const hashKey = entry + hashMatch.index;
  const start = s.indexOf('<string>', hashKey);
  if (start < 0) return null;
  const end = s.indexOf('</string>', start);
  if (end < 0) return null;
  return s.slice(start + '<string>'.length, end).trim();
}

/**
 * Replace ElectronAsarIntegrity['Resources/app.asar'].hash. Mirrors upstream's
 * pure-XML fallback used when plutil is unavailable (our Windows builder).
 */
function updateAsarIntegrity(xml, newHash) {
  if (!/^[0-9a-f]{64}$/i.test(String(newHash || ''))) {
    throw new Error(`Invalid ASAR header SHA-256: ${newHash}`);
  }
  const s = String(xml);
  const key = s.indexOf('<key>ElectronAsarIntegrity</key>');
  if (key >= 0) {
    const entryMatch = s.slice(key).match(/<key>\s*Resources\/app\.asar\s*<\/key>/);
    if (!entryMatch) throw new Error('Info.plist ElectronAsarIntegrity lacks Resources/app.asar');
    const entry = key + entryMatch.index;
    const hashMatch = s.slice(entry).match(/<key>\s*hash\s*<\/key>/);
    if (!hashMatch) throw new Error('Info.plist ElectronAsarIntegrity lacks hash');
    const hashKey = entry + hashMatch.index;
    const start = s.indexOf('<string>', hashKey);
    const end = s.indexOf('</string>', start);
    if (start < 0 || end < 0) throw new Error('Malformed Info.plist ASAR integrity hash');
    return s.slice(0, start + 8) + newHash + s.slice(end);
  }
  // No integrity block: append one at the top-level dict boundary.
  const idx = s.lastIndexOf('</dict>');
  if (idx < 0) throw new Error('Malformed Info.plist: no closing dict');
  const block =
    '<key>ElectronAsarIntegrity</key><dict><key>Resources/app.asar</key><dict>' +
    '<key>algorithm</key><string>SHA256</string>' +
    `<key>hash</key><string>${newHash}</string>` +
    '</dict></dict>';
  return s.slice(0, idx) + block + s.slice(idx);
}

function setPlistString(xml, key, value) {
  const s = String(xml);
  const re = new RegExp(
    `(<key>\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*</key>\\s*<string>)([\\s\\S]*?)(</string>)`
  );
  if (re.test(s)) return s.replace(re, `$1${escapeXml(value)}$3`);
  const idx = s.lastIndexOf('</dict>');
  if (idx < 0) throw new Error('Malformed Info.plist: no closing dict');
  return s.slice(0, idx) + `<key>${key}</key><string>${escapeXml(value)}</string>` + s.slice(idx);
}

module.exports = {
  readPlistString,
  readAsarIntegrityHash,
  updateAsarIntegrity,
  setPlistString,
  escapeXml,
};