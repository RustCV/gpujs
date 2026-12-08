# Technical Plan: 006 Isolated Lazy WebGL2 Compatibility Backend

- **Spec**: [./spec.md](./spec.md)
- **Status**: Implemented & Verified

---

## 1. Constitution Compliance Check

| Constitutional Rule (`specs/constitution.md` v1.2) | Compliance Verification |
| --- | --- |
| **Primary Core Purity**: Zero WebGL2 code/deps in `crates/gpujs-core`, `crates/gpujs-wasm`, `crates/gpujs-native` | ✅ Compliant — all WebGL2 code lives exclusively in `packages/gpujs/src/backends/webgl2/`. Only a 2-step WebGPU `PowerPreference` retry is added to `crates/gpujs-wasm/src/lib.rs`. |
| **Zero WebGPU Overhead**: `0 KB` downloaded on WebGPU browsers | ✅ Compliant — `WebGl2Backend` is loaded solely via dynamic `import('../backends/webgl2/index.js')` after WebGPU probe fails. |
| **Size Budgets**: WASM `< 500 KB` gzip; WebGL2 chunk `< 60 KB` gzip | ✅ Compliant — WebGPU WASM stays `~418 KB` gzip (`328.6 KB` Brotli); pure-TS WebGL2 chunk target `25–45 KB` gzip. |
| **Zero Runtime npm Dependencies** | ✅ Compliant — pure TypeScript + WebGL2 + GLSL ES 3.00 + browser `createImageBitmap`, zero npm runtime deps. |
| **No OpenGL `[-1, 1]` NDC in Core/WebGPU** | ✅ Compliant — standard `[-1, 1]` projection lives strictly inside `packages/gpujs/src/backends/webgl2/math.ts`. |
| **Strict TDD Gate** | ✅ Compliant — every task in `tasks.md` writes unit/protocol/browser tests first (Red) before implementation (Green). |

---

## 2. Module & File Architecture

### A. Backend Abstraction & Lazy Loader (`packages/gpujs/src/`)
- `packages/gpujs/src/backends/types.ts` *(new)*:
  - Defines `RendererBackendKind = 'webgpu' | 'webgl2'`, `RendererFallbackMode = 'webgl2' | 'none'`, `RendererBackendPreference = 'auto' | 'webgpu' | 'webgl2'`.
  - Defines `RenderBackend` interface (unified over both `WasmWebGpuBackend` and `WebGl2Backend`), generalizing `InstancedPool` buffer access into `getPoolTransformsView(id): Float32Array`, `getPoolColorsView(id): Float32Array`, `getPoolUserDataView(id): Float32Array`, `getPoolFlagsView(id): Uint32Array` so the WebGPU backend resolves views against `WebAssembly.Memory.buffer` while the WebGL2 backend returns direct JS `Float32Array`/`Uint32Array` views with zero detachment overhead.
- `packages/gpujs/src/backends/webgpu-backend.ts` *(new)*:
  - Encapsulates pre-WASM WebGPU capability probing (`probeWebGpuAdapter()`: checks `navigator.gpu`, tries `requestAdapter({ powerPreference: 'high-performance' })` then `requestAdapter()`), loads `gpujs_wasm_bg.wasm`, instantiates `WasmEngine`, and adapts `WasmEngineHandle` + `WebAssembly.Memory` to `RenderBackend`.
- `packages/gpujs/src/renderer/webgpu-renderer.ts` *(modified)*:
  - Adds `backend`, `fallback` to `WebGPURendererOptions` and readonly `renderer.backend: RendererBackendKind`.
  - Delegates `WebGPURenderer.create()` to backend selection (`'auto'` → probe WebGPU → fallback lazy `import('../backends/webgl2/index.js')` when `fallback === 'webgl2'`).
  - Delegates `InstancedPoolBridge` views cleanly through `RenderBackend`.
- `packages/gpujs/src/material/custom-shader-material.ts` *(modified)*:
  - Adds optional `vertexGlsl?: string` and `fragmentGlsl?: string` to `CustomShaderMaterialOptions` & properties.
- `packages/gpujs/tsup.config.ts` *(or build script in `packages/gpujs/package.json`)*:
  - Enable ESM code splitting (`splitting: true`) so `import('../backends/webgl2/index.js')` emits a dedicated lazy chunk (`dist/webgl2-*.js`) that bundlers (Vite/esbuild/webpack) and browsers never load on the WebGPU path.

