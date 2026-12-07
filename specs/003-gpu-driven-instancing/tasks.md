# Task Breakdown: 003 GPU-Driven Instancing, Compute Culling & Benchmark Suite

- **Plan**: [./plan.md](./plan.md)
- **Spec**: [./spec.md](./spec.md)

---

## Phase 1: Mega-Buffer & InstancedPool Core
- [x] **T001** [FR-001, FR-004] Finalize `MegaBuffer` slice allocator with `DrawIndexedIndirectArgs` metadata and implement `DirtyRangeTracker` (interval coalescing + bounds validation) in `crates/gpujs-core/src/scene/instanced_pool.rs`. — *Verify*: `cargo test -p gpujs-core instanced_pool`
- [x] **T002** [FR-002, FR-003, FR-004] Implement `InstancedPoolRecord` supporting TRS (48-byte) and Mat4 (64-byte) transform modes, per-instance RGBA color, `userData` Vec4, visibility flags, `reserve(newCapacity)` with data preservation, and partial `queue.write_buffer` uploads. — *Verify*: `cargo test -p gpujs-core instanced_pool`

## Phase 2: Compute Shader Culling, Indirect Draw & Telemetry
- [x] **T003** [FR-003, FR-005] Write `crates/gpujs-core/src/shaders/compute/cull_instances.wgsl` performing TRS->Mat4 + negative-scale-safe normal matrix assembly, world bounding sphere scaling (`max(|sx|,|sy|,|sz|)`), 6-plane frustum culling, atomic `instance_count` increment, and `visible_indices` compaction. — *Verify*: `cargo check -p gpujs-core`
- [x] **T004** [FR-005, FR-006, NFR-002] Implement `CullingPass` (`crates/gpujs-core/src/renderer/culling.rs`) dispatching compute culling (skipping when `active_count == 0`), wiring `draw_indexed_indirect` into `pbr.wgsl`, implementing double-buffered non-blocking `map_async` `visibleInstances` readback, and adding `debug_overlay.rs` frozen-frustum wireframe visualization. — *Verify*: `cargo test -p gpujs-native golden_instancing`

## Phase 3: Zero-Copy WASM Bridge & TS `InstancedPool` SDK
- [x] **T005** [FR-002, FR-004, FR-006, NFR-003] Wire opcodes `0x50..0x55`, `0x61` and WASM linear-memory pointer exports in `crates/gpujs-wasm`; implement TS `InstancedPool` with automatic detached-buffer re-binding (`buffer.byteLength === 0`), `renderer.getFrameStats()`, and `renderer.setFreezeCullingFrustum()`. — *Verify*: `npm --workspace packages/gpujs run build && npm --workspace packages/gpujs run typecheck`

## Phase 4: Playground Demos 2 & 3 + Convergence
- [x] **T006** [AC-001, AC-002, AC-003, NFR-001] Build Playground Demo 2 (`100k Dynamic PBR Cubes`) with live `gpuCulling` switch, `Freeze Frustum` wireframe debug toggle, instance count presets (`10k / 50k / 100k`), `reserve()` resize stress button, and telemetry HUD. — *Verify*: `npm --workspace apps/playground run build`
- [x] **T007** [FR-007, AC-004] Build Playground Demo 3 (`Fair Three.js Benchmark`) comparing `gpujs` vs Three.js (`WebGLRenderer` and `WebGPURenderer` with `InstancedMesh`) under identical geometry, lighting, PRNG seed, and dynamic wave motion with live FPS / 1% Low / ms chart. — *Verify*: `npm --workspace apps/playground run build`
- [x] **T008** [AC-001..AC-005] Write `docs/briefings/03-gpu-driven-culling-indirect.md`, run `tests/golden_instancing.rs` (culling ON vs OFF pixel parity), verify WASM gzip budget, and complete convergence audit against `specs/003-gpu-driven-instancing/spec.md`. — *Verify*: `cargo test --workspace`
