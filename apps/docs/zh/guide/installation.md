# 安装与工程配置

`@gpujs-org/core` 采用纯 ESM 分发，内置完整的 TypeScript 类型声明文件与预编译的 `.wasm` 核心二进制，**零外部运行时依赖**，开箱兼容 `npm`、`pnpm`、`bun` 与现代前端打包工具。

## 安装依赖包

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

::: info 环境与浏览器要求
构建与开发工具链需要 **Node.js >= 18.0.0**。运行时优先使用现代浏览器 **WebGPU（`navigator.gpu`）**，并在不支持 WebGPU 的移动端/旧版浏览器上自动懒加载隔离式 **WebGL2 兼容后端**（详见 [WebGL2 兼容与移动端适配](/zh/concepts/webgl2-compatibility)）。
:::

## Vite 工程配置

在 Vite 开发服务器（`vite dev`）下，Vite 的依赖预构建工具（esbuild）会将 `node_modules` 中的依赖打包进 `.vite/deps/`，这可能会导致库内部相对路径加载的 `gpujs_wasm_bg.wasm` 路径解析失效。

推荐在 `vite.config.ts` 中将 `@gpujs-org/core` 加入 `optimizeDeps.exclude`：

```ts
// vite.config.ts
import { defineConfig } from 'vite';

export default defineConfig({
  optimizeDeps: {
    // 避免开发期预构建破坏包内相对路径的 .wasm 二进制定位
    exclude: ['@gpujs-org/core'],
  },
  build: {
    // WebGPU 场景天然面向支持 ES2022+ 的现代浏览器
    target: 'es2022',
  },
});
```

在执行 `vite build` 生产构建时，Vite 会自动将 `gpujs_wasm_bg.wasm` 以及动态分包的 `webgl2-*.js` 兼容模块加上内容哈希输出至 `dist/assets/`，无需任何额外插件，并自动保持 WebGPU 首包 `0 KB` WebGL2 开销。

## TypeScript 配置建议

`@gpujs-org/core` 自带完整的 TypeScript 类型声明，并通过 `package.json` 的 `exports` 字段导出入口与 WASM 资源。建议在 `tsconfig.json` 中使用现代模块解析模式：

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "lib": ["ES2022", "DOM", "DOM.Iterable"]
  }
}
```

## 自定义 `wasmUrl`（CDN / 自托管）

默认情况下，`WebGPURenderer.create(canvas)` 会自动从包内相对路径加载 `gpujs_wasm_bg.wasm`。如果你需要将 `.wasm` 文件托管到独立 CDN、对象存储或自定义静态目录，可以通过 `wasmUrl` 选项显式指定路径：

```ts
import { WebGPURenderer } from '@gpujs-org/core';

const canvas = document.querySelector<HTMLCanvasElement>('#viewport')!;

const renderer = await WebGPURenderer.create(canvas, {
  // 支持字符串路径或 URL 对象
  wasmUrl: 'https://cdn.example.com/assets/gpujs_wasm_bg.wasm',
  msaa: 4,
  toneMapping: 'aces',
});
```

你也可以直接通过 Vite 的 `?url` 后缀引用包内导出的 WASM 文件，由打包器生成确定的 URL：

```ts
import wasmUrl from '@gpujs-org/core/wasm/gpujs_wasm_bg.wasm?url';
import { WebGPURenderer } from '@gpujs-org/core';

const renderer = await WebGPURenderer.create(canvas, { wasmUrl });
```

::: warning 服务端 MIME 类型与压缩头配置
自托管 `.wasm` 文件时，请确保 HTTP 服务器返回：
- `Content-Type: application/wasm`（允许浏览器启用流式编译 `WebAssembly.instantiateStreaming`）
- `Content-Encoding: br`（Brotli-11 仅 `328.3 KB`）或 `Content-Encoding: gzip`（gzip-9 仅 `418.7 KB`）
- 跨域托管时配置 `Access-Control-Allow-Origin` 响应头
- 降级到 WebGL2 的设备不会请求 `.wasm`，仅按需拉取 `28.2 KB` gzip（`23.8 KB` Brotli）的兼容 JS 分包
:::

## HTML 预加载（Preload）加速首屏

为了进一步缩短首帧渲染时间（TTI），建议在 `index.html` 的 `<head>` 中为 `.wasm` 二进制添加 `<link rel="preload">`，让浏览器在解析 JS 模块的同时并行下载 WASM：

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>gpujs App</title>
    <!-- 若使用固定自托管路径，可提前并行拉取 WASM 二进制 -->
    <link
      rel="preload"
      href="/wasm/gpujs_wasm_bg.wasm"
      as="fetch"
      type="application/wasm"
      crossorigin
    />
  </head>
  <body>
    <canvas id="app" style="width: 100vw; height: 100vh; display: block"></canvas>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

## 下一步

环境已经准备就绪，接下来进入 [5 分钟快速上手](/zh/guide/quick-start)，编写并运行第一个完整的 3D 场景。