### B. Isolated Pure-TS WebGL2 Compatibility Backend (`packages/gpujs/src/backends/webgl2/`)
1. `math.ts`: Minimal column-major `Float32Array(16)` Mat4/Vec3/Quat math (`perspectiveGL`, `orthoGL`, `lookAtRH`, `composeTRS`, `invertMat4`, `normalMat3FromMat4`, `extractFrustumPlanesGL`, ray-AABB & Möller–Trumbore ray-triangle intersection).
2. `command-decoder.ts`: Pure 4-byte-aligned little-endian decoder for all `Opcode`s (`0x01`–`0x61`) mutating an internal flat `WebGl2SceneState` (nodes, hierarchy, cameras, geometries, textures, materials, lights, instanced pools, background/env/shadow/culling flags).
3. `bvh.ts`: Lightweight flat SAH/midpoint BVH built lazily per geometry + `raycastScene()` implementing `layers`, `maxDistance`, `includeHidden`, world-space transform, and ascending distance sorting.
4. `hdr-loader.ts`: Zero-dependency Radiance `.hdr` RGBE decoder (`Float32Array` RGBA) + procedural fallback studio environment generator.
5. `glb-loader.ts`: Zero-dependency glTF 2.0 `.glb` container parser (12B header + JSON chunk + BIN chunk, accessor decoding for `POSITION`/`NORMAL`/`TEXCOORD_0`/`TANGENT`/`INDICES`, Metallic-Roughness PBR material mapping, hierarchy construction, and embedded image decoding via `createImageBitmap` with `HTMLImageElement` fallback).
6. `shaders.ts`: Clean, self-contained GLSL ES 3.00 (`#version 300 es`) shader library:
   - `BASIC_VERT` / `BASIC_FRAG` (standard + instanced via `#define USE_INSTANCING`)
   - `PBR_VERT` / `PBR_FRAG` (Cook-Torrance GGX, analytic directional/point/spot lights, 5 texture slots, 3×3 PCF directional shadow map, equirectangular/hemisphere HDR IBL reflection + irradiance approximation, alpha mask/blend, per-instance tint)
   - `SHADOW_VERT` / `SHADOW_FRAG` (depth-only shadow map pass, standard + instanced)
   - `SKYBOX_VERT` / `SKYBOX_FRAG` (fullscreen triangle ray reconstruction with `blur` & `intensity`)
   - `BLOOM_PREFILTER_FRAG` / `BLOOM_BLUR_FRAG` (lightweight separable HDR bloom when float RT is available)
   - `TONEMAP_VERT` / `TONEMAP_FRAG` (exposure + bloom composite + ACES Filmic / AgX / None + sRGB encode)
   - `PICKING_VERT` / `PICKING_FRAG` (encodes `(nodeId, instanceId)` into `RGBA32UI` or `RGBA8` fallback + depth readback for `worldPosition`)
7. `webgl2-backend.ts` & `index.ts`:
   - Acquires `canvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true, preserveDrawingBuffer: false })`.
   - Probes extensions (`EXT_color_buffer_float`, `EXT_color_buffer_half_float`, `OES_texture_float_linear`) to pick the optimal HDR render target format (`RGBA16F` vs `RGBA8`) and MSAA capability (`MAX_SAMPLES`).
   - Manages VAO/VBO/IBO caches, texture uploads (`SRGB8_ALPHA8` vs `RGBA8` + `generateMipmap`), shadow FBO, HDR/MSAA FBO, Bloom ping-pong FBOs, Picking FBO, `InstancedPool` dynamic buffers (`drawElementsInstanced` + optional CPU frustum culling), `CustomShaderMaterial` GLSL compilation (with PBR fallback when only WGSL is supplied), `webglcontextlost` forwarding, and full resource `dispose()`.

### C. Minor Rust WebGPU Adapter Hardening (`crates/gpujs-wasm/src/lib.rs`)
- Upgrade single-shot `request_adapter(HighPerformance)` to try `HighPerformance` first and fall back to `PowerPreference::None` if the first call fails.
- Guard `caps.formats.first().copied()` cleanly without panicking on empty format lists.

### D. Website & Playground Integration
- `apps/website/src/hero-stage.ts`: Pass `fallback: 'none'` to `WebGPURenderer.create()` so non-WebGPU mobile devices keep showing the pre-recorded 60 FPS video preview.
- `apps/playground/src/main.ts`, `index.html`, `src/i18n.ts`:
  - Support `?backend=webgl2` / `?backend=webgpu` query override (default `'auto'` with `fallback: 'webgl2'`).
  - Show a compact backend pill in the HUD (`WebGPU` in green / `WebGL2 Compat` in cyan/amber).
  - When `renderer.backend === 'webgl2'`, default Demo 2 & Demo 3 cube count to `10,000` (still selectable up to `100,000`), display clear localized notes on Demo 3 & Demo 5, and upgrade `#error-banner` with a back button + localized guidance if even WebGL2 is unavailable.

---

## 3. Public API & Wire Contract Additions

