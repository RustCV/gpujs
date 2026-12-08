/**
 * Constitutional Bundle Size, Isolation & Version Lockstep Verifier (`scripts/verify-budgets.mjs`).
 *
 * Enforces the non-negotiable size, architectural isolation, packaging, and release invariants
 * defined in `specs/constitution.md` (v1.2) and `specs/007-ci-docs-release-v011/spec.md`:
 *
 * 1. **Core WASM Ceiling (`NFR-001`)**:
 *    `packages/gpujs/wasm/gpujs_wasm_bg.wasm` MUST compress to `< 500 KB` under `gzip -9`.
 * 2. **Lazy WebGL2 Chunk Ceiling & `0 KB` WebGPU Isolation (`FR-001`, `ADR-011`)**:
 *    - `packages/gpujs/dist/index.js` MUST load the isolated WebGL2 compatibility backend via a
 *      dynamic `import("./...")` chunk rather than statically bundling WebGL2 shader/backend code.
 *    - The dynamically referenced WebGL2 chunk MUST compress to `< 60 KB` under `gzip -9`.
 *    - `dist/index.js` MUST NOT contain WebGL2 GLSL markers (`#version 300 es`, `WebGl2RenderBackend`)
 *      so WebGPU-capable browsers incur strictly `0 KB` of WebGL2 compatibility overhead.
 * 3. **Zero-Dependency SDK Invariant (`NFR-002`)**:
 *    `packages/gpujs/package.json` MUST declare zero runtime `dependencies`, `sideEffects: false`,
 *    public npm access, and valid ESM `exports`.
 * 4. **Workspace Version Lockstep (`FR-008`)**:
 *    Root `package.json`, `packages/gpujs/package.json`, root `Cargo.toml` (`[workspace.package]`),
 *    and `crates/gpujs-wasm/Cargo.toml` (`[package]`) MUST carry identical SemVer strings.
 *
 * Usage:
 *   node scripts/verify-budgets.mjs
 *   npm run check:budgets
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants as zlibConst, gzipSync } from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const defaultRepoRoot = path.resolve(__dirname, '..');

/**
 * Default constitutional budget ceilings (in KiB = 1024 bytes).
 *
 * Kept exported so unit tests and CI tooling share one single source of truth.
 */
export const DEFAULT_BUDGET_THRESHOLDS = Object.freeze({
  /** Maximum gzip-9 compressed size of `gpujs_wasm_bg.wasm` (Constitution §3). */
  maxWasmGzipKb: 500,
  /** Maximum gzip-9 compressed size of the dynamically loaded WebGL2 chunk (Constitution §3). */
  maxWebGl2ChunkGzipKb: 60,
});

/**
 * Signatures unique to the isolated WebGL2 compatibility backend.
 *
 * If any of these strings appear inside the primary WebGPU entry file (`dist/index.js`),
 * code-splitting has broken and WebGPU users would pay the WebGL2 bundle cost eagerly.
 */
const WEBGL2_LEAK_SIGNATURES = ['#version 300 es', 'WebGl2RenderBackend'];

/**
 * Signatures used to positively identify which dynamically imported chunk inside
 * `packages/gpujs/dist/` is the lazy WebGL2 compatibility backend bundle.
 */
const WEBGL2_CHUNK_SIGNATURES = ['WebGl2RenderBackend', 'createWebGl2Backend', '#version 300 es'];

/**
 * Computes raw, maximum-compression gzip (`level: 9`), and maximum-compression Brotli
 * (`quality: 11`) sizes in KiB for an in-memory artifact buffer.
 *
 * @param {Buffer} buf - Raw artifact bytes read from disk.
 * @returns {{ rawKb: number, gzipKb: number, brotliKb: number }} Measured sizes in KiB.
 */
export function measureBufferSizes(buf) {
  const gzipBuf = gzipSync(buf, { level: 9 });
  const brotliBuf = brotliCompressSync(buf, {
    params: { [zlibConst.BROTLI_PARAM_QUALITY]: 11 },
  });
  return {
    rawKb: buf.length / 1024,
    gzipKb: gzipBuf.length / 1024,
    brotliKb: brotliBuf.length / 1024,
  };
}

/**
 * Verifies the compiled Rust/WASM core binary against the constitutional gzip-9 ceiling.
 *
 * @param {string} rootDir - Workspace root directory.
 * @param {number} [maxWasmGzipKb=DEFAULT_BUDGET_THRESHOLDS.maxWasmGzipKb] - Upper bound in KiB.
 * @returns {{ path: string, rawKb: number, gzipKb: number, brotliKb: number }} Verified WASM metrics.
 */
