# Task Breakdown: 002 PBR Materials, Multi-Lighting, HDR IBL & glTF 2.0

- **Plan**: [./plan.md](./plan.md)
- **Spec**: [./spec.md](./spec.md)

---

## Phase 1: Modular WGSL & Texture / Mipmap Foundation
- [x] **T001** [FR-002] Implement zero-dependency WGSL `#import`/`#ifdef` preprocessor with cycle detection and line mapping in `crates/gpujs-core/src/shader/mod.rs`. — *Verify*: `cargo test -p gpujs-core shader`
- [x] **T002** [FR-006] Implement `TextureManager` (1x1 sRGB/linear/flat-normal fallbacks, color space format selection, and `compute/mipmap.wgsl` NPOT-safe GPU mipmap chain generator) in `crates/gpujs-core/src/resource/texture.rs`. — *Verify*: `cargo test -p gpujs-core texture`

## Phase 2: Multi-Lighting & GPU Compute HDR IBL
- [x] **T003** [FR-003] Implement `LightPool` and `LightUniformBuffer` (up to 4 directional + 64 point/spot lights with overflow clamping + warning) in `crates/gpujs-core/src/scene/light.rs`. — *Verify*: `cargo test -p gpujs-core light`
- [x] **T004** [FR-004, NFR-002] Implement RGBE `.hdr` decoder and `IblGenerator` Compute Shaders (`ibl_equirect_to_cube`, `ibl_irradiance`, `ibl_prefilter`, `ibl_brdf_lut`) in `crates/gpujs-core/src/renderer/ibl.rs`. — *Verify*: `cargo test -p gpujs-native ibl`

## Phase 3: Cook-Torrance PBR, Skybox & Render Ordering
- [x] **T005** [FR-001, FR-002, NFR-003] Implement modular `common/brdf.wgsl` + `pbr.wgsl` (Metallic-Roughness, tangent normal map + derivative fallback, AO, Emissive, Opaque/Mask/Blend, double-sided normal flip) and `PipelineCache` keying by material/blend/cull state. — *Verify*: `cargo check -p gpujs-core`
- [x] **T006** [FR-005, FR-008, AC-002, AC-003] Implement opaque/alpha-mask sorting, transparent back-to-front view-space Z sorting, and `skybox.wgsl` supporting Solid Color, Blurred HDR Skybox, and Transparent Canvas (`premultiplied`) modes. — *Verify*: `cargo test -p gpujs-native golden_transparency`

## Phase 4: Native Rust glTF 2.0 Loader
- [x] **T007** [FR-007] Implement `.glb` loader (`crates/gpujs-core/src/loader/gltf_loader.rs`) parsing node trees, multi-primitive meshes into `MegaBuffer`, auto normal/tangent synthesis, embedded images, PBR materials, and structured `ASSET_DECODE_ERROR` on malformed input. — *Verify*: `cargo test -p gpujs-core gltf`

## Phase 5: WASM/TS SDK, Demo 1 & Golden Convergence
- [x] **T008** [FR-001..FR-007] Wire opcodes `0x07`, `0x30..0x34`, `0x40..0x43` and bulk async WASM APIs (`load_glb_bytes`, `load_hdr_environment`, `copy_external_image_to_texture`) in `gpujs-wasm` and TypeScript SDK (`PbrMaterial`, `Texture`, `DirectionalLight`, `PointLight`, `SpotLight`, `scene.loadGLB`, `scene.setEnvironmentHDR`). — *Verify*: `npm --workspace packages/gpujs run build && npm --workspace packages/gpujs run typecheck`
- [x] **T009** [AC-001, AC-003, AC-004] Add Playground Demo 1 (`DamagedHelmet.glb` + HDR IBL + background mode switcher), add `tests/golden_pbr_grid.rs` (5x5 metallic-roughness matrix), write `docs/briefings/02-wgsl-pbr-and-ibl-compute.md`, and run full convergence check. — *Verify*: `cargo test --workspace && npm --workspace apps/playground run build`
