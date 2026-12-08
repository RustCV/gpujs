import {
  BoxGeometry,
  CustomShaderMaterial,
  DirectionalLight,
  DirtyMask,
  Mesh,
  ObjectNode,
  PbrMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Scene,
  SphereGeometry,
  type ToneMappingMode,
  TorusGeometry,
  WebGPURenderer,
} from '@gpujs-org/core';

import type { HeroSceneId, SlideDirection } from './site-state.js';

export interface HeroTelemetry {
  fps: number;
  drawCalls: number;
  totalInstances: number;
  visibleInstances: number;
  culledRatio: number;
}

export interface HeroPickEvent {
  nodeId: number;
  instanceId: number;
  worldPosition: [number, number, number];
  ms: number;
}

export interface HeroStageController {
  switchScene(id: HeroSceneId, direction: SlideDirection): void;
  setToneMapping(mode: ToneMappingMode): void;
  setVisible(visible: boolean): void;
  dispose(): void;
}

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
    let fresnel = pow(1.0 - max(dot(n, v), 0.0), 2.3);
    let scan = 0.62 + 0.38 * sin(in.world_pos.y * 18.0 - frame.viewport_time.z * 4.8);
    let glow = custom[0].rgb * (0.42 + fresnel * 4.6) * scan;
    return vec4<f32>(glow, clamp(0.30 + fresnel * 0.70, 0.0, 1.0));
}
`;

const PBR_HOOK_WAVE_VS = `
fn hook_vertex(v: PbrHookVertexInput) -> vec3<f32> {
    let wave = sin(v.position.x * 2.0 + v.time * 2.1) * cos(v.position.y * 2.0 - v.time * 1.5);
    return vec3<f32>(0.0, 0.0, wave * custom[0].x);
}
`;

const PBR_HOOK_WAVE_FS = `
fn hook_fragment(f: PbrHookFragmentInput) -> PbrHookFragmentInput {
    var out = f;
    let crest = clamp((f.world_pos.y + 0.2) * 1.25, 0.0, 1.0);
    out.base_color = vec4<f32>(mix(f.base_color.rgb, custom[1].rgb, crest), f.base_color.a);
    out.emissive = custom[1].rgb * crest * custom[0].y;
    return out;
}
`;

/**
 * Live WebGPU Hero stage powered directly by `gpujs`, hosting all 4 interactive showcase
 * scenes on one shared `WebGPURenderer` with smooth 3D horizontal camera transitions.
 */
export async function createHeroStage(
  canvas: HTMLCanvasElement,
  callbacks: {
    onTelemetry: (t: HeroTelemetry) => void;
    onPick?: (e: HeroPickEvent | null) => void;
  },
): Promise<HeroStageController> {
  const renderer = await WebGPURenderer.create(canvas, {
    autoResize: true,
    maxDevicePixelRatio: 2,
    fallback: 'none',
  });
  renderer.setMsaa(4);
  renderer.setToneMapping('aces');
  renderer.setExposure(1.05);
  renderer.setBloom({ enabled: true, intensity: 0.38 });

  const aspect = canvas.width / Math.max(canvas.height, 1);

  // Pointer parallax normalized to [-1, 1]
  let targetMouseX = 0;
  let targetMouseY = 0;
  let mouseX = 0;
  let mouseY = 0;
  const onPointerMove = (e: PointerEvent) => {
    const w = Math.max(window.innerWidth, 1);
    const h = Math.max(window.innerHeight, 1);
    targetMouseX = (e.clientX / w) * 2 - 1;
    targetMouseY = (e.clientY / h) * 2 - 1;
  };
  window.addEventListener('pointermove', onPointerMove, { passive: true });

  // =========================================================================
  // Scene 01: 100k GPU-Driven Wave Ocean (Compute Culling + 1 Indirect Draw)
  // =========================================================================
  const waveScene = new Scene();
  waveScene.background = [0.035, 0.048, 0.075, 1.0];
  waveScene.environmentIntensity = 0.9;
  waveScene.add(
    new DirectionalLight({
      direction: [0.55, 0.9, 0.45],
      color: [0.95, 0.97, 1.0],
      intensity: 2.4,
      castShadow: false,
    }),
  );
  const waveCam = new PerspectiveCamera(48, aspect, 0.1, 1200);
  const WAVE_COUNT = 100_000;
  const WAVE_SIDE = Math.ceil(Math.sqrt(WAVE_COUNT));
  const WAVE_HALF = WAVE_SIDE * 0.5;
  const waveBaseX = new Float32Array(WAVE_COUNT);
  const waveBaseZ = new Float32Array(WAVE_COUNT);
  const wavePool = waveScene.createInstancedPool({
    geometry: BoxGeometry.create(0.46, 0.46, 0.46),
    material: new PbrMaterial({ baseColor: [1, 1, 1, 1], metallic: 0.78, roughness: 0.24 }),
    capacity: WAVE_COUNT,
    transformMode: 'trs',
    gpuCulling: true,
  });
  wavePool.setCount(WAVE_COUNT);
  for (let i = 0; i < WAVE_COUNT; i++) {
    waveBaseX[i] = ((i % WAVE_SIDE) - WAVE_HALF) * 0.9;
    waveBaseZ[i] = (Math.floor(i / WAVE_SIDE) - WAVE_HALF) * 0.9;
  }
  wavePool.writeColors((c, n) => {
    for (let i = 0; i < n; i++) {
      const u = (waveBaseX[i] / (WAVE_HALF * 0.9)) * 0.5 + 0.5;
      const v = (waveBaseZ[i] / (WAVE_HALF * 0.9)) * 0.5 + 0.5;
      const o = i * 4;
      // Sleek cyber-emerald -> electric-blue gradient matching the dark obsidian Hero
      c[o] = 0.1 + 0.35 * u;
      c[o + 1] = 0.42 + 0.48 * v;
      c[o + 2] = 0.95 - 0.35 * u;
      c[o + 3] = 1.0;
    }
  });
  wavePool.markDirtyRange(0, WAVE_COUNT, DirtyMask.COLORS);

  // =========================================================================
  // Scene 02: Dual-Mode Custom WGSL (Raw Hologram + PBR-Hook Wave + Shadow)
  // =========================================================================
  const wgslScene = new Scene();
  wgslScene.background = [0.04, 0.052, 0.082, 1.0];
  wgslScene.environmentIntensity = 0.95;
  wgslScene.add(
    new DirectionalLight({
      direction: [0.55, 0.85, 0.45],
      color: [1.0, 0.96, 0.9],
      intensity: 2.8,
      castShadow: true,
      shadowMapSize: 2048,
      shadowBounds: { left: -9, right: 9, bottom: -9, top: 9, near: 0.5, far: 40 },
    }),
  );
  const wgslCam = new PerspectiveCamera(44, aspect, 0.1, 200);
  const wgslFloor = new Mesh(
    PlaneGeometry.create(24, 24, 1, 1),
    new PbrMaterial({
      baseColor: [0.22, 0.26, 0.34, 1.0],
      metallic: 0.12,
      roughness: 0.72,
      cullMode: 'none',
    }),
  );
  wgslFloor.position.set(0, -1.55, 0);
  wgslFloor.rotation.set(-Math.PI * 0.5, 0, 0);
  wgslFloor.castShadow = false;
  wgslFloor.receiveShadow = true;
  wgslScene.add(wgslFloor);

  const rawMat = new CustomShaderMaterial({
    mode: 'raw',
    vertexWgsl: RAW_HOLOGRAM_VS,
    fragmentWgsl: RAW_HOLOGRAM_FS,
    alphaMode: 'blend',
    cullMode: 'back',
    uniforms: { glowColor: [0.18, 0.9, 1.0, 1.0] },
  });
  await renderer.compileCustomMaterial(rawMat);
  const rawSphere = new Mesh(SphereGeometry.create(1.15, 40, 28), rawMat);
  rawSphere.position.set(-0.35, 0.25, 0.2);
  rawSphere.castShadow = false;
  wgslScene.add(rawSphere);

  const hookMat = new CustomShaderMaterial({
    mode: 'pbr-hook',
    vertexHookWgsl: PBR_HOOK_WAVE_VS,
    fragmentHookWgsl: PBR_HOOK_WAVE_FS,
    baseColor: [0.18, 0.52, 0.95, 1.0],
    metallic: 0.9,
    roughness: 0.2,
    cullMode: 'none',
    uniforms: {
      params: [0.46, 1.05, 0, 0],
      crestColor: [0.28, 0.92, 0.62, 1.0],
    },
  });
  await renderer.compileCustomMaterial(hookMat);
  const waveSheet = new Mesh(PlaneGeometry.create(3.8, 3.8, 56, 56), hookMat);
  waveSheet.position.set(2.85, 0.35, -0.2);
  waveSheet.rotation.set(-Math.PI * 0.5, 0, 0);
  waveSheet.castShadow = true;
  waveSheet.receiveShadow = true;
  wgslScene.add(waveSheet);

  // =========================================================================
  // Scene 03: Flagship PBR, HDR IBL, PCF Soft Shadows & Bloom Studio
  // =========================================================================
  const pbrScene = new Scene();
  pbrScene.background = { type: 'skybox', blur: 0.45, intensity: 0.55 };
  pbrScene.environmentIntensity = 1.05;
  pbrScene.add(
    new DirectionalLight({
      direction: [0.5, 0.85, 0.45],
      color: [1.0, 0.96, 0.9],
      intensity: 2.6,
      castShadow: true,
      shadowMapSize: 2048,
      shadowBounds: { left: -10, right: 10, bottom: -10, top: 10, near: 0.5, far: 40 },
    }),
    new PointLight({
      position: [-3.5, 1.0, 4.5],
      color: [0.22, 0.82, 1.0],
      intensity: 18,
      range: 20,
    }),
  );
  const pbrCam = new PerspectiveCamera(44, aspect, 0.1, 200);
  const pbrFloor = new Mesh(
    PlaneGeometry.create(24, 24, 1, 1),
    new PbrMaterial({
      baseColor: [0.24, 0.28, 0.36, 1.0],
      metallic: 0.1,
      roughness: 0.78,
      cullMode: 'none',
    }),
  );
  pbrFloor.position.set(0, -2.35, 0);
  pbrFloor.rotation.set(-Math.PI * 0.5, 0, 0);
  pbrFloor.castShadow = false;
  pbrFloor.receiveShadow = true;
  pbrScene.add(pbrFloor);

  const pbrGroup = new ObjectNode();
  pbrGroup.position.set(1.6, 0.0, 0);
  const sGeo = SphereGeometry.create(0.46, 32, 24);
  for (let row = 0; row < 4; row++) {
    const metallic = row / 3;
    for (let col = 0; col < 5; col++) {
      const roughness = 0.08 + (col / 4) * 0.9;
      const m = new Mesh(
        sGeo,
        new PbrMaterial({ baseColor: [0.94, 0.73, 0.34, 1.0], metallic, roughness }),
      );
      m.position.set((col - 2) * 1.25, (row - 1.35) * 1.2, 0);
      pbrGroup.add(m);
    }
  }
  const bloomCore = new Mesh(
    TorusGeometry.create(0.65, 0.18, 24, 48),
    new PbrMaterial({
      baseColor: [0.1, 0.1, 0.1, 1],
      emissive: [4.8, 2.0, 0.45],
      metallic: 0.1,
      roughness: 0.25,
    }),
  );
  bloomCore.position.set(3.8, 0.4, 0.7);
  pbrGroup.add(bloomCore);
  pbrScene.add(pbrGroup);

  // =========================================================================
  // Scene 04: O(1) Live GPU Picking Interactive Matrix
  // =========================================================================
  const pickScene = new Scene();
  pickScene.background = [0.038, 0.048, 0.078, 1.0];
  pickScene.environmentIntensity = 0.95;
  pickScene.add(
    new DirectionalLight({
      direction: [0.5, 0.9, 0.45],
      color: [1.0, 0.96, 0.92],
      intensity: 2.4,
      castShadow: false,
    }),
  );
  const pickCam = new PerspectiveCamera(46, aspect, 0.1, 400);
  const PICK_COUNT = 22_500; // 150x150 dense interactive field
  const PICK_SIDE = 150;
  const PICK_HALF = PICK_SIDE * 0.5;
  const pickPool = pickScene.createInstancedPool({
    geometry: BoxGeometry.create(0.55, 0.55, 0.55),
    material: new PbrMaterial({ baseColor: [1, 1, 1, 1], metallic: 0.72, roughness: 0.26 }),
    capacity: PICK_COUNT,
    transformMode: 'trs',
    gpuCulling: true,
  });
  pickPool.setCount(PICK_COUNT);
  const pickBaseColors = new Float32Array(PICK_COUNT * 4);
  pickPool.writeTransforms((t, n, stride) => {
    for (let i = 0; i < n; i++) {
      const x = ((i % PICK_SIDE) - PICK_HALF) * 0.88;
      const z = (Math.floor(i / PICK_SIDE) - PICK_HALF) * 0.88;
      const y = (Math.sin(x * 0.16) + Math.cos(z * 0.16)) * 1.45;
      const o = i * stride;
      t[o] = x;
      t[o + 1] = y;
      t[o + 2] = z;
      t[o + 7] = 1;
      t[o + 8] = t[o + 9] = t[o + 10] = 1;
    }
  });
  pickPool.writeColors((c, n) => {
    for (let i = 0; i < n; i++) {
      const gx = (i % PICK_SIDE) / PICK_SIDE;
      const gz = Math.floor(i / PICK_SIDE) / PICK_SIDE;
      const o = i * 4;
      c[o] = 0.16 + 0.48 * gx;
      c[o + 1] = 0.28 + 0.46 * gz;
      c[o + 2] = 0.85 - 0.35 * gx;
      c[o + 3] = 1.0;
    }
    pickBaseColors.set(c.subarray(0, n * 4));
  });
  pickPool.markDirtyRange(0, PICK_COUNT, DirtyMask.TRANSFORMS | DirtyMask.COLORS);

  const pickHitOrb = new Mesh(
    SphereGeometry.create(0.42, 20, 16),
    new PbrMaterial({
      baseColor: [1, 0.85, 0.2, 1],
      emissive: [4.2, 2.2, 0.3],
      metallic: 0.0,
      roughness: 0.2,
    }),
  );
  pickHitOrb.visible = false;
  pickScene.add(pickHitOrb);

  const pickedSet = new Set<number>();
  const onCanvasClick = async (e: MouseEvent) => {
    if (activeId !== 'live-picking' || !isVisible) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const t0 = performance.now();
    const hit = await renderer.pick(x, y, pickCam);
    const ms = performance.now() - t0;
    if (hit) {
      if (hit.nodeId === pickPool.id) {
        pickedSet.add(hit.instanceId);
        pickPool.writeColors((c) => {
          c.set(pickBaseColors, 0);
          for (const idx of pickedSet) {
            if (idx >= 0 && idx < PICK_COUNT) {
              const o = idx * 4;
              c[o] = 1.0;
              c[o + 1] = 0.22;
              c[o + 2] = 0.72;
              c[o + 3] = 1.0;
            }
          }
        });
        pickPool.markDirtyRange(0, PICK_COUNT, DirtyMask.COLORS);
      }
      pickHitOrb.visible = true;
      pickHitOrb.position.set(hit.worldPosition[0], hit.worldPosition[1], hit.worldPosition[2]);
      callbacks.onPick?.({
        nodeId: hit.nodeId,
        instanceId: hit.instanceId,
        worldPosition: hit.worldPosition,
        ms,
      });
    } else {
      callbacks.onPick?.(null);
    }
  };
  canvas.addEventListener('click', onCanvasClick);

  // =========================================================================
  // Horizontal Transition & Animation Loop State
  // =========================================================================
  let activeId: HeroSceneId = 'wave-100k';
  let pendingId: HeroSceneId | null = null;
  let transDir = 1; // +1 for next, -1 for prev
  let transPhase: 'idle' | 'out' | 'in' = 'idle';
  let transProgress = 0;
  let isVisible = true;
  let uiTimer = 0;
  let activeToneMap: ToneMappingMode = 'aces';

  const applySceneRenderTuning = (id: HeroSceneId) => {
    renderer.setToneMapping(id === 'pbr-studio' ? activeToneMap : 'aces');
    if (id === 'wave-100k') {
      renderer.setMsaa(1);
      renderer.setBloom({ enabled: false });
    } else {
      renderer.setMsaa(4);
      renderer.setBloom({ enabled: true, intensity: id === 'custom-wgsl' ? 0.45 : 0.36 });
    }
  };
  applySceneRenderTuning(activeId);

  renderer.setAnimationLoop((dt, elapsed) => {
    if (!isVisible) return;

    // Smooth mouse parallax damping
    const damp = 1 - Math.exp(-6 * Math.min(dt, 0.05));
    mouseX += (targetMouseX - mouseX) * damp;
    mouseY += (targetMouseY - mouseY) * damp;

    // Advance horizontal camera pan transition (out 150ms -> swap -> in 280ms)
    let panOffset = 0;
    if (transPhase === 'out') {
      transProgress += dt / 0.15;
      const eased = Math.min(transProgress, 1);
      panOffset = -transDir * eased * eased * 14.0;
      if (transProgress >= 1 && pendingId) {
        activeId = pendingId;
        pendingId = null;
        applySceneRenderTuning(activeId);
        transPhase = 'in';
        transProgress = 0;
      }
    } else if (transPhase === 'in') {
      transProgress += dt / 0.28;
      const t = Math.min(transProgress, 1);
      const inv = 1 - t;
      panOffset = transDir * inv * inv * inv * 14.0;
      if (t >= 1) {
        transPhase = 'idle';
        panOffset = 0;
      }
    }

    if (activeId === 'wave-100k') {
      const sinT = elapsed * 1.45;
      wavePool.writeTransforms((buf, n, stride) => {
        for (let i = 0; i < n; i++) {
          const x = waveBaseX[i];
          const z = waveBaseZ[i];
          const y = Math.sin(x * 0.08 + sinT) * Math.cos(z * 0.08 + sinT) * 4.2;
          const a = (elapsed * 0.65 + (x + z) * 0.03) * 0.5;
          const o = i * stride;
          buf[o] = x;
          buf[o + 1] = y;
          buf[o + 2] = z;
          buf[o + 5] = Math.sin(a);
          buf[o + 7] = Math.cos(a);
          buf[o + 8] = buf[o + 9] = buf[o + 10] = 1.0;
        }
      });
      wavePool.markDirtyRange(0, WAVE_COUNT, DirtyMask.TRANSFORMS);
      const sweep = Math.sin(elapsed * 0.25) * 18 + mouseX * 9 + panOffset * 2.4;
      waveCam.position.set(sweep, 18 - mouseY * 3.5, 48 + Math.cos(elapsed * 0.22) * 8);
      waveCam.lookAt([sweep * 0.25, -2.5, -22]);
      renderer.render(waveScene, waveCam);
    } else if (activeId === 'custom-wgsl') {
      const hue = 0.5 + 0.5 * Math.sin(elapsed * 0.7);
      rawMat.setUniform('glowColor', [0.12 + 0.42 * hue, 0.88, 1.0 - 0.2 * hue, 1.0]);
      wgslCam.position.set(0.6 + mouseX * 1.4 + panOffset * 0.5, 2.7 - mouseY * 0.8, 7.2);
      wgslCam.lookAt([0.9, -0.1, 0]);
      renderer.render(wgslScene, wgslCam);
    } else if (activeId === 'pbr-studio') {
      pbrScene.environmentRotation = elapsed * 0.18;
      pbrGroup.rotation.y = Math.sin(elapsed * 0.45) * 0.24;
      bloomCore.rotation.set(elapsed * 0.8, elapsed * 1.1, 0);
      pbrCam.position.set(0.2 + mouseX * 1.8 + panOffset * 0.6, 1.1 - mouseY * 0.9, 9.2);
      pbrCam.lookAt([0.8, -0.3, 0]);
      renderer.render(pbrScene, pbrCam);
    } else {
      pickCam.position.set(mouseX * 4 + panOffset * 1.8, 14.5 - mouseY * 2.2, 26);
      pickCam.lookAt([0, -1, -4]);
      renderer.render(pickScene, pickCam);
    }

    uiTimer += dt;
    if (uiTimer >= 0.35) {
      uiTimer = 0;
      const st = renderer.getFrameStats();
      callbacks.onTelemetry({
        fps: st.fps,
        drawCalls: st.drawCalls,
        totalInstances: st.totalInstances,
        visibleInstances: st.visibleInstances,
        culledRatio: st.culledRatio,
      });
    }
  });

  return {
    switchScene(id, direction) {
      if (id === activeId && transPhase === 'idle') return;
      pendingId = id;
      transDir = direction === 'next' ? 1 : -1;
      transPhase = 'out';
      transProgress = 0;
    },
    setToneMapping(mode) {
      activeToneMap = mode;
      if (activeId === 'pbr-studio') {
        renderer.setToneMapping(mode);
      }
    },
    setVisible(v) {
      isVisible = v;
    },
    dispose() {
      window.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('click', onCanvasClick);
      renderer.dispose();
    },
  };
}
