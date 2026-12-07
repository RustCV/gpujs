# Task Breakdown: 004 Render Graph, PCF Soft Shadows & HDR Post-Processing

- **Plan**: [./plan.md](./plan.md)
- **Spec**: [./spec.md](./spec.md)

---

## Phase 1: Declarative Render Graph & HDR/MSAA Targets
- [ ] **T001** [FR-001, FR-003, NFR-002] Implement `RenderGraph`, `RenderPassNode` trait, and `RenderTargets` (`Rgba16Float` MSAA 4x/1x, resolve target, Reverse-Z `Depth32Float`, and edge-safe Bloom mip chain) in `crates/gpujs-core/src/renderer/graph.rs`. — *Verify*: `cargo test -p gpujs-core graph`
- [ ] **T002** [FR-001] Refactor `ComputeCullingPass` and `MainHdrPass` to execute as formal `RenderGraph` passes targeting `Rgba16Float` HDR output. — *Verify*: `cargo test -p gpujs-native`

## Phase 2: Directional Reverse-Z PCF Soft Shadows
- [ ] **T003** [FR-002] Implement `ShadowSystem` (`crates/gpujs-core/src/renderer/shadow.rs`), `shadow_depth.wgsl`, Reverse-Z orthographic texel-snapped light matrix, `1x1` neutral fallback shadow map, and per-mesh / per-`InstancedPool` `castShadow` rendering. — *Verify*: `cargo test -p gpujs-core shadow`
- [ ] **T004** [FR-002, AC-001] Implement `shaders/common/shadow.wgsl` (rotated PCF hardware comparison with `normalBias` + `depthBias` + `receiveShadow` flag) and integrate into `pbr.wgsl` (`Group 0` binding 6). — *Verify*: `cargo check -p gpujs-core`

## Phase 3: Physical Mipmap Bloom & ACES/AgX Tone Mapping
- [ ] **T005** [FR-004, NFR-001, NFR-003] Implement `BloomPass` (`bloom_downsample.wgsl` with soft threshold + Karis average, `bloom_upsample.wgsl` 9-tap tent filter additive chain, small-canvas clamping) in `crates/gpujs-core/src/renderer/postprocess.rs`. — *Verify*: `cargo check -p gpujs-core`
- [ ] **T006** [FR-005] Implement `ToneMapCompositePass` (`tonemap.wgsl` supporting `ACES`, `AgX`, `None`, `exposure`, transparent-canvas alpha preservation, and automatic sRGB/non-sRGB swapchain handling). — *Verify*: `cargo test -p gpujs-native golden_shadows_bloom`

## Phase 4: WASM/TS Controls, Playground & Convergence
- [ ] **T007** [FR-002..FR-005] Wire opcode `0x60 SET_RENDER_CONFIG` and shadow flags in `gpujs-core`, `gpujs-wasm`, and `packages/gpujs` (`setMsaa`, `setBloom`, `setToneMapping`, `setExposure`, `DirectionalLight` shadow options, `castShadow`/`receiveShadow`). — *Verify*: `npm --workspace packages/gpujs run build && npm --workspace packages/gpujs run typecheck`
- [ ] **T008** [AC-001..AC-004] Upgrade Playground Demo 1 with ground shadow plane + live MSAA/Bloom/ACES/AgX/Exposure UI panel, verify continuous resize + MSAA toggle stability, write `docs/briefings/04-render-graph-shadows-bloom.md`, and complete convergence audit. — *Verify*: `cargo test --workspace && npm --workspace apps/playground run build`
