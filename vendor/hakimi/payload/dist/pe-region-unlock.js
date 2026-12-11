#!/usr/bin/env node
'use strict';

/**
 * Windows PE64 region-unlock support for the Antigravity `language_server.exe`.
 *
 * This is a faithful JS port of the x86-64 analyzer in the upstream Python
 * single-source core (`payload/dist/region-unlock-core.py`). The Python file
 * remains the reference implementation; this module only exists so a Windows
 * build does not require Python to be installed.
 */

const fs = require('fs');
const path = require('path');

const PCLNTAB_MAGICS = [0xfffffff1, 0xfffffff0];
const FREE_TIER = Buffer.from('free-tie', 'utf8');
const REGION_FUNCS = [
  'authclient.checkFreeTierEligibility',
  'authclient.ValidateAndOnboardAccount',
];

function isOfficialWindowsInstall(targetPath) {
  if (process.platform !== 'win32') return false;
  const local = process.env.LOCALAPPDATA;
  if (!local) return false;
  const official = path.resolve(local, 'Programs', 'Antigravity');
  const abs = path.resolve(targetPath);
  return abs === official || abs.startsWith(`${official}${path.sep}`);
}

function assertNotOfficialWindowsInstall(targetPath, action) {
  if (isOfficialWindowsInstall(targetPath)) {
    throw new Error(`拒绝${action || '修改'}官方 Antigravity 安装: ${targetPath}`);
  }
}

function readCString(buf, off, limit = 2048) {
  if (off < 0 || off >= buf.length) return '';
  const end = buf.indexOf(0, off);
  const stop = end < 0 || end > off + limit ? Math.min(buf.length, off + limit) : end;
  return buf.subarray(off, stop).toString('utf8');
}

function isCheckFreeTierFn(name) {
  const s = String(name || '');
  return (
    s === 'authclient.checkFreeTierEligibility' ||
    s.endsWith('/authclient.checkFreeTierEligibility') ||
    s.endsWith('.checkFreeTierEligibility')
  );
}

function parsePe64(buf) {
  if (buf.length < 0x40 || buf[0] !== 0x4d || buf[1] !== 0x5a) throw new Error('not a PE binary');
  const peOff = buf.readUInt32LE(0x3c);
  if (peOff + 24 > buf.length || buf.toString('latin1', peOff, peOff + 4) !== 'PE\0\0') {
    throw new Error('invalid PE header');
  }
  const machine = buf.readUInt16LE(peOff + 4);
  if (machine !== 0x8664) throw new Error(`unsupported PE machine ${machine.toString(16)}`);
  const sectionCount = buf.readUInt16LE(peOff + 6);
  const optSize = buf.readUInt16LE(peOff + 20);
  const opt = peOff + 24;
  if (opt + optSize > buf.length) throw new Error('truncated PE optional header');
  const magic = buf.readUInt16LE(opt);
  if (magic !== 0x20b) throw new Error(`unsupported PE optional header ${magic.toString(16)}`);
  const imageBase = Number(buf.readBigUInt64LE(opt + 24));
  const sectionTable = opt + optSize;
  const sections = [];
  for (let i = 0; i < sectionCount; i++) {
    const q = sectionTable + i * 40;
    if (q + 40 > buf.length) break;
    const name = buf.toString('latin1', q, q + 8).replace(/\0+$/, '');
    const virtualSize = buf.readUInt32LE(q + 8);
    const virtualAddress = buf.readUInt32LE(q + 12);
    const rawSize = buf.readUInt32LE(q + 16);
    const rawPtr = buf.readUInt32LE(q + 20);
    sections.push({ name, virtualSize, virtualAddress, rawSize, rawPtr });
  }
  const text = sections.find((s) => s.name === '.text');
  if (!text || text.rawSize <= 0) throw new Error('.text section not found');
  return {
    format: 'PE64',
    arch: 'x86-64',
    imageBase,
    sections,
    textVa: imageBase + text.virtualAddress,
    textOff: text.rawPtr,
    textSize: text.rawSize,
    checksumOffset: opt + 64,
  };
}

