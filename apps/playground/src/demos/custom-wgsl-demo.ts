import {
  CustomShaderMaterial,
  DirectionalLight,
  GpuJsError,
  Mesh,
  OrbitControls,
  PbrMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  SphereGeometry,
  type WebGPURenderer,
} from '@gpujs-org/core';

import { type I18nController, formatBrokenShaderCaught } from '../i18n.js';

const RAW_HOLOGRAM_VS = `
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
`;

const RAW_HOLOGRAM_FS = `
@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
    let n = normalize(in.world_normal);
    let v = normalize(frame.camera_pos.xyz - in.world_pos);
    let fresnel = pow(1.0 - max(dot(n, v), 0.0), 2.4);
    let scan = 0.65 + 0.35 * sin(in.world_pos.y * 16.0 - frame.viewport_time.z * 4.5);
    let glow = custom[0].rgb * (0.45 + fresnel * 4.2) * scan;
    return vec4<f32>(glow, clamp(0.32 + fresnel * 0.68, 0.0, 1.0));
}
`;

const PBR_HOOK_WAVE_VS = `
fn hook_vertex(v: PbrHookVertexInput) -> vec3<f32> {
    let wave = sin(v.position.x * 2.1 + v.time * 2.2) * cos(v.position.y * 2.1 - v.time * 1.6);
    return vec3<f32>(0.0, 0.0, wave * custom[0].x);
}
`;

const PBR_HOOK_WAVE_FS = `
fn hook_fragment(f: PbrHookFragmentInput) -> PbrHookFragmentInput {
    var out = f;
    let crest = clamp((f.world_pos.y + 0.15) * 1.35, 0.0, 1.0);
    out.base_color = vec4<f32>(mix(f.base_color.rgb, custom[1].rgb, crest), f.base_color.a);
    out.emissive = custom[1].rgb * crest * custom[0].y;
    return out;
}
`;

