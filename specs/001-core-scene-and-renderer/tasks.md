# Task Breakdown: 001 Core Scene Graph, Renderer & Dual-Target Runtime

- **Plan**: [./plan.md](./plan.md)
- **Spec**: [./spec.md](./spec.md)

---

## Phase 1: Workspace & Core Math / Errors
- [x] **T001** [FR-009, NFR-002] Initialize Cargo workspace (`Cargo.toml` with release WASM size profile), dual `LICENSE-MIT` / `LICENSE-APACHE`, root `package.json`, and empty crate/package scaffolds (`gpujs-core`, `gpujs-native`, `gpujs-wasm`, `packages/gpujs`, `apps/playground`). — *Verify*: `cargo metadata --no-deps`
- [x] **T002** [FR-002] Implement `GpuJsError` and stable error code enum in `crates/gpujs-core/src/error.rs`. — *Verify*: `cargo test -p gpujs-core error`
- [x] **T003** [FR-004, NFR-001] Implement Right-Handed Y-up Reverse-Z perspective & orthographic projections, frustum 6-plane extraction, `Aabb`, and `BoundingSphere` in `crates/gpujs-core/src/math/mod.rs`. — *Verify*: `cargo test -p gpujs-core math`

## Phase 2: Geometry, Resource Pools & Flat Scene Graph
- [x] **T004** [FR-005] Implement `VertexPbr` (48-byte stride), `GeometryData`, auto normal/tangent/bounds computation, and all 6 built-in primitive generators (`Box`, `Sphere`, `Plane`, `Cylinder`, `Torus`, `FullScreenQuad`) in `crates/gpujs-core/src/geometry/`. — *Verify*: `cargo test -p gpujs-core geometry`
- [x] **T005** [FR-003] Implement `SlotMap`-backed flat topological `Scene` with TRS transforms, cycle rejection, `visible` inheritance, and 32-bit `layers` filtering in `crates/gpujs-core/src/scene/mod.rs`. — *Verify*: `cargo test -p gpujs-core scene`
- [x] **T006** [FR-006, FR-007] Implement 4-byte aligned Binary Command Buffer decoder (`0x01..0x36`), client-ID to `SlotMap` mapping table, and safe use-after-dispose handling in `crates/gpujs-core/src/command/mod.rs`. — *Verify*: `cargo test -p gpujs-core command`

## Phase 3: wgpu Reverse-Z Renderer & Native Golden Harness
- [x] **T007** [FR-004, FR-005, NFR-001] Implement `MegaBuffer`, `PipelineCache`, `Group 0` (`FrameUniform` via `encase`) + `Group 2` (`ObjectGpuData` storage), Reverse-Z `Depth32Float` (`GreaterEqual`, clear `0.0`), zero-size resize guard, and baseline `basic.wgsl` forward renderer in `crates/gpujs-core/src/renderer/`. — *Verify*: `cargo check -p gpujs-core`
- [x] **T008** [FR-008, AC-004] Implement `gpujs-native` headless offscreen renderer, PNG encoder, pixel-diff Golden Image test harness, interactive `winit` window demo, and `tests/golden_cube.rs` baseline test. — *Verify*: `cargo test -p gpujs-native`

## Phase 4: WASM Bridge, TypeScript SDK & Playground
- [x] **T009** [FR-001, FR-002, FR-006, NFR-002] Implement `crates/gpujs-wasm` `wasm-bindgen` bridge (`init_engine`, `submit_commands`, `render`, `resize`, `dispose`, `onDeviceLost`, structured `GpuJsError`) and WASM release + `wasm-opt -Oz` build script reporting gzip size. — *Verify*: `wasm-pack build crates/gpujs-wasm --target web --release`
- [x] **T010** [FR-001, FR-003, FR-004, FR-005, FR-006, FR-007, FR-009] Implement zero-dependency TypeScript SDK in `packages/gpujs` (`WebGPURenderer` with `ResizeObserver` `autoResize`, `FinalizationRegistry` + `dispose()`, binary `CommandEncoder`, `Scene`/`ObjectNode`/`Mesh`, `PerspectiveCamera`/`OrthographicCamera`, 6 primitives + `Geometry.fromAttributes`, `GpuJsError`). — *Verify*: `npm --workspace packages/gpujs run build && npm --workspace packages/gpujs run typecheck`
- [x] **T011** [AC-001, AC-002, AC-003, AC-005, AC-006] Build `apps/playground` Vite shell with Week 1 Cube + Nested Hierarchy + Layer Filtering + Resize Demo and verify builds under `npm`/`Vite`. — *Verify*: `npm --workspace apps/playground run build`

## Phase 5: Convergence Audit & Knowledge Briefing
- [x] **T012** [AC-001..AC-006] Write `docs/briefings/01-wgpu-and-reverse-z.md`, run full `cargo test --workspace`, verify WASM gzip `< 500 KB`, and audit every `FR`/`NFR`/`AC` in `specs/001-core-scene-and-renderer/spec.md`. — *Verify*: `cargo test --workspace`
