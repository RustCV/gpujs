/**
 * Automated Pre-Publish Verification Gate for `@gpujs-org/core` (`scripts/verify-npm-package.mjs`).
 *
 * Guarantees that the exact tarball published to npm will install, typecheck, and bundle cleanly
 * in a brand-new downstream consumer project:
 *
 * 1. Syncs npm-safe `README.md` and dual-license files via `scripts/sync-pkg-readme.mjs`.
 * 2. Runs constitutional size, isolation, zero-dependency, and workspace version parity checks via
 *    `verifyAllBudgets()` (WASM `< 500 KB` gzip, lazy WebGL2 chunk `< 60 KB` gzip, `0 KB` eager leak).
 * 3. Verifies every required publish artifact exists, `wasm/.gitignore` is absent (otherwise `npm pack`
 *    would silently omit `.wasm`!), and `packages/gpujs/README.md` has zero broken relative links.
 * 4. Runs `npm pack` to produce a real `.tgz` archive, installs it in a temporary isolated consumer
 *    project with TypeScript 5.8 (strict mode) and Vite 6, exercises BOTH WebGPU and WebGL2 public
 *    API types (`backend`, `fallback`, `renderer.backend`, `vertexGlsl`, `fragmentGlsl`), and verifies
 *    Vite emits both the `.wasm` asset and code-split JS chunks.
 */
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { verifyAllBudgets } from './verify-budgets.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const pkgDir = path.resolve(rootDir, 'packages/gpujs');

/**
 * Executes a shell command synchronously, inheriting stdio so CI logs remain transparent.
 *
 * @param {string} cmd - Command line to run.
 * @param {string} [cwd=rootDir] - Working directory for execution.
 */
function run(cmd, cwd = rootDir) {
  console.log(`> ${cmd}`);
  execSync(cmd, { cwd, stdio: 'inherit' });
}

// 1. Sync README & licenses into packages/gpujs/ and enforce all constitutional budgets.
run('node scripts/sync-pkg-readme.mjs');
const budgetReport = verifyAllBudgets(rootDir);

// 2. Verify every required publish artifact is present and non-empty.
const requiredArtifacts = [
  'dist/index.js',
  'dist/index.d.ts',
  'wasm/gpujs_wasm.js',
  'wasm/gpujs_wasm_bg.wasm',
  'README.md',
  'CHANGELOG.md',
  'LICENSE-MIT',
  'LICENSE-APACHE',
];
for (const rel of requiredArtifacts) {
  const full = path.join(pkgDir, rel);
  assert.ok(fs.existsSync(full), `Missing required publish artifact: ${rel}`);
  assert.ok(fs.statSync(full).size > 0, `Empty publish artifact: ${rel}`);
}

// `wasm-pack` emits a `wasm/.gitignore` containing `*` by default; if left behind, `npm pack`
// respects `.gitignore` and silently strips `.wasm` from the published tarball!
assert.equal(
  fs.existsSync(path.join(pkgDir, 'wasm/.gitignore')),
  false,
  'packages/gpujs/wasm/.gitignore must not exist (would exclude .wasm from npm tarball)',
);

// Ensure every relative repository link was rewritten to canonical GitHub URLs for npmjs.com.
const npmReadme = fs.readFileSync(path.join(pkgDir, 'README.md'), 'utf8');
for (const forbiddenRelativeLink of [
  './docs/',
  './CONTRIBUTING.md',
  './SECURITY.md',
  './README.zh-CN.md',
  './packages/gpujs/CHANGELOG.md',
  'RustCV/gpujs',
]) {
  assert.equal(
    npmReadme.includes(forbiddenRelativeLink),
    false,
    `npm README must not contain unrewritten or stale link: "${forbiddenRelativeLink}"`,
  );
}

console.log(
  `[publish:check] Artifacts verified (v${budgetReport.versions.sdkPackage}): ` +
    `wasm gzip-9=${budgetReport.wasm.gzipKb.toFixed(2)} KB (br=${budgetReport.wasm.brotliKb.toFixed(2)} KB) | ` +
    `webgl2 chunk gzip-9=${budgetReport.webgl2Chunk.gzipKb.toFixed(2)} KB (br=${budgetReport.webgl2Chunk.brotliKb.toFixed(2)} KB)`,
);

