/**
 * TDD Unit & Integration Tests for `scripts/verify-budgets.mjs` (Spec 007 — T001).
 *
 * Covers every constitutional size, isolation, packaging, and version-lockstep invariant:
 * 1. Core `.wasm` artifact existence and `< 500 KB` gzip-9 ceiling (`NFR-001`).
 * 2. Dynamic discovery of the lazy WebGL2 chunk from `dist/index.js` without hardcoded hashes,
 *    `< 60 KB` gzip-9 ceiling, and zero eager WebGL2 leakage into the WebGPU entry (`FR-001`).
 * 3. Zero runtime npm dependencies and tree-shaking (`sideEffects: false`) invariant (`NFR-002`).
 * 4. Lockstep SemVer consistency across root `package.json`, `packages/gpujs/package.json`,
 *    root `Cargo.toml`, and `crates/gpujs-wasm/Cargo.toml` (`FR-008`).
 * 5. End-to-end verification against the live workspace artifacts.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_BUDGET_THRESHOLDS,
  inspectPackageManifest,
  inspectWasmBudget,
  inspectWebGl2LazyChunk,
  inspectWorkspaceVersionParity,
  verifyAllBudgets,
} from '../verify-budgets.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');

/**
 * Creates a self-contained synthetic workspace directory on disk so individual
 * budget/isolation checks can be tested deterministically against both passing
 * and failing inputs without mutating the real repository.
 *
 * @param {(dir: string) => void} setup - Populates files inside the temp workspace.
 * @param {(dir: string) => void} fn - Executes assertions against the temp workspace.
 */
