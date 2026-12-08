# Feature Spec: 006 Isolated Lazy WebGL2 Compatibility Backend

- **Status**: Implemented (All AC-001..AC-006 Verified)
- **Milestone**: v0.1.x Compatibility Patch
- **Related ADRs**: ADR-001, ADR-007, ADR-009, ADR-011

---

## 1. Overview & Goals

Real-world testing on mobile browsers (Android Chrome on non-Vulkan-allowlisted GPUs, Huawei/Honor/HarmonyOS OEM browsers, WeChat/App WebViews, older iOS Safari/WKWebView) shows that either `navigator.gpu` is missing (`WEBGPU_UNAVAILABLE`) or `navigator.gpu.requestAdapter()` returns `null` (`ADAPTER_NOT_FOUND`). Today, any visitor opening the Playground or a `@gpujs-org/core` app on such devices hits a fatal full-screen error banner.

This specification introduces a **physically isolated, zero-dependency, dynamically lazy-loaded pure-TypeScript WebGL2 compatibility backend** that runs completely independently of the Rust + `wgpu` WebGPU core:
- **WebGPU-capable browsers** continue running the untouched Rust + `wgpu` WASM engine with **0 KB** extra download and zero runtime overhead.
- **WebGPU-unavailable browsers** skip downloading the 1 MB WebGPU `.wasm` binary altogether and dynamically load a lightweight pure-TypeScript WebGL2 backend (`< 60 KB` gzipped), allowing the exact same `@gpujs-org/core` scene code (`Scene`, `Mesh`, `PbrMaterial`, `InstancedPool`, `DirectionalLight`, `OrbitControls`, `loadGLB`, `setEnvironmentHDR`, `pick`, `raycast`) to render interactively on ~99% of mobile and desktop browsers.

---

## 2. User Scenarios & Observable Flows

1. **Mobile Visitor Opens Playground on Non-WebGPU Phone**:
   - User opens `https://gpujs.org/playground/` on Android Chrome (no WebGPU adapter) or Huawei/WeChat browser (`navigator.gpu === undefined`).
   - `WebGPURenderer.create(canvas)` probes WebGPU first, detects unavailability before loading `.wasm`, dynamically imports the isolated WebGL2 backend, and renders Demo 1 (PBR spheres, skybox, shadows, glTF helmet) interactively at smooth frame rates.
   - The Playground HUD displays a clear `WebGL2 Compat` / `WebGL2 兼容模式` badge so the user knows which backend is active, and adapts Demo 2/3 default instance count to `10,000` (with manual override up to `100,000+`).
2. **Desktop / Flagship Mobile Visitor with WebGPU**:
   - `WebGPURenderer.create(canvas)` succeeds on WebGPU, sets `renderer.backend === 'webgpu'`, never fetches the WebGL2 module, and runs the full Rust + `wgpu` pipeline (with a `PowerPreference::HighPerformance` → `PowerPreference::None` retry in WASM so mobile low-power adapters also succeed natively whenever possible).
3. **Strict WebGPU Opt-Out (e.g., Website Hero Video Fallback)**:
   - Callers such as the official Website Hero (`apps/website/src/hero-stage.ts`) pass `{ fallback: 'none' }`.
   - When WebGPU is unavailable, `WebGPURenderer.create()` throws `GpuJsError('WEBGPU_UNAVAILABLE' | 'ADAPTER_NOT_FOUND')` as before, preserving the Website Hero's zero-GPU pre-recorded 60 FPS video fallback.
4. **Custom Shader Author on WebGL2**:
   - `CustomShaderMaterial` accepts optional `vertexGlsl` and `fragmentGlsl` overrides for WebGL2 parity.
   - If a material only provides WGSL (no GLSL override), the WebGL2 backend logs a single structured warning and gracefully falls back to an approximate PBR material (honoring `baseColor`, `metallic`, `roughness`, `alphaMode`, `cullMode`) without crashing the app.
5. **Force-Testing WebGL2 on Desktop**:
   - Developers and automated tests can pass `{ backend: 'webgl2' }` (or URL `?backend=webgl2` in Playground) to deterministically exercise the WebGL2 backend on desktop Chrome without disabling system WebGPU.

