# gpujs Project Constitution

> **Status**: Active (v1.3 — Independent Rust Core Identity: `Mojing` / 《墨经》 Amendment)
> **Authority**: Highest engineering law in this repository. Every `spec.md`, `plan.md`, `tasks.md`, and code change MUST comply with this document.

---

## 1. Core Principles (Non-Negotiable)
1. **Spec Before Code**: No implementation code may be written until the corresponding feature `spec.md` (zero unresolved clarifications), `plan.md`, and `tasks.md` are explicitly approved.
2. **GPU-Driven First**: Favor GPU compute, storage buffers, and indirect draws over CPU per-object loops. Never introduce CPU-bound architectures that prevent scaling to 100,000+ dynamic instances.
3. **Zero Historical Baggage**: Align mental models with Three.js for developer ergonomics, but never copy legacy WebGL/OOP constraints into Rust.
4. **Dual-Target Parity**: All core rendering logic lives in the platform-agnostic **`Mojing`** Rust core (`mojing-core`, built on `wgpu`) and must produce visually consistent output on both Native (Metal/Vulkan/DX12 via `mojing-native` / `mojing`) and WebGPU/WASM (via `mojing-wasm` powering `@gpujs-org/core`).
5. **Zero-Copy & Batched FFI**: Never perform per-object synchronous WASM FFI calls inside render loops. Routine updates MUST batch through the binary Command Buffer; massive dynamic updates MUST use zero-copy WASM linear memory views (`InstancedPool`).
6. **Strict Test-Driven Development (TDD)**: Every feature and atomic task MUST follow **Red -> Green -> Refactor**. Write ALL unit tests, edge-case tests, and Golden Image test harnesses for a task BEFORE writing implementation code. A task is strictly incomplete until 100% of its test cases pass.

---

## 2. Locked Technology Stack & Conventions
- **Core Language**: Rust (Workspace `resolver = "2"`), dual-licensed `MIT OR Apache-2.0`.
- **Dual-Brand & Dual-Repository Architecture (`mojing-org`, `ADR-012`)**:
  - **GitHub Organization**: `https://github.com/mojing-org` hosting two independent repositories:
    1. **`mojing-org/mojing`** (Rust 3D Engine Core — `Mojing` / 《墨经》, SemVer starting at `0.1.0`): Clean standalone Rust workspace containing `mojing` (unified top-level facade crate with `default = []` and optional `native` feature), `mojing-core` (platform-agnostic `wgpu` renderer, `MojingError`, Native + `wasm32` compatible), and `mojing-native` (pure library crate with `HeadlessRenderer` + Golden Image harness; `winit` demo isolated in `examples/desktop_demo.rs` as a `dev-dependency`), published to `crates.io` with zero JS/WASM dependencies.
    2. **`mojing-org/gpujs`** (Web / TypeScript SDK, Playground & `gpujs.org` Docs): Contains `crates/gpujs-wasm` (`publish = false`, depending directly on the published `mojing` crate from `crates.io` — never on sibling local paths or temporary git URLs), `@gpujs-org/core` (zero-dependency TypeScript SDK preserving `GpuJsError` and `gpujs_wasm_bg.wasm` filename for 100% backwards compatibility), isolated lazy WebGL2 fallback, Playground, Website, and VitePress Docs.
- **Graphics Abstraction**:
  - **Primary Core (`mojing`, `mojing-core`, `mojing-native`, `gpujs-wasm`)**: `wgpu` targeting WebGPU (browser) and Metal/Vulkan/DX12 (native). Strictly zero WebGL2 code or dependencies in Rust crates.
  - **Isolated Compatibility Backend (`packages/gpujs/src/backends/webgl2/`)**: A physically separate, zero-dependency, dynamically lazy-loaded pure-TypeScript WebGL2 compatibility backend activated ONLY when WebGPU (`navigator.gpu` / `requestAdapter`) is unavailable and `fallback: 'webgl2'` is enabled. Must add `0 KB` to the WebGPU initial bundle and never couple into `crates/`.