// 3. Pack a real `.tgz` tarball into an isolated temp workspace and verify TS strict + Vite 6 build.
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gpujs-publish-check-'));
try {
  run(`npm --workspace packages/gpujs pack --pack-destination "${tmpRoot}"`);
  const tgzFile = fs.readdirSync(tmpRoot).find((f) => f.endsWith('.tgz'));
  assert.ok(tgzFile, 'Expected npm pack to emit .tgz tarball');
  const tgzPath = path.join(tmpRoot, tgzFile);

  const consumerDir = path.join(tmpRoot, 'consumer');
  fs.mkdirSync(path.join(consumerDir, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(consumerDir, 'package.json'),
    JSON.stringify(
      {
        name: 'gpujs-consumer-smoke',
        private: true,
        type: 'module',
        scripts: {
          typecheck: 'tsc --noEmit',
          build: 'vite build',
        },
        dependencies: {
          '@gpujs-org/core': `file:${tgzPath}`,
        },
        devDependencies: {
          typescript: '^5.8.2',
          vite: '^6.3.5',
        },
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(consumerDir, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
          noEmit: true,
          lib: ['ES2022', 'DOM'],
        },
        include: ['src'],
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(consumerDir, 'index.html'),
    '<!doctype html><html><body><canvas id="c"></canvas><script type="module" src="/src/main.ts"></script></body></html>',
  );

  // Exercise the full public surface, including v0.1.1 dual-backend options & GLSL overrides.
  fs.writeFileSync(
    path.join(consumerDir, 'src/main.ts'),
    `import {
  BoxGeometry,
  CustomShaderMaterial,
  DirectionalLight,
  DirtyMask,
  Mesh,
  OrbitControls,
  PbrMaterial,
  PerspectiveCamera,
  type RendererBackendKind,
  type RendererBackendPreference,
  type RendererFallbackMode,
  Scene,
  WebGPURenderer,
} from '@gpujs-org/core';

export async function smoke(
  canvas: HTMLCanvasElement,
  backend: RendererBackendPreference = 'auto',
  fallback: RendererFallbackMode = 'webgl2',
): Promise<RendererBackendKind> {
  const renderer = await WebGPURenderer.create(canvas, {
    autoResize: true,
    backend,
    fallback,
  });
  const scene = new Scene();
  const camera = new PerspectiveCamera(45, 16 / 9, 0.05, 50_000);
  const controls = new OrbitControls(camera, canvas);
  scene.add(new DirectionalLight({ castShadow: true }));
  const mat = new CustomShaderMaterial({
    mode: 'pbr-hook',
    vertexHookWgsl: '',
    vertexGlsl: '#version 300 es\\nvoid main() { gl_Position = vec4(0.0); }',
    fragmentGlsl: '#version 300 es\\nprecision highp float; out vec4 c; void main() { c = vec4(1.0); }',
  });
  await renderer.compileCustomMaterial(mat);
  scene.add(new Mesh(BoxGeometry.create(1, 1, 1), new PbrMaterial({ metallic: 0.8 })));
  const pool = scene.createInstancedPool({
    geometry: BoxGeometry.create(0.5, 0.5, 0.5),
    material: new PbrMaterial(),
    capacity: 100,
    transformMode: 'trs',
  });
  pool.markDirtyRange(0, 100, DirtyMask.TRANSFORMS);
  controls.update(0.016);
  renderer.render(scene, camera);
  return renderer.backend;
}

// Invoke smoke() from the HTML entry point so Rollup/Vite actually bundles the engine
// instead of tree-shaking an unused export (proving both .wasm and lazy WebGL2 chunking).
const el = document.getElementById('c') as HTMLCanvasElement | null;
if (el) {
  void smoke(el);
}
`,
  );

  run('npm install --no-audit --no-fund', consumerDir);
  run('npm run typecheck', consumerDir);
  run('npm run build', consumerDir);

  const distAssets = fs.readdirSync(path.join(consumerDir, 'dist/assets'));
  assert.ok(
    distAssets.some((f) => f.endsWith('.wasm')),
    `Consumer Vite build missing .wasm asset! Found: ${distAssets.join(', ')}`,
  );

  // Confirm Vite preserved dynamic code-splitting for the lazy WebGL2 backend (at least 2 JS files).
  const jsAssets = distAssets.filter((f) => f.endsWith('.js'));
  assert.ok(
    jsAssets.length >= 2,
    `Expected consumer Vite build to emit separate lazy WebGL2 JS chunk (>= 2 JS assets), found: ${jsAssets.join(', ')}`,
  );

  console.log(
    `\n[publish:check] PASS! Consumer TS strict typecheck + Vite 6 bundle succeeded (${distAssets.join(', ')})`,
  );
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
