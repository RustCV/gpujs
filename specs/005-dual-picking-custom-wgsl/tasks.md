# Task Breakdown: 005 Dual-Track Picking, Custom WGSL Materials & OrbitControls

- **Plan**: [./plan.md](./plan.md)
- **Spec**: [./spec.md](./spec.md)

---

## Phase 1: CPU BVH Raycaster
- [x] **T001** [FR-001, NFR-002] Implement flat SAH BVH builder and Möller–Trumbore ray-triangle intersection (barycentric normal/UV interpolation) in `crates/gpujs-core/src/math/bvh.rs`, plus 50k-triangle query speed unit test (`< 0.5 ms`). — *Verify*: `cargo test -p gpujs-core bvh`
- [x] **T002** [FR-001, AC-002] Implement `Scene::raycast(ray, options)` with lazy per-geometry BVH caching, layer/visibility/maxDistance filtering, and world-space sorted hit results in `crates/gpujs-core/src/scene/raycast.rs`. — *Verify*: `cargo test -p gpujs-core raycast`

## Phase 2: GPU ID-Buffer Single & Marquee Picking
- [x] **T003** [FR-002, NFR-001] Implement `GpuPickingPass` (`crates/gpujs-core/src/renderer/picking.rs`) and `shaders/picking.wgsl` (`Rg32Uint` + `Depth32Float` Reverse-Z), supporting single-pixel `pick(x, y)` with Reverse-Z `worldPosition` reconstruction, 256-byte aligned `pick_rect(x, y, w, h)` with deduplication, viewport clamping, and serialized async `PickQueue`. — *Verify*: `cargo test -p gpujs-native gpu_picking`

## Phase 3: Dual-Mode Custom WGSL Materials
- [x] **T004** [FR-003, FR-004, NFR-003, AC-004] Implement `CustomShaderMaterial` (`mode: 'raw' | 'pbr-hook'`) with `pbr.wgsl` + `shadow_depth.wgsl` vertex/fragment hook splicing, dynamic uniform buffer updates, and `push_error_scope` non-destructive validation surfacing `GpuJsError(SHADER_COMPILATION_ERROR)`. — *Verify*: `cargo test -p gpujs-native golden_custom_wgsl`

## Phase 4: WASM Bridge, TS SDK & OrbitControls
- [x] **T005** [FR-001..FR-005] Wire `raycast_sync`, `pick_async`, `pick_rect_async`, `create_custom_material_async`, and uniform update opcodes (`0x35`, `0x37`) in `gpujs-wasm` and `packages/gpujs`; implement zero-dependency `OrbitControls` (orbit/pan/zoom/touch damping + `dispose()`) in `packages/gpujs/src/controls/orbit-controls.ts`. — *Verify*: `npm --workspace packages/gpujs run build && npm --workspace packages/gpujs run typecheck`

## Phase 5: Playground Demos 4 & 5 + v0.1 Release Hardening (Week 6)
- [x] **T006** [FR-006, AC-001, AC-002] Build Playground Demo 4 (`100k GPU Pick + Marquee Select + glTF CPU BVH Normal Indicator`). — *Verify*: `npm --workspace apps/playground run build`
- [x] **T007** [FR-006, AC-003, AC-004] Build Playground Demo 5 (`Raw WGSL Hologram + PBR-Hook Animated Wave + Live Non-Destructive WGSL Error Recovery`). — *Verify*: `npm --workspace apps/playground run build`
- [x] **T008** [AC-001..AC-005] Run Week 6 v0.1 Release Hardening: audit `.wasm` binary with `wasm-opt -Oz` verifying gzip `< 500 KB`, verify `npm`/`pnpm`/`bun` + Vite matrix, write `docs/briefings/05-dual-picking-and-custom-wgsl.md` and `docs/briefings/06-wasm-perf-and-release.md`, and run full workspace + Golden Image convergence audit across all 5 specs. — *Verify*: `cargo test --workspace && npm --workspace apps/playground run build`
