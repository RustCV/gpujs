# Task Breakdown: 006 Isolated Lazy WebGL2 Compatibility Backend

- **Spec**: [./spec.md](./spec.md)
- **Plan**: [./plan.md](./plan.md)
- **Workflow**: Strict TDD (Red → Green → Refactor) for every atomic task.

---

## Phase 1: Backend Abstraction & WebGPU Probe / Retry

- [x] **T001** [FR-001, FR-002, FR-003] Extract unified `RenderBackend` interface (`packages/gpujs/src/backends/types.ts`), wrap existing WASM engine into `WasmWebGpuBackend` (`webgpu-backend.ts`) with pre-WASM `navigator.gpu` + `requestAdapter` probing, add `backend` / `fallback` options & readonly `renderer.backend` to `WebGPURenderer`, and add optional `vertexGlsl` / `fragmentGlsl` to `CustomShaderMaterial`.
  - *TDD Verify*: `npm --workspace packages/gpujs test` (`tests/backend-fallback.test.mjs`) & `npm run typecheck`.
- [x] **T002** [FR-002] Add `PowerPreference::HighPerformance` → `PowerPreference::None` retry and empty-format guard in `crates/gpujs-wasm/src/lib.rs`, and verify WASM build + budget.
  - *TDD Verify*: `cargo test --workspace && npm run build:wasm`.

## Phase 2: Pure-TS WebGL2 Core Data & Asset Subsystems

- [x] **T003** [FR-004] Implement WebGL2 math utilities (`packages/gpujs/src/backends/webgl2/math.ts`: right-handed `perspectiveGL`/`orthoGL`, `lookAtRH`, `composeTRS`, `invertMat4`, `normalMat3FromMat4`, frustum plane extraction & sphere culling, ray-AABB/triangle intersection).
  - *TDD Verify*: `node --experimental-strip-types --test packages/gpujs/tests/webgl2-math.test.mjs`.
- [x] **T004** [FR-004, FR-008] Implement binary `CommandEncoder` wire decoder & flat scene state (`packages/gpujs/src/backends/webgl2/command-decoder.ts`) covering all opcodes `0x01`–`0x61`, hierarchical world matrix propagation, visibility/layer inheritance, and `InstancedPool` CPU buffers + `DirtyMask` tracking.
  - *TDD Verify*: `node --experimental-strip-types --test packages/gpujs/tests/webgl2-command-decoder.test.mjs`.
- [x] **T005** [FR-009] Implement lazy flat BVH & `raycastScene` (`packages/gpujs/src/backends/webgl2/bvh.ts`) matching `Scene.raycast()` contract (`layers`, `maxDistance`, `includeHidden`, sorted ascending hits with exact `point`, `normal`, `uv`, `triangleIndex`).
  - *TDD Verify*: `node --experimental-strip-types --test packages/gpujs/tests/webgl2-bvh.test.mjs`.
- [x] **T006** [FR-005, FR-007] Implement zero-dependency Radiance `.hdr` RGBE decoder (`hdr-loader.ts`) and glTF 2.0 `.glb` binary parser (`glb-loader.ts`) with `createImageBitmap` texture decoding.
  - *TDD Verify*: `node --experimental-strip-types --test packages/gpujs/tests/webgl2-assets.test.mjs`.

## Phase 3: GLSL ES 3.00 Shaders & WebGL2 Renderer Engine

- [x] **T007** [FR-005, FR-006, FR-010] Author GLSL ES 3.00 shader suite (`packages/gpujs/src/backends/webgl2/shaders.ts`): Basic, Cook-Torrance GGX PBR (standard + instanced, 5 textures, 3 light types, PCF shadows, HDR IBL), Shadow Depth, HDR Skybox, Bloom, ACES/AgX/None ToneMapping, and GPU ID-Buffer Picking.
  - *TDD Verify*: Shader source invariants & unit tests + WebGL2 program compile/link verification in Chrome.
- [x] **T008** [FR-004, FR-005, FR-006, FR-008, FR-009, FR-010] Implement `WebGl2Backend` (`packages/gpujs/src/backends/webgl2/webgl2-backend.ts` & `index.ts`): full render pass orchestration (Shadow → Main Opaque/Instanced/Skybox/Transparent → Bloom → ToneMap), `EXT_color_buffer_float` / MSAA adaptive fallback, `drawElementsInstanced` + optional CPU frustum culling, `pick()` / `pickRect()`, `CustomShaderMaterial` GLSL compilation & PBR graceful fallback, `webglcontextlost` handling, and deterministic `dispose()`.
  - *TDD Verify*: `npm --workspace packages/gpujs test` (mock WebGL2 context lifecycle & error semantics) + `npm run build:sdk` (verify lazy chunk `< 60 KB` gzip).

## Phase 4: Playground, Website & End-to-End Verification

- [x] **T009** [FR-011] Update Website Hero (`apps/website/src/hero-stage.ts`) to pass `fallback: 'none'`, and update Playground (`apps/playground/`) to display the active backend badge (`WebGPU` / `WebGL2 Compat`), support `?backend=webgl2`, default Demo 2/3 to `10,000` instances on WebGL2, add localized Demo 3/5 notices, and upgrade `#error-banner` with a back button and mobile guidance.
  - *TDD Verify*: `npm --workspace apps/playground test && npm --workspace apps/website test && npm run typecheck`.
- [x] **T010** [NFR-001, NFR-002, NFR-005, AC-001..AC-006] Full build, bundle size audit, and headless Chrome end-to-end verification:
  - Verify lazy WebGL2 chunk `< 60 KB` gzip and WASM `< 500 KB` gzip (`npm run build:sdk && npm run build:site`).
  - Run headless Chrome with `navigator.gpu` removed on `/playground/` (all 6 demos render non-blank, `gpujs_wasm_bg.wasm` NOT downloaded, `0` console/WebGL errors) and `/` (Website Hero plays fallback video).
  - Run headless Chrome with WebGPU enabled on `/playground/` (verify `renderer.backend === 'webgpu'` and WebGL2 chunk NOT downloaded).
  - Visually inspect rendered WebGL2 screenshots across demos.
