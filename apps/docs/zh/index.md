---
layout: home

hero:
  name: gpujs
  text: 现代 WebGPU 驱动的 3D 渲染引擎
  tagline: Rust + wgpu 高性能核心，零运行时依赖 TypeScript SDK，开箱即享 10 万级 GPU-Driven 实例化、Reverse-Z 深度、HDR 物理后处理、双轨拾取，以及面向移动端的隔离式 28 KB 懒加载 WebGL2 兼容后端。
  image:
    src: /favicon.svg
    alt: gpujs logo
  actions:
    - theme: brand
      text: 快速开始 →
      link: /zh/guide/quick-start
    - theme: alt
      text: 核心 API 速查
      link: /zh/reference/api
    - theme: alt
      text: 在线演示台
      link: https://gpujs.org/playground/?demo=pbr&lang=zh

features:
  - icon: ⚡
    title: 10 万级 GPU-Driven 实例化
    details: 基于 WASM 线性内存零拷贝写入与 48B 紧凑 TRS 布局（上传带宽 4.8 MB/帧 vs 6.4 MB/帧），由 Compute Shader 并行执行 6 平面视锥剔除（实测剔除 70%，绘制 30,012 / 100,000）与单次 Indirect Draw。
  - icon: 🎯
    title: Reverse-Z 浮点深度与 5-Pass HDR 管线
    details: 原生 Depth32Float Reverse-Z [1, 0] 彻底消除大场景远距 Z-Fighting；内置声明式 5-Pass HDR Render Graph、Reverse-Z PCF 软阴影、动态 4×/1× MSAA、6 级 Karis Mipmap Bloom 与 ACES / AgX 色调映射。
  - icon: ✨
    title: 物理 PBR、Compute IBL 与原生 glTF 2.0
    details: 完整实现 Cook-Torrance 微表面 PBR、GPU Compute Split-Sum HDR IBL 预计算，以及 Rust 侧原生 .glb 与 .hdr 二进制解码，大幅降低 JS 堆内存与 GC 抖动。
  - icon: 🧲
    title: 双轨高精度拾取（SAH BVH + GPU ID-Buffer）
    details: CPU 侧 8-Bin SAH BVH 同步光线求交（5 万面耗时 < 0.5 ms），GPU 侧 Rgba32Uint ID-Buffer O(1) 异步点选与 Shift+拖拽矩形框选，精确还原世界坐标与实例索引。
  - icon: 🎨
    title: 双模式自定义 WGSL 着色器
    details: 支持 Raw WGSL 全管线编写与 PBR-Hook 轻量扩展双模式；顶点位移钩子自动同步注入阴影深度管线，内置非破坏性编译错误隔离与精确行号定位。
  - icon: 📦
    title: 零依赖 WASM 核心 + 隔离式 WebGL2 兼容
    details: 0 外部运行时依赖；完整 WebGPU 核心仅 328.7 KB Brotli-11（418.7 KB gzip-9）。不支持 WebGPU 的移动端自动跳过 .wasm 下载，按需懒加载 28.2 KB gzip 纯 TS WebGL2 后端（WebGPU 浏览器 0 KB 开销）。
---

## 极速安装

::: code-group
```bash [npm]
npm install @gpujs-org/core
```
```bash [pnpm]
pnpm add @gpujs-org/core
```
```bash [bun]
bun add @gpujs-org/core
```
:::

## 20 行代码点亮第一个 PBR 场景

```ts
import {
  BoxGeometry,
  DirectionalLight,
  Mesh,
  OrbitControls,
  PbrMaterial,
  PerspectiveCamera,
  Scene,
  WebGPURenderer,
} from '@gpujs-org/core';

const canvas = document.querySelector<HTMLCanvasElement>('#app')!;
const renderer = await WebGPURenderer.create(canvas, { msaa: 4, toneMapping: 'aces' });
const scene = new Scene();
const camera = new PerspectiveCamera(50, canvas.clientWidth / canvas.clientHeight, 0.05, 50_000);
camera.position.set(3, 2.5, 4);

const controls = new OrbitControls(camera, canvas, { target: [0, 0.5, 0] });
const cube = new Mesh(BoxGeometry.create(1, 1, 1), new PbrMaterial({ baseColor: [0.9, 0.65, 0.25, 1], metallic: 0.85, roughness: 0.25 }));
cube.position.y = 0.5;
scene.add(cube, new DirectionalLight({ direction: [4, 7, 5], intensity: 3.0, castShadow: true }));

renderer.setAnimationLoop((dt) => {
  cube.rotateY(dt * 0.8);
  controls.update(dt);
  renderer.render(scene, camera);
});
```

- **零基础入门 3D 开发？** 强烈推荐先阅读 6 课通关专题 **[零基础 3D 必修](/zh/fundamentals/01-3d-math-and-transforms)**，从零打通 3D 空间、Reverse-Z、PBR/HDR、GPU-Driven 剔除、双轨拾取，彻底看懂全部文档与 `gpujs` 架构演进过程。
- 前往 [5 分钟快速上手](/zh/guide/quick-start) 构建包含地面软阴影与相机交互的完整项目。
- 直接打开 [在线演示台（PBR 展台）](https://gpujs.org/playground/?demo=pbr&lang=zh) 或 [10 万实例压测](https://gpujs.org/playground/?demo=benchmark&lang=zh) 体验实时帧率。
- 深入阅读 [核心概念](/zh/concepts/coordinates-reverse-z)、[WebGL2 兼容与移动端适配](/zh/concepts/webgl2-compatibility) 与 [底层架构总览](/zh/reference/architecture)。
