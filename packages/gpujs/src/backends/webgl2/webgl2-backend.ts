/**
 * Isolated Pure-TypeScript WebGL2 Compatibility Backend (`ADR-011`, Constitution v1.2).
 *
 * Implements {@link RenderBackend} using standard browser WebGL2 + GLSL ES 3.00 with zero
 * third-party dependencies and zero coupling to Rust crates (`crates/`). Highlights:
 * - Consumes the shared 4-byte-aligned binary Command Buffer via {@link decodeWebGl2Commands}.
 * - Supports Cook-Torrance PBR, HDR equirectangular IBL (float16-packed `RGBA16F`), directional
 *   PCF shadows, ACES/AgX/Linear tone mapping, Bloom, MSAA renderbuffers, and skybox backgrounds.
 * - Executes CPU 6-plane frustum culling + hardware `drawElementsInstanced` for `InstancedPool`.
 * - Provides pure-TS `.glb` / `.hdr` decoders, CPU SAH BVH raycasting (`raycastWebGl2Scene`),
 *   offscreen RGBA/ID GPU picking (`pickAsync` / `pickRectAsync`), and optional GLSL ES 3.00
 *   `CustomShaderMaterial` overrides with safe PBR fallback when only WGSL is supplied.
 */
import { NO_PARENT_ID } from '../../core/command-encoder.js';
import { GpuJsError } from '../../errors.js';
import type {
  JsFrameStats,
  JsGltfImportResult,
  JsImportedNode,
  JsPickHit,
  JsPickId,
  JsRaycastHit,
} from '../../wasm-loader.js';
import type { CustomMaterialCompileInput, RenderBackend } from '../types.js';
import { raycastWebGl2Scene } from './bvh.js';
import {
  NO_TEXTURE_ID,
  type WebGl2CameraRecord,
  type WebGl2CustomMaterialRecord,
  type WebGl2GeometryRecord,
  type WebGl2InstancedPoolRecord,
  type WebGl2LightRecord,
  type WebGl2MaterialRecord,
  type WebGl2NodeRecord,
  WebGl2SceneState,
  computeGeometryBounds,
  decodeWebGl2Commands,
} from './command-decoder.js';
import { parseGlbContainer } from './glb-loader.js';
import { type DecodedHdrImage, createDefaultStudioHdr, decodeRadianceHdr } from './hdr-loader.js';
import {
  composeTRS,
  computeDirectionalShadowViewProjGL,
  extractFrustumPlanesGL,
  identityMat4,
  invertMat4,
  mulMat4,
  normalMat3FromMat4,
  orthoGL,
  perspectiveGL,
  sphereInFrustum,
  transformPointMat4,
  viewFromPose,
} from './math.js';
import {
  type GlslProgramSource,
  buildBasicShaderSources,
  buildBloomBlurShaderSources,
  buildBloomPrefilterShaderSources,
  buildPbrShaderSources,
  buildPickingShaderSources,
  buildShadowShaderSources,
  buildSkyboxShaderSources,
  buildToneMapShaderSources,
} from './shaders.js';

interface GlProgramBundle {
  program: WebGLProgram;
  uniforms: Map<string, WebGLUniformLocation | null>;
}

interface GlGeometryGpu {
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  ibo: WebGLBuffer;
  indexCount: number;
}

interface GlPoolGpu {
  vao: WebGLVertexArrayObject;
  geometryId: number;
  matBuf: WebGLBuffer;
  colBuf: WebGLBuffer;
  idBuf: WebGLBuffer;
  expandedMats: Float32Array;
  expandedCols: Float32Array;
  expandedIds: Uint32Array;
  visibleCount: number;
}

/** Converts an IEEE-754 float32 into IEEE-754 float16 bits (`Uint16`) for core-filterable `RGBA16F` textures. */
function floatToHalf(val: number): number {
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  f32[0] = Math.max(-65504, Math.min(65504, Number.isFinite(val) ? val : 0));
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  let exp = ((x >>> 23) & 0xff) - 127 + 15;
  let frac = (x >>> 13) & 0x03ff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    frac = ((x & 0x007fffff) | 0x00800000) >>> (14 - exp);
    return sign | frac;
  }
  if (exp >= 31) return sign | 0x7bff;
  return sign | (exp << 10) | frac;
}

function encodeRgbaF32ToF16(src: Float32Array): Uint16Array {
  const out = new Uint16Array(src.length);
  for (let i = 0; i < src.length; i++) {
    out[i] = floatToHalf(src[i]);
  }
  return out;
}

/**
 * Isolated, zero-dependency pure-TypeScript WebGL2 compatibility backend (`ADR-011`).
 * Implements the full {@link RenderBackend} contract without touching `crates/gpujs-core`.
 */
export class WebGl2Backend implements RenderBackend {
  public readonly kind = 'webgl2' as const;

  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly state = new WebGl2SceneState();
  private readonly onDeviceLost: (err: GpuJsError) => void;
  private readonly contextLostListener: (e: Event) => void;

  private readonly hasHdrRenderTarget: boolean;
  private readonly maxSamples: number;

  private width: number;
  private height: number;
  private disposed = false;
  private wgslFallbackWarned = false;

  // Shaders
  private readonly progBasic: GlProgramBundle;
  private readonly progBasicInst: GlProgramBundle;
  private readonly progPbr: GlProgramBundle;
  private readonly progPbrInst: GlProgramBundle;
  private readonly progShadow: GlProgramBundle;
  private readonly progShadowInst: GlProgramBundle;
  private readonly progSkybox: GlProgramBundle;
  private readonly progBloomPre: GlProgramBundle;
  private readonly progBloomBlur: GlProgramBundle;
  private readonly progToneMap: GlProgramBundle;
  private readonly progPick: GlProgramBundle;
  private readonly progPickInst: GlProgramBundle;
  private readonly customPrograms = new Map<number, GlProgramBundle>();

  // GPU resource tables
  private readonly emptyVao: WebGLVertexArrayObject;
  private readonly geometriesGpu = new Map<number, GlGeometryGpu>();
  private readonly poolsGpu = new Map<number, GlPoolGpu>();
  private readonly texturesGpu = new Map<number, WebGLTexture>();
  private readonly whiteTex: WebGLTexture;
  private readonly flatNormalTex: WebGLTexture;
  private envTex: WebGLTexture;

  // Offscreen FBOs
  private msaaFbo: WebGLFramebuffer | null = null;
  private msaaColorRb: WebGLRenderbuffer | null = null;
  private msaaDepthRb: WebGLRenderbuffer | null = null;
  private hdrFbo: WebGLFramebuffer | null = null;
  private hdrColorTex: WebGLTexture | null = null;
  private hdrDepthRb: WebGLRenderbuffer | null = null;
  private bloomFboA: WebGLFramebuffer | null = null;
  private bloomTexA: WebGLTexture | null = null;
  private bloomFboB: WebGLFramebuffer | null = null;
  private bloomTexB: WebGLTexture | null = null;
  private activeTargetsW = 0;
  private activeTargetsH = 0;
  private activeTargetsMsaa = 0;

  private shadowFbo: WebGLFramebuffer | null = null;
  private shadowTex: WebGLTexture | null = null;
  private shadowSize = 0;

  private pickFbo: WebGLFramebuffer | null = null;
  private pickTex: WebGLTexture | null = null;
  private pickDepthRb: WebGLRenderbuffer | null = null;
  private pickW = 0;
  private pickH = 0;

  // Frame telemetry & scratch state
  private lastStats: JsFrameStats = {
    totalInstances: 0,
    visibleInstances: 0,
    culledRatio: 0,
    drawCalls: 0,
  };
  private frozenFrustumPlanes: Float32Array | null = null;
  private nextInternalGeoId = 900_000;
  private nextInternalMatId = 900_000;
  private nextInternalTexId = 900_000;

  // Pre-allocated uniform scratch buffers (zero per-frame GC)
  private readonly lightPosKind = new Float32Array(32);
  private readonly lightDirRange = new Float32Array(32);
  private readonly lightColorInt = new Float32Array(32);
  private readonly lightCone = new Float32Array(32);
  private readonly normalMatScratch = new Float32Array(9);
  private readonly viewScratch = new Float32Array(16);
  private readonly projScratch = new Float32Array(16);
  private readonly vpScratch = new Float32Array(16);
  private readonly invVpScratch = new Float32Array(16);
  private readonly shadowVpScratch = identityMat4();

