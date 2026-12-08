# WebGL2 兼容与移动端适配

从 **v0.1.1** 起，`@gpujs-org/core` 内置了一套**物理隔离、按需懒加载的纯 TypeScript WebGL2 兼容后端**（遵循 **ADR-011** 与 **Constitution v1.2**）。

它的核心设计原则非常明确：

- **对 WebGPU 零妥协、零包体污染**：Rust 内核（`gpujs-core`、`gpujs-wasm`、`gpujs-native`）保持 100% 纯净的 WebGPU / 原生 `wgpu` 架构，不含任何 WebGL2 代码；在支持 WebGPU 的浏览器上，WebGL2 兼容代码下载量为 **`0 KB`**。
- **移动端与旧设备秒级启动**：`WebGPURenderer.create()` 在加载 `~1 MB`（`418.7 KB` gzip / `328.7 KB` Brotli）`.wasm` 二进制之前，会先执行极轻量的 **Pre-WASM 能力探测**。当设备不支持 WebGPU 或无法获取适配器时，引擎**直接跳过 `.wasm` 下载**，仅按需懒加载 **`28.2 KB` gzip（`23.8 KB` Brotli）** 的纯 TypeScript WebGL2 兼容分包。
- **完全统一的上层 SDK**：你的业务代码（`Scene`、`Mesh`、`PbrMaterial`、`InstancedPool`、`OrbitControls`、`scene.loadGltf()`、`scene.setEnvironmentHdr()`、`renderer.pick()`）无需任何条件分支，即可在双后端透明运行。

---

## 架构设计：物理双轨隔离（ADR-011）

`gpujs` 没有把 `wgpu` 的 `gles` 后端编入 WASM（那样会导致 `.wasm` 体积膨胀并将 OpenGL 历史约束带入 Rust 核心），而是在内部 `RenderBackend` 二进制命令协议边界上将两套后端彻底隔离：

```text
                      业务应用代码（TypeScript SDK）
         Scene · Mesh · PbrMaterial · InstancedPool · OrbitControls
                                     │
                        4 字节对齐二进制 Command Buffer
                                     ▼
                    WebGPURenderer.create(canvas, options)
                                     │
                    ┌────────────────┴────────────────┐
                    │       Pre-WASM 能力预探测        │
                    │  navigator.gpu + requestAdapter │
                    └────────────────┬────────────────┘
                                     │
          ┌──────────────────────────┴──────────────────────────┐
          │ WebGPU 可用                                         │ WebGPU 不可用 /
          │ （或指定 backend: 'webgpu'）                         │ 指定 backend: 'webgl2'
          ▼                                                     ▼
  WasmWebGpuBackend                                  动态 import('./webgl2-*.js')
  ├─ 拉取 gpujs_wasm_bg.wasm                         ├─ 完全跳过 .wasm 下载！
  │  （418.7 KB gzip / 328.7 KB Brotli）             ├─ 仅加载 28.2 KB gzip 兼容分包
  ├─ 0 KB WebGL2 代码下载                            ├─ 纯 TS WebGL2 + GLSL ES 3.00
  ├─ Reverse-Z [1, 0] Depth32Float                   ├─ 标准 WebGL2 深度 + GLSL 着色器
  ├─ Compute 视锥剔除 + Indirect Draw                ├─ CPU 视锥剔除 + 硬件实例化绘制
  └─ Rust 原生 glTF / HDR / SAH BVH                  └─ 纯 TS glTF / HDR / SAH BVH
```

---

## 控制后端选择策略

`WebGPURenderer.create()` 提供两个可选参数 `backend` 与 `fallback`，并在实例上暴露只读属性 `renderer.backend`，便于在运行时展示状态徽章、动态调整画质或上报遥测。

### 1. 默认模式（推荐用于生产环境与移动端）

默认配置为 `backend: 'auto'` 与 `fallback: 'webgl2'`。桌面端 Chrome / Edge / Safari 技术预览版自动运行完整 Rust/WASM WebGPU 管线；移动端 WebView、部分未开放 WebGPU 适配器的 Android/HarmonyOS 手机以及旧版 Safari / Firefox 则自动降级至 WebGL2：

