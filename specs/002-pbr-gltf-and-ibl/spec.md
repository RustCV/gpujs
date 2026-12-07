# Feature Spec: 002 PBR Materials, Multi-Lighting, HDR IBL & glTF 2.0

- **Status**: Ready for Approval
- **Milestone**: v0.1 / Week 2
- **Related ADRs**: ADR-004, ADR-005

---

## 1. Overview & Goals
Deliver physically based rendering (Metallic-Roughness PBR), multi-light illumination, GPU Compute-generated HDR Image-Based Lighting (IBL), flexible texture ingestion with automatic mipmaps, transparent/double-sided rendering order, and native Rust glTF 2.0 (`.glb`) asset loading so developers can render production-quality 3D models like `DamagedHelmet.glb` in ~15 lines of TypeScript.

---

## 2. User Scenarios & Observable Flows
1. **Production glTF Loading**: A developer calls `await scene.loadGLB('/models/DamagedHelmet.glb')` and `await scene.setEnvironmentHDR('/envs/studio.hdr')`, immediately receiving a hierarchical root node whose meshes, PBR textures, normals, and materials render with physically plausible metallic reflections and ambient lighting.
2. **Material Authoring**: A developer constructs `new PbrMaterial({ baseColor, metallic, roughness, baseColorMap, normalMap, metallicRoughnessMap, aoMap, emissiveMap, alphaMode, cullMode })` and updates scalar parameters dynamically at runtime without pipeline stutter.
3. **Scene Atmosphere & DOM Integration**: A developer configures `scene.background` as a solid color, an HDR Skybox with adjustable background blur (`roughness`), or `transparent` to composite 3D graphics cleanly over HTML/CSS page content.
4. **Transparent & Double-Sided Objects**: A scene containing glass panes (`alphaMode: 'blend'`), foliage cutouts (`alphaMode: 'mask'`), and thin double-sided planes renders without sorting artifacts or back-face disappearance.

---

## 3. Functional Requirements
- **FR-001 (Metallic-Roughness PBR Shading)**: Implement Cook-Torrance microfacet BRDF (GGX normal distribution, Smith geometry visibility, Fresnel-Schlick) supporting:
  - `baseColorFactor` (RGBA) & `baseColorMap` (sRGB)
  - `metallicFactor`, `roughnessFactor`, & packed `metallicRoughnessMap` (glTF convention: G=roughness, B=metallic, linear)
  - `normalMap` with `normalScale` (tangent-space normal mapping, with automatic screen-space derivative fallback or MikkTSpace tangent generation when geometry lacks tangents)
  - `occlusionMap` with `occlusionStrength` (R channel, linear)
  - `emissiveFactor` & `emissiveMap` (sRGB)
  - `alphaMode`: `'opaque' | 'mask'` (with `alphaCutoff`) `| 'blend'`
  - `cullMode`: `'back' | 'front' | 'none'` (double-sided flips back-face normals automatically)
- **FR-002 (Modular WGSL Preprocessor & Pipeline Caching)**: Support `#import` and `#ifdef` conditional compilation for internal WGSL modules, and cache compiled `RenderPipeline` objects keyed by vertex layout, material flags, cull mode, blend mode, and attachment formats to eliminate runtime recompilation hitches.
- **FR-003 (Multi-Light System)**: Support dynamic scene lighting via GPU storage buffers:
  - Up to **4 `DirectionalLight`** instances (color, intensity, direction)
  - Up to **64 `PointLight` and `SpotLight`** instances combined (color, intensity, position, range, physically based inverse-square falloff with smooth range attenuation, and inner/outer cone angles for SpotLight)
- **FR-004 (GPU Compute HDR IBL)**:
  - Accept `.hdr` (Radiance RGBE) equirectangular images.
  - Generate Cubemap, Diffuse Irradiance Cubemap, Prefiltered Specular Mipmap Cubemap, and 2D BRDF Integration LUT entirely on the GPU via Compute Shaders.
  - Expose `scene.environmentIntensity` and `scene.environmentRotation`.
- **FR-005 (Scene Background Modes)**: Support `scene.background` modes:
  - Solid RGB color
  - HDR Skybox derived from the loaded environment cubemap with configurable blur (`backgroundBlurriness` in `[0, 1]`) and intensity
  - Transparent canvas compositing (`alphaMode: 'premultiplied'`) over underlying DOM elements
