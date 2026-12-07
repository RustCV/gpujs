# Technical Plan: 002 PBR Materials, Multi-Lighting, HDR IBL & glTF 2.0

- **Spec**: [./spec.md](./spec.md)
- **Status**: Approved
- **Milestone**: v0.1 / Week 2

---

## 1. Constitution Compliance Check
- **Zero Extra WASM Bloat**: Uses a lean, zero-dependency Rust WGSL preprocessor (`#import` + `#ifdef`) instead of bundling `naga_oil` into WASM, keeping WGSL compilation native to `wgpu`/browser and preserving the `< 500 KB` gzip budget.
- **BindGroup Frequency Hierarchy**: Strictly enforces `Group 0` (Frame + Lights + IBL), `Group 1` (PBR Material + 5 Textures + Sampler), `Group 2` (Object Storage Buffer).
- **WGSL Alignment Safety**: All `LightUniform`, `MaterialUniform`, and IBL compute uniforms derive `encase::ShaderType`.
- **Dual-Target Parity**: glTF 2.0 parsing (`gltf` crate), RGBE `.hdr` decoding, GPU Compute mipmap generation, and GPU Compute IBL prefiltering run identically on Native Metal and WebGPU/WASM.

---

## 2. Module & File Changes

### `crates/gpujs-core`
- `src/shader/mod.rs` — Lightweight WGSL module registry & preprocessor supporting `#import "common/brdf.wgsl"`, `#ifdef HAS_NORMAL_MAP`, `#ifdef ALPHA_MASK`, cycle detection, and line-preserving expansion for accurate error reporting.
- `src/shaders/` — Modular WGSL files:
  - `common/frame.wgsl` (`Group 0` bindings)
  - `common/brdf.wgsl` (GGX NDF, Smith-GGX Geometry, Fresnel-Schlick, multi-light evaluation, IBL split-sum evaluation)
  - `pbr.wgsl` (Vertex + Fragment Metallic-Roughness PBR with double-sided normal flip & derivative tangent fallback)
  - `skybox.wgsl` (Full-screen triangle background skybox with configurable cubemap mip blur)
  - `compute/mipmap.wgsl` (2D texture mipmap generator supporting NPOT dimensions via bilinear box filter)
  - `compute/ibl_equirect_to_cube.wgsl` (RGBE equirectangular -> `Rgba16Float` cubemap)
  - `compute/ibl_irradiance.wgsl` (Hemisphere cosine-weighted convolution -> `32x32` irradiance cubemap)
  - `compute/ibl_prefilter.wgsl` (GGX importance-sampled specular prefiltered cubemap, 5 mip levels)
  - `compute/ibl_brdf_lut.wgsl` (256x256 `Rg16Float` split-sum BRDF integration LUT, generated once per device)
- `src/resource/texture.rs` — `TextureManager` with 1x1 default fallback textures (white sRGB, flat normal `[0.5, 0.5, 1.0]`, white linear MR/AO, black emissive), GPU Compute mipmap generator, and raw RGBA8 / Rgba16Float upload.
- `src/resource/material.rs` — `PbrMaterialRecord`, `MaterialUniform` (`encase`), `PipelineKey` (alpha mode, cull mode, shader hash, color/depth formats, sample count), and `BindGroup` caching.
- `src/scene/light.rs` — `LightPool` managing up to 4 `DirectionalLight` + 64 `PointLight`/`SpotLight` packed into a single GPU storage/uniform buffer (`LightBuffer`), with deterministic clamping + warning on overflow.
- `src/renderer/ibl.rs` — `IblGenerator` running the 4 Compute Shaders from an `.hdr` RGBE byte buffer to produce `EnvironmentMap { skybox_cube, irradiance_cube, prefilter_cube, brdf_lut }` in `< 200 ms`.
- `src/loader/gltf_loader.rs` — Rust `.glb` parser (`gltf` crate): extracts node hierarchy, TRS transforms, multi-primitive meshes into `MegaBuffer`, generates missing normals/tangents (MikkTSpace-compatible triangle tangent calculation), decodes embedded images (PNG/JPEG/WebP), builds `PbrMaterial`s, and returns a `GltfImportResult` (root handle + name map).
- `src/renderer/mod.rs` — Adds opaque/alpha-mask pass (sorted by pipeline/material then front-to-back) -> Skybox pass (at Reverse-Z depth `0.0` with `Equal`/`GreaterEqual`) -> transparent pass (sorted back-to-front by view-space Z, depth write off).

### `crates/gpujs-wasm` & `packages/gpujs`
- Add Command Buffer opcodes `0x07 SET_BACKGROUND`, `0x30 CREATE_TEXTURE`, `0x31 DESTROY_TEXTURE`, `0x33 CREATE_PBR_MATERIAL`, `0x34 UPDATE_PBR_MATERIAL`, `0x40..0x43` (`CREATE_LIGHT`, `UPDATE_LIGHT`, `DESTROY_LIGHT`, `SET_ENV_PARAMS`).
- Add direct async WASM helpers for bulk binary assets (avoiding copying multi-MB `.glb`/`.hdr` files through the small per-frame Command Buffer):
  - `load_glb_bytes(&mut self, bytes: &[u8]) -> Result<JsValue, JsValue>` (returns node tree metadata + client IDs)
  - `load_hdr_environment(&mut self, bytes: &[u8]) -> Result<(), JsValue>`
  - `upload_texture_rgba(&mut self, tex_id: u32, width: u32, height: u32, srgb: bool, generate_mips: bool, data: &[u8])`
