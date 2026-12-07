# Technical Plan: 004 Render Graph, PCF Soft Shadows & HDR Post-Processing

- **Spec**: [./spec.md](./spec.md)
- **Status**: Approved
- **Milestone**: v0.1 / Week 4

---

## 1. Constitution Compliance Check
- **Reverse-Z Consistency**: Both the main scene depth target and the Directional Shadow Map use Reverse-Z (`Depth32Float`, `GreaterEqual`, clear `0.0`), with normal-offset + Reverse-Z depth bias preventing acne and Peter-Panning.
- **Modular Extensibility**: Frame execution moves into a declarative internal `RenderGraph` with explicit pass trait & transient attachment pool (`TransientResourcePool`), creating the exact extension seam needed for v0.2 user-defined passes without breaking v0.1 APIs.
- **Performance Budget**: Bloom (5–6 mip levels) + ToneMap runs in `< 1.5 ms` at 1080p using full-screen triangle passes (`3` vertices, zero vertex buffers) and bilinear hardware filtering.
- **Zero Leaks on Resize / Toggle**: All transient attachments (`hdr_msaa`, `hdr_resolve`, `depth_msaa`, `bloom_mips[]`) are owned by a single `RenderTargets` bundle rebuilt atomically whenever `(width, height, msaa_samples, bloom_enabled)` changes.

---

## 2. Module & File Changes

### `crates/gpujs-core`
- `src/renderer/graph.rs` — Lightweight declarative `RenderGraph`:
  - `PassId`, `GraphResourceId`, `RenderPassNode` trait (`name`, `setup`, `execute`).
  - `RenderTargets` manager allocating & recreating `hdr_color_msaa` (`Rgba16Float`, `sample_count = 4 | 1`), `hdr_color_resolved` (`Rgba16Float`, `sample_count = 1`), `depth_target` (`Depth32Float`, `sample_count = 4 | 1`), and `bloom_chain: Vec<BloomMip>` (clamped safely so `min_dim >= 2`, max 6 levels).
  - Cleanly executes ordered passes on a single `wgpu::CommandEncoder`:
    1. `ComputeCullingPass`
    2. `ShadowMapPass` (skipped when no shadow-casting directional light exists)
    3. `MainHdrPass` (MSAA 4x resolve -> `hdr_color_resolved`, or direct render when `msaa == 1`)
    4. `BloomPass` (skipped when `!config.bloom.enabled` or `bloom_chain.is_empty()`)
    5. `ToneMapCompositePass` (renders into sRGB swapchain / headless output)
- `src/renderer/shadow.rs` — `ShadowSystem`:
  - Allocates `Depth32Float` shadow map (`512 | 1024 | 2048 | 4096`, default `2048`) + `1x1` dummy shadow texture (`depth = 0.0` in Reverse-Z so unshadowed scenes always evaluate lit = `1.0`).
  - Computes Reverse-Z orthographic light-space `light_view_proj` from directional light direction + configurable ortho bounds (`left, right, top, bottom, near, far`), with texel snapping along light-space XY to prevent shadow edge shimmering.
  - Supports rendering both standard meshes (`castShadow == true`) and GPU-driven `InstancedPool`s (`castShadow == true`, via light-frustum compute culling or direct indirect draw).
- `src/shaders/shadow_depth.wgsl` — Minimal depth-only vertex shader (supporting alpha-mask discard variant for cutout materials).
- `src/shaders/common/shadow.wgsl` — Reverse-Z hardware comparison PCF (`textureSampleCompare` with `CompareFunction::GreaterEqual`, 9-tap rotated Poisson / 3x3 PCF kernel, world-space `normalBias` + `depthBias`), imported into `pbr.wgsl` and gated by `receiveShadow` bit in `ObjectGpuData.ids.z`.
- `src/renderer/postprocess.rs` — `BloomPass` & `ToneMapPass`:
  - `src/shaders/post/bloom_downsample.wgsl`: 13-tap Jimenez/COD dual-filter downsample; mip 0 applies soft quadratic threshold (`threshold`, `knee`) + **Karis average** across the 5 sub-quads to eliminate specular firefly flickering.
  - `src/shaders/post/bloom_upsample.wgsl`: 9-tap tent filter (`radius`) with additive blending (`BlendState { src: One, dst: One }`) progressively walking from smallest mip back to mip 0.
  - `src/shaders/post/tonemap.wgsl`: Samples `hdr_color_resolved` + `bloom_mip[0] * intensity`, multiplies linear RGB by `exposure`, applies `ACES Filmic` (`0`), `AgX` (`1`, Troy Sobotka sigmoid matrix approximation), or `None` (`2`), preserves premultiplied alpha cleanly for transparent canvases (`background = 'transparent'`), and relies on sRGB swapchain view (or manual linear-to-sRGB conversion when swapchain format is non-sRGB `Bgra8Unorm` to guarantee zero double-gamma!).