- **FR-006 (Texture Sources, Color Spaces & GPU Mipmaps)**:
  - Support creating textures from `PNG`, `JPEG`, `WebP`, `HDR (.hdr)`, `ImageBitmap`, `HTMLCanvasElement`, and raw `TypedArray` (`Uint8Array` / `Float32Array`).
  - Automatically generate full mipmap chains on the GPU when `generateMipmaps` is enabled (default `true` for 2D textures).
  - Enforce correct color-space sampling: sRGB for color/emissive maps; linear for normal, metallic-roughness, occlusion, and data maps.
- **FR-007 (glTF 2.0 `.glb` Loader)**:
  - Parse `.glb` binary files directly inside Rust (`gpujs-core`) to minimize JS heap overhead.
  - Import full node hierarchy, transforms, multi-primitive meshes, embedded textures, samplers, and PBR materials (including automatic tangent generation when missing).
  - Return a root `ObjectNode` with named child lookup (`root.findByName(name)`).
- **FR-008 (Opaque & Transparent Render Ordering)**:
  - Render opaque and alpha-mask meshes first (sorted front-to-back or by pipeline/material to minimize overdraw and state changes).
  - Render alpha-blend transparent meshes after opaque geometry, sorted back-to-front by view-space distance to camera, with depth writes disabled and depth test enabled.

---

## 4. Non-Functional Requirements
- **NFR-001 (Visual Parity)**: `DamagedHelmet.glb` rendered with HDR IBL MUST visually match reference glTF PBR renderers (metallic sheen, normal detail, emissive visor glow, ambient occlusion, no black seams or inverted normals).
- **NFR-002 (IBL Precomputation Speed)**: Generating IBL cubemaps and prefiltered mips from a `2048x1024` `.hdr` image MUST complete in `< 200 ms` on Apple Silicon class GPUs.
- **NFR-003 (Zero Stutter on Static Pipeline Reuse)**: Adding 100 meshes sharing the same material configuration MUST reuse a single cached `RenderPipeline`.

---

## 5. Edge Cases & Error Semantics
- **Malformed `.glb` or `.hdr`**: Reject `loadGLB()` / `setEnvironmentHDR()` with `GpuJsError(ASSET_DECODE_ERROR)` containing the failure reason; never panic Rust.
- **Missing Normals or Tangents in glTF**: Auto-generate flat/smooth normals if absent; compute tangents when a normal map is bound on a mesh lacking `TANGENT` attributes.
- **Exceeding Light Limits**: Adding more than 4 directional lights or 64 point/spot lights MUST emit a warning and deterministically clamp to the active limit without corrupting GPU buffers.
- **Non-Power-of-Two Textures**: GPU mipmap generation MUST handle NPOT dimensions cleanly without distortion or out-of-bounds dispatch errors.

---

## 6. Out of Scope (Explicit Exclusions)
- glTF skeletal skinning, morph targets, and TRS keyframe animations (deferred to v0.2).
- KTX2/Basis Universal compressed textures and Draco geometry decoding (deferred to v0.2).
- Advanced glTF material extensions (`KHR_materials_transmission`, `clearcoat`, `sheen`, `iridescence`).
- Clustered Forward+ (>64 point lights) and Weighted Blended OIT.
- `HTMLVideoElement` (`importExternalTexture`) live video textures (deferred to v0.2).

---

## 7. Acceptance Criteria
- **AC-001**: Given Playground Demo 1 (`DamagedHelmet.glb` + studio `.hdr`), When loaded in a WebGPU browser, Then the model renders at 60 FPS with accurate metallic reflections, normal mapping, AO, and emissive visor glow using `<= 20` lines of user TypeScript code.
- **AC-002**: Given a scene with an opaque box behind two overlapping semi-transparent planes at different depths, When the camera orbits 360 degrees, Then transparent planes always blend in correct back-to-front order from every viewing angle.
- **AC-003**: Given a scene toggling `scene.background` between solid color, blurred HDR Skybox, and transparent DOM background, When rendered, Then all 3 modes display accurately without residual artifacts.
- **AC-004**: Given the Native Headless Golden Image test suite, When rendering a metallic-roughness PBR sphere grid (5x5 roughness/metallic matrix) under HDR IBL + directional + point lights, Then output matches the golden PNG baseline.

---

## 8. Open Clarifications
*(None — all requirements clarified and locked.)*