```ts
import { WebGPURenderer } from '@gpujs-org/core';

const canvas = document.querySelector<HTMLCanvasElement>('#viewport')!;

// 默认配置等价于：{ backend: 'auto', fallback: 'webgl2' }
const renderer = await WebGPURenderer.create(canvas, {
  autoResize: true,
  msaa: 4,
  toneMapping: 'aces',
});

console.log('当前运行后端:', renderer.backend); // 'webgpu' | 'webgl2'

if (renderer.backend === 'webgl2') {
  // 可选：在 UI 上展示兼容模式提示，或在低端手机上降低默认实例数量
  console.info('当前设备已自动切换至隔离的 WebGL2 兼容后端。');
}
```

### 2. 严格纯 WebGPU 模式（`fallback: 'none'`）

如果你的应用强依赖 WebGPU Compute Shader、自定义 WGSL 管线或 10 万级 GPU 剔除，宁愿展示自定义升级引导页也不希望降级：

```ts
import { GpuJsError, WebGPURenderer } from '@gpujs-org/core';

try {
  const renderer = await WebGPURenderer.create(canvas, {
    fallback: 'none', // 禁止降级；不可用时直接抛出结构化 GpuJsError
  });
} catch (err) {
  if (err instanceof GpuJsError) {
    if (err.code === 'WEBGPU_UNAVAILABLE') {
      showBanner('当前浏览器未暴露 navigator.gpu，请升级至支持 WebGPU 的浏览器。');
    } else if (err.code === 'ADAPTER_NOT_FOUND') {
      showBanner('已检测到 WebGPU 接口，但未能获取到可用的 GPU 适配器。');
    }
  }
}
```

### 3. 强制启用 WebGL2 进行联调测试（`backend: 'webgl2'`）

在支持 WebGPU 的桌面开发机上，可直接强制切换至 WebGL2 后端，快速验证视觉一致性、GLSL 自定义着色器与移动端性能表现：

```ts
const renderer = await WebGPURenderer.create(canvas, {
  backend: 'webgl2',
});
// renderer.backend === 'webgl2'
```

你也可以直接在官方在线演示台 URL 后追加 `?backend=webgl2` 进行实时体验与对比：
- `https://gpujs.org/playground/?demo=pbr&lang=zh&backend=webgl2`
- `https://gpujs.org/playground/?demo=instancing&lang=zh&backend=webgl2`

---

## 后端决策真值表

| `backend` | `fallback` | WebGPU 是否可用 | 最终行为 |
| :--- | :--- | :---: | :--- |
| `'auto'` *（默认）* | `'webgl2'` *（默认）* | 是 | 初始化 **WebGPU（`gpujs-wasm`）**，WebGL2 下载量为 `0 KB`。 |
| `'auto'` *（默认）* | `'webgl2'` *（默认）* | 否 | 跳过 `.wasm` 下载，懒加载 **WebGL2（`28.2 KB` gzip）**。 |
| `'auto'` | `'none'` | 是 | 初始化 **WebGPU（`gpujs-wasm`）**。 |
| `'auto'` | `'none'` | 否 | 抛出 `GpuJsError('WEBGPU_UNAVAILABLE' \| 'ADAPTER_NOT_FOUND')`。 |
| `'webgpu'` | `'webgl2'` 或 `'none'` | 是 | 初始化 **WebGPU（`gpujs-wasm`）**。 |
| `'webgpu'` | `'webgl2'` 或 `'none'` | 否 | 抛出 `GpuJsError`（显式指定 `'webgpu'` 时绝不静默降级）。 |
| `'webgl2'` | 任意值 | 任意 | 跳过 WebGPU 探测与 `.wasm` 下载，直接懒加载 **WebGL2**。 |

::: tip 移动端与核显适配器二次重试机制
在 Pre-WASM 探测阶段，`gpujs` 会先调用 `navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })`。部分 Android 驱动或低功耗设备在指定 `high-performance` 时会返回 `null`，但无约束调用却能成功——因此 `gpujs` 会自动回退重试一次无参数的 `navigator.gpu.requestAdapter()`，确认仍无适配器后才会切换至 WebGL2。
:::

