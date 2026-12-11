import { defineConfig } from 'vitepress';

const SITE_ORIGIN = 'https://gpujs.org';

export default defineConfig({
  base: '/docs/',
  title: 'gpujs',
  description: 'Modern GPU-driven 3D rendering engine for WebGPU & Native, powered by Mojing (Rust + wgpu).',
  appearance: 'dark',
  lastUpdated: true,
  cleanUrls: false,
  head: [
    ['link', { rel: 'icon', href: '/docs/favicon.svg', type: 'image/svg+xml' }],
    ['link', { rel: 'icon', href: '/docs/favicon.ico', sizes: 'any' }],
    ['link', { rel: 'apple-touch-icon', href: '/docs/apple-touch-icon.png' }],
    ['meta', { name: 'theme-color', content: '#0d1117' }],
    ['meta', { name: 'author', content: 'Leon Li' }],
    ['meta', { name: 'robots', content: 'index, follow, max-image-preview:large, max-snippet:-1' }],
    ['meta', { property: 'og:type', content: 'article' }],
    ['meta', { property: 'og:site_name', content: 'gpujs Docs' }],
    ['meta', { property: 'og:image', content: `${SITE_ORIGIN}/assets/pbr-gltf-helmet.png` }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    ['script', { async: '', src: 'https://www.googletagmanager.com/gtm.js?id=GTM-KSWST2VL' }],
    [
      'script',
      {},
      `window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
gtag('js', new Date());`,
    ],
  ],
  transformPageData(pageData) {
    const relHtml = pageData.relativePath.replace(/\.md$/, '.html').replace(/(^|\/)index\.html$/, '$1');
    const canonicalUrl = `${SITE_ORIGIN}/docs/${relHtml}`;
    const isZh = pageData.relativePath.startsWith('zh/');
    const pageTitle = pageData.title ? `${pageData.title} | gpujs` : 'gpujs Docs';
    const pageDesc =
      pageData.description ||
      (isZh
        ? 'gpujs（@gpujs-org/core）WebGPU 3D 渲染引擎开发文档：由 Mojing（Rust + wgpu）驱动，涵盖零基础 3D 必修、PBR/IBL、10 万级实例化与自定义 WGSL。'
        : 'Developer documentation for gpujs (@gpujs-org/core), a WebGPU-first 3D rendering engine powered by Mojing (Rust + wgpu).');

    pageData.frontmatter.head ??= [];
    pageData.frontmatter.head.push(
      ['link', { rel: 'canonical', href: canonicalUrl }],
      ['meta', { property: 'og:url', content: canonicalUrl }],
      ['meta', { property: 'og:title', content: pageTitle }],
      ['meta', { property: 'og:description', content: pageDesc }],
      [
        'script',
        { type: 'application/ld+json' },
        JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'TechArticle',
          headline: pageData.title || 'gpujs Documentation',
          description: pageDesc,
          url: canonicalUrl,
          inLanguage: isZh ? 'zh-CN' : 'en',
          author: {
            '@type': 'Person',
            name: 'Leon Li',
            url: 'https://liyang.me',
          },
          publisher: {
            '@type': 'Organization',
            name: 'mojing-org',
            url: 'https://github.com/mojing-org',
          },
          about: {
            '@type': 'SoftwareSourceCode',
            name: 'gpujs',
            url: `${SITE_ORIGIN}/`,
          },
        }),
      ],
    );
  },
  themeConfig: {
    logo: '/favicon.svg',
    siteTitle: 'gpujs',
    search: {
      provider: 'local',
    },
    socialLinks: [{ icon: 'github', link: 'https://github.com/mojing-org/gpujs' }],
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
          { text: '3D Fundamentals', link: '/fundamentals/3d-math-and-transforms', activeMatch: '/fundamentals/' },
          { text: 'Concepts', link: '/concepts/coordinates-reverse-z', activeMatch: '/concepts/' },
          { text: 'Tutorials', link: '/tutorials/gltf-and-hdr', activeMatch: '/tutorials/' },
          { text: 'API Reference', link: '/reference/api', activeMatch: '/reference/' },
          { text: 'Briefings', link: '/briefings/wgpu-and-reverse-z', activeMatch: '/briefings/' },
          { text: 'Mojing (Rust)', link: 'https://mojing.gpujs.org/' },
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
            text: '3D Fundamentals',
            items: [
              { text: '3D Space, Math & MVP', link: '/fundamentals/3d-math-and-transforms' },
              { text: 'GPU Pipeline & Reverse-Z', link: '/fundamentals/gpu-pipeline-and-depth' },
              { text: 'Lighting, PBR & HDR Graph', link: '/fundamentals/lighting-pbr-and-hdr' },
              { text: 'WebGPU, WGSL & GPU-Driven', link: '/fundamentals/webgpu-wgsl-and-gpu-driven' },
              { text: 'Raycasting, BVH & Picking', link: '/fundamentals/raycasting-bvh-and-picking' },
              { text: 'Inside the Creation of gpujs', link: '/fundamentals/how-gpujs-was-built' },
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
          {
            text: 'WebGPU Deep-Dive Briefings',
            collapsed: false,
            items: [
              { text: 'wgpu Resource Model & Reverse-Z', link: '/briefings/wgpu-and-reverse-z' },
              { text: 'WGSL PBR & Compute IBL', link: '/briefings/wgsl-pbr-and-ibl-compute' },
              { text: 'GPU-Driven Culling & Indirect Draw', link: '/briefings/gpu-driven-culling-indirect' },
              { text: 'Render Graph, Shadows & Bloom', link: '/briefings/render-graph-shadows-bloom' },
              { text: 'Dual Picking & Custom WGSL', link: '/briefings/dual-picking-and-custom-wgsl' },
              { text: 'WASM Budgeting & Distribution', link: '/briefings/wasm-perf-and-release' },
            ],
          },
        ],
        editLink: {
          pattern: 'https://github.com/mojing-org/gpujs/edit/main/apps/docs/:path',
          text: 'Edit this page on GitHub',
        },
        footer: {
          message: 'Dual-licensed under MIT OR Apache-2.0.',
          copyright: 'Created by <a href="https://liyang.me" target="_blank" rel="noopener">Leon Li</a> · mojing-org',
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
          { text: '零基础 3D 必修', link: '/zh/fundamentals/3d-math-and-transforms', activeMatch: '/zh/fundamentals/' },
          { text: '核心概念', link: '/zh/concepts/coordinates-reverse-z', activeMatch: '/zh/concepts/' },
          { text: '实战教程', link: '/zh/tutorials/gltf-and-hdr', activeMatch: '/zh/tutorials/' },
          { text: 'API 与架构', link: '/zh/reference/api', activeMatch: '/zh/reference/' },
          { text: '技术简报', link: '/zh/briefings/wgpu-and-reverse-z', activeMatch: '/zh/briefings/' },
          { text: 'Mojing 墨经', link: 'https://mojing.gpujs.org/?lang=zh' },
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
            text: '零基础 3D 必修',
            items: [
              { text: '3D 空间、数学与 MVP', link: '/zh/fundamentals/3d-math-and-transforms' },
              { text: '像素诞生与 Reverse-Z', link: '/zh/fundamentals/gpu-pipeline-and-depth' },
              { text: '光影、PBR 与 HDR 管线', link: '/zh/fundamentals/lighting-pbr-and-hdr' },
              { text: 'WebGPU、WGSL 与 GPU-Driven', link: '/zh/fundamentals/webgpu-wgsl-and-gpu-driven' },
              { text: '射线、SAH BVH 与 GPU 拾取', link: '/zh/fundamentals/raycasting-bvh-and-picking' },
              { text: '拆解 gpujs 0→1 开发全景', link: '/zh/fundamentals/how-gpujs-was-built' },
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
            text: 'WebGPU 深度简报',
            collapsed: false,
            items: [
              { text: 'wgpu 资源模型与 Reverse-Z', link: '/zh/briefings/wgpu-and-reverse-z' },
              { text: 'WGSL PBR 与 Compute IBL', link: '/zh/briefings/wgsl-pbr-and-ibl-compute' },
              { text: 'GPU-Driven 剔除与间接绘制', link: '/zh/briefings/gpu-driven-culling-indirect' },
              { text: 'Render Graph、阴影与 Bloom', link: '/zh/briefings/render-graph-shadows-bloom' },
              { text: '双轨拾取与自定义 WGSL', link: '/zh/briefings/dual-picking-and-custom-wgsl' },
              { text: 'WASM 体积审计与分发', link: '/zh/briefings/wasm-perf-and-release' },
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
          pattern: 'https://github.com/mojing-org/gpujs/edit/main/apps/docs/:path',
          text: '在 GitHub 上编辑此页',
        },
        footer: {
          message: '采用 MIT OR Apache-2.0 双协议开源。',
          copyright: '作者 <a href="https://liyang.me" target="_blank" rel="noopener">Leon Li</a> · mojing-org',
        },
      },
    },
  },
});
