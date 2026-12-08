# Installation & Setup

`@gpujs-org/core` is published as an ES module (`"type": "module"`) with full TypeScript declarations and a pre-compiled SIMD128 WebAssembly binary bundled under `@gpujs-org/core/wasm/`. It has **`0` runtime dependencies**.

## Install the Package

::: code-group

```bash [npm]
npm install @gpujs-org/core
```

```bash [pnpm]
pnpm add @gpujs-org/core
```

```bash [bun]
bun add @gpujs-org/core
```

:::

Requirements:
- **Node.js `>= 18.0.0`** for local tooling and bundlers.
- Any modern browser with **WebGPU** (over HTTPS or `http://localhost`) or **WebGL2** (automatic `28.2 KB` gzip lazy fallback on mobile & non-WebGPU browsers; see [WebGL2 Compatibility & Mobile](/concepts/webgl2-compatibility)).

## Vite Configuration

Vite's dependency pre-bundler (`esbuild`) transforms packages in `node_modules` into `.vite/deps`, which breaks relative `new URL('./gpujs_wasm_bg.wasm', import.meta.url)` asset resolution during `vite dev`.

Exclude `@gpujs-org/core` from Vite's `optimizeDeps` in `vite.config.ts`:

```ts
import { defineConfig } from 'vite';

export default defineConfig({
  optimizeDeps: {
    exclude: ['@gpujs-org/core'],
  },
});
```

With `optimizeDeps.exclude` in place, both `vite dev` and `vite build` resolve and emit both the `.wasm` core and the lazy-loaded WebGL2 compatibility chunk automatically with zero extra plugins (keeping WebGL2 code out of the initial WebGPU download).

## TypeScript Configuration

`@gpujs-org/core` ships full `.d.ts` type definitions using modern package `exports`. Ensure your `tsconfig.json` uses a module resolution strategy that honors `exports` (`"bundler"`, `"node16"`, or `"nodenext"`):

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "lib": ["ES2022", "DOM", "DOM.Iterable"]
  }
}
```

## Self-Hosting & Preloading the WASM Binary

By default, `WebGPURenderer.create(canvas)` fetches the `.wasm` module bundled alongside `@gpujs-org/core`. In production environments using a dedicated CDN, strict Content Security Policy (CSP), or custom static hosting, you can self-host `gpujs_wasm_bg.wasm` and pass its URL via `wasmUrl`:

```ts
import { WebGPURenderer } from '@gpujs-org/core';

const canvas = document.querySelector<HTMLCanvasElement>('#viewport')!;

const renderer = await WebGPURenderer.create(canvas, {
  wasmUrl: '/assets/gpujs_wasm_bg.wasm',
  maxDevicePixelRatio: 2,
});
```

You can also resolve the packaged `.wasm` asset directly in bundlers like Vite via the package's exported subpath:

```ts
import wasmUrl from '@gpujs-org/core/wasm/gpujs_wasm_bg.wasm?url';
import { WebGPURenderer } from '@gpujs-org/core';

const renderer = await WebGPURenderer.create(canvas, { wasmUrl });
```

### Optimizing First-Frame Latency

To start downloading the `328.3 KB` Brotli-compressed WASM binary in parallel with your application JavaScript, add a `<link rel="preload">` hint in your `index.html`:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>gpujs App</title>
    <link
      rel="preload"
      href="/assets/gpujs_wasm_bg.wasm"
      as="fetch"
      type="application/wasm"
      crossorigin
    />
  </head>
  <body>
    <canvas id="viewport" style="width: 100vw; height: 100vh; display: block;"></canvas>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

::: tip Server MIME Type & Compression
Ensure your static host or CDN serves `.wasm` files with `Content-Type: application/wasm` (required for streaming compilation via `WebAssembly.instantiateStreaming`) and enables **Brotli (`br`)** or **gzip** compression (`328.3 KB` Brotli-11 / `418.7 KB` gzip-9 vs `1,053.7 KB` uncompressed). On devices that fall back to WebGL2, `.wasm` is never requested—only the `28.2 KB` gzip (`23.8 KB` Brotli) compatibility JS chunk is downloaded.
:::

## Next Step

Ready to render? Continue to [Quick Start (5 Min)](/guide/quick-start) to build an interactive shadowed PBR scene.
