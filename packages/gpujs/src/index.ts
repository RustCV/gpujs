/**
 * Public entry point for the `gpujs` TypeScript SDK.
 *
 * Re-exports the complete user-facing API surface:
 * - Structured error types ({@link GpuJsError}, {@link GpuJsErrorCode})
 * - Reactive math primitives ({@link Vec3}, {@link Quat}, {@link Euler})
 * - Procedural and custom interleaved PBR geometry builders ({@link Geometry}, {@link BoxGeometry}, etc.)
 * - 2D GPU textures with automatic compute mipmap generation ({@link Texture})
 * - Unlit and Metallic-Roughness PBR materials ({@link BasicMaterial}, {@link PbrMaterial})
 * - Analytic light sources ({@link DirectionalLight}, {@link PointLight}, {@link SpotLight})
 * - Scene graph nodes, cameras, and glTF/HDR loaders ({@link Scene}, {@link ObjectNode}, {@link Mesh}, {@link Camera})
 * - Zero-copy WASM-backed GPU-driven instancing ({@link InstancedPool}, {@link DirtyMask})
 * - WebGPU renderer orchestration and telemetry ({@link WebGPURenderer}, {@link FrameStats})
 *
 * @packageDocumentation
 */
export { GpuJsError, type GpuJsErrorCode } from './errors.js';
export { Euler, Quat, Vec3 } from './math/index.js';
export {
  BoxGeometry,
  CylinderGeometry,
  FullScreenQuadGeometry,
  Geometry,
  PlaneGeometry,
  SphereGeometry,
  TorusGeometry,
  type GeometryAttributes,
} from './geometry/index.js';
export { Texture, type TextureColorSpace, type TextureOptions } from './texture/index.js';
export {
  BasicMaterial,
  CustomShaderMaterial,
  PbrMaterial,
  type AlphaMode,
  type BasicMaterialOptions,
  type CullMode,
  type CustomShaderMaterialOptions,
  type CustomShaderMode,
  type CustomUniformValue,
  type Material,
  type PbrMaterialOptions,
} from './material/index.js';
export { OrbitControls, type OrbitControlsOptions } from './controls/orbit-controls.js';
export {
  DirectionalLight,
  Light,
  PointLight,
  SpotLight,
  type DirectionalLightOptions,
  type DirectionalShadowBounds,
  type PointLightOptions,
  type ShadowMapSize,
  type SpotLightOptions,
} from './lights/index.js';
export {
  Camera,
  Mesh,
  ObjectNode,
  OrthographicCamera,
  PerspectiveCamera,
  Scene,
  type BackgroundOption,
  type Ray,
  type RaycastHit,
  type RaycastOptions,
} from './scene/index.js';
export {
  DirtyMask,
  InstancedPool,
  type InstancedPoolOptions,
  type TransformMode,
} from './scene/instanced-pool.js';
export {
  WebGPURenderer,
  type BloomOptions,
  type FrameStats,
  type GpuPickHit,
  type GpuPickId,
  type RenderConfigSnapshot,
  type RendererBackendKind,
  type RendererBackendPreference,
  type RendererFallbackMode,
  type ToneMappingMode,
  type WebGPURendererOptions,
} from './renderer/webgpu-renderer.js';