---

## 3. Functional Requirements

- **FR-001 (Backend Selection & Fallback Options)**:
  - Extend `WebGPURendererOptions` with:
    - `fallback?: 'webgl2' | 'none'` (default: `'webgl2'`).
    - `backend?: 'auto' | 'webgpu' | 'webgl2'` (default: `'auto'`; `'webgpu'` behaves like `fallback: 'none'`; `'webgl2'` directly selects the WebGL2 backend).
  - Expose readonly `renderer.backend: 'webgpu' | 'webgl2'` on `WebGPURenderer`.
- **FR-002 (Pre-WASM WebGPU Probe & Zero-Waste Lazy Loading)**:
  - In `'auto'` mode, probe `navigator.gpu` and `navigator.gpu.requestAdapter(...)` (trying `high-performance` first, then default/unconstrained `{}`) BEFORE downloading `gpujs_wasm_bg.wasm`.
  - Only load `gpujs_wasm_bg.wasm` if a WebGPU adapter probe succeeds.
  - Only dynamically `import()` the WebGL2 backend chunk if WebGPU fails and `fallback === 'webgl2'` (or `backend === 'webgl2'`).
  - Also add `PowerPreference::HighPerformance` → `PowerPreference::None` fallback retry inside `crates/gpujs-wasm/src/lib.rs` so genuine mobile WebGPU adapters in low-power mode are acquired reliably.
- **FR-003 (Unified `RenderBackend` Contract & Complete Isolation)**:
  - Extract a clean internal `RenderBackend` interface consumed by `WebGPURenderer`, implemented independently by:
    1. `WasmWebGpuBackend` (wrapping existing `WasmEngineHandle`, zero changes to `crates/gpujs-core`).
    2. `WebGl2Backend` (`packages/gpujs/src/backends/webgl2/`, pure TypeScript + GLSL ES 3.00, zero runtime npm dependencies).
- **FR-004 (Command Buffer Decoding & Scene Graph Parity)**:
  - `WebGl2Backend` MUST decode the full binary `CommandEncoder` stream (`Opcode` `0x01`–`0x61`) with identical little-endian 4-byte-aligned wire semantics.
  - Maintain right-handed Y-up world transforms (`position`, `quaternion`, `scale`), parent-child hierarchy propagation, visibility inheritance, 32-bit `layers` masks, and transparent back-to-front sorting.
  - Compute standard WebGL2 `[-1, 1]` clip-space projection matrices (`DEPTH_TEST` with `LEQUAL`, clear `1.0`) strictly inside the isolated WebGL2 backend.
- **FR-005 (Materials, Lighting, HDR IBL & Skybox)**:
  - Implement GLSL ES 3.00 shaders for:
    - `BasicMaterial` (unlit tinted + `cullMode`).
    - `PbrMaterial` (Cook-Torrance GGX metallic-roughness BRDF, directional/point/spot lights, `baseColorMap`, `normalMap`, `metallicRoughnessMap`, `occlusionMap`, `emissiveMap`, `alphaMode` opaque/mask/blend, `alphaCutoff`, `cullMode`).
    - Procedural & Radiance `.hdr` environment decoding (`setEnvironmentHDR`), HDR skybox rendering with `blur` & `intensity`, `environmentIntensity`, `environmentRotation`, solid color background, and `'transparent'` premultiplied alpha canvas compositing.
- **FR-006 (Shadows & Post-Processing)**:
  - Directional light shadow mapping (`DEPTH_COMPONENT24` shadow map, orthographic light bounds, bias, 3×3 PCF soft shadows, `castShadow`/`receiveShadow`).
  - Dynamic `msaa` (`4 | 1` via `renderbufferStorageMultisample` when supported), `exposure`, `toneMapping` (`'aces' | 'agx' | 'none'`), and optional HDR `bloom` (automatically detecting `EXT_color_buffer_float` / `EXT_color_buffer_half_float` and degrading gracefully to `RGBA8` when floating-point render targets are unsupported on low-end mobile GPUs).