  constructor(
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    onDeviceLost: (err: GpuJsError) => void,
  ) {
    this.canvas = canvas;
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.onDeviceLost = onDeviceLost;

    const opts: WebGLContextAttributes = {
      alpha: true,
      antialias: true,
      depth: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    };
    const gl =
      canvas.getContext('webgl2', opts) ??
      canvas.getContext('webgl2', { alpha: true, antialias: true, depth: true });
    if (!gl) {
      throw new GpuJsError(
        'WEBGPU_UNAVAILABLE',
        'WebGL2 context could not be created on this canvas.',
      );
    }
    this.gl = gl;

    const extFloat = gl.getExtension('EXT_color_buffer_float');
    const extHalfFloat = gl.getExtension('EXT_color_buffer_half_float');
    this.hasHdrRenderTarget = Boolean(extFloat || extHalfFloat);
    const maxS = gl.getParameter(gl.MAX_SAMPLES) as number | null;
    this.maxSamples = typeof maxS === 'number' && maxS >= 4 ? 4 : 1;

    this.contextLostListener = (e: Event) => {
      e.preventDefault();
      this.onDeviceLost(new GpuJsError('DEVICE_LOST', 'WebGL2 context lost'));
    };
    canvas.addEventListener('webglcontextlost', this.contextLostListener);

    const vao = gl.createVertexArray();
    if (!vao) throw new GpuJsError('DEVICE_LOST', 'Failed to allocate WebGL2 VAO');
    this.emptyVao = vao;

    this.progBasic = this.compileProgram(buildBasicShaderSources(false));
    this.progBasicInst = this.compileProgram(buildBasicShaderSources(true));
    this.progPbr = this.compileProgram(buildPbrShaderSources(false));
    this.progPbrInst = this.compileProgram(buildPbrShaderSources(true));
    this.progShadow = this.compileProgram(buildShadowShaderSources(false));
    this.progShadowInst = this.compileProgram(buildShadowShaderSources(true));
    this.progSkybox = this.compileProgram(buildSkyboxShaderSources());
    this.progBloomPre = this.compileProgram(buildBloomPrefilterShaderSources());
    this.progBloomBlur = this.compileProgram(buildBloomBlurShaderSources());
    this.progToneMap = this.compileProgram(buildToneMapShaderSources());
    this.progPick = this.compileProgram(buildPickingShaderSources(false));
    this.progPickInst = this.compileProgram(buildPickingShaderSources(true));

    this.whiteTex = this.createSolidTexture(255, 255, 255, 255);
    this.flatNormalTex = this.createSolidTexture(128, 128, 255, 255);
    this.envTex = this.uploadHdrTexture(createDefaultStudioHdr());
  }