export function inspectWasmBudget(
  rootDir,
  maxWasmGzipKb = DEFAULT_BUDGET_THRESHOLDS.maxWasmGzipKb,
) {
  const wasmPath = path.join(rootDir, 'packages/gpujs/wasm/gpujs_wasm_bg.wasm');
  if (!fs.existsSync(wasmPath)) {
    throw new Error(
      `Missing WASM artifact at ${wasmPath}. Run "npm run build:wasm" before checking budgets.`,
    );
  }

  const wasmBuf = fs.readFileSync(wasmPath);
  assert.ok(wasmBuf.length > 0, `WASM artifact is empty: ${wasmPath}`);

  const metrics = measureBufferSizes(wasmBuf);
  if (metrics.gzipKb >= maxWasmGzipKb) {
    throw new Error(
      `WASM gzip-9 size (${metrics.gzipKb.toFixed(2)} KB) exceeds ${maxWasmGzipKb} KB constitutional ceiling (${wasmPath}).`,
    );
  }

  return { path: wasmPath, ...metrics };
}

/**
 * Discovers the dynamically imported WebGL2 compatibility chunk from `packages/gpujs/dist/index.js`,
 * confirms zero eager leakage of WebGL2 code into `dist/index.js`, and asserts that the lazy
 * WebGL2 chunk stays strictly under the constitutional gzip-9 ceiling.
 *
 * Why dynamic discovery instead of a hardcoded filename?
 * `tsup` / esbuild emits content-hashed chunk filenames (e.g. `index-XXXXXXXX.js`) that change
 * whenever WebGL2 source code changes. Inspecting `import("./...")` expressions directly inside
 * `dist/index.js` avoids brittle filename assumptions while proving code splitting is active.
 *
 * @param {string} rootDir - Workspace root directory.
 * @param {number} [maxWebGl2ChunkGzipKb=DEFAULT_BUDGET_THRESHOLDS.maxWebGl2ChunkGzipKb] - Upper bound in KiB.
 * @returns {{
 *   sdkEntry: { path: string, rawKb: number, gzipKb: number, brotliKb: number },
 *   webgl2Chunk: { path: string, rawKb: number, gzipKb: number, brotliKb: number },
 * }} Verified SDK entry and lazy WebGL2 chunk size metrics.
 */
