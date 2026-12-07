/**
 * Synchronizes root `README.md`, `LICENSE-MIT`, and `LICENSE-APACHE` into `packages/gpujs/`
 * with absolute GitHub Raw/Blob URLs so images and documentation links render cleanly on npmjs.com.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const pkgDir = path.resolve(rootDir, 'packages/gpujs');

for (const lic of ['LICENSE-MIT', 'LICENSE-APACHE']) {
  fs.copyFileSync(path.join(rootDir, lic), path.join(pkgDir, lic));
}

let readme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf8');
readme = readme
  .replaceAll('./docs/assets/', 'https://raw.githubusercontent.com/gpujs-org/gpujs/main/docs/assets/')
  .replaceAll('./docs/', 'https://github.com/gpujs-org/gpujs/blob/main/docs/')
  .replaceAll('./README.zh-CN.md', 'https://github.com/gpujs-org/gpujs/blob/main/README.zh-CN.md')
  .replaceAll('./LICENSE-MIT', 'https://github.com/gpujs-org/gpujs/blob/main/LICENSE-MIT')
  .replaceAll('./LICENSE-APACHE', 'https://github.com/gpujs-org/gpujs/blob/main/LICENSE-APACHE');

fs.writeFileSync(path.join(pkgDir, 'README.md'), readme);
console.log('[sync-pkg] Synced packages/gpujs/{README.md,LICENSE-MIT,LICENSE-APACHE} for npmjs.com');