  private compileShader(type: number, source: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type);
    if (!shader) throw new GpuJsError('SHADER_COMPILATION_ERROR', 'Failed to allocate GLSL shader');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) || 'Unknown GLSL compile error';
      gl.deleteShader(shader);
      throw new GpuJsError('SHADER_COMPILATION_ERROR', log);
    }
    return shader;
  }

  private compileProgram(src: GlslProgramSource): GlProgramBundle {
    const gl = this.gl;
    const vs = this.compileShader(gl.VERTEX_SHADER, src.vert);
    let fs: WebGLShader;
    try {
      fs = this.compileShader(gl.FRAGMENT_SHADER, src.frag);
    } catch (err) {
      gl.deleteShader(vs);
      throw err;
    }
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      throw new GpuJsError('SHADER_COMPILATION_ERROR', 'Failed to allocate GLSL program');
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) || 'Unknown GLSL link error';
      gl.deleteProgram(program);
      throw new GpuJsError('SHADER_COMPILATION_ERROR', log);
    }
    return { program, uniforms: new Map() };
  }

  private uniformLoc(bundle: GlProgramBundle, name: string): WebGLUniformLocation | null {
    let loc = bundle.uniforms.get(name);
    if (loc === undefined) {
      loc = this.gl.getUniformLocation(bundle.program, name);
      bundle.uniforms.set(name, loc);
    }
    return loc;
  }

  private createSolidTexture(r: number, g: number, b: number, a: number): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([r, g, b, a]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  private uploadHdrTexture(img: DecodedHdrImage): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    // RGBA16F + HALF_FLOAT is guaranteed linearly filterable in core WebGL2 on mobile & desktop.
    const halfPixels = encodeRgbaF32ToF16(img.rgba);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA16F,
      img.width,
      img.height,
      0,
      gl.RGBA,
      gl.HALF_FLOAT,
      halfPixels,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  private flushPendingDeletes(): void {
    const gl = this.gl;
    while (this.state.destroyedGeometryIds.length > 0) {
      const id = this.state.destroyedGeometryIds.pop()!;
      const gpu = this.geometriesGpu.get(id);
      if (gpu) {
        gl.deleteVertexArray(gpu.vao);
        gl.deleteBuffer(gpu.vbo);
        gl.deleteBuffer(gpu.ibo);
        this.geometriesGpu.delete(id);
      }
    }
    while (this.state.destroyedTextureIds.length > 0) {
      const id = this.state.destroyedTextureIds.pop()!;
      const tex = this.texturesGpu.get(id);
      if (tex) {
        gl.deleteTexture(tex);
        this.texturesGpu.delete(id);
      }
    }
    while (this.state.destroyedPoolIds.length > 0) {
      const id = this.state.destroyedPoolIds.pop()!;
      const gpu = this.poolsGpu.get(id);
      if (gpu) {
        gl.deleteVertexArray(gpu.vao);
        gl.deleteBuffer(gpu.matBuf);
        gl.deleteBuffer(gpu.colBuf);
        gl.deleteBuffer(gpu.idBuf);
        this.poolsGpu.delete(id);
      }
    }
    while (this.state.destroyedCustomMaterialIds.length > 0) {
      const id = this.state.destroyedCustomMaterialIds.pop()!;
      const prog = this.customPrograms.get(id);
      if (prog) {
        gl.deleteProgram(prog.program);
        this.customPrograms.delete(id);
      }
    }
  }

  private ensureGeometryGpu(geo: WebGl2GeometryRecord): GlGeometryGpu {
    const existing = this.geometriesGpu.get(geo.id);
    if (existing) return existing;

    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    const vbo = gl.createBuffer()!;
    const ibo = gl.createBuffer()!;

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, geo.vertexData, gl.STATIC_DRAW);
    this.bindVertexPbrAttribs();

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geo.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);

    const rec: GlGeometryGpu = { vao, vbo, ibo, indexCount: geo.indices.length };
    this.geometriesGpu.set(geo.id, rec);
    return rec;
  }

  private bindVertexPbrAttribs(): void {
    const gl = this.gl;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 48, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 48, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 48, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 48, 32);
  }

  private ensurePoolGpu(pool: WebGl2InstancedPoolRecord, geoGpu: GlGeometryGpu): GlPoolGpu {
    let gpu = this.poolsGpu.get(pool.id);
    const gl = this.gl;
    if (!gpu || gpu.geometryId !== pool.geometryId) {
      if (gpu) {
        gl.deleteVertexArray(gpu.vao);
        gl.deleteBuffer(gpu.matBuf);
        gl.deleteBuffer(gpu.colBuf);
        gl.deleteBuffer(gpu.idBuf);
      }
      const vao = gl.createVertexArray()!;
      const matBuf = gl.createBuffer()!;
      const colBuf = gl.createBuffer()!;
      const idBuf = gl.createBuffer()!;

      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, geoGpu.vbo);
      this.bindVertexPbrAttribs();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, geoGpu.ibo);

      gl.bindBuffer(gl.ARRAY_BUFFER, matBuf);
      for (let col = 0; col < 4; col++) {
        const loc = 4 + col;
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 64, col * 16);
        gl.vertexAttribDivisor(loc, 1);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
      gl.enableVertexAttribArray(8);
      gl.vertexAttribPointer(8, 4, gl.FLOAT, false, 16, 0);
      gl.vertexAttribDivisor(8, 1);

      gl.bindBuffer(gl.ARRAY_BUFFER, idBuf);
      gl.enableVertexAttribArray(9);
      gl.vertexAttribIPointer(9, 1, gl.UNSIGNED_INT, 4, 0);
      gl.vertexAttribDivisor(9, 1);

      gl.bindVertexArray(null);

      gpu = {
        vao,
        geometryId: pool.geometryId,
        matBuf,
        colBuf,
        idBuf,
        expandedMats: new Float32Array(pool.capacity * 16),
        expandedCols: new Float32Array(pool.capacity * 4),
        expandedIds: new Uint32Array(pool.capacity),
        visibleCount: 0,
      };
      this.poolsGpu.set(pool.id, gpu);
    }

    if (gpu.expandedIds.length < pool.capacity) {
      gpu.expandedMats = new Float32Array(pool.capacity * 16);
      gpu.expandedCols = new Float32Array(pool.capacity * 4);
      gpu.expandedIds = new Uint32Array(pool.capacity);
    }
    return gpu;
  }

  private ensureMainTargets(): void {
    const gl = this.gl;
    const w = Math.max(1, this.width);
    const h = Math.max(1, this.height);
    const samples = this.state.renderConfig.msaa >= 4 && this.maxSamples >= 4 ? 4 : 1;
    if (this.activeTargetsW === w && this.activeTargetsH === h && this.activeTargetsMsaa === samples) {
      return;
    }

    this.deleteMainTargets();
    this.activeTargetsW = w;
    this.activeTargetsH = h;
    this.activeTargetsMsaa = samples;

    const colorInternal = this.hasHdrRenderTarget ? gl.RGBA16F : gl.RGBA8;
    const colorType = this.hasHdrRenderTarget ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

    // Resolve / single-sample HDR FBO
    this.hdrFbo = gl.createFramebuffer();
    this.hdrColorTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.hdrColorTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, colorInternal, w, h, 0, gl.RGBA, colorType, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.hdrDepthRb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.hdrDepthRb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.hdrFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.hdrColorTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.hdrDepthRb);

    // Optional MSAA FBO
    if (samples > 1) {
      this.msaaFbo = gl.createFramebuffer();
      this.msaaColorRb = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, this.msaaColorRb);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, colorInternal, w, h);

      this.msaaDepthRb = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, this.msaaDepthRb);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.msaaFbo);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.msaaColorRb);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.msaaDepthRb);

      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.deleteFramebuffer(this.msaaFbo);
        gl.deleteRenderbuffer(this.msaaColorRb);
        gl.deleteRenderbuffer(this.msaaDepthRb);
        this.msaaFbo = null;
        this.msaaColorRb = null;
        this.msaaDepthRb = null;
      }
    }

    // Half-res Bloom ping-pong targets
    const bw = Math.max(1, w >> 1);
    const bh = Math.max(1, h >> 1);
    const createBloomTarget = () => {
      const fbo = gl.createFramebuffer();
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, colorInternal, bw, bh, 0, gl.RGBA, colorType, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { fbo, tex };
    };
    const bA = createBloomTarget();
    const bB = createBloomTarget();
    this.bloomFboA = bA.fbo;
    this.bloomTexA = bA.tex;
    this.bloomFboB = bB.fbo;
    this.bloomTexB = bB.tex;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private deleteMainTargets(): void {
    const gl = this.gl;
    if (this.msaaFbo) gl.deleteFramebuffer(this.msaaFbo);
    if (this.msaaColorRb) gl.deleteRenderbuffer(this.msaaColorRb);
    if (this.msaaDepthRb) gl.deleteRenderbuffer(this.msaaDepthRb);
    if (this.hdrFbo) gl.deleteFramebuffer(this.hdrFbo);
    if (this.hdrColorTex) gl.deleteTexture(this.hdrColorTex);
    if (this.hdrDepthRb) gl.deleteRenderbuffer(this.hdrDepthRb);
    if (this.bloomFboA) gl.deleteFramebuffer(this.bloomFboA);
    if (this.bloomTexA) gl.deleteTexture(this.bloomTexA);
    if (this.bloomFboB) gl.deleteFramebuffer(this.bloomFboB);
    if (this.bloomTexB) gl.deleteTexture(this.bloomTexB);
    this.msaaFbo = this.hdrFbo = this.bloomFboA = this.bloomFboB = null;
    this.msaaColorRb = this.msaaDepthRb = this.hdrDepthRb = null;
    this.hdrColorTex = this.bloomTexA = this.bloomTexB = null;
  }

  private ensureShadowTarget(size: number): void {
    if (this.shadowSize === size && this.shadowFbo && this.shadowTex) return;
    const gl = this.gl;
    if (this.shadowFbo) gl.deleteFramebuffer(this.shadowFbo);
    if (this.shadowTex) gl.deleteTexture(this.shadowTex);
    this.shadowSize = size;
    this.shadowFbo = gl.createFramebuffer();
    this.shadowTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, size, size, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowTex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private ensurePickingTarget(): void {
    const w = Math.max(1, this.width);
    const h = Math.max(1, this.height);
    if (this.pickW === w && this.pickH === h && this.pickFbo && this.pickTex) return;
    const gl = this.gl;
    if (this.pickFbo) gl.deleteFramebuffer(this.pickFbo);
    if (this.pickTex) gl.deleteTexture(this.pickTex);
    if (this.pickDepthRb) gl.deleteRenderbuffer(this.pickDepthRb);
    this.pickW = w;
    this.pickH = h;
    this.pickFbo = gl.createFramebuffer();
    this.pickTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.pickTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, w, h, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.pickDepthRb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.pickDepthRb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.pickTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.pickDepthRb);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private computeCameraMatrices(cam: WebGl2CameraRecord): void {
    viewFromPose(cam.position, cam.quaternion, this.viewScratch);
    if (cam.kind === 'orthographic') {
      orthoGL(cam.params[0], cam.params[1], cam.params[2], cam.params[3], cam.params[4], cam.params[5], this.projScratch);
    } else {
      perspectiveGL(cam.params[0], cam.params[1], cam.params[2], cam.params[3], this.projScratch);
    }
    mulMat4(this.projScratch, this.viewScratch, this.vpScratch);
    invertMat4(this.vpScratch, this.invVpScratch);
  }

  private updatePoolInstances(
    pool: WebGl2InstancedPoolRecord,
    geo: WebGl2GeometryRecord,
    gpu: GlPoolGpu,
    frustumPlanes: Float32Array,
  ): number {
    const gl = this.gl;
    const count = Math.min(pool.count, pool.capacity);
    const mats = gpu.expandedMats;
    const cols = gpu.expandedCols;
    const ids = gpu.expandedIds;
    const tr = pool.transforms;
    const colSrc = pool.colors;
    const fl = pool.flags;
    const cull = pool.gpuCulling;
    const bcx = geo.boundingSphereCenter[0];
    const bcy = geo.boundingSphereCenter[1];
    const bcz = geo.boundingSphereCenter[2];
    const br = geo.boundingSphereRadius;

    let vis = 0;
    const tmpM = new Float32Array(16);

    if (pool.transformMode === 'trs') {
      for (let i = 0; i < count; i++) {
        if ((fl[i] & 1) === 0) continue;
        const t = i * 12;
        const px = tr[t], py = tr[t + 1], pz = tr[t + 2];
        const sx = tr[t + 8], sy = tr[t + 9], sz = tr[t + 10];
        if (cull) {
          const maxScale = Math.max(Math.abs(sx), Math.abs(sy), Math.abs(sz));
          if (!sphereInFrustum(frustumPlanes, px + bcx * sx, py + bcy * sy, pz + bcz * sz, br * maxScale)) {
            continue;
          }
        }
        composeTRS(px, py, pz, tr[t + 4], tr[t + 5], tr[t + 6], tr[t + 7], sx, sy, sz, tmpM);
        mats.set(tmpM, vis * 16);
        const cOff = i * 4;
        const vcOff = vis * 4;
        cols[vcOff] = colSrc[cOff];
        cols[vcOff + 1] = colSrc[cOff + 1];
        cols[vcOff + 2] = colSrc[cOff + 2];
        cols[vcOff + 3] = colSrc[cOff + 3];
        ids[vis] = i;
        vis++;
      }
    } else {
      for (let i = 0; i < count; i++) {
        if ((fl[i] & 1) === 0) continue;
        const t = i * 16;
        if (cull) {
          const px = tr[t + 12], py = tr[t + 13], pz = tr[t + 14];
          const sx = Math.hypot(tr[t], tr[t + 1], tr[t + 2]);
          const sy = Math.hypot(tr[t + 4], tr[t + 5], tr[t + 6]);
          const sz = Math.hypot(tr[t + 8], tr[t + 9], tr[t + 10]);
          const maxScale = Math.max(sx, sy, sz);
          if (!sphereInFrustum(frustumPlanes, px, py, pz, br * maxScale)) {
            continue;
          }
        }
        mats.set(tr.subarray(t, t + 16), vis * 16);
        const cOff = i * 4;
        const vcOff = vis * 4;
        cols[vcOff] = colSrc[cOff];
        cols[vcOff + 1] = colSrc[cOff + 1];
        cols[vcOff + 2] = colSrc[cOff + 2];
        cols[vcOff + 3] = colSrc[cOff + 3];
        ids[vis] = i;
        vis++;
      }
    }

    gpu.visibleCount = vis;
    pool.dirtyMask = 0;

    if (vis > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.matBuf);
      gl.bufferData(gl.ARRAY_BUFFER, mats.subarray(0, vis * 16), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.colBuf);
      gl.bufferData(gl.ARRAY_BUFFER, cols.subarray(0, vis * 4), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.idBuf);
      gl.bufferData(gl.ARRAY_BUFFER, ids.subarray(0, vis), gl.DYNAMIC_DRAW);
    }
    return vis;
  }

  private setCullMode(cullMode: number): void {
    const gl = this.gl;
    if (cullMode === 2) {
      gl.disable(gl.CULL_FACE);
    } else {
      gl.enable(gl.CULL_FACE);
      gl.cullFace(cullMode === 1 ? gl.FRONT : gl.BACK);
    }
  }

  private bindPbrCommonUniforms(
    prog: GlProgramBundle,
    cam: WebGl2CameraRecord,
    shadowLight: WebGl2LightRecord | null,
    lightCount: number,
  ): void {
    const gl = this.gl;
    gl.useProgram(prog.program);
    gl.uniformMatrix4fv(this.uniformLoc(prog, 'u_viewProj'), false, this.vpScratch);
    gl.uniformMatrix4fv(this.uniformLoc(prog, 'u_shadowMatrix'), false, this.shadowVpScratch);
    gl.uniform3f(this.uniformLoc(prog, 'u_cameraPos'), cam.position[0], cam.position[1], cam.position[2]);
    gl.uniform1f(this.uniformLoc(prog, 'u_envIntensity'), this.state.environmentIntensity);
    gl.uniform1f(this.uniformLoc(prog, 'u_envRotation'), this.state.environmentRotation);

    gl.uniform1i(this.uniformLoc(prog, 'u_lightCount'), lightCount);
    if (lightCount > 0) {
      gl.uniform4fv(this.uniformLoc(prog, 'u_lightPosKind'), this.lightPosKind);
      gl.uniform4fv(this.uniformLoc(prog, 'u_lightDirRange'), this.lightDirRange);
      gl.uniform4fv(this.uniformLoc(prog, 'u_lightColorInt'), this.lightColorInt);
      gl.uniform4fv(this.uniformLoc(prog, 'u_lightCone'), this.lightCone);
    }

    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.envTex);
    gl.uniform1i(this.uniformLoc(prog, 'u_envMap'), 5);

    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex ?? this.whiteTex);
    gl.uniform1i(this.uniformLoc(prog, 'u_shadowMap'), 6);

    gl.uniform4f(
      this.uniformLoc(prog, 'u_shadowParams'),
      shadowLight ? 1.0 : 0.0,
      shadowLight ? shadowLight.depthBias : 0.001,
      shadowLight ? shadowLight.normalBias : 1.0,
      shadowLight && this.shadowSize > 0 ? 1.0 / this.shadowSize : 1.0 / 1024,
    );
  }

  private bindPbrMaterialUniforms(
    prog: GlProgramBundle,
    mat: WebGl2MaterialRecord,
    receiveShadow: boolean,
    shadowEnabled: boolean,
    shadowLight: WebGl2LightRecord | null,
  ): void {
    const gl = this.gl;
    if (mat.kind === 'pbr') {
      gl.uniform4f(this.uniformLoc(prog, 'u_baseColor'), mat.baseColor[0], mat.baseColor[1], mat.baseColor[2], mat.baseColor[3]);
      gl.uniform4f(this.uniformLoc(prog, 'u_pbrParams'), mat.metallic, mat.roughness, mat.normalScale, mat.occlusionStrength);
      gl.uniform4f(this.uniformLoc(prog, 'u_emissiveAlpha'), mat.emissive[0], mat.emissive[1], mat.emissive[2], mat.alphaCutoff);
      gl.uniform1i(this.uniformLoc(prog, 'u_alphaMode'), mat.alphaMode);

      let texFlags = 0;
      const bindSlot = (unit: number, texId: number, uniformName: string, bit: number, fallback: WebGLTexture) => {
        const tex = texId !== NO_TEXTURE_ID ? this.texturesGpu.get(texId) : undefined;
        if (tex) texFlags |= bit;
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, tex ?? fallback);
        gl.uniform1i(this.uniformLoc(prog, uniformName), unit);
      };
      bindSlot(0, mat.baseColorTexId, 'u_baseColorMap', 1, this.whiteTex);
      bindSlot(1, mat.normalTexId, 'u_normalMap', 2, this.flatNormalTex);
      bindSlot(2, mat.metallicRoughnessTexId, 'u_mrMap', 4, this.whiteTex);
      bindSlot(3, mat.occlusionTexId, 'u_aoMap', 8, this.whiteTex);
      bindSlot(4, mat.emissiveTexId, 'u_emissiveMap', 16, this.whiteTex);
      gl.uniform1i(this.uniformLoc(prog, 'u_texFlags'), texFlags);
    } else if (mat.kind === 'custom') {
      // Graceful PBR fallback for WGSL-only CustomShaderMaterial
      gl.uniform4f(this.uniformLoc(prog, 'u_baseColor'), mat.baseColor[0], mat.baseColor[1], mat.baseColor[2], mat.baseColor[3]);
      gl.uniform4f(this.uniformLoc(prog, 'u_pbrParams'), mat.metallic, mat.roughness, 1.0, 1.0);
      gl.uniform4f(this.uniformLoc(prog, 'u_emissiveAlpha'), 0, 0, 0, 0.5);
      gl.uniform1i(this.uniformLoc(prog, 'u_alphaMode'), mat.alphaMode);
      gl.uniform1i(this.uniformLoc(prog, 'u_texFlags'), 0);
      for (let u = 0; u < 5; u++) {
        gl.activeTexture(gl.TEXTURE0 + u);
        gl.bindTexture(gl.TEXTURE_2D, u === 1 ? this.flatNormalTex : this.whiteTex);
      }
    }

    gl.uniform4f(
      this.uniformLoc(prog, 'u_shadowParams'),
      shadowEnabled && receiveShadow ? 1.0 : 0.0,
      shadowLight ? shadowLight.depthBias : 0.001,
      shadowLight ? shadowLight.normalBias : 1.0,
      shadowLight && this.shadowSize > 0 ? 1.0 / this.shadowSize : 1.0 / 1024,
    );
  }

  private packLights(): { count: number; shadowLight: WebGl2LightRecord | null } {
    let count = 0;
    let shadowLight: WebGl2LightRecord | null = null;
    for (const l of this.state.lights.values()) {
      if (!l.enabled || l.intensity <= 0) continue;
      if (l.kind === 0 && l.castShadow && !shadowLight) {
        shadowLight = l;
      }
      if (count >= 8) continue;
      const o = count * 4;
      this.lightPosKind[o] = l.position[0];
      this.lightPosKind[o + 1] = l.position[1];
      this.lightPosKind[o + 2] = l.position[2];
      this.lightPosKind[o + 3] = l.kind;

      this.lightDirRange[o] = l.direction[0];
      this.lightDirRange[o + 1] = l.direction[1];
      this.lightDirRange[o + 2] = l.direction[2];
      this.lightDirRange[o + 3] = l.range;

      this.lightColorInt[o] = l.color[0];
      this.lightColorInt[o + 1] = l.color[1];
      this.lightColorInt[o + 2] = l.color[2];
      this.lightColorInt[o + 3] = l.intensity;

      this.lightCone[o] = l.cosInner;
      this.lightCone[o + 1] = l.cosOuter;
      this.lightCone[o + 2] = 0;
      this.lightCone[o + 3] = 0;
      count++;
    }
    return { count, shadowLight };
  }

  private renderShadowPass(
    shadowLight: WebGl2LightRecord,
    opaqueNodes: WebGl2NodeRecord[],
    visiblePools: Array<{ pool: WebGl2InstancedPoolRecord; geo: WebGl2GeometryRecord; gpu: GlPoolGpu }>,
  ): void {
    const gl = this.gl;
    this.ensureShadowTarget(shadowLight.shadowMapSize);
    this.shadowVpScratch.set(
      computeDirectionalShadowViewProjGL(shadowLight.direction, shadowLight.shadowBounds),
    );

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
    gl.viewport(0, 0, this.shadowSize, this.shadowSize);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.colorMask(false, false, false, false);
    gl.clearDepth(1.0);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);

    gl.useProgram(this.progShadow.program);
    gl.uniformMatrix4fv(this.uniformLoc(this.progShadow, 'u_lightVP'), false, this.shadowVpScratch);
    const modelLoc = this.uniformLoc(this.progShadow, 'u_model');
    for (const node of opaqueNodes) {
      if (!node.castShadow || node.geometryId === null) continue;
      const geo = this.state.geometries.get(node.geometryId);
      if (!geo) continue;
      const geoGpu = this.ensureGeometryGpu(geo);
      gl.uniformMatrix4fv(modelLoc, false, node.worldMatrix);
      gl.bindVertexArray(geoGpu.vao);
      gl.drawElements(gl.TRIANGLES, geoGpu.indexCount, gl.UNSIGNED_INT, 0);
    }

    if (visiblePools.length > 0) {
      gl.useProgram(this.progShadowInst.program);
      gl.uniformMatrix4fv(this.uniformLoc(this.progShadowInst, 'u_lightVP'), false, this.shadowVpScratch);
      for (const item of visiblePools) {
        if (!item.pool.castShadow || item.gpu.visibleCount === 0) continue;
        gl.bindVertexArray(item.gpu.vao);
        gl.drawElementsInstanced(gl.TRIANGLES, item.geo.indices.length, gl.UNSIGNED_INT, 0, item.gpu.visibleCount);
      }
    }

    gl.colorMask(true, true, true, true);
    gl.bindVertexArray(null);
  }

  private renderPickingPass(cam: WebGl2CameraRecord): void {
    const gl = this.gl;
    this.state.updateWorldTransforms();
    this.computeCameraMatrices(cam);
    this.ensurePickingTarget();

    const frustum = this.state.freezeCullingFrustum && this.frozenFrustumPlanes
      ? this.frozenFrustumPlanes
      : extractFrustumPlanesGL(this.vpScratch);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickFbo);
    gl.viewport(0, 0, this.pickW, this.pickH);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.clearBufferuiv(gl.COLOR, 0, new Uint32Array([0, 0, 0, 0]));
    gl.clearDepth(1.0);
    gl.clear(gl.DEPTH_BUFFER_BIT);

    gl.useProgram(this.progPick.program);
    gl.uniformMatrix4fv(this.uniformLoc(this.progPick, 'u_viewProj'), false, this.vpScratch);
    const uModel = this.uniformLoc(this.progPick, 'u_model');
    const uNode = this.uniformLoc(this.progPick, 'u_nodeId');

    for (const node of this.state.nodes.values()) {
      if (!node.worldVisible || node.geometryId === null || node.materialId === null) continue;
      if (((node.layers & cam.layers) >>> 0) === 0) continue;
      const geo = this.state.geometries.get(node.geometryId);
      const mat = this.state.materials.get(node.materialId);
      if (!geo || !mat) continue;
      this.setCullMode(mat.cullMode);
      const gpu = this.ensureGeometryGpu(geo);
      gl.uniformMatrix4fv(uModel, false, node.worldMatrix);
      gl.uniform1ui(uNode, node.id >>> 0);
      gl.bindVertexArray(gpu.vao);
      gl.drawElements(gl.TRIANGLES, gpu.indexCount, gl.UNSIGNED_INT, 0);
    }

    gl.useProgram(this.progPickInst.program);
    gl.uniformMatrix4fv(this.uniformLoc(this.progPickInst, 'u_viewProj'), false, this.vpScratch);
    const uInstNode = this.uniformLoc(this.progPickInst, 'u_nodeId');
    for (const pool of this.state.instancedPools.values()) {
      if (!pool.visible || pool.count === 0) continue;
      if (((pool.layers & cam.layers) >>> 0) === 0) continue;
      const geo = this.state.geometries.get(pool.geometryId);
      const mat = this.state.materials.get(pool.materialId);
      if (!geo || !mat) continue;
      const geoGpu = this.ensureGeometryGpu(geo);
      const poolGpu = this.ensurePoolGpu(pool, geoGpu);
      const vis = this.updatePoolInstances(pool, geo, poolGpu, frustum);
      if (vis === 0) continue;
      this.setCullMode(mat.cullMode);
      gl.uniform1ui(uInstNode, pool.id >>> 0);
      gl.bindVertexArray(poolGpu.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, geo.indices.length, gl.UNSIGNED_INT, 0, vis);
    }

    gl.bindVertexArray(null);
  }

  // --- RenderBackend implementation ---

  submitCommands(bytes: Uint8Array): void {
    if (this.disposed) return;
    decodeWebGl2Commands(this.state, bytes);
    this.flushPendingDeletes();
  }

  uploadTextureRgba(
    texId: number,
    width: number,
    height: number,
    srgb: boolean,
    generateMipmaps: boolean,
    rgba: Uint8Array,
  ): void {
    if (this.disposed) return;
    const gl = this.gl;
    let tex = this.texturesGpu.get(texId);
    if (!tex) {
      tex = gl.createTexture()!;
      this.texturesGpu.set(texId, tex);
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const internal = srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8;
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    if (generateMipmaps) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    } else {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  loadHdrEnvironment(bytes: Uint8Array): void {
    if (this.disposed) return;
    const decoded = decodeRadianceHdr(bytes);
    const nextTex = this.uploadHdrTexture(decoded);
    this.gl.deleteTexture(this.envTex);
    this.envTex = nextTex;
  }

  async loadGlbBytes(bytes: Uint8Array, startClientId: number): Promise<JsGltfImportResult> {
    if (this.disposed) {
      throw new GpuJsError('INVALID_HANDLE', 'WebGL2 backend has been disposed');
    }
    const parsed = parseGlbContainer(bytes);
    const gl = this.gl;

    // Decode embedded images on demand via native browser createImageBitmap
    const imageTexCache = new Map<string, number>();
    const ensureImageTex = async (imgIdx: number | null, srgb: boolean): Promise<number> => {
      if (imgIdx === null) return NO_TEXTURE_ID;
      const key = `${imgIdx}:${srgb ? 1 : 0}`;
      const existing = imageTexCache.get(key);
      if (existing !== undefined) return existing;
      const img = parsed.images[imgIdx];
      if (!img || img.bytes.byteLength === 0) return NO_TEXTURE_ID;

      const texId = this.nextInternalTexId++;
      try {
        const blob = new Blob([new Uint8Array(img.bytes)], { type: img.mimeType });
        const bitmap = await createImageBitmap(blob);
        const tex = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          bitmap,
        );
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
        gl.bindTexture(gl.TEXTURE_2D, null);
        bitmap.close();
        this.texturesGpu.set(texId, tex);
        imageTexCache.set(key, texId);
        return texId;
      } catch {
        return NO_TEXTURE_ID;
      }
    };

    const matIdMap: number[] = [];
    for (const m of parsed.materials) {
      const matId = this.nextInternalMatId++;
      const baseColorTexId = await ensureImageTex(m.baseColorImageIndex, true);
      const normalTexId = await ensureImageTex(m.normalImageIndex, false);
      const metallicRoughnessTexId = await ensureImageTex(m.metallicRoughnessImageIndex, false);
      const occlusionTexId = await ensureImageTex(m.occlusionImageIndex, false);
      const emissiveTexId = await ensureImageTex(m.emissiveImageIndex, true);
      this.state.materials.set(matId, {
        kind: 'pbr',
        id: matId,
        baseColor: m.baseColor,
        metallic: m.metallic,
        roughness: m.roughness,
        normalScale: m.normalScale,
        occlusionStrength: m.occlusionStrength,
        emissive: m.emissive,
        alphaCutoff: m.alphaCutoff,
        alphaMode: m.alphaMode,
        cullMode: m.cullMode,
        baseColorTexId,
        normalTexId,
        metallicRoughnessTexId,
        occlusionTexId,
        emissiveTexId,
      });
      matIdMap.push(matId);
    }

    const defaultMatId = this.nextInternalMatId++;
    this.state.materials.set(defaultMatId, {
      kind: 'pbr',
      id: defaultMatId,
      baseColor: [1, 1, 1, 1],
      metallic: 0,
      roughness: 0.7,
      normalScale: 1,
      occlusionStrength: 1,
      emissive: [0, 0, 0],
      alphaCutoff: 0.5,
      alphaMode: 0,
      cullMode: 0,
      baseColorTexId: NO_TEXTURE_ID,
      normalTexId: NO_TEXTURE_ID,
      metallicRoughnessTexId: NO_TEXTURE_ID,
      occlusionTexId: NO_TEXTURE_ID,
      emissiveTexId: NO_TEXTURE_ID,
    });

    const meshPrimMap: Array<Array<{ geoId: number; matId: number }>> = [];
    for (const mesh of parsed.meshes) {
      const prims: Array<{ geoId: number; matId: number }> = [];
      for (const prim of mesh.primitives) {
        const geoId = this.nextInternalGeoId++;
        const bounds = computeGeometryBounds(prim.vertexData, prim.vertexCount);
        this.state.geometries.set(geoId, {
          id: geoId,
          vertexCount: prim.vertexCount,
          vertexData: prim.vertexData,
          indices: prim.indices,
          boundingSphereCenter: bounds.center,
          boundingSphereRadius: bounds.radius,
        });
        const matId =
          prim.materialIndex !== null && matIdMap[prim.materialIndex] !== undefined
            ? matIdMap[prim.materialIndex]
            : defaultMatId;
        prims.push({ geoId, matId });
      }
      meshPrimMap.push(prims);
    }

    let nextId = startClientId;
    const importedNodes: JsImportedNode[] = [];
    const rootClientId = nextId++;
    this.state.nodes.set(rootClientId, {
      id: rootClientId,
      parentId: NO_PARENT_ID,
      layers: 1,
      visible: true,
      worldVisible: true,
      position: [0, 0, 0],
      quaternion: [0, 0, 0, 1],
      scale: [1, 1, 1],
      localMatrix: identityMat4(),
      worldMatrix: identityMat4(),
      geometryId: null,
      materialId: null,
      castShadow: true,
      receiveShadow: true,
    });
    importedNodes.push({ clientId: rootClientId, parentClientId: null, name: 'gltf_root' });

    const importNode = (gltfIdx: number, parentClientId: number) => {
      const src = parsed.nodes[gltfIdx];
      if (!src) return;
      const cid = nextId++;
      const prims = src.meshIndex !== null ? (meshPrimMap[src.meshIndex] ?? []) : [];
      const singlePrim = prims.length === 1 ? prims[0] : null;
      this.state.nodes.set(cid, {
        id: cid,
        parentId: parentClientId,
        layers: 1,
        visible: true,
        worldVisible: true,
        position: [...src.translation],
        quaternion: [...src.rotation],
        scale: [...src.scale],
        localMatrix: identityMat4(),
        worldMatrix: identityMat4(),
        geometryId: singlePrim ? singlePrim.geoId : null,
        materialId: singlePrim ? singlePrim.matId : null,
        castShadow: true,
        receiveShadow: true,
      });
      importedNodes.push({ clientId: cid, parentClientId, name: src.name });

      if (prims.length > 1) {
        for (let i = 0; i < prims.length; i++) {
          const pid = nextId++;
          this.state.nodes.set(pid, {
            id: pid,
            parentId: cid,
            layers: 1,
            visible: true,
            worldVisible: true,
            position: [0, 0, 0],
            quaternion: [0, 0, 0, 1],
            scale: [1, 1, 1],
            localMatrix: identityMat4(),
            worldMatrix: identityMat4(),
            geometryId: prims[i].geoId,
            materialId: prims[i].matId,
            castShadow: true,
            receiveShadow: true,
          });
          importedNodes.push({
            clientId: pid,
            parentClientId: cid,
            name: `${src.name ?? 'mesh'}_prim_${i}`,
          });
        }
      }

      for (const childIdx of src.children) {
        importNode(childIdx, cid);
      }
    };

    for (const rIdx of parsed.rootNodeIndices) {
      importNode(rIdx, rootClientId);
    }
    this.state.transformsDirty = true;

    return { rootClientId, nextClientId: nextId, nodes: importedNodes };
  }

  getFrameStats(): JsFrameStats {
    return { ...this.lastStats };
  }

  raycastSync(
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    layers: number,
    maxDistance: number,
    includeHidden: boolean,
  ): JsRaycastHit[] {
    if (this.disposed) return [];
    return raycastWebGl2Scene(this.state, ox, oy, oz, dx, dy, dz, layers, maxDistance, includeHidden);
  }

  async pickAsync(cameraId: number, x: number, y: number, _timeSec: number): Promise<JsPickHit | null> {
    if (this.disposed) return null;
    const cam = this.state.cameras.get(cameraId);
    if (!cam || this.width <= 0 || this.height <= 0) return null;
    this.renderPickingPass(cam);

    const gl = this.gl;
    const px = Math.max(0, Math.min(this.pickW - 1, Math.floor(x)));
    // Flip Y from top-left CSS/WebGPU pixel coordinate to bottom-left WebGL2 framebuffer coordinate
    const py = Math.max(0, Math.min(this.pickH - 1, this.pickH - 1 - Math.floor(y)));
    const pixel = new Uint32Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickFbo);
    gl.readPixels(px, py, 1, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, pixel);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    if (pixel[3] === 0) return null;
    const depthBits = new Uint32Array([pixel[2]]);
    const depthF32 = new Float32Array(depthBits.buffer)[0];
    const ndcX = ((px + 0.5) / this.pickW) * 2 - 1;
    const ndcY = ((py + 0.5) / this.pickH) * 2 - 1;
    const ndcZ = depthF32 * 2 - 1;
    const worldPosition = transformPointMat4(this.invVpScratch, ndcX, ndcY, ndcZ);
    return {
      nodeId: pixel[0],
      instanceId: pixel[1],
      worldPosition,
    };
  }

  async pickRectAsync(
    cameraId: number,
    x: number,
    y: number,
    w: number,
    h: number,
    _timeSec: number,
  ): Promise<JsPickId[]> {
    if (this.disposed) return [];
    const cam = this.state.cameras.get(cameraId);
    if (!cam || this.width <= 0 || this.height <= 0 || w <= 0 || h <= 0) return [];
    this.renderPickingPass(cam);

    const gl = this.gl;
    const rx = Math.max(0, Math.min(this.pickW - 1, Math.floor(x)));
    const rw = Math.max(1, Math.min(this.pickW - rx, Math.floor(w)));
    const topY = Math.max(0, Math.min(this.pickH - 1, Math.floor(y)));
    const rh = Math.max(1, Math.min(this.pickH - topY, Math.floor(h)));
    const ry = Math.max(0, this.pickH - (topY + rh));

    const pixels = new Uint32Array(rw * rh * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickFbo);
    gl.readPixels(rx, ry, rw, rh, gl.RGBA_INTEGER, gl.UNSIGNED_INT, pixels);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const seen = new Set<string>();
    const hits: JsPickId[] = [];
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] === 0) continue;
      const nodeId = pixels[i];
      const instanceId = pixels[i + 1];
      const key = `${nodeId}:${instanceId}`;
      if (!seen.has(key)) {
        seen.add(key);
        hits.push({ nodeId, instanceId });
      }
    }
    return hits;
  }

  async createCustomMaterialAsync(input: CustomMaterialCompileInput): Promise<void> {
    if (this.disposed) {
      throw new GpuJsError('INVALID_HANDLE', 'WebGL2 backend has been disposed');
    }

    let hasGlslProgram = false;
    if (input.vertexGlsl && input.fragmentGlsl) {
      // Compile & validate custom GLSL non-destructively; throws SHADER_COMPILATION_ERROR on failure.
      const compiled = this.compileProgram({ vert: input.vertexGlsl, frag: input.fragmentGlsl });
      const prev = this.customPrograms.get(input.matId);
      if (prev) this.gl.deleteProgram(prev.program);
      this.customPrograms.set(input.matId, compiled);
      hasGlslProgram = true;
    } else if (!this.wgslFallbackWarned) {
      this.wgslFallbackWarned = true;
      console.warn(
        '[gpujs WebGL2 compat] CustomShaderMaterial has no vertexGlsl/fragmentGlsl override; falling back to approximate PBR shading.',
      );
    }

    const rec: WebGl2CustomMaterialRecord = {
      kind: 'custom',
      id: input.matId,
      mode: input.mode,
      vertexGlsl: input.vertexGlsl,
      fragmentGlsl: input.fragmentGlsl,
      baseColor: [input.baseColor[0], input.baseColor[1], input.baseColor[2], input.baseColor[3]],
      metallic: input.metallic,
      roughness: input.roughness,
      alphaMode: input.alphaMode,
      cullMode: input.cullMode,
      uniforms: new Float32Array(input.uniforms),
      hasGlslProgram,
    };
    this.state.materials.set(input.matId, rec);
  }

  getPoolTransformsView(poolId: number, _cached: Float32Array | null): Float32Array {
    const pool = this.state.instancedPools.get(poolId);
    if (!pool) throw new GpuJsError('INVALID_HANDLE', `Unknown InstancedPool ${poolId}`);
    return pool.transforms;
  }

  getPoolColorsView(poolId: number, _cached: Float32Array | null): Float32Array {
    const pool = this.state.instancedPools.get(poolId);
    if (!pool) throw new GpuJsError('INVALID_HANDLE', `Unknown InstancedPool ${poolId}`);
    return pool.colors;
  }

  getPoolUserDataView(poolId: number, _cached: Float32Array | null): Float32Array {
    const pool = this.state.instancedPools.get(poolId);
    if (!pool) throw new GpuJsError('INVALID_HANDLE', `Unknown InstancedPool ${poolId}`);
    return pool.userData;
  }

  getPoolFlagsView(poolId: number, _cached: Uint32Array | null): Uint32Array {
    const pool = this.state.instancedPools.get(poolId);
    if (!pool) throw new GpuJsError('INVALID_HANDLE', `Unknown InstancedPool ${poolId}`);
    return pool.flags;
  }

  resize(width: number, height: number): void {
    this.width = Math.max(0, width);
    this.height = Math.max(0, height);
  }

  render(cameraClientId: number, timeSec: number): void {
    if (this.disposed || this.width <= 0 || this.height <= 0) return;
    const cam = this.state.cameras.get(cameraClientId);
    if (!cam) return;

    const gl = this.gl;
    this.state.updateWorldTransforms();
    this.computeCameraMatrices(cam);
    this.ensureMainTargets();

    const liveFrustum = extractFrustumPlanesGL(this.vpScratch);
    if (this.state.freezeCullingFrustum) {
      if (!this.frozenFrustumPlanes) this.frozenFrustumPlanes = new Float32Array(liveFrustum);
    } else {
      this.frozenFrustumPlanes = null;
    }
    const cullingFrustum = this.frozenFrustumPlanes ?? liveFrustum;

    // Partition visible renderables
    const opaqueNodes: WebGl2NodeRecord[] = [];
    const transparentNodes: Array<{ node: WebGl2NodeRecord; viewZ: number }> = [];
    for (const node of this.state.nodes.values()) {
      if (!node.worldVisible || node.geometryId === null || node.materialId === null) continue;
      if (((node.layers & cam.layers) >>> 0) === 0) continue;
      const mat = this.state.materials.get(node.materialId);
      if (!mat) continue;
      const isBlend = (mat.kind === 'pbr' || mat.kind === 'custom') && mat.alphaMode === 2;
      if (isBlend) {
        const wm = node.worldMatrix;
        const vz =
          this.viewScratch[2] * wm[12] +
          this.viewScratch[6] * wm[13] +
          this.viewScratch[10] * wm[14] +
          this.viewScratch[14];
        transparentNodes.push({ node, viewZ: vz });
      } else {
        opaqueNodes.push(node);
      }
    }
    transparentNodes.sort((a, b) => a.viewZ - b.viewZ);

    // Prepare visible instanced pools (CPU frustum culling + upload)
    let totalInstances = 0;
    let visibleInstances = 0;
    const visiblePools: Array<{
      pool: WebGl2InstancedPoolRecord;
      geo: WebGl2GeometryRecord;
      mat: WebGl2MaterialRecord;
      gpu: GlPoolGpu;
    }> = [];
    for (const pool of this.state.instancedPools.values()) {
      if (!pool.visible || pool.count === 0) continue;
      if (((pool.layers & cam.layers) >>> 0) === 0) continue;
      const geo = this.state.geometries.get(pool.geometryId);
      const mat = this.state.materials.get(pool.materialId);
      if (!geo || !mat) continue;
      const geoGpu = this.ensureGeometryGpu(geo);
      const poolGpu = this.ensurePoolGpu(pool, geoGpu);
      const vis = this.updatePoolInstances(pool, geo, poolGpu, cullingFrustum);
      totalInstances += pool.count;
      visibleInstances += vis;
      visiblePools.push({ pool, geo, mat, gpu: poolGpu });
    }

    const { count: lightCount, shadowLight } = this.packLights();
    let drawCalls = 0;

    // Pass 1: Directional Shadow Map
    if (shadowLight) {
      this.renderShadowPass(shadowLight, opaqueNodes, visiblePools);
    }

    // Pass 2: Main HDR (MSAA or single-sample)
    const targetFbo = this.msaaFbo ?? this.hdrFbo;
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    const bg = this.state.background;
    if (bg.mode === 'transparent') {
      gl.clearColor(0, 0, 0, 0);
    } else if (bg.mode === 'solid') {
      gl.clearColor(bg.color[0] * bg.color[3], bg.color[1] * bg.color[3], bg.color[2] * bg.color[3], bg.color[3]);
    } else {
      gl.clearColor(0.05, 0.06, 0.09, 1.0);
    }
    gl.clearDepth(1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const drawNode = (node: WebGl2NodeRecord) => {
      const geo = this.state.geometries.get(node.geometryId!)!;
      const mat = this.state.materials.get(node.materialId!)!;
      const geoGpu = this.ensureGeometryGpu(geo);
      this.setCullMode(mat.cullMode);

      if (mat.kind === 'basic') {
        gl.useProgram(this.progBasic.program);
        gl.uniformMatrix4fv(this.uniformLoc(this.progBasic, 'u_viewProj'), false, this.vpScratch);
        gl.uniformMatrix4fv(this.uniformLoc(this.progBasic, 'u_model'), false, node.worldMatrix);
        gl.uniform4f(
          this.uniformLoc(this.progBasic, 'u_baseColor'),
          mat.color[0], mat.color[1], mat.color[2], mat.color[3],
        );
      } else if (mat.kind === 'custom' && mat.hasGlslProgram) {
        const cProg = this.customPrograms.get(mat.id);
        if (cProg) {
          gl.useProgram(cProg.program);
          gl.uniformMatrix4fv(this.uniformLoc(cProg, 'u_viewProj'), false, this.vpScratch);
          gl.uniformMatrix4fv(this.uniformLoc(cProg, 'u_model'), false, node.worldMatrix);
          gl.uniform3f(this.uniformLoc(cProg, 'u_cameraPos'), cam.position[0], cam.position[1], cam.position[2]);
          gl.uniform1f(this.uniformLoc(cProg, 'u_time'), timeSec);
          gl.uniform4fv(this.uniformLoc(cProg, 'u_custom'), mat.uniforms);
        }
      } else {
        this.bindPbrCommonUniforms(this.progPbr, cam, shadowLight, lightCount);
        gl.uniformMatrix4fv(this.uniformLoc(this.progPbr, 'u_model'), false, node.worldMatrix);
        normalMat3FromMat4(node.worldMatrix, this.normalMatScratch);
        gl.uniformMatrix3fv(this.uniformLoc(this.progPbr, 'u_normalMatrix'), false, this.normalMatScratch);
        this.bindPbrMaterialUniforms(this.progPbr, mat, node.receiveShadow, Boolean(shadowLight), shadowLight);
      }

      gl.bindVertexArray(geoGpu.vao);
      gl.drawElements(gl.TRIANGLES, geoGpu.indexCount, gl.UNSIGNED_INT, 0);
      drawCalls++;
    };

    for (const node of opaqueNodes) {
      drawNode(node);
    }

    // Instanced pools
    for (const { pool, geo, mat, gpu } of visiblePools) {
      if (gpu.visibleCount === 0) continue;
      this.setCullMode(mat.cullMode);
      if (mat.kind === 'basic') {
        gl.useProgram(this.progBasicInst.program);
        gl.uniformMatrix4fv(this.uniformLoc(this.progBasicInst, 'u_viewProj'), false, this.vpScratch);
        gl.uniform4f(
          this.uniformLoc(this.progBasicInst, 'u_baseColor'),
          mat.color[0], mat.color[1], mat.color[2], mat.color[3],
        );
      } else {
        this.bindPbrCommonUniforms(this.progPbrInst, cam, shadowLight, lightCount);
        this.bindPbrMaterialUniforms(this.progPbrInst, mat, pool.receiveShadow, Boolean(shadowLight), shadowLight);
      }
      gl.bindVertexArray(gpu.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, geo.indices.length, gl.UNSIGNED_INT, 0, gpu.visibleCount);
      drawCalls++;
    }

    // Skybox pass (at far plane z=1.0, LEQUAL, no depth write)
    if (bg.mode === 'skybox') {
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      gl.useProgram(this.progSkybox.program);
      gl.uniformMatrix4fv(this.uniformLoc(this.progSkybox, 'u_invViewProj'), false, this.invVpScratch);
      gl.uniform1f(this.uniformLoc(this.progSkybox, 'u_envRotation'), this.state.environmentRotation);
      gl.uniform1f(this.uniformLoc(this.progSkybox, 'u_skyBlur'), bg.blur);
      gl.uniform1f(this.uniformLoc(this.progSkybox, 'u_skyIntensity'), bg.intensity);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.envTex);
      gl.uniform1i(this.uniformLoc(this.progSkybox, 'u_envMap'), 0);
      gl.bindVertexArray(this.emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.depthMask(true);
      drawCalls++;
    }

    // Transparent pass (premultiplied alpha, sorted back-to-front)
    if (transparentNodes.length > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      for (const item of transparentNodes) {
        drawNode(item.node);
      }
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    // Resolve MSAA -> HDR texture
    if (this.msaaFbo && this.hdrFbo) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.msaaFbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.hdrFbo);
      gl.blitFramebuffer(0, 0, this.width, this.height, 0, 0, this.width, this.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }

    // Pass 3: Optional Bloom (half-res prefilter + H/V Gaussian blur)
    const rc = this.state.renderConfig;
    const useBloom = rc.bloomEnabled && rc.bloomIntensity > 0.001 && this.bloomFboA && this.bloomFboB;
    if (useBloom) {
      const bw = Math.max(1, this.width >> 1);
      const bh = Math.max(1, this.height >> 1);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(this.emptyVao);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomFboA);
      gl.viewport(0, 0, bw, bh);
      gl.useProgram(this.progBloomPre.program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.hdrColorTex);
      gl.uniform1i(this.uniformLoc(this.progBloomPre, 'u_src'), 0);
      gl.uniform1f(this.uniformLoc(this.progBloomPre, 'u_threshold'), rc.bloomThreshold);
      gl.uniform1f(this.uniformLoc(this.progBloomPre, 'u_knee'), rc.bloomKnee);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Horizontal blur A -> B
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomFboB);
      gl.useProgram(this.progBloomBlur.program);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomTexA);
      gl.uniform1i(this.uniformLoc(this.progBloomBlur, 'u_src'), 0);
      gl.uniform2f(this.uniformLoc(this.progBloomBlur, 'u_texelDir'), (rc.bloomRadius / bw), 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Vertical blur B -> A
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomFboA);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomTexB);
      gl.uniform2f(this.uniformLoc(this.progBloomBlur, 'u_texelDir'), 0, (rc.bloomRadius / bh));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // Pass 4: ToneMap + sRGB Composite to default swapchain
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    gl.useProgram(this.progToneMap.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.hdrColorTex);
    gl.uniform1i(this.uniformLoc(this.progToneMap, 'u_hdrTex'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, useBloom ? this.bloomTexA : this.whiteTex);
    gl.uniform1i(this.uniformLoc(this.progToneMap, 'u_bloomTex'), 1);
    gl.uniform1f(this.uniformLoc(this.progToneMap, 'u_exposure'), rc.exposure);
    gl.uniform1f(this.uniformLoc(this.progToneMap, 'u_bloomIntensity'), useBloom ? rc.bloomIntensity : 0.0);
    gl.uniform1i(
      this.uniformLoc(this.progToneMap, 'u_toneMode'),
      rc.toneMapping === 'agx' ? 1 : rc.toneMapping === 'none' ? 2 : 0,
    );
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    this.lastStats = {
      totalInstances,
      visibleInstances,
      culledRatio: totalInstances > 0 ? 1 - visibleInstances / totalInstances : 0,
      drawCalls,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this.contextLostListener);

    const gl = this.gl;
    this.deleteMainTargets();
    if (this.shadowFbo) gl.deleteFramebuffer(this.shadowFbo);
    if (this.shadowTex) gl.deleteTexture(this.shadowTex);
    if (this.pickFbo) gl.deleteFramebuffer(this.pickFbo);
    if (this.pickTex) gl.deleteTexture(this.pickTex);
    if (this.pickDepthRb) gl.deleteRenderbuffer(this.pickDepthRb);

    for (const g of this.geometriesGpu.values()) {
      gl.deleteVertexArray(g.vao);
      gl.deleteBuffer(g.vbo);
      gl.deleteBuffer(g.ibo);
    }
    this.geometriesGpu.clear();

    for (const p of this.poolsGpu.values()) {
      gl.deleteVertexArray(p.vao);
      gl.deleteBuffer(p.matBuf);
      gl.deleteBuffer(p.colBuf);
      gl.deleteBuffer(p.idBuf);
    }
    this.poolsGpu.clear();

    for (const t of this.texturesGpu.values()) gl.deleteTexture(t);
    this.texturesGpu.clear();
    gl.deleteTexture(this.whiteTex);
    gl.deleteTexture(this.flatNormalTex);
    gl.deleteTexture(this.envTex);
    gl.deleteVertexArray(this.emptyVao);

    for (const b of [
      this.progBasic,
      this.progBasicInst,
      this.progPbr,
      this.progPbrInst,
      this.progShadow,
      this.progShadowInst,
      this.progSkybox,
      this.progBloomPre,
      this.progBloomBlur,
      this.progToneMap,
      this.progPick,
      this.progPickInst,
      ...this.customPrograms.values(),
    ]) {
      gl.deleteProgram(b.program);
    }
    this.customPrograms.clear();
  }
}
