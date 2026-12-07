/**
 * Automated pre-publish verification gate for `@gpujs-org/core`:
 * 1. Syncs npm-ready README & license files and validates package.json invariants.
 * 2. Verifies built ESM, DTS, and WASM artifacts (including < 500 KB gzip ceiling & no wasm/.gitignore).
 * 3. Packs a real `.tgz` tarball and runs an isolated consumer TypeScript + Vite 6 smoke build.
 */
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants as zlibConst, gzipSync } from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const pkgDir = path.resolve(rootDir, 'packages/gpujs');

function run(cmd, cwd = rootDir) {
  console.log(`> ${cmd}`);
  execSync(cmd, { cwd, stdio: 'inherit' });
}

// 1. Sync README/licenses & validate package.json metadata
run('node scripts/sync-pkg-readme.mjs');
const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
assert.equal(pkg.name, '@gpujs-org/core', 'Package name must be @gpujs-org/core');
assert.notEqual(pkg.private, true, 'Package must not be private');
assert.equal(pkg.sideEffects, false, 'sideEffects should be false for tree-shaking');
assert.equal(pkg.dependencies, undefined, 'SDK must have ZERO runtime npm dependencies');
assert.equal(pkg.publishConfig?.access, 'public', 'publishConfig.access must be public');

// 2. Verify required build artifacts & zero broken relative links in npm README
for (const rel of [
  'dist/index.js',
  'dist/index.d.ts',
  'wasm/gpujs_wasm.js',
  'wasm/gpujs_wasm_bg.wasm',
  'README.md',
  'CHANGELOG.md',
  'LICENSE-MIT',
  'LICENSE-APACHE',
]) {
  const full = path.join(pkgDir, rel);
  assert.ok(fs.existsSync(full), `Missing required publish artifact: ${rel}`);
  assert.ok(fs.statSync(full).size > 0, `Empty publish artifact: ${rel}`);
}
assert.equal(
  fs.existsSync(path.join(pkgDir, 'wasm/.gitignore')),
  false,
  'packages/gpujs/wasm/.gitignore must not exist (would exclude .wasm from npm tarball)',
);

const npmReadme = fs.readFileSync(path.join(pkgDir, 'README.md'), 'utf8');
assert.equal(npmReadme.includes('./docs/'), false, 'npm README must not contain relative ./docs/ links');
assert.equal(npmReadme.includes('RustCV/gpujs'), false, 'npm README must not reference old RustCV org');

const wasmBuf = fs.readFileSync(path.join(pkgDir, 'wasm/gpujs_wasm_bg.wasm'));
const gzKb = gzipSync(wasmBuf, { level: 9 }).length / 1024;
const brKb =
  brotliCompressSync(wasmBuf, { params: { [zlibConst.BROTLI_PARAM_QUALITY]: 11 } }).length / 1024;
assert.ok(gzKb < 500, `WASM gzip-9 (${gzKb.toFixed(1)} KB) exceeds 500 KB ceiling!`);
console.log(
  `[publish:check] Artifacts verified: wasm raw=${(wasmBuf.length / 1024).toFixed(1)} KB | gzip-9=${gzKb.toFixed(1)} KB | brotli-11=${brKb.toFixed(1)} KB`,
);

// 3. Pack real tarball into temp dir and run isolated consumer TypeScript + Vite smoke build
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
  Scene,
  WebGPURenderer,
} from '@gpujs-org/core';

export async function smoke(canvas: HTMLCanvasElement) {
  const renderer = await WebGPURenderer.create(canvas, { autoResize: true });
  const scene = new Scene();
  const camera = new PerspectiveCamera(45, 16 / 9, 0.05, 50_000);
  const controls = new OrbitControls(camera, canvas);
  scene.add(new DirectionalLight({ castShadow: true }));
  const mat = new CustomShaderMaterial({ mode: 'pbr-hook', vertexHookWgsl: '' });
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
  console.log(`\n[publish:check] PASS! Consumer TS strict typecheck + Vite 6 bundle succeeded (${distAssets.join(', ')})`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