function withTempWorkspace(setup, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpujs-budget-test-'));
  try {
    setup(tmpDir);
    fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Writes UTF-8 text or binary bytes to a path, automatically creating parent directories.
 *
 * @param {string} filePath - Target absolute file path.
 * @param {string | Buffer} content - File payload to write.
 */
function writeFixture(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

/**
 * Generates incompressible pseudo-random bytes so gzip-9 compression reliably
 * exceeds a target KiB threshold in failure-path unit tests.
 *
 * @param {number} bytes - Exact byte count to generate.
 * @returns {Buffer} High-entropy buffer that resists gzip compression.
 */
function makeIncompressibleBytes(bytes) {
  return crypto.randomBytes(bytes);
}

test('inspectWasmBudget passes for valid small WASM and reports raw/gzip/brotli KiB', () => {
  withTempWorkspace(
    (dir) => {
      // Minimal valid-ish WASM header plus compressible payload.
      const payload = Buffer.concat([Buffer.from([0x00, 0x61, 0x73, 0x6d]), Buffer.alloc(4096, 1)]);
      writeFixture(path.join(dir, 'packages/gpujs/wasm/gpujs_wasm_bg.wasm'), payload);
    },
    (dir) => {
      const result = inspectWasmBudget(dir, DEFAULT_BUDGET_THRESHOLDS.maxWasmGzipKb);
      assert.ok(result.rawKb > 3.9, 'rawKb should reflect written byte size');
      assert.ok(result.gzipKb > 0 && result.gzipKb < 500, 'gzipKb should be under 500 KiB');
      assert.ok(result.brotliKb > 0 && result.brotliKb < 500, 'brotliKb should be under 500 KiB');
    },
  );
});

test('inspectWasmBudget fails with actionable message when .wasm artifact is missing', () => {
  withTempWorkspace(
    () => {
      // Intentionally leave wasm directory absent.
    },
    (dir) => {
      assert.throws(
        () => inspectWasmBudget(dir, 500),
        /build:wasm/i,
        'Missing WASM error should guide developer to run build:wasm',
      );
    },
  );
});

test('inspectWasmBudget rejects WASM binary exceeding gzip ceiling', () => {
  withTempWorkspace(
    (dir) => {
      // 4 KiB of random bytes compresses to > 4 KiB gzip, exceeding a 2 KiB test ceiling.
      writeFixture(
        path.join(dir, 'packages/gpujs/wasm/gpujs_wasm_bg.wasm'),
        makeIncompressibleBytes(4096),
      );
    },
    (dir) => {
      assert.throws(
        () => inspectWasmBudget(dir, 2),
        /exceeds.*2(\.0)?\s*KB/i,
        'Oversized WASM should be rejected with clear ceiling diagnostic',
      );
    },
  );
});

test('inspectWebGl2LazyChunk discovers dynamic chunk and enforces 0 KB eager isolation', () => {
  withTempWorkspace(
    (dir) => {
      // Entry bundle dynamically imports a hashed WebGL2 chunk and contains no GLSL internals.
      writeFixture(
        path.join(dir, 'packages/gpujs/dist/index.js'),
        `export async function loadFallback() { return import("./index-ABCD1234.js"); }\n`,
      );
      // Lazy chunk contains WebGL2 backend implementation and GLSL ES 3.00 shaders.
      writeFixture(
        path.join(dir, 'packages/gpujs/dist/index-ABCD1234.js'),
        `export class WebGl2RenderBackend { shader = "#version 300 es\\nvoid main(){}"; }\nexport async function createWebGl2Backend() { return new WebGl2RenderBackend(); }\n`,
      );
    },
    (dir) => {
      const result = inspectWebGl2LazyChunk(dir, DEFAULT_BUDGET_THRESHOLDS.maxWebGl2ChunkGzipKb);
      assert.equal(path.basename(result.webgl2Chunk.path), 'index-ABCD1234.js');
      assert.ok(result.webgl2Chunk.gzipKb < 60);
      assert.ok(result.sdkEntry.rawKb > 0);
    },
  );
});

test('inspectWebGl2LazyChunk rejects eager WebGL2 shader leakage inside dist/index.js', () => {
  withTempWorkspace(
    (dir) => {
      // Regression: GLSL shader code leaked statically into the WebGPU entry bundle.
      writeFixture(
        path.join(dir, 'packages/gpujs/dist/index.js'),
        `const leaked = "#version 300 es\\nin vec3 pos;";\nexport const load = () => import("./index-XYZ.js");\n`,
      );
      writeFixture(
        path.join(dir, 'packages/gpujs/dist/index-XYZ.js'),
        `export class WebGl2RenderBackend {}\n`,
      );
    },
    (dir) => {
      assert.throws(
        () => inspectWebGl2LazyChunk(dir, 60),
        /eager|leak|isolated/i,
        'Leaked WebGL2 code in dist/index.js must fail isolation check',
      );
    },
  );
});

test('inspectWebGl2LazyChunk rejects missing dynamic WebGL2 chunk import', () => {
  withTempWorkspace(
    (dir) => {
      writeFixture(
        path.join(dir, 'packages/gpujs/dist/index.js'),
        `export class WebGPURenderer {}\n`,
      );
    },
    (dir) => {
      assert.throws(
        () => inspectWebGl2LazyChunk(dir, 60),
        /dynamic.*import|lazy.*webgl2/i,
        'Missing dynamic WebGL2 chunk import must fail',
      );
    },
  );
});

test('inspectWebGl2LazyChunk rejects oversized lazy WebGL2 chunk', () => {
  withTempWorkspace(
    (dir) => {
      writeFixture(
        path.join(dir, 'packages/gpujs/dist/index.js'),
        `export const load = () => import("./chunk-big.js");\n`,
      );
      // Random hex payload ensures gzip size exceeds 2 KiB synthetic ceiling.
      const bigNoise = makeIncompressibleBytes(4096).toString('base64');
      writeFixture(
        path.join(dir, 'packages/gpujs/dist/chunk-big.js'),
        `export class WebGl2RenderBackend { shader = "#version 300 es"; data = "${bigNoise}"; }\n`,
      );
    },
    (dir) => {
      assert.throws(
        () => inspectWebGl2LazyChunk(dir, 2),
        /exceeds.*2(\.0)?\s*KB/i,
        'Oversized lazy WebGL2 chunk must fail ceiling assertion',
      );
    },
  );
});

test('inspectPackageManifest enforces zero runtime dependencies and public ESM metadata', () => {
  withTempWorkspace(
    (dir) => {
      writeFixture(
        path.join(dir, 'packages/gpujs/package.json'),
        JSON.stringify({
          name: '@gpujs-org/core',
          version: '0.1.1',
          type: 'module',
          sideEffects: false,
          exports: { '.': { import: './dist/index.js', types: './dist/index.d.ts' } },
          publishConfig: { access: 'public' },
        }),
      );
    },
    (dir) => {
      const pkg = inspectPackageManifest(dir);
      assert.equal(pkg.name, '@gpujs-org/core');
    },
  );

  withTempWorkspace(
    (dir) => {
      writeFixture(
        path.join(dir, 'packages/gpujs/package.json'),
        JSON.stringify({
          name: '@gpujs-org/core',
          version: '0.1.1',
          type: 'module',
          sideEffects: false,
          dependencies: { lodash: '^4.17.21' },
          exports: { '.': { import: './dist/index.js', types: './dist/index.d.ts' } },
          publishConfig: { access: 'public' },
        }),
      );
    },
    (dir) => {
      assert.throws(
        () => inspectPackageManifest(dir),
        /zero runtime.*dependencies/i,
        'Runtime dependencies must be rejected',
      );
    },
  );
});

test('inspectWorkspaceVersionParity validates lockstep SemVer across all 4 manifests', () => {
  withTempWorkspace(
    (dir) => {
      writeFixture(path.join(dir, 'package.json'), JSON.stringify({ name: 'gpujs', version: '0.1.1' }));
      writeFixture(
        path.join(dir, 'packages/gpujs/package.json'),
        JSON.stringify({ name: '@gpujs-org/core', version: '0.1.1' }),
      );
      writeFixture(
        path.join(dir, 'Cargo.toml'),
        `[workspace]\nmembers = ["crates/gpujs-wasm"]\n\n[workspace.package]\nversion = "0.1.1"\nedition = "2024"\n`,
      );
      writeFixture(
        path.join(dir, 'crates/gpujs-wasm/Cargo.toml'),
        `[package]\nname = "gpujs-wasm"\nversion = "0.1.1"\nedition = "2024"\n`,
      );
    },
    (dir) => {
      const versions = inspectWorkspaceVersionParity(dir);
      assert.equal(versions.rootPackage, '0.1.1');
      assert.equal(versions.sdkPackage, '0.1.1');
      assert.equal(versions.cargoWorkspace, '0.1.1');
      assert.equal(versions.cargoWasmCrate, '0.1.1');
    },
  );

  withTempWorkspace(
    (dir) => {
      writeFixture(path.join(dir, 'package.json'), JSON.stringify({ name: 'gpujs', version: '0.1.1' }));
      writeFixture(
        path.join(dir, 'packages/gpujs/package.json'),
        JSON.stringify({ name: '@gpujs-org/core', version: '0.1.1' }),
      );
      writeFixture(
        path.join(dir, 'Cargo.toml'),
        `[workspace.package]\nversion = "0.1.0"\n`,
      );
      writeFixture(
        path.join(dir, 'crates/gpujs-wasm/Cargo.toml'),
        `[package]\nname = "gpujs-wasm"\nversion = "0.1.1"\n`,
      );
    },
    (dir) => {
      assert.throws(
        () => inspectWorkspaceVersionParity(dir),
        /version mismatch/i,
        'Skewed Cargo workspace version must fail lockstep assertion',
      );
    },
  );
});

test('verifyAllBudgets passes against the live repository workspace artifacts', () => {
  const report = verifyAllBudgets(repoRoot);
  assert.ok(report.wasm.gzipKb < 500, `Live WASM gzip (${report.wasm.gzipKb.toFixed(2)} KB) >= 500 KB`);
  assert.ok(
    report.webgl2Chunk.gzipKb < 60,
    `Live WebGL2 chunk gzip (${report.webgl2Chunk.gzipKb.toFixed(2)} KB) >= 60 KB`,
  );
  assert.equal(report.versions.rootPackage, report.versions.sdkPackage);
  assert.equal(report.versions.sdkPackage, report.versions.cargoWorkspace);
  assert.equal(report.versions.cargoWorkspace, report.versions.cargoWasmCrate);
});