- TS SDK: `PbrMaterial`, `Texture` (`fromUrl`, `fromImageBitmap`, `fromCanvas`, `fromTypedArray`), `DirectionalLight`, `PointLight`, `SpotLight`, `scene.loadGLB(url | ArrayBuffer)`, `scene.setEnvironmentHDR(url | ArrayBuffer)`, `scene.background`, `node.findByName(name)`.
- Playground Demo 1: `DamagedHelmet.glb` + HDR studio environment + live background mode switcher (Solid / Blurred Skybox / Transparent DOM) + light/exposure sliders.
- Briefing: `docs/briefings/02-wgsl-pbr-and-ibl-compute.md`.

---

## 3. Data Structures, Shader Layouts & Wire Contracts

### `LightBuffer` (`Group 0`, binding 1, `encase::ShaderType`)
```rust
#[derive(encase::ShaderType)]
pub struct DirectionalLightGpu {
    pub direction_intensity: glam::Vec4, // xyz = normalized dir toward light, w = intensity
    pub color_shadow_idx: glam::Vec4,    // rgb = linear color, w = shadow index (-1.0 if none)
}

#[derive(encase::ShaderType)]
pub struct PunctualLightGpu {
    pub position_range: glam::Vec4,      // xyz = world pos, w = range
    pub color_intensity: glam::Vec4,     // rgb = linear color, w = intensity
    pub direction_type: glam::Vec4,      // xyz = spot dir, w = 0.0 (point) | 1.0 (spot)
    pub cone_params: glam::Vec4,         // x = cos_inner, y = cos_outer, zw = unused
}

#[derive(encase::ShaderType)]
pub struct LightUniformBuffer {
    pub counts: glam::UVec4,             // x = dir_count (<=4), y = punctual_count (<=64), z = env_flags, w = unused
    pub env_params: glam::Vec4,          // x = env_intensity, y = env_rotation_rad, z = bg_blur, w = bg_intensity
    pub dir_lights: [DirectionalLightGpu; 4],
    pub punctual_lights: [PunctualLightGpu; 64],
}
```

### `PbrMaterialUniform` (`Group 1`, binding 0, `encase::ShaderType`)
```rust
#[derive(encase::ShaderType)]
pub struct PbrMaterialUniform {
    pub base_color: glam::Vec4,          // RGBA linear factor
    pub emissive_cutoff: glam::Vec4,     // rgb = emissive factor, w = alpha_cutoff
    pub pbr_params: glam::Vec4,          // x = metallic, y = roughness, z = normal_scale, w = ao_strength
    pub texture_flags: glam::UVec4,      // bitmask: HAS_BASE_COLOR|NORMAL|MR|AO|EMISSIVE, alpha_mode, double_sided
}
```

---

## 4. Key Algorithms & Control Flow
1. **Browser Texture Decoding**: For PNG/JPEG/WebP on Web, TS decodes images asynchronously via native browser `createImageBitmap()` (off-main-thread hardware decode, saving WASM binary size!) and uploads pixels via `queue.copy_external_image_to_texture` (zero CPU readback on Web!) or raw bytes on Native. `.hdr` (RGBE) and embedded `.glb` textures decode directly in Rust.
2. **GPU Compute Mipmap Generation**: For each mip level `m = 1..mip_count`, dispatch `compute/mipmap.wgsl` with `workgroup_size(8, 8, 1)` reading mip `m - 1` via linear clamp sampler (handling NPOT sizes cleanly with normalized UV sampling) and writing `storage_texture` mip `m` (converting sRGB textures via linear `Rgba8Unorm` view + manual sRGB encode or `Rgba16Float` intermediate).
3. **Transparent Sorting**: Each frame, collect visible meshes into `opaque_queue` and `transparent_queue`. Sort `opaque_queue` by `(pipeline_id, material_id, front_to_back_z)`. Sort `transparent_queue` strictly descending by `dot(world_center - camera_pos, camera_forward)` so overlapping transparent surfaces blend accurately from every orbit angle.
4. **Skybox at Reverse-Z Far**: Render full-screen triangle at clip `z = 0.0` (Reverse-Z far plane) with `depth_compare = GreaterEqual` and `depth_write = false` after opaque geometry, sampling `prefilter_cube` at LOD `backgroundBlurriness * max_mip`.

---

## 5. Verification & Test Strategy
- **Rust Unit Tests (`cargo test -p gpujs-core`)**:
  - WGSL preprocessor `#import`, `#ifdef`, nested include, and circular-import error tests.
  - Light buffer clamping (>4 directional / >64 punctual lights) & SpotLight cone math tests.
  - `.glb` loader tests (hierarchy, missing tangent auto-generation, malformed binary returns `ASSET_DECODE_ERROR`).
  - Transparent back-to-front sorting determinism across camera rotations.
- **Native Golden Image Tests (`cargo test -p gpujs-native`)**:
  - `tests/golden_pbr_grid.rs`: 5x5 Metallic-Roughness sphere matrix under Compute-generated HDR IBL + directional + point lights (`AC-004`).
  - `tests/golden_transparency.rs`: Overlapping semi-transparent panes behind opaque cube from multiple angles (`AC-002`).
- **Browser Playground Verification**:
  - Demo 1 (`DamagedHelmet.glb` + HDR IBL + Solid/Skybox/Transparent background toggle) verified at 60 FPS with `<= 20` lines of user setup code (`AC-001`, `AC-003`).