export function inspectWebGl2LazyChunk(
  rootDir,
  maxWebGl2ChunkGzipKb = DEFAULT_BUDGET_THRESHOLDS.maxWebGl2ChunkGzipKb,
) {
  const distDir = path.join(rootDir, 'packages/gpujs/dist');
  const entryPath = path.join(distDir, 'index.js');
  if (!fs.existsSync(entryPath)) {
    throw new Error(
      `Missing SDK entry bundle at ${entryPath}. Run "npm run build:sdk" before checking budgets.`,
    );
  }

  const entryBuf = fs.readFileSync(entryPath);
  assert.ok(entryBuf.length > 0, `SDK entry bundle is empty: ${entryPath}`);
  const entryText = entryBuf.toString('utf8');

  // Step 1: Guarantee zero eager WebGL2 code leakage into the initial WebGPU bundle.
  for (const signature of WEBGL2_LEAK_SIGNATURES) {
    if (entryText.includes(signature)) {
      throw new Error(
        `Isolated WebGL2 violation: detected eager WebGL2 code leak ("${signature}") inside ${entryPath}. WebGL2 must remain strictly lazy-loaded via dynamic import().`,
      );
    }
  }

  // Step 2: Extract every local dynamic `import("./...")` / `import('./...')` specifier from dist/index.js.
  const dynamicImportPattern = /\bimport\s*\(\s*["'](\.[^"']+\.js)["']\s*\)/g;
  const candidateRelPaths = new Set();
  for (const match of entryText.matchAll(dynamicImportPattern)) {
    candidateRelPaths.add(match[1]);
  }

  if (candidateRelPaths.size === 0) {
    throw new Error(
      `No dynamic import("./...js") found in ${entryPath}. Expected lazy WebGL2 compatibility chunk.`,
    );
  }

  // Step 3: Locate the referenced chunk containing the WebGL2 compatibility backend.
  let webgl2ChunkPath = null;
  let webgl2ChunkBuf = null;
  for (const rel of candidateRelPaths) {
    const resolved = path.resolve(distDir, rel);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Dynamic import "${rel}" in ${entryPath} points to missing file: ${resolved}`);
    }
    const buf = fs.readFileSync(resolved);
    const text = buf.toString('utf8');
    if (WEBGL2_CHUNK_SIGNATURES.some((sig) => text.includes(sig))) {
      webgl2ChunkPath = resolved;
      webgl2ChunkBuf = buf;
      break;
    }
  }

  if (!webgl2ChunkPath || !webgl2ChunkBuf) {
    throw new Error(
      `Found dynamic chunk(s) [${[...candidateRelPaths].join(', ')}] in ${entryPath}, but none contained the lazy WebGL2 compatibility backend.`,
    );
  }

  const chunkMetrics = measureBufferSizes(webgl2ChunkBuf);
  if (chunkMetrics.gzipKb >= maxWebGl2ChunkGzipKb) {
    throw new Error(
      `Lazy WebGL2 chunk gzip-9 size (${chunkMetrics.gzipKb.toFixed(2)} KB) exceeds ${maxWebGl2ChunkGzipKb} KB constitutional ceiling (${webgl2ChunkPath}).`,
    );
  }

  return {
    sdkEntry: { path: entryPath, ...measureBufferSizes(entryBuf) },
    webgl2Chunk: { path: webgl2ChunkPath, ...chunkMetrics },
  };
}

/**
 * Validates that `packages/gpujs/package.json` honors the zero-dependency ESM packaging contract.
 *
 * @param {string} rootDir - Workspace root directory.
 * @returns {Record<string, unknown>} Parsed package manifest.
 */
export function inspectPackageManifest(rootDir) {
  const pkgPath = path.join(rootDir, 'packages/gpujs/package.json');
  if (!fs.existsSync(pkgPath)) {
    throw new Error(`Missing SDK package manifest: ${pkgPath}`);
  }

  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.name, '@gpujs-org/core', 'SDK package name must be "@gpujs-org/core"');
  assert.notEqual(pkg.private, true, 'SDK package must not be private');
  assert.equal(pkg.type, 'module', 'SDK package must be pure ESM ("type": "module")');
  assert.equal(pkg.sideEffects, false, 'SDK package must declare "sideEffects": false');
  assert.equal(
    pkg.publishConfig?.access,
    'public',
    'SDK package must declare publishConfig.access = "public"',
  );

  // Zero runtime dependency law: both absent and empty `{}` would be suspicious, so reject any key.
  const depKeys = pkg.dependencies ? Object.keys(pkg.dependencies) : [];
  if (depKeys.length > 0) {
    throw new Error(
      `SDK package must maintain zero runtime npm dependencies, found: ${depKeys.join(', ')}`,
    );
  }

  assert.ok(
    pkg.exports?.['.']?.import && pkg.exports?.['.']?.types,
    'SDK package must declare valid "." ESM import and types exports',
  );

  return pkg;
}

/**
 * Extracts a `version = "x.y.z"` field from a specific TOML section header (`[workspace.package]`
 * or `[package]`) without introducing any third-party TOML parser dependency.
 *
 * @param {string} tomlContent - Full UTF-8 contents of a Cargo.toml file.
 * @param {string} sectionHeader - Exact section header line to match, e.g. `[workspace.package]`.
 * @param {string} sourcePath - File path included in diagnostic error messages.
 * @returns {string} Extracted SemVer string.
 */
function extractTomlSectionVersion(tomlContent, sectionHeader, sourcePath) {
  const lines = tomlContent.split(/\r?\n/);
  let inTargetSection = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('[') && line.endsWith(']')) {
      inTargetSection = line === sectionHeader;
      continue;
    }
    if (inTargetSection) {
      const match = /^version\s*=\s*"([^"]+)"/.exec(line);
      if (match) {
        return match[1];
      }
    }
  }

  throw new Error(`Could not locate version = "..." inside ${sectionHeader} of ${sourcePath}`);
}

/**
 * Verifies that all four authoritative workspace manifests share an identical SemVer version
 * string so JavaScript/npm and Rust/Cargo releases stay strictly in lockstep.
 *
 * Checked manifests:
 * 1. `package.json` (workspace root)
 * 2. `packages/gpujs/package.json` (`@gpujs-org/core` npm package)
 * 3. `Cargo.toml` (`[workspace.package]`)
 * 4. `crates/gpujs-wasm/Cargo.toml` (`[package]`)
 *
 * @param {string} rootDir - Workspace root directory.
 * @returns {{
 *   rootPackage: string,
 *   sdkPackage: string,
 *   cargoWorkspace: string,
 *   cargoWasmCrate: string,
 * }} Extracted version strings across all four manifests.
 */
export function inspectWorkspaceVersionParity(rootDir) {
  const rootPkgPath = path.join(rootDir, 'package.json');
  const sdkPkgPath = path.join(rootDir, 'packages/gpujs/package.json');
  const cargoWorkspacePath = path.join(rootDir, 'Cargo.toml');
  const cargoWasmPath = path.join(rootDir, 'crates/gpujs-wasm/Cargo.toml');

  const rootPackage = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8')).version;
  const sdkPackage = JSON.parse(fs.readFileSync(sdkPkgPath, 'utf8')).version;
  const cargoWorkspace = extractTomlSectionVersion(
    fs.readFileSync(cargoWorkspacePath, 'utf8'),
    '[workspace.package]',
    cargoWorkspacePath,
  );
  const cargoWasmCrate = extractTomlSectionVersion(
    fs.readFileSync(cargoWasmPath, 'utf8'),
    '[package]',
    cargoWasmPath,
  );

  const versions = { rootPackage, sdkPackage, cargoWorkspace, cargoWasmCrate };
  const semverPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
  for (const [label, value] of Object.entries(versions)) {
    if (typeof value !== 'string' || !semverPattern.test(value)) {
      throw new Error(`Invalid SemVer string for ${label}: "${String(value)}"`);
    }
  }

  const uniqueVersions = new Set(Object.values(versions));
  if (uniqueVersions.size !== 1) {
    throw new Error(
      `Workspace version mismatch detected across manifests: ${JSON.stringify(versions)}. All four manifests must match in lockstep.`,
    );
  }

  return versions;
}

/**
 * Runs every constitutional budget, isolation, packaging, and version-parity check and
 * returns a structured report suitable for logging or programmatic assertions.
 *
 * @param {string} [rootDir=defaultRepoRoot] - Workspace root directory.
 * @param {{ maxWasmGzipKb?: number, maxWebGl2ChunkGzipKb?: number }} [thresholds] - Optional ceiling overrides.
 * @returns {{
 *   wasm: { path: string, rawKb: number, gzipKb: number, brotliKb: number },
 *   sdkEntry: { path: string, rawKb: number, gzipKb: number, brotliKb: number },
 *   webgl2Chunk: { path: string, rawKb: number, gzipKb: number, brotliKb: number },
 *   versions: { rootPackage: string, sdkPackage: string, cargoWorkspace: string, cargoWasmCrate: string },
 * }} Complete verified budget report.
 */
export function verifyAllBudgets(rootDir = defaultRepoRoot, thresholds = {}) {
  const maxWasmGzipKb = thresholds.maxWasmGzipKb ?? DEFAULT_BUDGET_THRESHOLDS.maxWasmGzipKb;
  const maxWebGl2ChunkGzipKb =
    thresholds.maxWebGl2ChunkGzipKb ?? DEFAULT_BUDGET_THRESHOLDS.maxWebGl2ChunkGzipKb;

  inspectPackageManifest(rootDir);
  const versions = inspectWorkspaceVersionParity(rootDir);
  const wasm = inspectWasmBudget(rootDir, maxWasmGzipKb);
  const { sdkEntry, webgl2Chunk } = inspectWebGl2LazyChunk(rootDir, maxWebGl2ChunkGzipKb);

  return { wasm, sdkEntry, webgl2Chunk, versions };
}

/**
 * CLI entrypoint: prints a human-readable budget summary when executed directly via `node`.
 */
function runCli() {
  const report = verifyAllBudgets(defaultRepoRoot);
  const fmt = (m) =>
    `raw=${m.rawKb.toFixed(2)} KB | gzip-9=${m.gzipKb.toFixed(2)} KB | brotli-11=${m.brotliKb.toFixed(2)} KB`;

  console.log('[check:budgets] Constitutional Size & Isolation Verification PASS');
  console.log(`  Version lockstep : v${report.versions.sdkPackage} (4/4 manifests aligned)`);
  console.log(
    `  Core WASM        : ${fmt(report.wasm)} (ceiling < ${DEFAULT_BUDGET_THRESHOLDS.maxWasmGzipKb} KB gzip)`,
  );
  console.log(`  SDK Entry ESM    : ${fmt(report.sdkEntry)} (0 KB eager WebGL2 leakage)`);
  console.log(
    `  Lazy WebGL2 Chunk: ${fmt(report.webgl2Chunk)} (${path.basename(report.webgl2Chunk.path)}, ceiling < ${DEFAULT_BUDGET_THRESHOLDS.maxWebGl2ChunkGzipKb} KB gzip)`,
  );
}

// Guard CLI execution so importing this module in unit tests never prints or exits unexpectedly.
const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectExecution) {
  runCli();
}
