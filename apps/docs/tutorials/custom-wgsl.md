# Custom WGSL Shaders

`CustomShaderMaterial` gives you first-class WGSL authoring with two modes designed for different levels of control:

1. **`mode: 'pbr-hook'`**: Inject concise `hook_vertex` and/or `hook_fragment` WGSL functions straight into the engine's standard Metallic-Roughness PBR + HDR IBL + Reverse-Z PCF Shadow pipelines—**including automatic displaced shadow casting**.
2. **`mode: 'raw'`**: Write complete `@vertex fn vs_main` and `@fragment fn fs_main` WGSL shaders while automatically receiving engine camera/lighting/IBL bindings (`@group(0)`), 16 custom `vec4<f32>` uniform slots (`@group(1)`), and instanced object storage (`@group(2)`).

> Inspect both modes live—plus interactive non-destructive WGSL error recovery—in [Playground Demo 5: Custom WGSL Shaders](https://gpujs.org/playground/?demo=custom-wgsl).

## Built-In Bind Group Layout

Whether you author `'raw'` or `'pbr-hook'` shaders, `gpujs` injects the engine's shared bindings automatically:

- **`@group(0)`** (`common/frame.wgsl`):
  - `@binding(0) frame: FrameUniform` — `view`, `proj`, `view_proj`, `inv_view_proj`, `camera_pos` (`xyz` pos, `w` near), `viewport_time` (`x` width, `y` height, `z` elapsed seconds, `w` far), `frustum_planes[6]`
  - `@binding(1) lights: LightUniformBuffer` — active directional & punctual lights, `env_params`, `background_color`
  - `@binding(2..5)` — `ibl_irradiance`, `ibl_prefilter`, `ibl_brdf_lut`, `ibl_sampler`
  - `@binding(6..8)` — `shadow`, `shadow_map`, `shadow_sampler`
- **`@group(1)`**:
  - In **`'raw'` mode**: `@binding(0) var<uniform> custom: array<vec4<f32>, 16>;`
  - In **`'pbr-hook'` mode**: `@binding(0..6)` are the standard PBR material uniform/textures, and `@binding(7) var<uniform> custom: array<vec4<f32>, 16>;`
- **`@group(2)`**:
  - `@binding(0) objects: array<ObjectGpuData>` (`model`, `normal_matrix`, `base_color`, `user_data`, `ids`)
  - `@binding(1) visible_indices: array<u32>` (indirection table populated by GPU culling)

## Mode 1: `'pbr-hook'` (Extend Standard PBR + Displaced Shadows)

In `'pbr-hook'` mode, you only write the parts you want to customize. Both hooks are optional (omitted hooks default to identity):

```wgsl
// Provided automatically in 'pbr-hook' mode:
struct PbrHookVertexInput {
    position: vec3<f32>,
    normal: vec3<f32>,
    uv: vec2<f32>,
    instance_id: u32,
    time: f32,
};

struct PbrHookFragmentInput {
    base_color: vec4<f32>,
    metallic: f32,
    roughness: f32,
    emissive: vec3<f32>,
    world_pos: vec3<f32>,
    world_normal: vec3<f32>,
    uv: vec2<f32>,
    time: f32,
};
```

- `fn hook_vertex(v: PbrHookVertexInput) -> vec3<f32>` returns a **local-space displacement offset** added to `v.position`. The engine automatically compiles the **exact same `hook_vertex`** into the Reverse-Z shadow depth pass, so animated waves or wind-swept surfaces cast silhouette-accurate soft PCF shadows onto the scene.
- `fn hook_fragment(f: PbrHookFragmentInput) -> PbrHookFragmentInput` modifies `base_color`, `metallic`, `roughness`, `emissive`, or `world_normal` right before the Cook-Torrance BRDF, IBL, and shadow evaluation run.

```ts
import {
  CustomShaderMaterial,
  Mesh,
  PlaneGeometry,
} from '@gpujs-org/core';

const waveMat = new CustomShaderMaterial({
  mode: 'pbr-hook',
  baseColor: [0.08, 0.28, 0.52, 1.0],
  metallic: 0.75,
  roughness: 0.2,
  cullMode: 'none',
  uniforms: {
    // Assigned deterministic slots 0..15 in insertion order:
    waveParams: [0.35, 1.4, 0, 0],     // custom[0]: x = amplitude, y = emissiveGain
    crestColor: [0.15, 0.85, 1.0, 1.0], // custom[1]: rgb = glowing wave crest tint
  },
  vertexHookWgsl: /* wgsl */ `
    fn hook_vertex(v: PbrHookVertexInput) -> vec3<f32> {
      let wave = sin(v.position.x * 2.1 + v.time * 2.2)
               * cos(v.position.y * 2.1 - v.time * 1.6);
      return vec3<f32>(0.0, 0.0, wave * custom[0].x);
    }
  `,
  fragmentHookWgsl: /* wgsl */ `
    fn hook_fragment(f: PbrHookFragmentInput) -> PbrHookFragmentInput {
      var out = f;
      let crest = clamp((f.world_pos.y + 0.15) * 1.35, 0.0, 1.0);
      out.base_color = vec4<f32>(mix(f.base_color.rgb, custom[1].rgb, crest), f.base_color.a);
      out.emissive = custom[1].rgb * crest * custom[0].y;
      return out;
    }
  `,
});

// Compile asynchronously before rendering
await renderer.compileCustomMaterial(waveMat);

const sheet = new Mesh(PlaneGeometry.create(4, 4, 48, 48), waveMat);
sheet.rotation.x = -Math.PI / 2;
sheet.position.set(0, 1.0, 0);
scene.add(sheet);
```

## Mode 2: `'raw'` (Full Custom WGSL Pipeline)

Use `'raw'` mode for stylized effects, holograms, energy shields, volumetric shells, or data visualizations that bypass PBR lighting completely. Because the shader renders into the `Rgba16Float` HDR target, returning RGB values `> 1.0` naturally feeds into `BloomPass` and `ToneMapCompositePass`:

```ts
const hologramMat = new CustomShaderMaterial({
  mode: 'raw',
  alphaMode: 'blend',
  cullMode: 'back',
  uniforms: {
    glowColor: [0.18, 0.85, 1.0, 1.0], // custom[0]
  },
  vertexWgsl: /* wgsl */ `
    struct VsIn {
      @location(0) position: vec3<f32>,
      @location(1) normal: vec3<f32>,
      @location(2) uv: vec2<f32>,
      @builtin(instance_index) instance_index: u32,
    };
    struct VsOut {
      @builtin(position) clip_position: vec4<f32>,
      @location(0) world_pos: vec3<f32>,
      @location(1) world_normal: vec3<f32>,
      @location(2) uv: vec2<f32>,
    };
    @vertex
    fn vs_main(in: VsIn) -> VsOut {
      let obj = objects[visible_indices[in.instance_index]];
      let wp = obj.model * vec4<f32>(in.position, 1.0);
      var out: VsOut;
      out.clip_position = frame.view_proj * wp;
      out.world_pos = wp.xyz;
      out.world_normal = normalize((obj.normal_matrix * vec4<f32>(in.normal, 0.0)).xyz);
      out.uv = in.uv;
      return out;
    }
  `,
  fragmentWgsl: /* wgsl */ `
    @fragment
    fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
      let n = normalize(in.world_normal);
      let v = normalize(frame.camera_pos.xyz - in.world_pos);
      let fresnel = pow(1.0 - max(dot(n, v), 0.0), 2.4);
      let scan = 0.65 + 0.35 * sin(in.world_pos.y * 16.0 - frame.viewport_time.z * 4.5);
      let glow = custom[0].rgb * (0.45 + fresnel * 4.2) * scan;
      return vec4<f32>(glow, clamp(0.32 + fresnel * 0.68, 0.0, 1.0));
    }
  `,
});

await renderer.compileCustomMaterial(hologramMat);
```