function findGoRegionFuncs(buf, container, targets = REGION_FUNCS) {
  for (const magic of PCLNTAB_MAGICS) {
    const pat = Buffer.alloc(8);
    pat.writeUInt32LE(magic, 0);
    pat[4] = 0;
    pat[5] = 0;
    pat[6] = 1;
    pat[7] = 8;
    let pos = 0;
    while (pos < buf.length) {
      const base = buf.indexOf(pat, pos);
      if (base < 0) break;
      pos = base + 4;
      if (base + 72 > buf.length) continue;
      const nfunc = Number(buf.readBigUInt64LE(base + 8));
      const textStart = Number(buf.readBigUInt64LE(base + 24));
      const fnOff = Number(buf.readBigUInt64LE(base + 32));
      const pclnOff = Number(buf.readBigUInt64LE(base + 64));
      if (!(nfunc >= 1 && nfunc < 5000000)) continue;
      if (!Number.isSafeInteger(textStart) || !Number.isSafeInteger(fnOff) || !Number.isSafeInteger(pclnOff)) {
        continue;
      }
      const ft = base + pclnOff;
      const fnm = base + fnOff;
      if (pclnOff <= 0 || fnOff <= 0 || ft + (nfunc + 1) * 8 > buf.length || fnm >= buf.length) {
        continue;
      }
      const goTva = container.textVa;
      const goToff = container.textOff;
      const found = {};
      for (let k = 0; k < nfunc; k++) {
        const eo = buf.readUInt32LE(ft + k * 8);
        const fo = buf.readUInt32LE(ft + k * 8 + 4);
        const frec = ft + fo;
        if (frec + 8 > buf.length) continue;
        const no = buf.readInt32LE(frec + 4);
        if (no < 0 || fnm + no >= buf.length) continue;
        const nm = readCString(buf, fnm + no, 512);
        for (const suffix of targets) {
          if (found[suffix]) continue;
          if (nm === suffix || nm.endsWith(`/${suffix}`) || nm.endsWith(`.${suffix}`)) {
            const neo = buf.readUInt32LE(ft + (k + 1) * 8);
            found[suffix] = {
              name: nm,
              entryOff: eo,
              nextEntryOff: neo,
              size: Math.max(0, neo - eo),
              fnStart: goToff + eo,
              fnEnd: goToff + neo,
              fnVa: goTva + eo,
            };
          }
        }
        if (Object.keys(found).length === targets.length) break;
      }
      return { funcs: found, goTva, goToff, source: 'text_section_start', nfunc };
    }
  }
  throw new Error('Go .gopclntab not found');
}

function skipX64Nops(b, off, lim, allowSingle90 = false) {
  let pos = off;
  while (pos < lim) {
    let p = pos;
    let has66 = false;
    while (p < lim && b[p] === 0x66) {
      has66 = true;
      p += 1;
    }
    if (p < lim && b[p] === 0x90 && (has66 || allowSingle90)) {
      pos = p + 1;
      continue;
    }
    if (p + 2 < lim && b[p] === 0x0f && b[p + 1] === 0x1f) {
      const modrm = b[p + 2];
      const mod = (modrm >> 6) & 3;
      const rm = modrm & 7;
      const ln = 3 + (mod !== 3 && rm === 4 ? 1 : 0) + (mod === 1 ? 1 : mod === 2 ? 4 : 0);
      if (p + ln <= lim) {
        pos = p + ln;
        continue;
      }
    }
    break;
  }
  return pos;
}

function decodeX64CondOrJmp(b, off, fnE, jccOp) {
  if (off + 2 > fnE) return null;
  const b0 = b[off];
  const b1 = b[off + 1];
  const shortOp = jccOp - 0x10;
  if (b0 === 0x0f && b1 === jccOp && off + 6 <= fnE) {
    const r32 = b.readInt32LE(off + 2);
    return { len: 6, status: 'unpatched', target: off + 6 + r32, bytes: Buffer.concat([Buffer.from([0x90, 0xe9]), b.subarray(off + 2, off + 6)]) };
  }
  if (b0 === 0x90 && b1 === 0xe9 && off + 6 <= fnE) {
    const r32 = b.readInt32LE(off + 2);
    return { len: 6, status: 'patched', target: off + 6 + r32, bytes: Buffer.from(b.subarray(off, off + 6)) };
  }
  if (b0 === 0xe9 && off + 6 <= fnE && b[off + 5] === 0x90) {
    const r32 = b.readInt32LE(off + 1);
    return { len: 6, status: 'patched', target: off + 5 + r32, bytes: Buffer.from(b.subarray(off, off + 6)) };
  }
  if (b0 === shortOp) {
    const r8 = b.readInt8(off + 1);
    return { len: 2, status: 'unpatched', target: off + 2 + r8, bytes: Buffer.from([0xeb, b[off + 1]]) };
  }
  if (b0 === 0xeb) {
    const r8 = b.readInt8(off + 1);
    return { len: 2, status: 'patched', target: off + 2 + r8, bytes: Buffer.from(b.subarray(off, off + 2)) };
  }
  return null;
}