```ts
export type RendererBackendKind = 'webgpu' | 'webgl2';
export type RendererFallbackMode = 'webgl2' | 'none';
export type RendererBackendPreference = 'auto' | 'webgpu' | 'webgl2';

export interface WebGPURendererOptions {
  // existing options unchanged...
  /** Fallback backend when WebGPU is unavailable (default: `'webgl2'`). */
  fallback?: RendererFallbackMode;
  /** Explicit backend selection override (default: `'auto'`). */
  backend?: RendererBackendPreference;
}

export interface CustomShaderMaterialOptions {
  // existing WGSL options unchanged...
  /** Optional GLSL ES 3.00 vertex shader used when running on the WebGL2 compatibility backend. */
  vertexGlsl?: string;
  /** Optional GLSL ES 3.00 fragment shader used when running on the WebGL2 compatibility backend. */
  fragmentGlsl?: string;
}
```

And on `WebGPURenderer`:
```ts
/** Active rendering backend (`'webgpu'` or `'webgl2'`). */
public readonly backend: RendererBackendKind;
```

---

## 4. Key Control Flow: `WebGPURenderer.create()`

```text
WebGPURenderer.create(canvas, options)
  │
  ├─ backend === 'webgl2'? ──► dynamic import('../backends/webgl2/index.js') ──► createWebGl2Backend()
  │
  └─ backend === 'auto' | 'webgpu':
       1. Probe navigator.gpu + requestAdapter({ powerPreference: 'high-performance' })
          └─ if null, retry requestAdapter()
       2. If adapter available:
            loadWasmModule(wasmUrl) ──► WasmEngine.create(...) ──► WasmWebGpuBackend ('webgpu')
       3. If probe failed OR WasmEngine.create failed:
            - If fallback === 'none' || backend === 'webgpu': throw GpuJsError
            - Else (fallback === 'webgl2'):
                dynamic import('../backends/webgl2/index.js') ──► createWebGl2Backend() ('webgl2')
```

Notice the critical mobile optimization in step 1: when `navigator.gpu` is missing or `requestAdapter()` returns `null`, **`loadWasmModule()` is NEVER called**, saving 100% of the WebGPU `.wasm` download and compile time on mobile!

---

## 5. Verification & Test Strategy (Strict TDD)

1. **Unit & Contract Tests (`packages/gpujs/tests/` — Node `--test`)**:
   - `webgl2-math.test.mjs`: Right-handed `perspectiveGL` / `orthoGL`, `composeTRS`, `normalMat3FromMat4`, frustum plane extraction & sphere culling, ray-triangle intersection.
   - `webgl2-command-decoder.test.mjs`: Feed real `CommandEncoder` binary streams covering every `Opcode` (`0x01`–`0x61`) into `WebGl2CommandDecoder` and assert exact scene/camera/material/light/pool state parity.
   - `webgl2-bvh.test.mjs`: Flat BVH construction, ray hits (exact point, normal, UV, triangleIndex), `layers`, `maxDistance`, `includeHidden`, transformed hierarchy nodes.
   - `webgl2-assets.test.mjs`: Radiance `.hdr` RGBE decoding accuracy + synthetic `.glb` binary container parsing (JSON + BIN chunks, hierarchy, PBR material, mesh attributes).
   - `backend-fallback.test.mjs`: Verify `WebGPURenderer.create()` selection matrix:
     - WebGPU unavailable + default (`fallback: 'webgl2'`) → skips WASM, loads WebGL2, `renderer.backend === 'webgl2'`.
     - WebGPU unavailable + `fallback: 'none'` → throws `WEBGPU_UNAVAILABLE`, does NOT load WebGL2.
     - WebGPU `requestAdapter() === null` + default → skips WASM, loads WebGL2.
     - Explicit `backend: 'webgl2'` → loads WebGL2 directly.
     - Both unavailable → throws structured `GpuJsError`.
2. **Rust & WASM Checks**:
   - `cargo test --workspace` (all existing Rust unit + Native Golden Image tests pass untouched).
   - `npm run build:wasm` (`< 500 KB` gzip budget preserved).
3. **Bundle Size & Tree-Shaking Verification**:
   - `npm run build:sdk` & `npm run build:site` → assert lazy WebGL2 chunk exists as a separate file `< 60 KB` gzipped and is NOT loaded when Chrome runs WebGPU.
4. **Live Headless Chrome End-to-End Verification**:
   - Test Playground with **`?backend=webgl2`** AND with **`navigator.gpu` forcibly deleted** (simulating mobile browsers!):
     - Verify `gpujs_wasm_bg.wasm` is NOT requested over the network!
     - Verify all 6 demos (Demo 0..5) render non-blank pixels with `0` WebGL errors and `0` console errors; capture screenshots to inspect visual quality!
   - Test Website Hero (`/`) with `navigator.gpu` deleted → verify it still gracefully plays fallback video (`fallback: 'none'`).
   - Test Playground with normal WebGPU → verify `renderer.backend === 'webgpu'` and the WebGL2 chunk is NOT requested over the network!