### `crates/gpujs-wasm` & `packages/gpujs`
- Opcode `0x60 SET_RENDER_CONFIG`: updates `msaa_samples (1 | 4)`, `tone_mapping (0=aces,1=agx,2=none)`, `exposure`, `bloom_enabled`, `bloom_threshold`, `bloom_knee`, `bloom_intensity`, `bloom_radius`.
- Extend `0x22 ATTACH_MESH` / `0x24 SET_MESH_FLAGS` / `0x54 SET_POOL_FLAGS` with `castShadow` and `receiveShadow` flag bits.
- Extend `0x40 CREATE_LIGHT` / `0x41 UPDATE_LIGHT` with shadow parameters (`castShadow`, `shadowMapSize`, `shadowBounds[6]`, `depthBias`, `normalBias`).
- TS SDK: update `WebGPURenderer` options & runtime setters (`setMsaa`, `setBloom`, `setToneMapping`, `setExposure`), `DirectionalLight` shadow config, and `Mesh`/`InstancedPool` `castShadow`/`receiveShadow` properties.
- Update Playground Demo 1 (`DamagedHelmet` + floor plane shadow + Bloom/AgX/ACES/MSAA live controls) and Demo 2 (optional instanced shadows).
- Briefing: `docs/briefings/04-render-graph-shadows-bloom.md`.

---

## 3. Data Structures, Shader Layouts & Wire Contracts

### `ShadowUniform` (`Group 0`, binding 6, `encase::ShaderType`)
```rust
#[derive(encase::ShaderType)]
pub struct ShadowUniform {
    pub light_view_proj: glam::Mat4,
    pub bias_params: glam::Vec4,      // x = depth_bias, y = normal_bias, z = texel_size (1/size), w = shadow_enabled (0 or 1)
}
```

### `PostProcessUniform` (`encase::ShaderType`)
```rust
#[derive(encase::ShaderType)]
pub struct PostProcessUniform {
    pub bloom_params: glam::Vec4,     // x = threshold, y = knee, z = intensity, w = radius
    pub tone_params: glam::Vec4,      // x = exposure, y = tone_map_mode (0/1/2), z = manual_srgb (0/1), w = bloom_enabled (0/1)
    pub texel_size: glam::Vec4,       // xy = 1/src_width, 1/src_height, zw = mip_level, is_first_mip
}
```

---

## 4. Key Algorithms & Control Flow
1. **Reverse-Z Shadow Bias**: Before projecting into shadow space, offset `world_pos` along geometric normal by `normal * shadow.normal_bias * texel_world_size`; compare `shadow_coord.z + shadow.depth_bias` against `shadow_map` with `CompareFunction::GreaterEqual` (since closer surfaces have *larger* Reverse-Z depth).
2. **Swapchain sRGB Safety**: Query `surface_format.is_srgb()`. If the surface is `Bgra8UnormSrgb`/`Rgba8UnormSrgb`, `tonemap.wgsl` writes linear post-tonemapped RGB and hardware performs exact sRGB encoding (`manual_srgb = 0.0`). If WebGPU selects non-sRGB `Bgra8Unorm`, `tonemap.wgsl` applies exact piecewise sRGB encoding (`manual_srgb = 1.0`), preventing double-gamma or washed-out colors across Chrome/Safari/Metal.
3. **Small Canvas Bloom Clamping**: Compute `mip_count = floor(log2(min(width, height))).clamp(0, 6)`. If `width < 16 || height < 16`, gracefully bypass `BloomPass` (`bloom_enabled_effective = 0.0`).
4. **Transparent Canvas + Bloom**: In `MainHdrPass`, clear HDR target to `(0, 0, 0, 0)` when `scene.background == Transparent`. In `tonemap.wgsl`, compute `out_alpha = clamp(hdr.a + luminance(bloom_contribution), 0.0, 1.0)` so emissive glow remains visible over DOM content without dark halo rings.

---

## 5. Verification & Test Strategy
- **Rust Unit Tests (`cargo test -p gpujs-core`)**:
  - `RenderTargets` mip-chain sizing & clamping tests for edge dimensions (`1x1`, `15x15`, `64x64`, `1920x1080`, `3840x2160`).
  - Reverse-Z shadow orthographic matrix projection & texel snapping tests.
  - Tone mapping math monotonicity & sRGB curve accuracy tests.
- **Native Golden Image Tests (`cargo test -p gpujs-native`)**:
  - `tests/golden_shadows_bloom.rs`: Floating PBR sphere + emissive core + 500 instanced cubes casting PCF soft shadows onto ground plane with MSAA 4x, Bloom ON, and ACES Tone Mapping (`AC-004`).
  - Variant check comparing `ACES` vs `AgX` vs `None` and `MSAA 4x` vs `1x` without validation errors.
- **Browser Resize & Toggle Stress Test**:
  - Automated/manual continuous resize (`320x240 <-> 2560x1440`) + rapid `msaa 4 <-> 1` and `bloom` toggling verifying zero WebGPU validation errors and stable GPU memory (`AC-003`, `NFR-002`).