function isX64EarlyRetNil(b, pos, fnE) {
  if (pos === null || pos < 0 || pos >= fnE) return false;
  const lim = Math.min(fnE, pos + 0x20);
  let i = pos;
  let hasZero = false;
  while (i < lim) {
    const b0 = b[i];
    if (b0 === 0xc3) return hasZero;
    if (b0 === 0xc9 || b0 === 0x5d || b0 === 0x90) i += 1;
    else if (b0 === 0x66 && i + 1 < lim && b[i + 1] === 0x90) i += 2;
    else if ((b0 === 0x31 || b0 === 0x33) && i + 1 < lim && b[i + 1] === 0xc0) {
      hasZero = true;
      i += 2;
    } else if (b0 === 0xb8 && i + 5 <= lim && b[i + 1] === 0 && b[i + 2] === 0 && b[i + 3] === 0 && b[i + 4] === 0) {
      hasZero = true;
      i += 5;
    } else if (b0 === 0x48 && i + 4 <= lim && b[i + 1] === 0x83 && b[i + 2] === 0xc4) i += 4;
    else if (b0 === 0x48 && i + 7 <= lim && b[i + 1] === 0x81 && b[i + 2] === 0xc4) i += 7;
    else if (b0 === 0x48 && i + 5 <= lim && b[i + 1] === 0x8b && b[i + 2] === 0x6c && b[i + 3] === 0x24) i += 5;
    else if (b0 === 0x48 && i + 8 <= lim && b[i + 1] === 0x8b && b[i + 2] === 0xac && b[i + 3] === 0x24) i += 8;
    else return false;
  }
  return false;
}

function findX64LoopExits(b, ltop, p, minDest, fnE) {
  const exits = [];
  const end = Math.min(p, ltop + 0x48);
  for (let r = ltop; r < end - 2; r++) {
    let d = null;
    if (b[r] === 0x0f && b[r + 1] >= 0x80 && b[r + 1] <= 0x8f && r + 6 <= fnE) {
      d = r + 6 + b.readInt32LE(r + 2);
    } else if (b[r] >= 0x70 && b[r] <= 0x7f) {
      d = r + 2 + b.readInt8(r + 1);
    }
    if (d !== null && d >= minDest && d < fnE) exits.push(d);
  }
  return exits;
}

function matchX64CmpR(b, q, fnE) {
  if (q + 4 > fnE) return -1;
  if (b[q] === 0x80 && (b[q + 1] & 0xf8) === 0x78 && b[q + 2] === 0x08 && b[q + 3] === 0x72) return q + 4;
  if (q + 5 <= fnE && b[q] === 0x80 && b[q + 1] === 0x7c && b[q + 3] === 0x08 && b[q + 4] === 0x72) return q + 5;
  return -1;
}

function decodeX64Target(b, q, fnE, op) {
  if (q + 6 <= fnE && b[q] === 0x0f && b[q + 1] === op) return { target: q + 6 + b.readInt32LE(q + 2), end: q + 6 };
  if (b[q] === op - 0x10) return { target: q + 2 + b.readInt8(q + 1), end: q + 2 };
  return null;
}

