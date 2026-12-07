import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  dedupeSiteWasmAndInjectPreload,
  injectWasmPreload,
} from '../../../scripts/site-wasm-opt.mjs';

test('injectWasmPreload inserts fetch preload link once into head and optional shared wasm meta', () => {
  const html = '<!doctype html><html><head><title>gpujs</title></head><body></body></html>';
  const once = injectWasmPreload(html, './assets/gpujs_wasm_bg-ABC.wasm');
  assert.match(
    once,
    /<link rel="preload" href="\.\/assets\/gpujs_wasm_bg-ABC\.wasm" as="fetch" crossorigin \/>/,
  );
  // Idempotent on second run
  assert.equal(injectWasmPreload(once, './assets/gpujs_wasm_bg-ABC.wasm'), once);

  const pg = injectWasmPreload(html, '../assets/gpujs_wasm_bg-ABC.wasm', {
    includeSharedMeta: true,
  });
  assert.match(pg, /<meta name="gpujs-wasm-url" content="\.\.\/assets\/gpujs_wasm_bg-ABC\.wasm" \/>/);
  assert.match(
    pg,
    /<link rel="preload" href="\.\.\/assets\/gpujs_wasm_bg-ABC\.wasm" as="fetch" crossorigin \/>/,
  );
});

test('dedupeSiteWasmAndInjectPreload removes duplicate playground wasm and wires shared preload', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gpujs-site-opt-'));
  try {
    fs.mkdirSync(path.join(tmp, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'playground/assets'), { recursive: true });

    const wasmName = 'gpujs_wasm_bg-HASH123.wasm';
    fs.writeFileSync(path.join(tmp, 'assets', wasmName), Buffer.alloc(1024));
    fs.writeFileSync(path.join(tmp, 'playground/assets', wasmName), Buffer.alloc(1024));
    fs.writeFileSync(path.join(tmp, 'index.html'), '<html><head><title>Site</title></head></html>');
    fs.writeFileSync(
      path.join(tmp, 'playground/index.html'),
      '<html><head><title>PG</title></head></html>',
    );

    const res = dedupeSiteWasmAndInjectPreload(tmp);
    assert.equal(res.wasmFile, wasmName);
    assert.equal(res.removedDuplicateBytes, 1024);
    assert.equal(fs.existsSync(path.join(tmp, 'assets', wasmName)), true);
    assert.equal(fs.existsSync(path.join(tmp, 'playground/assets', wasmName)), false);

    const siteHtml = fs.readFileSync(path.join(tmp, 'index.html'), 'utf8');
    const pgHtml = fs.readFileSync(path.join(tmp, 'playground/index.html'), 'utf8');
    assert.match(siteHtml, /href="\.\/assets\/gpujs_wasm_bg-HASH123\.wasm"/);
    assert.match(pgHtml, /content="\.\.\/assets\/gpujs_wasm_bg-HASH123\.wasm"/);
    assert.match(pgHtml, /href="\.\.\/assets\/gpujs_wasm_bg-HASH123\.wasm"/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