---

## 功能对齐与优雅降级矩阵

所有公开 SDK 类均可在双后端运行。针对 WebGL2 硬件本身不具备 Compute Shader 与 WGSL 的特性，兼容后端提供了清晰、可预期的降级实现：

| 引擎能力 | WebGPU 核心（`gpujs-wasm`） | 隔离 WebGL2 兼容后端 | 说明 |
| :--- | :--- | :--- | :--- |
| **场景图、相机、`OrbitControls`** | 完整支持 | 完整支持 | 共用同一套二进制 Command Buffer 协议 |
| **物理渲染 PBR（`PbrMaterial`）** | 完整 Cook-Torrance GGX + Compute IBL | GGX PBR + 解析/HDR IBL 近似 | 支持 BaseColor、Metallic-Roughness、Normal、AO、Emissive |
| **glTF 2.0（`.glb`）与 `.hdr` 加载** | Rust 原生二进制解码 | 纯 TS `.glb` 与 `.hdr` 解码器 | 复用 `scene.loadGltf()` 与 `scene.setEnvironmentHdr()` |
| **`InstancedPool`（48 B TRS）** | Compute 6 平面视锥剔除 + `draw_indexed_indirect` | CPU 6 平面视锥剔除 + `drawElementsInstanced` | 保持相同 `InstancedPool` 与 `reserve()` API；已在安卓真机实测流畅渲染 10,000+ 动态立方体 |
| **深度缓冲** | Reverse-Z `[1, 0]`（`Depth32Float`） | 标准 WebGL2 深度（`[-1, 1]` NDC） | NDC 差异严格隔离在 `backends/webgl2/math.ts` 内 |
| **方向光软阴影** | Reverse-Z 旋转 Poisson PCF | 方向光阴影贴图 PCF | 对 `castShadow: true` 自动生效 |
| **HDR 后处理与色调映射** | 5-Pass HDR Render Graph、6 级 Karis Bloom、ACES / AgX / 线性 | ACES / AgX / 线性色调映射 + 轻量曝光控制 | WebGL2 下自动优雅降级后处理开销 |
| **抗锯齿（MSAA）** | 动态 `4×` / `1×` HDR MSAA | WebGL2 多重采样缓冲 / 画布抗锯齿 | 遵循 `msaa: 1 \| 4` 配置 |
| **CPU 射线拾取（`scene.raycast`）** | Rust 8-Bin SAH BVH | 纯 TS SAH BVH（`bvh.ts`） | 返回精确世界交点、三角面索引、重心法线与 UV |
| **GPU 拾取（`pick` / `pickRect`）** | `Rgba32Uint` ID + Depth 通道 | 离屏 ID 渲染目标 + 像素回读 | 返回完全一致的 `GpuPickHit` / `GpuPickId` 结构 |
| **`CustomShaderMaterial`** | Raw WGSL 与 PBR-Hook WGSL（含同步形变阴影） | 可选 `vertexGlsl` / `fragmentGlsl`（GLSL ES 3.00），未提供时自动降级为 PBR | 详见下方自定义着色器章节 |

---

## 在 WebGL2 下使用自定义着色器（`vertexGlsl` / `fragmentGlsl`）

WebGL2 浏览器无法直接编译 WGSL。为了让同一份场景代码同时兼容桌面 WebGPU 与移动端 WebGL2，`CustomShaderMaterial` 支持可选的 **GLSL ES 3.00** 覆盖字段 `vertexGlsl` 与 `fragmentGlsl`：