- **FR-007 (glTF 2.0 `.glb` Native-Free TS Importer)**:
  - Implement a zero-dependency `.glb` parser inside the WebGL2 backend supporting embedded binary buffers, node hierarchies, TRS/matrix transforms, multi-primitive meshes, Metallic-Roughness PBR materials, and embedded PNG/JPEG/WebP textures decoded via browser-native `createImageBitmap` (with HTMLImageElement fallback), returning the exact `JsGltfImportResult` contract.
- **FR-008 (`InstancedPool` Parity)**:
  - Support `InstancedPool` (`capacity`, `reserve()`, `setCount()`, `writeTransforms`, `writeColors`, `writeUserData`, `setInstanceVisible`, `DirtyMask`, both `'trs'` 48B and `'mat4'` 64B transform modes) via WebGL2 `drawElementsInstanced`.
  - Support optional CPU frustum culling (respecting `gpuCulling` toggle and `setFreezeCullingFrustum`) and accurate `getFrameStats()` (`totalInstances`, `visibleInstances`, `culledRatio`, `drawCalls`).
- **FR-009 (Dual-Track Picking Parity)**:
  - CPU track: synchronous flat BVH raycasting (`scene.raycast()`) returning `{ nodeId, distance, point, normal, uv, triangleIndex }[]` sorted ascending by distance, respecting `layers`, `maxDistance`, and `includeHidden`.
  - GPU track: `renderer.pick(x, y)` and `renderer.pickRect(x, y, w, h)` via offscreen WebGL2 `RGBA32UI` (or RGBA8-encoded fallback if integer FBO unsupported) ID buffer + depth reconstruction for `worldPosition`.
- **FR-010 (`CustomShaderMaterial` Graceful Handling)**:
  - Add optional `vertexGlsl?: string` and `fragmentGlsl?: string` fields to `CustomShaderMaterialOptions`.
  - On `WebGl2Backend`: if GLSL overrides are provided, compile and validate them (throwing `GpuJsError('SHADER_COMPILATION_ERROR', ...)` non-destructively on syntax errors while keeping prior frame intact); if only WGSL is provided, warn once and render with an approximate PBR fallback material using the material's `baseColor`, `metallic`, `roughness`, `alphaMode`, and `cullMode`.
- **FR-011 (Playground & Website Integration)**:
  - **Website Hero** (`apps/website/src/hero-stage.ts`): explicitly pass `fallback: 'none'` so mobile browsers without WebGPU continue showing the pre-recorded 60 FPS video preview.
  - **Playground** (`apps/playground/`): use default `fallback: 'webgl2'`, support `?backend=webgl2` query param, show a subtle localized backend badge (`WebGPU` vs `WebGL2 Compat` / `WebGL2 兼容模式`), adapt Demo 2 & Demo 3 default instance count to `10,000` when `renderer.backend === 'webgl2'`, show friendly mode notes on Demo 3/5, and upgrade `#error-banner` (when neither WebGPU nor WebGL2 is available) with a back button and actionable bilingual guidance.

---

## 4. Non-Functional Requirements

- **NFR-001 (Zero WebGPU Bundle Overhead)**: WebGPU-capable browsers MUST download `0 KB` of WebGL2 backend code.
- **NFR-002 (Lightweight Lazy WebGL2 Chunk)**: The lazy-loaded pure-TS WebGL2 chunk MUST be `< 60 KB` gzipped (target `25–45 KB` gzipped) and add zero runtime npm dependencies.
- **NFR-003 (Zero Rust Core Regression)**: `crates/gpujs-core` and `crates/gpujs-native` remain untouched; all existing Rust unit tests, Native Golden Image tests, and the `< 500 KB` gzip WASM budget MUST stay 100% green.
- **NFR-004 (Mobile Resilience)**: Must handle missing `EXT_color_buffer_float`, missing `OES_texture_float_linear`, `webglcontextlost` (emitting `DEVICE_LOST` via `onDeviceLost`), and `0×0` canvas dimensions without throwing uncaught exceptions.
- **NFR-005 (Zero Console Errors)**: Running all 6 Playground demos under `?backend=webgl2` in headless Chrome MUST produce zero WebGL errors (`gl.getError() === 0`), zero console errors, and non-blank rendered frames.