function analyzeRegionX64(b, fnS, fnE, fnName = '') {
  const cands = [];
  const fwdLoops = [];
  const seenJ = new Set();

  for (let p = fnS; p < fnE - 24; p++) {
    let clen;
    if ((b[p] === 0x48 || b[p] === 0x49) && b[p + 1] === 0x83 && (b[p + 2] & 0xf8) === 0xf8 && b[p + 3] === 0x09) {
      clen = 4;
    } else if (b[p] === 0x83 && (b[p + 1] & 0xf8) === 0xf8 && b[p + 2] === 0x09 && !(p > fnS && (b[p - 1] === 0x48 || b[p - 1] === 0x49))) {
      clen = 3;
    } else {
      continue;
    }
    const jo = p + clen;
    if (seenJ.has(jo)) continue;
    const br = decodeX64CondOrJmp(b, jo, fnE, 0x85);
    if (!br) continue;
    const { len: jlen, status, target: tgt, bytes: pbytes } = br;
    const fi = b.indexOf(FREE_TIER, jo + jlen);
    if (fi < 0 || fi >= Math.min(fnE, jo + jlen + 24)) continue;

    if (status === 'unpatched' && jo + jlen < tgt && tgt <= Math.min(fnE - 2, p + 0x60) && isCheckFreeTierFn(fnName)) {
      const F = tgt;
      let lback = null;
      let lafter = null;
      for (let q = fi + 8; q < Math.min(fnE - 6, F); q++) {
        let nq = matchX64CmpR(b, q, fnE);
        if (nq < 0 || nq + 2 > fnE) continue;
        nq = skipX64Nops(b, nq, Math.min(fnE, F), true);
        if (nq + 2 > fnE) continue;
        const je = decodeX64Target(b, nq, fnE, 0x84);
        const jne = decodeX64Target(b, nq, fnE, 0x85);
        const jeT = je ? je.target : null;
        const jneF = jne ? jne.target : null;
        for (let r = F; r <= Math.min(fnE - 2, F + 0x18); r++) {
          let bt = null;
          let ba = null;
          if (b[r] === 0xe9 && r + 5 <= fnE) {
            bt = r + 5 + b.readInt32LE(r + 1);
            ba = r + 5;
          } else if (b[r] === 0xeb && r + 2 <= fnE) {
            bt = r + 2 + b.readInt8(r + 1);
            ba = r + 2;
          }
          if (
            bt !== null &&
            ((jeT !== null && jeT >= fnS && jeT < p && bt === jeT) ||
              (jneF === F && bt >= fnS && bt < p))
          ) {
            lback = bt;
            lafter = ba;
            break;
          }
        }
        if (lback !== null) break;
      }
      if (lback !== null) {
        const exits = findX64LoopExits(b, lback, p, lafter, fnE);
        if (exits.length) {
          seenJ.add(jo);
          fwdLoops.push(Math.min(...exits));
        }
      }
      continue;
    }

    let tailEnd = null;
    let ltop = null;
    for (let q = fi + 8; q < Math.min(fnE - 6, fi + 0x30); q++) {
      const nq = matchX64CmpR(b, q, fnE);
      if (nq < 0 || nq + 2 > fnE) continue;
      const jne = decodeX64Target(b, nq, fnE, 0x85);
      if (jne && jne.target >= fnS && jne.target < p) {
        ltop = jne.target;
        tailEnd = jne.end;
        break;
      }
    }
    if (tailEnd === null) continue;
    const exits = findX64LoopExits(b, ltop, p, tailEnd, fnE);
    if (!exits.length) continue;
    let immBrk = null;
    if (tailEnd + 2 <= fnE && b[tailEnd] === 0xeb) immBrk = tailEnd + 2 + b.readInt8(tailEnd + 1);
    else if (tailEnd + 5 <= fnE && b[tailEnd] === 0xe9) immBrk = tailEnd + 5 + b.readInt32LE(tailEnd + 1);
    const isBrk = immBrk !== null && exits.includes(immBrk);
    const isRet = !isBrk && isX64EarlyRetNil(b, immBrk !== null ? immBrk : tailEnd, fnE);
    const isAlw = isBrk || isRet;
    const hasBody = !isAlw && tgt === ltop && exits.some((d) => d > tailEnd + 0x10);
    seenJ.add(jo);
    cands.push({ p, jo, status, tgt, pbytes, hasBody, isAlw });
  }

  const inel = cands.filter((c) => c.hasBody);
  const alw = cands.filter((c) => c.isAlw && !c.hasBody);

  if (!inel.length && fwdLoops.length && isCheckFreeTierFn(fnName)) {
    if (fwdLoops.length > 1) {
      return { ok: false, status: 'ambiguous', allowedTiers: alw.length, error: `命中 ${fwdLoops.length} 处 x86-64 前向 free-tier 候选循环` };
    }
    const loopEnd = fwdLoops[0];
    const gates = [];
    const seenG = new Set();
    for (let q = loopEnd; q < Math.min(fnE - 5, loopEnd + 0x120); q++) {
      if (b[q] !== 0x48 && b[q] !== 0x4d) continue;
      if (b[q + 1] !== 0x85) continue;
      const m = b[q + 2];
      if ((m & 0xc0) !== 0xc0 || ((m >> 3) & 7) !== (m & 7)) continue;
      let jo = q + 3;
      let br = decodeX64CondOrJmp(b, jo, fnE, 0x84);
      if (!br) {
        jo = skipX64Nops(b, jo, Math.min(fnE, jo + 16), false);
        br = decodeX64CondOrJmp(b, jo, fnE, 0x84);
      }
      if (!br || seenG.has(jo)) continue;
      if (jo + br.len + 0x10 < br.target && br.target < fnE && isX64EarlyRetNil(b, br.target, fnE)) {
        seenG.add(jo);
        gates.push({ q, jo, status: br.status, tgt: br.target, pbytes: br.bytes });
      }
    }
    if (gates.length > 1) {
      return { ok: false, status: 'ambiguous', allowedTiers: alw.length, error: `命中 ${gates.length} 处 x86-64 selected-tier 门控候选分支` };
    }
    if (gates.length === 1) {
      if (alw.some((c) => c.status !== 'unpatched')) {
        return { ok: false, status: 'corrupted_allowed_tiers', error: '检测到 allowedTiers 循环被意外修改' };
      }
      const g = gates[0];
      return {
        ok: true,
        status: g.status,
        arch: 'x86-64',
        cmpOffset: g.q,
        branchOffset: g.jo,
        targetOffset: g.tgt,
        currentBytes: Buffer.from(b.subarray(g.jo, g.jo + g.pbytes.length)),
        patchedBytes: g.pbytes,
        allowedTiers: alw.length,
      };
    }
  }

  if (inel.length !== 1) {
    return {
      ok: false,
      status: inel.length ? 'ambiguous' : 'pattern_missing',
      allowedTiers: alw.length,
      error: inel.length ? `命中 ${inel.length} 处 x86-64 候选分支` : '未找到唯一的 x86-64 free-tier 限制分支',
    };
  }
  if (alw.some((c) => c.status !== 'unpatched')) {
    return { ok: false, status: 'corrupted_allowed_tiers', error: '检测到 allowedTiers 循环被意外修改' };
  }
  const c = inel[0];
  return {
    ok: true,
    status: c.status,
    arch: 'x86-64',
    cmpOffset: c.p,
    branchOffset: c.jo,
    targetOffset: c.tgt,
    currentBytes: Buffer.from(b.subarray(c.jo, c.jo + c.pbytes.length)),
    patchedBytes: c.pbytes,
    allowedTiers: alw.length,
  };
}