## Updating Uniforms at Runtime (`setUniform`)

Up to 16 `vec4<f32>` uniform slots (`256` bytes total) are exposed via `custom[0..15]`. Update any uniform by its registered name or numeric slot index (`0..15`) with a scalar `number`, `[x, y]`, `[x, y, z]`, `[x, y, z, w]`, or `Float32Array`:

```ts
// Batched into the frame's Binary Command Buffer automatically
waveMat.setUniform('waveParams', [0.55, 1.8, 0, 0]);
hologramMat.setUniform(0, [1.0, 0.35, 0.75, 1.0]);
```

## Non-Destructive Error Handling (`SHADER_COMPILATION_ERROR`)

`renderer.compileCustomMaterial()` compiles inside an isolated WebGPU validation error scope. If a user-edited WGSL shader has a syntax or type error, `compileCustomMaterial()` rejects with `GpuJsError` (`code === 'SHADER_COMPILATION_ERROR'`) containing WGSL line diagnostics—while **leaving the device and all existing materials rendering normally**:

```ts
import { CustomShaderMaterial, GpuJsError } from '@gpujs-org/core';

async function tryApplyShader(fragmentHookWgsl: string) {
  const candidate = new CustomShaderMaterial({
    mode: 'pbr-hook',
    fragmentHookWgsl,
  });

  try {
    await renderer.compileCustomMaterial(candidate);
    return candidate;
  } catch (err) {
    candidate.dispose();
    if (err instanceof GpuJsError && err.code === 'SHADER_COMPILATION_ERROR') {
      console.warn('WGSL compilation failed (scene unaffected):\n', err.message);
      return null;
    }
    throw err;
  }
}
```

## WebGL2 Compatibility Overrides (`vertexGlsl` / `fragmentGlsl`)

When your application runs on a mobile or non-WebGPU browser using the isolated WebGL2 compatibility backend (`renderer.backend === 'webgl2'`), WebGL2 cannot compile WGSL directly. `CustomShaderMaterial` supports two optional GLSL ES 3.00 fields so your custom materials remain portable without branching scene logic:

- **`vertexGlsl?: string`** and **`fragmentGlsl?: string`**: When both are supplied, the WebGL2 backend compiles them as a GLSL ES 3.00 program with built-in uniforms (`u_viewProj`, `u_model`, `u_cameraPos`, `u_time`, and `u_custom[16]`) and reports syntax errors via the same `GpuJsError('SHADER_COMPILATION_ERROR')`.
- **Safe fallback when omitted**: If you only supply WGSL (`vertexWgsl` / `fragmentWgsl` or `vertexHookWgsl` / `fragmentHookWgsl`), the WebGL2 backend gracefully renders the mesh with a built-in PBR approximation using `baseColor`, `metallic`, and `roughness` instead of crashing.

See [WebGL2 Compatibility & Mobile](/concepts/webgl2-compatibility#custom-shaders-on-webgl2-vertexglsl-fragmentglsl) for a complete GLSL ES 3.00 example.
