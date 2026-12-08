/**
 * Synchronizes root documentation and dual-license files into `packages/gpujs/` before publishing
 * `@gpujs-org/core` to npm (`scripts/sync-pkg-readme.mjs`).
 *
 * Why this script exists:
 * - Root `README.md` uses repository-relative links (`./docs/assets/...`, `./CONTRIBUTING.md`,
 *   `./LICENSE-MIT`, etc.) so GitHub renders them cleanly on any branch or fork.
 * - On `npmjs.com`, relative links outside the published tarball 404. This script rewrites every
 *   relative repository link to its canonical `https://raw.githubusercontent.com/...` (images) or
 *   `https://github.com/mojing-org/gpujs/blob/main/...` (docs/policies) URL and copies both license
 *   files directly into `packages/gpujs/`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const pkgDir = path.resolve(rootDir, 'packages/gpujs');

/** Ordered list of relative-to-canonical URL rewrites applied to the npm README. */
const NPM_README_LINK_REWRITES = [
  ['./docs/assets/', 'https://raw.githubusercontent.com/mojing-org/gpujs/main/docs/assets/'],
  ['./docs/', 'https://github.com/mojing-org/gpujs/blob/main/docs/'],
  ['./README.zh-CN.md', 'https://github.com/mojing-org/gpujs/blob/main/README.zh-CN.md'],
  ['./CONTRIBUTING.md', 'https://github.com/mojing-org/gpujs/blob/main/CONTRIBUTING.md'],
  ['./SECURITY.md', 'https://github.com/mojing-org/gpujs/blob/main/SECURITY.md'],
  [
    './packages/gpujs/CHANGELOG.md',
    'https://github.com/mojing-org/gpujs/blob/main/packages/gpujs/CHANGELOG.md',
  ],
  ['./LICENSE-MIT', 'https://github.com/mojing-org/gpujs/blob/main/LICENSE-MIT'],
  ['./LICENSE-APACHE', 'https://github.com/mojing-org/gpujs/blob/main/LICENSE-APACHE'],
];

// 1. Copy dual-license texts so both MIT and Apache-2.0 ship inside the npm tarball.
for (const lic of ['LICENSE-MIT', 'LICENSE-APACHE']) {
  fs.copyFileSync(path.join(rootDir, lic), path.join(pkgDir, lic));
}

// 2. Transform root README.md into an npmjs.com-safe README with zero broken relative links.
let readme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf8');
for (const [relativePrefix, canonicalUrl] of NPM_README_LINK_REWRITES) {
  readme = readme.replaceAll(relativePrefix, canonicalUrl);
}

fs.writeFileSync(path.join(pkgDir, 'README.md'), readme);
console.log('[sync-pkg] Synced packages/gpujs/{README.md,LICENSE-MIT,LICENSE-APACHE} for npmjs.com');