const RAW_HOLOGRAM_GLSL_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
uniform mat4 u_viewProj;
uniform mat4 u_model;
out vec3 v_worldPos;
out vec3 v_worldNormal;
void main() {
  vec4 wp = u_model * vec4(a_pos, 1.0);
  v_worldPos = wp.xyz;
  v_worldNormal = normalize(mat3(u_model) * a_normal);
  gl_Position = u_viewProj * wp;
}
`;

const RAW_HOLOGRAM_GLSL_FS = `#version 300 es
precision highp float;
uniform vec3 u_cameraPos;
uniform float u_time;
uniform vec4 u_custom[16];
in vec3 v_worldPos;
in vec3 v_worldNormal;
out vec4 outColor;
void main() {
  vec3 n = normalize(v_worldNormal);
  vec3 v = normalize(u_cameraPos - v_worldPos);
  float fresnel = pow(1.0 - max(dot(n, v), 0.0), 2.4);
  float scan = 0.65 + 0.35 * sin(v_worldPos.y * 16.0 - u_time * 4.5);
  vec3 glow = u_custom[0].rgb * (0.45 + fresnel * 3.6) * scan;
  float alpha = clamp(0.32 + fresnel * 0.68, 0.0, 1.0);
  outColor = vec4(glow * alpha, alpha);
}
`;

export interface CustomWgslDemoController {
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  readonly controls: OrbitControls;
  setActive(active: boolean): void;
  setWaveAmplitude(amp: number): void;
  testBrokenShaderError(): Promise<string>;
  update(dt: number, elapsed: number): void;
}

/**
 * Playground Demo 5 (`FR-006`, `AC-003`, `AC-004`):
 * - Left: Raw WGSL holographic energy sphere (`mode: 'raw'`) with animated Fresnel & HDR Bloom.
 * - Right: PBR-Hook animated vertex-wave metallic sheet (`mode: 'pbr-hook'`) reflecting real
 *   HDR IBL and casting a matching displaced Reverse-Z PCF soft shadow onto the ground plane.
 * - Live broken-WGSL test demonstrating non-destructive `SHADER_COMPILATION_ERROR` recovery.
 */
export async function createCustomWgslDemo(
  renderer: WebGPURenderer,
  canvas: HTMLCanvasElement,
  initialAspect: number,
  i18n: I18nController,
): Promise<CustomWgslDemoController> {
  const scene = new Scene();
  scene.background = { type: 'skybox', blur: 0.35, intensity: 0.85 };
  scene.environmentIntensity = 1.0;

  scene.add(
    new DirectionalLight({
      direction: [0.5, 0.85, 0.4],
      color: [1.0, 0.96, 0.9],
      intensity: 2.8,
      castShadow: true,
      shadowMapSize: 2048,
      shadowBounds: { left: -9, right: 9, bottom: -9, top: 9, near: 0.5, far: 40 },
    }),
  );

  const camera = new PerspectiveCamera(45, initialAspect, 0.1, 200);
  camera.position.set(0, 3.0, 7.6);
  camera.lookAt([0, -0.2, 0]);
  const controls = new OrbitControls(camera, canvas, {
    target: [0, -0.2, 0],
    enabled: false,
    minDistance: 2.5,
    maxDistance: 40,
  });

  // Ground shadow receiver plane.
  const ground = new Mesh(
    PlaneGeometry.create(22, 22, 1, 1),
    new PbrMaterial({
      baseColor: [0.68, 0.71, 0.76, 1.0],
      metallic: 0.05,
      roughness: 0.82,
      cullMode: 'none',
    }),
  );
  ground.position.set(0, -1.5, 0);
  ground.rotation.set(-Math.PI * 0.5, 0, 0);
  ground.castShadow = false;
  ground.receiveShadow = true;
  scene.add(ground);

  // Left: Raw WGSL holographic energy sphere (with optional GLSL ES 3.00 parity override for WebGL2).
  const rawMat = new CustomShaderMaterial({
    mode: 'raw',
    vertexWgsl: RAW_HOLOGRAM_VS,
    fragmentWgsl: RAW_HOLOGRAM_FS,
    vertexGlsl: RAW_HOLOGRAM_GLSL_VS,
    fragmentGlsl: RAW_HOLOGRAM_GLSL_FS,
    alphaMode: 'blend',
    cullMode: 'back',
    uniforms: {
      glowColor: [0.15, 0.88, 1.0, 1.0],
    },
  });
  await renderer.compileCustomMaterial(rawMat);
  const rawSphere = new Mesh(SphereGeometry.create(1.05, 40, 28), rawMat);
  rawSphere.position.set(-1.95, 0.25, 0);
  rawSphere.castShadow = false;
  rawSphere.receiveShadow = false;
  scene.add(rawSphere);

  // Right: PBR-Hook animated vertex-wave metallic sheet casting displaced PCF shadows.
  const hookMat = new CustomShaderMaterial({
    mode: 'pbr-hook',
    vertexHookWgsl: PBR_HOOK_WAVE_VS,
    fragmentHookWgsl: PBR_HOOK_WAVE_FS,
    baseColor: [0.22, 0.48, 0.92, 1.0],
    metallic: 0.88,
    roughness: 0.22,
    cullMode: 'none',
    uniforms: {
      params: [0.42, 0.9, 0.0, 0.0],
      crestColor: [1.0, 0.52, 0.16, 1.0],
    },
  });
  await renderer.compileCustomMaterial(hookMat);
  const waveSheet = new Mesh(PlaneGeometry.create(3.4, 3.4, 56, 56), hookMat);
  waveSheet.position.set(1.65, 0.35, 0);
  waveSheet.rotation.set(-Math.PI * 0.5, 0, 0);
  waveSheet.castShadow = true;
  waveSheet.receiveShadow = true;
  scene.add(waveSheet);

  return {
    scene,
    camera,
    controls,
    setActive(active: boolean) {
      controls.enabled = active;
    },
    setWaveAmplitude(amp: number) {
      hookMat.setUniform('params', [amp, 0.9, 0, 0]);
    },
    async testBrokenShaderError(): Promise<string> {
      const broken = new CustomShaderMaterial({
        mode: 'raw',
        vertexWgsl:
          '@vertex fn vs_main() -> @builtin(position) vec4<f32> { let oops: f32 = INVALID_TOKEN; return vec4<f32>(oops); }',
        fragmentWgsl:
          '@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }',
        vertexGlsl: '#version 300 es\nvoid main() { float oops = INVALID_TOKEN; gl_Position = vec4(oops); }',
        fragmentGlsl: '#version 300 es\nprecision highp float; out vec4 c; void main() { c = vec4(1.0); }',
      });
      try {
        await renderer.compileCustomMaterial(broken);
        return i18n.t('shaderDiagUnexpectedPass');
      } catch (err) {
        const e = GpuJsError.fromUnknown(err, 'SHADER_COMPILATION_ERROR');
        return formatBrokenShaderCaught(i18n.getLocale(), e.code, e.message);
      }
    },
    update(dt: number, elapsed: number) {
      // Gently shift hologram hue over time via batched custom uniform update.
      const hueShift = 0.5 + 0.5 * Math.sin(elapsed * 0.7);
      rawMat.setUniform('glowColor', [0.12 + 0.45 * hueShift, 0.85, 1.0 - 0.25 * hueShift, 1.0]);
      controls.update(dt);
    },
  };
}