---

## 5. Edge Cases & Error Semantics

- **Both WebGPU and WebGL2 Unavailable**: `WebGPURenderer.create()` throws `GpuJsError('WEBGPU_UNAVAILABLE', ...)` with diagnostic detail that both WebGPU and WebGL2 failed.
- **`fallback: 'none'` (or `backend: 'webgpu'`) on Non-WebGPU Device**: Throws `GpuJsError('WEBGPU_UNAVAILABLE')` or `GpuJsError('ADAPTER_NOT_FOUND')` without attempting to load WebGL2.
- **`webglcontextlost` Event**: Calls `event.preventDefault()`, emits `GpuJsError('DEVICE_LOST', ...)` to all `onDeviceLost` listeners.
- **Resource Disposal & Idempotency**: `dispose()` releases all WebGL2 VAOs, VBOs, textures, FBOs, programs, removes context-loss listeners, and is idempotent.
- **Floating-Point RT Unsupported on Mobile GPU**: Automatically falls back from `RGBA16F` to `RGBA8` offscreen target (or direct swapchain draw) with tone mapping still applied cleanly.
- **Invalid Custom GLSL**: `compileCustomMaterial()` rejects with `GpuJsError('SHADER_COMPILATION_ERROR', ...)` including shader info log and leaves the scene rendering without corruption.

---

## 6. Out of Scope (Explicit Exclusions)

- Translating arbitrary WGSL source code into GLSL ES 3.00 (no runtime WGSL→GLSL transpiler).
- WebGL 1.0 fallback (only WebGL 2.0 is supported).
- GPU Compute Shaders or `draw_indexed_indirect` emulation in WebGL2 (WebGL2 uses `drawElementsInstanced` + optional CPU culling).
- Native desktop OpenGL backend inside `crates/gpujs-native`.

---

## 7. Acceptance Criteria

- **AC-001**: Given a browser with `navigator.gpu === undefined` (or `requestAdapter()` returning `null`), When `WebGPURenderer.create(canvas)` is called with default options, Then `gpujs_wasm_bg.wasm` is NOT fetched, the lazy WebGL2 backend loads, `renderer.backend === 'webgl2'`, and PBR/shadows/instancing/picking render cleanly.
- **AC-002**: Given a browser with working WebGPU, When `WebGPURenderer.create(canvas)` is called, Then `renderer.backend === 'webgpu'` and the WebGL2 chunk is NOT fetched.
- **AC-003**: Given `{ fallback: 'none' }` on a non-WebGPU environment (including `apps/website` Hero), When `WebGPURenderer.create()` runs, Then it throws `GpuJsError` (`WEBGPU_UNAVAILABLE` or `ADAPTER_NOT_FOUND`) and the Website Hero falls back to its recorded video preview.
- **AC-004**: Given Playground opened with `?backend=webgl2` (or on a simulated non-WebGPU browser in headless Chrome), When switching through Demo 0, Demo 1 (PBR + skybox + shadows + glTF), Demo 2 (Instancing, default `10,000`), Demo 3 (Benchmark), Demo 4 (CPU BVH + GPU ID picking), and Demo 5 (Custom shader fallback), Then every demo renders non-blank visuals with `0` console errors and displays the `WebGL2 Compat` badge.
- **AC-005**: Given a `CustomShaderMaterial` with `vertexGlsl`/`fragmentGlsl` (valid and intentionally broken), When compiled on `WebGl2Backend`, Then valid GLSL renders with uniforms (`setUniform`) and invalid GLSL throws `GpuJsError('SHADER_COMPILATION_ERROR')` non-destructively.
- **AC-006**: Given `npm run build:sdk && npm run build:site`, Then the WebGL2 lazy chunk is `< 60 KB` gzipped, `gpujs_wasm_bg.wasm` remains `< 500 KB` gzipped, and all unit + typecheck + headless Chrome tests pass 100%.

---

## 8. Open Clarifications

- None. All design decisions were explicitly confirmed by the project owner (A1–A4).