```ts
import { CustomShaderMaterial } from '@gpujs-org/core';

const hologram = new CustomShaderMaterial({
  mode: 'raw',
  // WebGPU 主路径使用的 WGSL 着色器
  vertexWgsl: /* wgsl */ `
    @vertex fn vs_main(v: VertexInput) -> VertexOutput { /* ... */ }
  `,
  fragmentWgsl: /* wgsl */ `
    @fragment fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> { /* ... */ }
  `,
  // 可选：WebGL2 兼容后端使用的 GLSL ES 3.00 着色器
  vertexGlsl: /* glsl */ `#version 300 es
    precision highp float;
    layout(location = 0) in vec3 a_position;
    layout(location = 1) in vec3 a_normal;
    uniform mat4 u_viewProj;
    uniform mat4 u_model;
    out vec3 v_worldPos;
    out vec3 v_normal;
    void main() {
      vec4 wp = u_model * vec4(a_position, 1.0);
      v_worldPos = wp.xyz;
      v_normal = mat3(u_model) * a_normal;
      gl_Position = u_viewProj * wp;
    }
  `,
  fragmentGlsl: /* glsl */ `#version 300 es
    precision highp float;
    in vec3 v_worldPos;
    in vec3 v_normal;
    uniform vec3 u_cameraPos;
    uniform vec4 u_custom[16];
    out vec4 fragColor;
    void main() {
      vec3 N = normalize(v_normal);
      vec3 V = normalize(u_cameraPos - v_worldPos);
      float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);
      vec3 tint = u_custom[0].rgb;
      fragColor = vec4(tint * (0.25 + fresnel * 1.4), 1.0);
    }
  `,
  uniforms: {
    uColor: [0.15, 0.85, 1.0, 1.0],
  },
});

await renderer.compileCustomMaterial(hologram);
```

- 当同时提供 `vertexGlsl` 与 `fragmentGlsl` 时，WebGL2 后端会将其编译为 GLSL ES 3.00 程序，自动绑定 `u_viewProj`、`u_model`、`u_cameraPos`、`u_time` 以及 `u_custom[16]`；若 GLSL 存在语法错误，同样抛出结构化 `GpuJsError('SHADER_COMPILATION_ERROR')`。
- 当省略 `vertexGlsl` / `fragmentGlsl`（例如原型开发或 `pbr-hook` 材质）时，WebGL2 后端**不会崩溃**，而是自动回退到内置 PBR 近似着色，保留基础材质色、金属度与粗糙度。

---

## 移动端工程最佳实践

1. **限制高分屏像素比（`maxDevicePixelRatio`）**：
   主流旗舰手机通常具有 `devicePixelRatio === 3`。保持默认 `maxDevicePixelRatio: 2`，或在检测到 `renderer.backend === 'webgl2'` 时设为 `1.5`，可将片元着色负载降低一半以上。
2. **阻止画布触发浏览器原生滚动**：
   为 `<canvas>` 设置 CSS 样式 `touch-action: none`，确保 `OrbitControls` 的单指旋转与双指缩放不会与页面下拉刷新或滚动冲突。
3. **按后端自适应实例规模**：
   在 `renderer.backend === 'webgl2'` 下视锥剔除在 CPU 上完成。根据 `renderer.backend` 动态设定默认实例上限（例如 WebGPU 默认 `100_000`，移动端 WebGL2 默认 `10_000`），可兼顾流畅帧率与低发热。
4. **保持打包工具的动态分包能力**：
   Vite、Rollup、esbuild 与 Webpack 5 均会自动保留 `@gpujs-org/core` 内部的动态 `import()` 边界，将 `28.2 KB` gzip 的 WebGL2 分包与主包分离。除非有特殊单文件产物需求，否则请勿开启 `inlineDynamicImports: true`。

---

## 常见问题排查

### 为什么手机 Chrome 支持 WebGPU，但实际运行在 WebGL2 模式？
部分 Android / HarmonyOS 机型虽然暴露了 `navigator.gpu`，但由于 GPU 驱动黑名单或缺少 Vulkan 1.1+ 扩展，`navigator.gpu.requestAdapter()` 会返回 `null`。`gpujs` 在加载 WASM 前就会完成探测并自动切入 WebGL2，避免移动端白屏或报错。

### 如果设备既不支持 WebGPU 也不支持 WebGL2 会怎样？
在极端无头环境、禁用硬件加速的虚拟机或极老旧浏览器中，若双后端均不可用，`WebGPURenderer.create()` 会抛出 `GpuJsError('WEBGPU_UNAVAILABLE')` 或 `GpuJsError('ADAPTER_NOT_FOUND')` 并附带完整原因说明。业务侧捕获 `GpuJsError` 即可优雅展示静态兜底图或浏览器升级提示。