function analyzePeRegion(buf) {
  const container = parsePe64(buf);
  const { funcs, nfunc } = findGoRegionFuncs(buf, container);
  const preferred = funcs['authclient.checkFreeTierEligibility'] || funcs['authclient.ValidateAndOnboardAccount'];
  if (!preferred) throw new Error(`未找到地区解锁函数 (扫描 ${nfunc} 个 Go 函数)`);
  const analysis = analyzeRegionX64(buf, preferred.fnStart, preferred.fnEnd, preferred.name);
  return { container, funcs, fn: preferred, nfunc, analysis };
}

function updatePeChecksum(buf, checksumOffset) {
  if (checksumOffset + 4 > buf.length) return;
  buf.writeUInt32LE(0, checksumOffset);
  let sum = 0;
  for (let i = 0; i + 1 < buf.length; i += 2) {
    sum += buf.readUInt16LE(i);
    sum = (sum & 0xffff) + (sum >>> 16);
  }
  if (buf.length % 2) {
    sum += buf[buf.length - 1];
    sum = (sum & 0xffff) + (sum >>> 16);
  }
  sum = (sum & 0xffff) + (sum >>> 16);
  buf.writeUInt32LE((sum + buf.length) & 0xffff, checksumOffset);
}

function applyRegionUnlock(targetPath) {
  assertNotOfficialWindowsInstall(targetPath, '地区解锁');
  const buf = fs.readFileSync(targetPath);
  const { container, funcs, fn, analysis } = analyzePeRegion(buf);
  if (!analysis.ok) {
    return {
      ok: false,
      status: analysis.status,
      error: analysis.error,
      fnName: fn.name,
      funcs: Object.fromEntries(Object.entries(funcs).map(([k, v]) => [k, { start: v.fnStart, end: v.fnEnd, size: v.size }])),
    };
  }
  if (analysis.status === 'patched') {
    return { ok: true, alreadyPatched: true, fnName: fn.name, ...analysis };
  }
  analysis.patchedBytes.copy(buf, analysis.branchOffset);
  updatePeChecksum(buf, container.checksumOffset);
  const tmp = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, targetPath);
  const verify = analyzePeRegion(fs.readFileSync(targetPath));
  if (!verify.analysis.ok || verify.analysis.status !== 'patched') {
    throw new Error(`地区解锁写回校验失败: ${verify.analysis.error || verify.analysis.status}`);
  }
  return {
    ok: true,
    alreadyPatched: false,
    fnName: fn.name,
    branchOffset: analysis.branchOffset,
    cmpOffset: analysis.cmpOffset,
    targetOffset: analysis.targetOffset,
    currentWord: analysis.currentBytes.readUInt32LE(0),
    patchedWord: analysis.patchedBytes.readUInt32LE(0),
    currentBytes: analysis.currentBytes.toString('hex'),
    patchedBytes: analysis.patchedBytes.toString('hex'),
  };
}

module.exports = {
  parsePe64,
  findGoRegionFuncs,
  analyzeRegionX64,
  analyzePeRegion,
  applyRegionUnlock,
  isOfficialWindowsInstall,
  assertNotOfficialWindowsInstall,
  updatePeChecksum,
};