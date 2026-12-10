'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseManifest, assertOfficialUrl } = require('../src/manifest');

const FULL = `version: 2.39.0
files:
  - url: https://storage.googleapis.com/antigravity-public/antigravity-hub/2.39.0-6460267027103744/darwin-arm/Antigravity.zip
    sha512: pyqxmitK2ooIBd+pNsPdlpBOl2NFDRYQDibjfalmCAq1YTnfImwHsq46K72rMcVIHkJGB6ALbNOoRjNTuTbMuQ==
    size: 219663416
path: Antigravity.zip
sha512: pyqxmitK2ooIBd+pNsPdlpBOl2NFDRYQDibjfalmCAq1YTnfImwHsq46K72rMcVIHkJGB6ALbNOoRjNTuTbMuQ==
`;

const MIN = `version: 2.39.0
path: Antigravity.zip
sha512: pyqxmitK2ooIBd+pNsPdlpBOl2NFDRYQDibjfalmCAq1YTnfImwHsq46K72rMcVIHkJGB6ALbNOoRjNTuTbMuQ==
`;

test('parses official full manifest', () => {
  const m = parseManifest(FULL);
  assert.equal(m.version, '2.39.0');
  assert.equal(m.files.length, 1);
  assert.equal(m.files[0].size, 219663416);
  assert.match(m.files[0].url, /storage\.googleapis\.com/);
});

test('parses minimal manifest and normalizes URL-safe base64', () => {
  const m = parseManifest(MIN.replace(/\+/g, '-').replace(/\//g, '_'));
  assert.equal(m.version, '2.39.0');
  assert.equal(m.files[0].url, null);
  assert.match(m.files[0].sha512, /[+/=]/);
});

test('rejects untrusted or non-HTTPS update URLs', () => {
  assert.throws(
    () => assertOfficialUrl('https://evil.example.com/Antigravity.zip'),
    /untrusted update host/
  );
  assert.throws(() => assertOfficialUrl('http://storage.googleapis.com/x.zip'), /non-HTTPS/);
  assert.doesNotThrow(() => assertOfficialUrl('https://storage.googleapis.com/x.zip'));
});