import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants as zlibConst, gzipSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const outDir = resolve(rootDir, 'packages/gpujs/wasm');
const wasmCrateDir = resolve(rootDir, 'crates/gpujs-wasm');

function hasCommand(cmd) {
  try {
    execSync(`command -v ${cmd}`, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function run(cmd, cwd = rootDir, extraEnv = {}) {
  console.log(`> ${cmd}`);
  execSync(cmd, { cwd, stdio: 'inherit', env: { ...process.env, ...extraEnv } });
}

mkdirSync(outDir, { recursive: true });

// Enable WASM SIMD128 for faster CPU math/BVH/image decoding (universally supported by all WebGPU browsers).
const existingRustFlags = process.env.RUSTFLAGS ? `${process.env.RUSTFLAGS} ` : '';
const wasmEnv = { RUSTFLAGS: `${existingRustFlags}-C target-feature=+simd128` };

if (hasCommand('wasm-pack')) {
  run(
    `wasm-pack build "${wasmCrateDir}" --target web --release --out-dir "${outDir}" --out-name gpujs_wasm`,
    rootDir,
    wasmEnv,
  );
} else if (hasCommand('wasm-bindgen')) {
  run('cargo build -p gpujs-wasm --target wasm32-unknown-unknown --release', rootDir, wasmEnv);
  const rawWasm = resolve(rootDir, 'target/wasm32-unknown-unknown/release/gpujs_wasm.wasm');
  run(`wasm-bindgen --target web --out-dir "${outDir}" --out-name gpujs_wasm "${rawWasm}"`);
} else {
  console.error(
    'Neither `wasm-pack` nor `wasm-bindgen` was found on PATH.\n' +
      'Install wasm32 target & wasm-pack with:\n' +
      '  rustup target add wasm32-unknown-unknown\n' +
      '  cargo install wasm-pack\n',
  );
  process.exit(1);
}

const wasmFile = resolve(outDir, 'gpujs_wasm_bg.wasm');
// Remove wasm-pack's auto-generated `.gitignore` (`*`) and nested `package.json` so
// `npm pack` / `pnpm pack` / `bun` always bundle `wasm/*.wasm` and `wasm/*.js`.
for (const junk of ['.gitignore', 'package.json']) {
  const p = resolve(outDir, junk);
  if (existsSync(p)) rmSync(p);
}
if (existsSync(wasmFile)) {
  if (!hasCommand('wasm-pack') && hasCommand('wasm-opt')) {
    run(
      `wasm-opt -Oz --enable-bulk-memory --enable-nontrapping-float-to-int --enable-simd --strip-debug --strip-producers --converge "${wasmFile}" -o "${wasmFile}"`,
    );
  }
  const rawBuf = readFileSync(wasmFile);
  const rawBytes = statSync(wasmFile).size;
  const gzipBytes = gzipSync(rawBuf, { level: 9 }).length;
  const brotliBytes = brotliCompressSync(rawBuf, {
    params: { [zlibConst.BROTLI_PARAM_QUALITY]: 11 },
  }).length;
  const rawKb = (rawBytes / 1024).toFixed(1);
  const gzipKb = (gzipBytes / 1024).toFixed(1);
  const brKb = (brotliBytes / 1024).toFixed(1);
  console.log(
    `\n[gpujs wasm budget] raw=${rawKb} KB | gzip-9=${gzipKb} KB | brotli-11=${brKb} KB (Constitution ceiling: 500.0 KB gzip)`,
  );
  if (gzipBytes > 500 * 1024) {
    console.warn(`WARNING: WASM gzip size (${gzipKb} KB) exceeded 500 KB Constitution ceiling!`);
  }
}
