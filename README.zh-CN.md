<div align="center">

<img src="./docs/assets/logo.svg" alt="gpujs logo" width="96" height="96" />

# gpujs

**基于 Rust、`wgpu` 与 WebGPU 的下一代 GPU-Driven 现代 3D 渲染引擎**

[![CI](https://github.com/mojing-org/gpujs/actions/workflows/ci.yml/badge.svg)](https://github.com/mojing-org/gpujs/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@gpujs-org/core.svg)](https://www.npmjs.com/package/@gpujs-org/core)
[![Rust 内核: mojing](https://img.shields.io/crates/v/mojing.svg?label=mojing%20core)](https://crates.io/crates/mojing)
[![License](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg)](./LICENSE-MIT)
[![Rust](https://img.shields.io/badge/Rust-2024%20%7C%20wgpu-orange.svg)](https://wgpu.rs/)
[![WebGPU](https://img.shields.io/badge/WebGPU-WASM%20418.7%20KB%20gzip%20%7C%20328.3%20KB%20br-brightgreen.svg)](#体积与分发指标)
[![WebGL2 兼容](https://img.shields.io/badge/WebGL2%20兼容-28.2%20KB%20gzip%20按需懒加载-7c3aed.svg)](#浏览器支持与隔离式-webgl2-兼容后端)
[![TypeScript](https://img.shields.io/badge/TypeScript-零运行时依赖-3178c6.svg)](#安装方式)

[English](./README.md) | **简体中文** | [独立 Rust 内核（`mojing`）](https://github.com/mojing-org/mojing) | [官方网站（`gpujs.org`）](https://gpujs.org) | [中文开发文档](https://gpujs.org/docs/zh/) | [在线演示台](https://gpujs.org/playground/?lang=zh)

</div>

---

<p align="center">
  <img src="./docs/assets/pbr-gltf-helmet.png" alt="gpujs PBR、HDR IBL、PCF 软阴影、4x MSAA、多级泛光与 glTF 2.0 DamagedHelmet" width="960" />
  <br />
  <em>Khronos <code>DamagedHelmet.glb</code> 在 Rust/WASM 内原生解码 —— Cook-Torrance PBR、Compute HDR IBL、Reverse-Z PCF 软阴影、4× MSAA、6 级 Karis Bloom 与 ACES 色调映射，稳定 60 FPS。</em>
</p>

## 简介

**gpujs** 是一款面向开源社区的通用现代 3D 渲染引擎，将贴近 Three.js 的直观 TypeScript 开发心智模型（`Scene`、`Camera`、`Mesh`、`Material`、`OrbitControls`）与独立开源的 [**Mojing（《墨经》）**](https://github.com/mojing-org/mojing) **GPU-Driven Rust + `wgpu` 渲染内核**（[`crates.io/crates/mojing`](https://crates.io/crates/mojing)）融为一体。

底层内核取名自公元前 4 世纪战国时期的 **《墨经·经下》**——人类历史上最早系统记载小孔成像、本影半影与平面/曲面镜反射的光学几何典籍。`Mojing` 内核在 [`mojing-org/mojing`](https://github.com/mojing-org/mojing) 支撑**桌面原生（Metal / Vulkan / DX12）**，在 `gpujs` 支撑**浏览器 WebGPU（WASM）**，原生内置 Reverse-Z 深度精度、Compute Shader 视锥剔除与间接绘制、WASM 线性内存零拷贝实例化、声明式 HDR Render Graph、CPU/GPU 双轨拾取以及双模式自定义 WGSL 着色器。

---

## 核心特性

- **GPU-Driven 实例化与间接绘制（Indirect Draw）**
  - `InstancedPool` 将紧凑的 TRS 变换（`48 字节/实例`）直接零拷贝写入 `WebAssembly.Memory` 线性内存，并在 `memory.grow()` 扩容时自动安全重绑定视图。
  - GPU Compute Shader 执行 6 平面 Reverse-Z 视锥剔除，原子聚合可见实例并仅用单次 `draw_indexed_indirect` 绘制十万级动态物体。
- **物理渲染（PBR）与声明式 HDR Render Graph**
  - Cook-Torrance GGX 金属/粗糙度 PBR 材质，支持方向光、点光源与聚光灯。
  - GPU Compute HDR IBL 管线，从 Radiance `.hdr` 实时生成漫反射 Irradiance 立方体贴图、镜面预滤波 Mip 链与 BRDF LUT。
  - 右手 Y-up 坐标系 + **Reverse-Z `[1, 0]`**（`Depth32Float`），在 `0.05..50,000+` 超大景深范围彻底消除 Z-Fighting。
  - 声明式多 Pass Render Graph：纹素吸附的 Reverse-Z 旋转 Poisson PCF 软阴影（同时支持实例化阴影剔除）、4×/1× MSAA、6 级 Karis Average 防闪烁 Mipmap Bloom，以及可切换的 **ACES Filmic / AgX / 线性直出**色调映射。
- **Rust 原生资产管线**
  - 在 Rust/WASM 内原生解析二进制 glTF 2.0（`.glb`）、Radiance `.hdr` 及 PNG/JPEG/WebP 纹理，并由 GPU Compute 自动生成纹理 Mipmap。
- **双轨拾取系统（CPU SAH BVH + O(1) GPU ID-Buffer）**
  - **CPU 轨道**：按几何体懒构建的缓存友好 8-bin 扁平 SAH BVH（5 万三角面查询 `< 0.5 ms`），同步返回精确世界交点、三角面索引、重心插值法线与 UV。
  - **GPU 轨道**：按需离屏 `Rgba32Uint`（打包 `nodeId`、`instanceId` 与 IEEE-754 Reverse-Z 深度位）渲染通道，支持 10 万级实例 O(1) 单点拾取 `pick(x, y)`（含世界坐标反投影）与矩形框选 `pickRect(x, y, w, h)`。
- **双模式 `CustomShaderMaterial`（Raw WGSL 与 PBR 钩子）**
  - **Raw WGSL 模式（`mode: 'raw'`）**：编写完整自定义顶点/片元 WGSL 着色器，自动注入相机、物体变换、时间与动态 Uniform 绑定。
  - **PBR 钩子模式（`mode: 'pbr-hook'`）**：仅需数行 `hook_vertex` / `hook_fragment` 即可实现顶点形变或材质覆写，自动继承完整 PBR 光照、HDR IBL、Bloom 以及**同步形变的 PCF 软阴影**。
  - 在 `push_error_scope(Validation)` 内编译校验，语法错误直接转化为带行号的结构化 `GpuJsError('SHADER_COMPILATION_ERROR')`，绝不破坏或中断现有渲染管线。
- **物理隔离的懒加载 WebGL2 兼容后端（`ADR-011`）**
  - 在下载 `.wasm` 前执行轻量 **Pre-WASM 能力预探测**：当移动端 WebView、Android/HarmonyOS 设备或旧浏览器无 WebGPU 适配器时，完全跳过 `~1 MB` `.wasm` 下载，仅按需懒加载 **`28.2 KB` gzip（`23.8 KB` Brotli）** 纯 TypeScript WebGL2 兼容后端。
  - WebGPU 浏览器下载量为 **`0 KB`**，Rust 内核保持 100% 纯 WebGPU/Native；完整支持 `fallback: 'webgl2' | 'none'`、`backend: 'auto' | 'webgpu' | 'webgl2'`、`renderer.backend` 以及 `CustomShaderMaterial` 可选 `vertexGlsl` / `fragmentGlsl`。
- **零外部运行时依赖的 TypeScript SDK**
  - 二进制批处理 Command Buffer（每帧仅 1 次 JS→WASM 跨界提交）、阻尼 `OrbitControls`、结构化 `GpuJsError` 错误码与 `FinalizationRegistry` 兜底回收。

---

## 效果展示

<table>
  <tr>
    <td align="center" width="50%">
      <img src="./docs/assets/gpu-culling-100k.png" alt="10 万动态 PBR 立方体 GPU 计算视锥剔除与冻结视锥观察" />
      <br />
      <strong>10 万动态实例 GPU 视锥剔除</strong><br />
      <sub>冻结视锥视角清晰展示被 GPU 剔除的视锥切面、单次间接绘制及实时 <code>reserve(200k)</code> 扩容，稳定 60 FPS。</sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/assets/benchmark-arena-zh.png" alt="gpujs 与 Three.js WebGL / WebGPU 同场性能对比记分板" />
      <br />
      <strong>Three.js 同场公平性能对比台</strong><br />
      <sub>同场景横向对比 <code>gpujs</code>、Three.js WebGL 与 Three.js WebGPU，支持成绩锁定、一键连跑与 Markdown 导出。</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="./docs/assets/dual-picking-100k.png" alt="10 万立方体 GPU 单点拾取、矩形框选与 CPU BVH 法线求交" />
      <br />
      <strong>双轨拾取（10 万 GPU 框选 + CPU BVH）</strong><br />
      <sub>O(1) 点击 <code>pick()</code>（金色交点球）、Shift+拖拽 <code>pickRect()</code> 高亮框选，以及 <code>0.10 ms</code> CPU BVH 精确法线求交。</sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/assets/custom-wgsl-shaders.png" alt="Raw WGSL 菲涅尔全息球与 PBR 钩子波浪及同步形变软阴影" />
      <br />
      <strong>双模式自定义 WGSL 材质</strong><br />
      <sub>左侧为 Raw WGSL 菲涅尔全息能量球，右侧为 PBR 钩子金属波浪及实时同步形变的 PCF 软阴影。</sub>
    </td>
  </tr>
</table>

---

## 性能实测与体积极限

### 跨引擎性能对比（100,000 动态 PBR 立方体）

测试环境：Apple Silicon + Chrome WebGPU（`1675×1072px`，60 Hz VSync，公平基准对齐：`1× MSAA`、关闭 Bloom、纯色背景，完全一致的 `0.5³` 立方体几何体、PBR 材质、`mulberry32(42)` 确定性布局、波浪方程与相机轨迹，跳过首 1 秒预热）：

| 引擎 | Avg FPS | 1% 最低帧 | CPU 总耗时（更新 / 提交） | 实际绘制实例（GPU 剔除率） | 每帧上传带宽 | CPU 耗时倍率 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **`gpujs`（WebGPU + GPU 剔除）** | **59.9** | 56.5 | **`3.95 ms`**（`3.5 / 0.4`） | **`30,012`（`70%`）** | **`4.8 MB`** | **基准（`1.0×`）** |
| Three.js（`WebGLRenderer`） | 59.9 | **56.8** | `4.85 ms`（`4.4 / 0.4`） | `100,000`（`0%`） | `6.4 MB` | `慢 1.2×` |
| Three.js（`WebGPURenderer`） | 59.9 | 56.5 | `4.35 ms`（`3.9 / 0.5`） | `100,000`（`0%`） | `6.4 MB` | `慢 1.1×` |

> **数据解读说明：**
> - 在 60 Hz VSync 下，三者对 10 万个 12 面简易立方体均可在 `16.67 ms` 内完成，因此帧率均封顶在 `~60 FPS`。
> - **`70%` GPU 视锥剔除（实际绘制 `30,012` vs `100,000`）** 将 GPU 顶点着色工作量降低了 **3.3 倍**（`36 万` vs `120 万` 三角面）。在真实中高模场景、开启阴影或移动端 GPU 下，会直接转化为数倍帧率优势与显著功耗下降。
> - **紧凑 TRS 上传（`4.8 MB` vs `6.4 MB/帧`）** 减少 **25%** 的 CPU→GPU 传输带宽（60 FPS 下 `288 MB/s` vs `384 MB/s`）。
> - 本基准中三者均在 JS 主线程运行相同的 10 万次 `Math.sin`/`Math.cos` 波浪循环（约占 `~2.6 ms` 共同数学耗时）；扣除共同数学计算后，`gpujs` 的零拷贝 TRS 写入比 `mat4` 矩阵组装快约 **2 倍**。

### 体积与分发指标

| 指标 | 实测数据 | 说明 |
| :--- | :--- | :--- |
| **核心 `.wasm`（原始）** | `1,053.7 KB` | 开启 `lto = true`、`opt-level = "z"`、`simd128`、编译期 WGSL 压缩与 `wasm-opt -Oz --converge` |
| **核心 `.wasm`（`gzip -9`）** | **`418.7 KB`** | 宪法上限 `< 500 KB`；完整包含 PBR、Compute IBL、glTF 2.0、HDR/PNG/JPEG/WebP、阴影、Bloom、BVH、拾取与自定义 WGSL |
| **核心 `.wasm`（`Brotli -11`）** | **`328.3 KB`** | 现代 CDN（GitHub Pages / Cloudflare / Vercel）实际网络传输体积 |
| **懒加载 WebGL2 分包（`gzip -9` / `Brotli -11`）** | **`28.2 KB` / `23.8 KB`** | 宪法上限 `< 60 KB`；**WebGPU 浏览器 `0 KB` 下载**；移动端降级时直接跳过 `.wasm` 下载 |
| **TypeScript SDK（`packages/gpujs`）** | `130.0 KB` ESM（`29.4 KB` gzip） | **零运行时 npm 依赖**；由 CI `npm run check:budgets` 与 `npm run publish:check` 自动把关 |
| **CPU SAH BVH 光线求交** | `< 0.5 ms`（51,200 三角面） | Playground 圆环模型实测平均 `0.10 ms` |

---

## 快速上手

### 浏览器支持与隔离式 WebGL2 兼容后端

`gpujs` 在支持 WebGPU 的环境默认运行完整 **Rust/WASM WebGPU 核心**，并在不支持 WebGPU 或无法获取适配器的移动端设备、内置 WebView 与旧浏览器上自动懒加载隔离式 **`28.2 KB` gzip WebGL2 兼容后端**（详见 [WebGL2 兼容与移动端适配指南](https://gpujs.org/docs/zh/concepts/webgl2-compatibility.html)）：

- **WebGPU 主路径（WebGL2 下载量 `0 KB`）**：Chrome / Edge 113+、Safari 18+ / 26+（macOS / iOS / visionOS）、Firefox 141+ / Nightly。
- **自动懒加载 WebGL2 降级（默认 `fallback: 'webgl2'`）**：未开放 WebGPU 适配器的 Android / HarmonyOS 浏览器、旧版 iOS / Safari、Firefox 及 App 内置 WebView，降级时完全跳过 `.wasm` 下载。
- **严格纯 WebGPU 模式与调试**：传入 `fallback: 'none'` 可禁止降级并抛出结构化 `GpuJsError('WEBGPU_UNAVAILABLE' | 'ADAPTER_NOT_FOUND')`；传入 `backend: 'webgl2'`（或在演示台 URL 追加 `?backend=webgl2`）可在桌面端直接强制测试兼容后端。

### 安装方式

```bash
npm install @gpujs-org/core
# 或：pnpm add @gpujs-org/core / bun add @gpujs-org/core
```

> **Vite 用户提示**：建议在 `vite.config.ts` 中添加 `optimizeDeps: { exclude: ['@gpujs-org/core'] }`，确保开发模式下 `.wasm` 相对路径加载正常。

### 最小可运行示例（PBR + 软阴影 + 泛光 + 轨道控制器）

```ts
import {
  BoxGeometry,
  DirectionalLight,
  Mesh,
  OrbitControls,
  PbrMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  WebGPURenderer,
} from '@gpujs-org/core';

const canvas = document.getElementById('canvas') as HTMLCanvasElement;
const renderer = await WebGPURenderer.create(canvas, { autoResize: true });

renderer.setMsaa(4);
renderer.setToneMapping('aces');
renderer.setBloom({ enabled: true, intensity: 0.35 });

const scene = new Scene();
scene.background = { type: 'skybox', blur: 0.3, intensity: 0.9 };

const camera = new PerspectiveCamera(45, canvas.width / canvas.height, 0.05, 50_000);
camera.position.set(0, 2.5, 6);
const controls = new OrbitControls(camera, canvas, { target: [0, 0, 0] });

scene.add(
  new DirectionalLight({
    direction: [0.5, 0.85, 0.4],
    intensity: 2.6,
    castShadow: true,
    shadowMapSize: 2048,
  }),
);

const ground = new Mesh(
  PlaneGeometry.create(20, 20, 1, 1),
  new PbrMaterial({ baseColor: [0.7, 0.72, 0.76, 1], roughness: 0.85, cullMode: 'none' }),
);
ground.position.set(0, -1, 0);
ground.rotation.set(-Math.PI / 2, 0, 0);
ground.castShadow = false;
scene.add(ground);

const cube = new Mesh(
  BoxGeometry.create(1.2, 1.2, 1.2),
  new PbrMaterial({ baseColor: [0.92, 0.72, 0.34, 1], metallic: 0.85, roughness: 0.2 }),
);
scene.add(cube);

renderer.setAnimationLoop((dt, elapsed) => {
  cube.rotation.set(elapsed * 0.5, elapsed * 0.8, 0);
  controls.update(dt);
  renderer.render(scene, camera);
});
```

### 进阶用法示例

<details>
<summary><strong>10 万级零拷贝 GPU-Driven 实例化（InstancedPool）</strong></summary>

```ts
import { BoxGeometry, DirtyMask, PbrMaterial } from '@gpujs-org/core';

const pool = scene.createInstancedPool({
  geometry: BoxGeometry.create(0.5, 0.5, 0.5),
  material: new PbrMaterial({ metallic: 0.72, roughness: 0.28 }),
  capacity: 100_000,
  transformMode: 'trs',
  gpuCulling: true,
});
pool.setCount(100_000);

// 直接零拷贝写入 WASM 线性内存（每实例 12 个 f32：position、quaternion、scale）
pool.writeTransforms((buf, count, stride) => {
  for (let i = 0; i < count; i++) {
    const o = i * stride;
    buf[o] = (i % 316) * 0.92;
    buf[o + 1] = 0;
    buf[o + 2] = Math.floor(i / 316) * 0.92;
    buf[o + 7] = 1; // 单位四元数 w
    buf[o + 8] = buf[o + 9] = buf[o + 10] = 1; // scale
  }
});
pool.markDirtyRange(0, 100_000, DirtyMask.TRANSFORMS);
```

</details>

<details>
<summary><strong>加载 glTF 2.0 模型与 HDR 环境光</strong></summary>

```ts
await scene.setEnvironmentHDR('/studio.hdr');
const helmet = await scene.loadGLB('/DamagedHelmet.glb');
```

</details>

<details>
<summary><strong>双轨拾取（GPU ID-Buffer + CPU SAH BVH）</strong></summary>

```ts
// O(1) GPU 单像素拾取（附带 Reverse-Z 还原的精确世界坐标）
const hit = await renderer.pick(cssX, cssY, camera);
// -> { nodeId, instanceId, worldPosition: [x, y, z] } | null

// O(1) GPU 矩形框选（自动去重）
const hits = await renderer.pickRect(x, y, width, height, camera);
// -> Array<{ nodeId, instanceId }>

// 同步 CPU SAH BVH 光线求交（含重心插值法线与 UV）
const ray = camera.screenPointToRay(cssX, cssY, cssWidth, cssHeight);
const intersections = scene.raycast(ray, { maxDistance: 500 });
// -> Array<{ nodeId, distance, point, normal, uv, triangleIndex }>
```

</details>

<details>
<summary><strong>双模式自定义 WGSL 材质（PBR 钩子 + 同步形变软阴影）</strong></summary>

```ts
import { CustomShaderMaterial, Mesh, PlaneGeometry } from '@gpujs-org/core';

const waveMat = new CustomShaderMaterial({
  mode: 'pbr-hook',
  vertexHookWgsl: `
    fn hook_vertex(v: PbrHookVertexInput) -> vec3<f32> {
      let w = sin(v.position.x * 2.1 + v.time * 2.2) * cos(v.position.y * 2.1 - v.time * 1.6);
      return vec3<f32>(0.0, 0.0, w * custom[0].x);
    }
  `,
  baseColor: [0.22, 0.48, 0.92, 1.0],
  metallic: 0.88,
  roughness: 0.22,
  uniforms: { params: [0.42, 0, 0, 0] },
});

// 在 WebGPU 校验作用域内非破坏性编译；语法错误抛出 GpuJsError('SHADER_COMPILATION_ERROR')
await renderer.compileCustomMaterial(waveMat);
const waveSheet = new Mesh(PlaneGeometry.create(3.4, 3.4, 56, 56), waveMat);
scene.add(waveSheet);
```

</details>

---

## 整体架构

```text
TypeScript SDK (packages/gpujs — 零运行时依赖)
 ├── Scene / Mesh / Material / Light / Camera ──► 二进制 Command Buffer（每帧 1 次 FFI 提交）
 └── InstancedPool（Float32Array 视图）       ──► 零拷贝 WebAssembly.Memory 线性内存直写
                                                       │
                                                       ▼
Mojing Rust 核心引擎 (crates.io/crates/mojing — wgpu + glam + SlotMap)
 ├── 场景图（扁平拓扑排序 + 按需 SAH BVH 缓存）
 ├── 资产管线（glTF 2.0、Radiance HDR、PNG/JPEG/WebP、Compute IBL 与 Mipmap 生成）
 └── 声明式 Render Graph：
       ShadowMapPass（Reverse-Z PCF 软阴影 + 实例化独立剔除）
         ──► ComputeCullingPass（6 平面包围球剔除 -> Indirect Draw 参数）
         ──► MainHdrPass（Rgba16Float + 4x/1x MSAA + PBR / Raw 与 Hook WGSL）
         ──► BloomPass（6 级 13-tap Karis 降采样 + 9-tap Tent 加法升采样）
         ──► ToneMapCompositePass（ACES / AgX / 线性 + Swapchain sRGB 保护）
       按需通道：GpuPickingPass（Rgba32Uint ID + Reverse-Z 深度位打包）
```

### 仓库目录结构

```text
gpujs/
├── crates/
│   └── gpujs-wasm/        # wasm-bindgen WebGPU 桥接层（直接依赖 crates.io 上的 mojing）
├── packages/
│   └── gpujs/             # 零运行时依赖的 TypeScript SDK（@gpujs-org/core）与懒加载 WebGL2
├── apps/
│   ├── playground/        # 含 6 大演示场景的交互式 WebGPU 演示台（支持中英文切换）
│   ├── website/           # 官方网站（https://gpujs.org/）
│   └── docs/              # 中英双语 VitePress 开发文档
├── docs/
│   ├── architecture-adr.md
│   ├── strategy-and-roadmap.md
│   ├── assets/            # 实机演示截图
│   └── briefings/         # 历史里程碑技术简报存档
└── scripts/
    └── build-wasm.mjs     # wasm-pack + wasm-opt -Oz 构建脚本与 gzip 体积预算检查
```

---

## 从源码构建与测试

### 环境依赖

- **Rust**（stable，edition 2024）并安装 `wasm32-unknown-unknown` 目标：
  ```bash
  rustup target add wasm32-unknown-unknown
  cargo install wasm-pack
  ```
- **Binaryen `wasm-opt`**（可选但强烈推荐用于 `-Oz` 压缩，如 `brew install binaryen`）
- **Node.js 20+**（已在 Node 22 下验证 `npm`、`pnpm`、`bun`）

### 构建与运行

```bash
# 1. 安装前端工作区依赖
npm install

# 2. 编译 WASM 内核、TypeScript SDK 与 Playground
npm run build:wasm
npm run build:sdk
npm run build:playground

# 3. 启动交互式 WebGPU 演示台（含 6 个 Demo，支持中文/英文切换）
npm run dev

# 4. 原生桌面窗口演示（Metal / Vulkan / DX12）请前往独立 Rust 核心仓库 mojing-org/mojing：
#    cargo run -p mojing-native --example desktop_demo
```

### 运行测试套件与 CI 质量门禁

```bash
# 1. WASM 桥接层 Rust 单元测试（直接从 crates.io 解析 mojing）
cargo test --workspace --lib

# 2. TypeScript 严格类型检查与全部 JS / 文档 / 工程工具测试套件
npm run typecheck
npm run test:all

# 3. 宪法体积预算（WASM < 500 KB gzip、WebGL2 < 60 KB gzip）、0 KB 隔离性与版本一致校验
npm run check:budgets

# 4. 真实 npm 压缩包打包 + 隔离消费端 TypeScript & Vite 6 冒烟验证
npm run publish:check
```

> 全部 52 个 Rust 内核单元测试与 7 组无头 Golden Image 像素级视觉回归测试位于独立仓库 [`mojing-org/mojing`](https://github.com/mojing-org/mojing)（`cargo test --workspace`）。

---

## 技术文档、社区与深度简报

- **在线开发者文档**：[简体中文文档（`gpujs.org/docs/zh/`）](https://gpujs.org/docs/zh/) · [English Docs（`gpujs.org/docs/`）](https://gpujs.org/docs/)
- **零基础 3D 必修**：[简体中文专题](https://gpujs.org/docs/zh/fundamentals/3d-math-and-transforms.html) · [3D Fundamentals (EN)](https://gpujs.org/docs/fundamentals/3d-math-and-transforms.html)
- **WebGL2 兼容与移动端指南**：[简体中文](https://gpujs.org/docs/zh/concepts/webgl2-compatibility.html) · [English](https://gpujs.org/docs/concepts/webgl2-compatibility.html)
- **开源协作与安全**：[贡献指南（`CONTRIBUTING.md`）](./CONTRIBUTING.md) · [安全策略（`SECURITY.md`）](./SECURITY.md) · [更新日志（`CHANGELOG.md`）](./packages/gpujs/CHANGELOG.md)
- [架构决策记录（`docs/architecture-adr.md`）](./docs/architecture-adr.md)
- [产品战略与路线图（`docs/strategy-and-roadmap.md`）](./docs/strategy-and-roadmap.md)
- **WebGPU 深度技术简报**（在线阅读：[简体中文](https://gpujs.org/docs/zh/reference/briefings.html) · [English](https://gpujs.org/docs/reference/briefings.html)）：
  - [wgpu 资源模型与 Reverse-Z](https://gpujs.org/docs/zh/briefings/wgpu-and-reverse-z.html)
  - [WGSL PBR 与 Compute HDR IBL](https://gpujs.org/docs/zh/briefings/wgsl-pbr-and-ibl-compute.html)
  - [GPU-Driven Compute 视锥剔除与 Indirect Draw](https://gpujs.org/docs/zh/briefings/gpu-driven-culling-indirect.html)
  - [声明式 Render Graph、Reverse-Z PCF 阴影与 Karis Bloom](https://gpujs.org/docs/zh/briefings/render-graph-shadows-bloom.html)
  - [双轨拾取（SAH BVH + GPU ID-Buffer）与自定义 WGSL](https://gpujs.org/docs/zh/briefings/dual-picking-and-custom-wgsl.html)
  - [WASM 体积预算控制与多包管理器分发](https://gpujs.org/docs/zh/briefings/wasm-perf-and-release.html)

---

## 路线图

- **v0.1.1（当前版本）**：Cook-Torrance PBR、Compute HDR IBL、glTF 2.0、10 万+ GPU-Driven 实例化、声明式 Render Graph、Reverse-Z PCF 软阴影、4× MSAA、Karis Mipmap Bloom、ACES/AgX 色调映射、双轨拾取、双模式自定义 WGSL、`OrbitControls`、隔离式懒加载 WebGL2 移动端兼容后端与 6 场景交互式演示台。
- **v0.2（规划中）**：开放一等公民 Compute Shader API（StorageBuffer 与 RenderPass 零拷贝互通，支持 GPU 粒子与物理模拟）、原生 GPU Radix Sort 3D Gaussian Splatting（3DGS）、百万级点云渲染、声明式节点材质系统原型。
- **v0.3（规划中）**：工业 CAD 与数字孪生增强 —— Meshlet 与层次 LOD、实时剖切平面、高质量线框与边缘轮廓渲染、可选 `OffscreenCanvas` Web Worker 多线程模式、React/Vue 生态封装包。

---

## 开源协议

本项目采用以下任一协议双重授权，由使用者自行选择：

- Apache License, Version 2.0（[LICENSE-APACHE](./LICENSE-APACHE)）
- MIT License（[LICENSE-MIT](./LICENSE-MIT)）
