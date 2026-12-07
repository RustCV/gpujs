import fs from 'node:fs';
import path from 'node:path';

/**
 * Injects a `<link rel="preload" as="fetch" crossorigin />` tag (and optional
 * `<meta name="gpujs-wasm-url" />` for shared-cache sub-apps) right before `</head>`.
 * Idempotent: running twice with the same href will not duplicate tags.
 */
export function injectWasmPreload(html, wasmHref, options = {}) {
  const { includeSharedMeta = false } = options;
  const preloadTag = `<link rel="preload" href="${wasmHref}" as="fetch" crossorigin />`;
  const metaTag = `<meta name="gpujs-wasm-url" content="${wasmHref}" />`;

  let out = html;
  const inserts = [];
  if (!out.includes(`href="${wasmHref}"`)) {
    inserts.push(`    ${preloadTag}`);
  }
  if (includeSharedMeta && !out.includes('name="gpujs-wasm-url"')) {
    inserts.push(`    ${metaTag}`);
  }
  if (inserts.length === 0) return out;
  return out.replace('</head>', `${inserts.join('\n')}\n  </head>`);
}

/**
 * Post-processes the unified static site bundle (`apps/website/dist`):
 * 1. Injects a parallel `<link rel="preload">` for the hashed `.wasm` binary into `index.html`
 *    so the browser starts fetching WebAssembly immediately on byte 0 instead of waiting for JS.
 * 2. Deduplicates the identical `.wasm` copy inside `playground/assets/` and points
 *    `playground/index.html` at `../assets/<wasm>` via `<meta name="gpujs-wasm-url">` + preload,
 *    giving 100% browser cache reuse (0 KB re-download) when navigating from homepage -> Playground.
 */
export function dedupeSiteWasmAndInjectPreload(websiteDistDir) {
  const assetsDir = path.join(websiteDistDir, 'assets');
  const pgAssetsDir = path.join(websiteDistDir, 'playground/assets');
  const siteIndex = path.join(websiteDistDir, 'index.html');
  const pgIndex = path.join(websiteDistDir, 'playground/index.html');

  const wasmFile = fs.existsSync(assetsDir)
    ? fs.readdirSync(assetsDir).find((f) => f.startsWith('gpujs_wasm_bg-') && f.endsWith('.wasm')) ??
      null
    : null;

  if (!wasmFile) {
    return { wasmFile: null, removedDuplicateBytes: 0 };
  }

  // 1. Inject parallel preload into website index.html
  if (fs.existsSync(siteIndex)) {
    const html = fs.readFileSync(siteIndex, 'utf8');
    fs.writeFileSync(siteIndex, injectWasmPreload(html, `./assets/${wasmFile}`));
  }

  // 2. Remove duplicate .wasm inside playground/assets and share ../assets/<wasmFile>
  let removedDuplicateBytes = 0;
  if (fs.existsSync(pgAssetsDir)) {
    for (const f of fs.readdirSync(pgAssetsDir)) {
      if (f.startsWith('gpujs_wasm_bg-') && f.endsWith('.wasm')) {
        const dupPath = path.join(pgAssetsDir, f);
        removedDuplicateBytes += fs.statSync(dupPath).size;
        fs.rmSync(dupPath);
      }
    }
  }

  if (fs.existsSync(pgIndex)) {
    const html = fs.readFileSync(pgIndex, 'utf8');
    fs.writeFileSync(
      pgIndex,
      injectWasmPreload(html, `../assets/${wasmFile}`, { includeSharedMeta: true }),
    );
  }

  return { wasmFile, removedDuplicateBytes };
}
