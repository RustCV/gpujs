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
- A **WebGPU-capable browser** over HTTPS or `http://localhost` (WebGPU requires a secure context).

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

With `optimizeDeps.exclude` in place, both `vite dev` and `vite build` resolve and emit the `.wasm` binary automatically with zero extra plugins.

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

To start downloading the `328.6 KB` Brotli-compressed WASM binary in parallel with your application JavaScript, add a `<link rel="preload">` hint in your `index.html`:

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
Ensure your static host or CDN serves `.wasm` files with `Content-Type: application/wasm` (required for streaming compilation via `WebAssembly.instantiateStreaming`) and enables **Brotli (`br`)** or **gzip** compression (`328.6 KB` Brotli-11 / `418.3 KB` gzip-9 vs `1,053.2 KB` uncompressed).
:::

## Next Step

Ready to render? Continue to [Quick Start (5 Min)](/guide/quick-start) to build an interactive shadowed PBR scene.
