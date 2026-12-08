import { defineConfig } from 'vitepress';

export default defineConfig({
  base: '/docs/',
  title: 'gpujs',
  description: 'Modern GPU-driven 3D rendering engine for WebGPU & Native, powered by Rust and wgpu.',
  appearance: 'dark',
  lastUpdated: true,
  cleanUrls: false,
  head: [
    ['link', { rel: 'icon', href: '/docs/favicon.svg', type: 'image/svg+xml' }],
    ['link', { rel: 'icon', href: '/docs/favicon.ico', sizes: 'any' }],
    ['link', { rel: 'apple-touch-icon', href: '/docs/apple-touch-icon.png' }],
  ],
  themeConfig: {
    logo: '/favicon.svg',
    siteTitle: 'gpujs',
    search: {
      provider: 'local',
    },
    socialLinks: [{ icon: 'github', link: 'https://github.com/gpujs-org/gpujs' }],
  },
  locales: {
    root: {
      label: 'English',
      lang: 'en-US',
      title: 'gpujs Docs',
      description: 'Developer documentation, tutorials, and API reference for @gpujs-org/core.',
      themeConfig: {
        nav: [
          { text: 'Guide', link: '/guide/introduction', activeMatch: '/guide/' },
          { text: '3D Fundamentals', link: '/fundamentals/01-3d-math-and-transforms', activeMatch: '/fundamentals/' },
          { text: 'Concepts', link: '/concepts/coordinates-reverse-z', activeMatch: '/concepts/' },
          { text: 'Tutorials', link: '/tutorials/gltf-and-hdr', activeMatch: '/tutorials/' },
          { text: 'API Reference', link: '/reference/api', activeMatch: '/reference/' },
          { text: 'Playground', link: 'https://gpujs.org/playground/', target: '_self' },
          { text: 'Home', link: 'https://gpujs.org/', target: '_self' },
        ],
        sidebar: [
          {
            text: 'Getting Started',
            items: [
              { text: 'Introduction', link: '/guide/introduction' },
              { text: 'Installation & Setup', link: '/guide/installation' },
              { text: 'Quick Start (5 Min)', link: '/guide/quick-start' },
            ],
          },
          {
            text: '3D Fundamentals (Zero to One)',
            items: [
              { text: '01 · 3D Space, Math & MVP', link: '/fundamentals/01-3d-math-and-transforms' },
              { text: '02 · GPU Pipeline & Reverse-Z', link: '/fundamentals/02-gpu-pipeline-and-depth' },
              { text: '03 · Lighting, PBR & HDR Graph', link: '/fundamentals/03-lighting-pbr-and-hdr' },
              { text: '04 · WebGPU, WGSL & GPU-Driven', link: '/fundamentals/04-webgpu-wgsl-and-gpu-driven' },
              { text: '05 · Raycasting, BVH & Picking', link: '/fundamentals/05-raycasting-bvh-and-picking' },
              { text: '06 · Inside the Creation of gpujs', link: '/fundamentals/06-how-gpujs-was-built' },
            ],
          },
          {
            text: 'Core Concepts',
            items: [
              { text: 'Coordinates & Reverse-Z', link: '/concepts/coordinates-reverse-z' },
              { text: 'Scene Graph & Lifecycle', link: '/concepts/scene-and-lifecycle' },
              { text: 'Geometry, Materials & Textures', link: '/concepts/geometry-materials-textures' },
              { text: 'Lighting, HDR IBL & Transparency', link: '/concepts/lighting-ibl-transparency' },
              { text: 'Render Graph, Shadows & Post-FX', link: '/concepts/render-graph-shadows-post' },
              { text: 'WebGL2 Compatibility & Mobile', link: '/concepts/webgl2-compatibility' },
            ],
          },
          {
            text: 'Tutorials',
            items: [
              { text: 'Loading glTF 2.0 & HDR', link: '/tutorials/gltf-and-hdr' },
              { text: '100k GPU-Driven Instancing', link: '/tutorials/instancing-100k' },
              { text: 'Dual-Track Picking (BVH + GPU)', link: '/tutorials/dual-picking' },
              { text: 'Custom WGSL Shaders', link: '/tutorials/custom-wgsl' },
              { text: 'OrbitControls & Error Handling', link: '/tutorials/controls-and-errors' },
            ],
          },
          {
            text: 'Reference & Architecture',
            items: [
              { text: 'API Reference', link: '/reference/api' },
              { text: 'Engine Architecture', link: '/reference/architecture' },
              { text: 'Engineering Briefings', link: '/reference/briefings' },
            ],
          },
        ],
        editLink: {
          pattern: 'https://github.com/gpujs-org/gpujs/edit/main/apps/docs/:path',
          text: 'Edit this page on GitHub',
        },
        footer: {
          message: 'Dual-licensed under MIT OR Apache-2.0.',
          copyright: 'Copyright © gpujs-org Contributors',
        },
      },
    },
    zh: {
      label: '简体中文',
      lang: 'zh-CN',
      title: 'gpujs 开发文档',
      description: '@gpujs-org/core 开发者指南、核心概念、实战教程与 API 速查。',
      themeConfig: {
        nav: [
          { text: '快速开始', link: '/zh/guide/introduction', activeMatch: '/zh/guide/' },
          { text: '零基础 3D 必修', link: '/zh/fundamentals/01-3d-math-and-transforms', activeMatch: '/zh/fundamentals/' },
          { text: '核心概念', link: '/zh/concepts/coordinates-reverse-z', activeMatch: '/zh/concepts/' },
          { text: '实战教程', link: '/zh/tutorials/gltf-and-hdr', activeMatch: '/zh/tutorials/' },
          { text: 'API 与架构', link: '/zh/reference/api', activeMatch: '/zh/reference/' },
          { text: '技术简报', link: '/zh/briefings/01-wgpu-and-reverse-z', activeMatch: '/zh/briefings/' },
          { text: '在线演示台', link: 'https://gpujs.org/playground/?lang=zh', target: '_self' },
          { text: '返回官网', link: 'https://gpujs.org/', target: '_self' },
        ],
        sidebar: [
          {
            text: '快速开始',
            items: [
              { text: '引擎简介与定位', link: '/zh/guide/introduction' },
              { text: '安装与工程配置', link: '/zh/guide/installation' },
              { text: '5 分钟快速上手', link: '/zh/guide/quick-start' },
            ],
          },
          {
            text: '零基础 3D 必修（6 课通关）',
            items: [
              { text: '01 · 3D 空间、数学与 MVP', link: '/zh/fundamentals/01-3d-math-and-transforms' },
              { text: '02 · 像素诞生与 Reverse-Z', link: '/zh/fundamentals/02-gpu-pipeline-and-depth' },
              { text: '03 · 光影、PBR 与 HDR 管线', link: '/zh/fundamentals/03-lighting-pbr-and-hdr' },
              { text: '04 · WebGPU、WGSL 与 GPU-Driven', link: '/zh/fundamentals/04-webgpu-wgsl-and-gpu-driven' },
              { text: '05 · 射线、SAH BVH 与 GPU 拾取', link: '/zh/fundamentals/05-raycasting-bvh-and-picking' },
              { text: '06 · 拆解 gpujs 0→1 开发全景', link: '/zh/fundamentals/06-how-gpujs-was-built' },
            ],
          },
          {
            text: '核心概念',
            items: [
              { text: '坐标系与 Reverse-Z 深度', link: '/zh/concepts/coordinates-reverse-z' },
              { text: '场景图、渲染循环与资源释放', link: '/zh/concepts/scene-and-lifecycle' },
              { text: '几何体、材质与纹理', link: '/zh/concepts/geometry-materials-textures' },
              { text: '光照、HDR IBL 与透明画布', link: '/zh/concepts/lighting-ibl-transparency' },
              { text: 'Render Graph、阴影与后处理', link: '/zh/concepts/render-graph-shadows-post' },
              { text: 'WebGL2 兼容与移动端适配', link: '/zh/concepts/webgl2-compatibility' },
            ],
          },
          {
            text: '实战教程',
            items: [
              { text: '加载 glTF 2.0 与 HDR 环境', link: '/zh/tutorials/gltf-and-hdr' },
              { text: '10 万级 GPU-Driven 实例化', link: '/zh/tutorials/instancing-100k' },
              { text: '双轨拾取（SAH BVH + GPU）', link: '/zh/tutorials/dual-picking' },
              { text: '自定义 WGSL 着色器', link: '/zh/tutorials/custom-wgsl' },
              { text: 'OrbitControls 与错误处理', link: '/zh/tutorials/controls-and-errors' },
            ],
          },
          {
            text: 'API 速查与架构',
            items: [
              { text: '核心 API 速查表', link: '/zh/reference/api' },
              { text: '底层架构总览', link: '/zh/reference/architecture' },
              { text: '深度技术简报索引', link: '/zh/reference/briefings' },
            ],
          },
          {
            text: 'WebGPU 深度简报（01–06）',
            collapsed: false,
            items: [
              { text: '01 · wgpu 资源模型与 Reverse-Z', link: '/zh/briefings/01-wgpu-and-reverse-z' },
              { text: '02 · WGSL PBR 与 Compute IBL', link: '/zh/briefings/02-wgsl-pbr-and-ibl-compute' },
              { text: '03 · GPU-Driven 剔除与间接绘制', link: '/zh/briefings/03-gpu-driven-culling-indirect' },
              { text: '04 · Render Graph、阴影与 Bloom', link: '/zh/briefings/04-render-graph-shadows-bloom' },
              { text: '05 · 双轨拾取与自定义 WGSL', link: '/zh/briefings/05-dual-picking-and-custom-wgsl' },
              { text: '06 · WASM 体积审计与分发', link: '/zh/briefings/06-wasm-perf-and-release' },
            ],
          },
        ],
        outline: {
          label: '本页目录',
        },
        docFooter: {
          prev: '上一页',
          next: '下一页',
        },
        lastUpdated: {
          text: '最后更新于',
        },
        editLink: {
          pattern: 'https://github.com/gpujs-org/gpujs/edit/main/apps/docs/:path',
          text: '在 GitHub 上编辑此页',
        },
        footer: {
          message: '采用 MIT OR Apache-2.0 双协议开源。',
          copyright: 'Copyright © gpujs-org Contributors',
        },
      },
    },
  },
});