- **Math & Coordinate System**:
  - `glam` (SIMD-accelerated) + `bytemuck` / `encase`.
  - World space: **Right-Handed Y-up** (`+X` right, `+Y` up, `-Z` forward), matching Three.js and glTF 2.0.
  - Depth buffer: **Reverse-Z** (`Depth32Float`, near=`1.0`, far=`0.0`, `CompareFunction::GreaterEqual`, clear=`0.0`).
- **Resource & Scene Architecture**: `SlotMap` generational handles (`Copy`), flat topologically ordered scene arrays, Mega-Buffer geometry storage.
- **Shaders**: Modular WGSL with `#import`/`#ifdef` preprocessing and `RenderPipeline` hash caching (v0.1); declarative node graph compiling to WGSL (v0.2).
- **Frontend SDK**: Zero-runtime-dependency TypeScript ESM package with `.d.ts` definitions; standard `npm` compatibility supporting `pnpm`, `bun`, and `Vite`.
- **Threading**: Browser main-thread default (zero COOP/COEP header requirement), with strictly serializable Command Buffer protocols compatible with future `OffscreenCanvas` Web Worker execution.

---

## 3. Performance & Size Budgets
- **Throughput**: `>= 60 FPS` for 100,000 dynamic PBR instances with GPU Frustum Culling enabled on Apple Silicon class GPUs.
- **WASM Bundle Size**: Core `.wasm` binary `< 500 KB` gzipped (with `lto = true`, `opt-level = "z"`, `codegen-units = 1`, `wasm-opt -Oz`).
- **WebGL2 Compatibility Chunk Size**: Lazy-loaded pure-TS WebGL2 compatibility chunk `< 60 KB` gzipped, `0 KB` downloaded on WebGPU-capable browsers.
- **Picking Latency**: O(1) GPU ID-Buffer picking independent of instance count.

---

## 4. Quality Gates & Testing Mandates
1. **Tests First (Mandatory TDD Gate)**: For every feature/task, author ALL required test cases (normal paths, edge cases, error semantics, GPU layout assertions, and visual regression harnesses) BEFORE implementing production code, and verify they fail for the expected reason (Red) prior to writing implementation code (Green).
2. Every feature MUST pass 100% of its Rust unit tests (`cargo test`), TypeScript type/unit checks, and edge-case assertions covering math, wire codecs, resource lifecycles, and algorithms before its task checkbox can be marked `[x]`.
3. Every rendering feature MUST add or update at least one **Native Headless Golden Image Test** verifying visual output against a baseline image.
4. Every milestone MUST verify clean `wasm-pack` compilation, WASM gzip size budget, and `npm`/`Vite` Playground startup with zero Chrome WebGPU validation warnings.
5. Every v0.1 milestone MUST ship an accompanying WebGPU/WGSL technical briefing in `docs/briefings/`.

---

## 5. Forbidden Anti-Patterns
- **Banned**: `Rc<RefCell<T>>` or `Arc<Mutex<T>>` tree pointers for scene graph traversal.
- **Banned**: Manual padding calculations for WGSL `vec3<f32>` uniform/storage fields (MUST use `encase::ShaderType` or verified 16-byte aligned `[f32; 4]` with compile-time layout assertions).
- **Banned**: OpenGL `[-1, 1]` NDC projection matrices inside `mojing-core` / WebGPU / Native paths (strictly isolated to the standalone TypeScript WebGL2 compatibility backend when rendering to WebGL2).
- **Banned**: Unchecked cached JS `Float32Array` views over WASM memory without detached-buffer rebinding protection.
- **Banned**: Silent deviations from approved `spec.md` or `plan.md` during implementation.
- **Banned**: Writing feature implementation code before authoring the complete test suite for that task, or marking a task complete with any failing/skipped/unverified test case.

---

## 6. Amendment Protocol
Any change that contradicts this Constitution must be proposed explicitly, approved by the project owner, recorded in both `specs/constitution.md` and `docs/architecture-adr.md`, and propagated to affected feature plans before implementation.
