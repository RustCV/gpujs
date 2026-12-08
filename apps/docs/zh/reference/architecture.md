# 底层架构总览

`gpujs` 采用**双仓双层现代 WebGPU 引擎架构**（隶属 **`mojing-org`**）：上层是零运行时依赖、符合 Web 开发者直觉的 TypeScript SDK（[`mojing-org/gpujs`](https://github.com/mojing-org/gpujs)），底层是独立发布至 `crates.io` 的 [**Mojing（《墨经》）**](https://github.com/mojing-org/mojing) **Rust + `wgpu`** 渲染内核。内核得名于公元前 4 世纪战国光学典籍《墨经》（最早系统阐述小孔成像、本影半影与镜面反射），从单一纯 Rust 代码库同时支撑 **WebAssembly（浏览器 WebGPU）** 与 **Native（Vulkan / Metal / DX12）**。

## 系统全景图

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    TypeScript SDK (@gpujs-org/core)                     │
│  Scene / ObjectNode / Mesh / PbrMaterial / CustomShaderMaterial /       │
│  InstancedPool / OrbitControls / GpuJsError    (0 运行时 npm 依赖)       │
└──────────────────┬───────────────────────────────────┬──────────────────┘
                   │ Pre-WASM 能力预探测               │
                   ▼ (selectAndCreateBackend)          │ (WebGPU 不可用且
            [WebGPU 可用]                              │  fallback: 'webgl2')
   1× 批量二进制命令缓冲区                              ▼
   + 零拷贝 WebAssembly.Memory                动态 import('./webgl2-*.js')
                   │                          28.2 KB gzip / 23.8 KB Brotli
                   ▼                          (完全跳过 .wasm 下载！)
┌──────────────────────────────────────┐    ┌─────────────────────────────┐
│     gpujs-wasm (wasm-bindgen)        │    │ 物理隔离 WebGL2 兼容后端     │
│  328.3 KB Brotli / 418.7 KB gzip-9   │    │ (packages/gpujs/src/        │
└──────────────────┬───────────────────┘    │  backends/webgl2/)          │
                   ▼                        │ • 复用同一套二进制命令解码   │
┌──────────────────────────────────────┐    │ • 纯 TS GLSL ES 3.00 PBR    │
│  Mojing / mojing-core (Rust + wgpu)  │    │ • 纯 TS glTF / HDR / BVH    │
│ • SlotMap 资源池与拓扑场景图          │    │ • CPU 视锥剔除 + 硬件实例化  │
│ • 原生 glTF / HDR 与 SAH BVH         │    └─────────────────────────────┘
│ • Compute IBL 与 Compute Mipmaps     │
│ • 声明式 5-Pass HDR Render Graph     │
│ • GPU ID-Buffer 拾取与自定义 WGSL     │
└──────────┬───────────────────┬───────┘
           │ WebGPU (浏览器)    │ Vulkan / Metal / DX12
           ▼                   ▼
   Browser <canvas>     mojing-native (桌面端 & 无头 Golden Image 回归)
```

## 物理隔离的懒加载 WebGL2 兼容后端

为了在不向 Rust 内核（`crates/`）引入任何 OpenGL/GLES 历史包袱的前提下全面支持移动端 WebView 与旧浏览器，`gpujs` 在架构层实施了严格的双轨物理隔离：

- **Pre-WASM 能力预探测**：`selectAndCreateBackend()` 在拉取 `gpujs_wasm_bg.wasm` *之前*即完成 `navigator.gpu` 与 `requestAdapter()` 探测（含 `high-performance` -> 默认适配器自动二次重试）。
- **WebGPU 路径 `0 KB` 额外开销**：在支持 WebGPU 的浏览器上，动态分支 `import('./backends/webgl2/index.js')` 永不触发（CI 中的 `npm run check:budgets` 自动检测并拦截任何泄漏进 `dist/index.js` 的 WebGL2 符号）。
- **降级路径跳过 `.wasm` 下载**：在不支持 WebGPU 的移动端设备上，引擎完全跳过 ~1 MB `.wasm` 拉取，仅按需加载 `28.2 KB` gzip（`23.8 KB` Brotli）纯 TypeScript WebGL2 分包。
- **共用二进制命令契约**：双后端消费完全一致的 4 字节对齐二进制 Command Buffer，保证上层 SDK API 100% 一致。详见 [WebGL2 兼容与移动端适配](/zh/concepts/webgl2-compatibility)。

## 双层 JS ↔ WASM 零开销桥接

如果每次调用 `mesh.position.set()` 或更新单个实例矩阵都跨越一次 JS↔WASM FFI 边界，参数编组开销将迅速淹没真正的渲染工作。`gpujs` 通过三条互补的数据通道将跨边界成本压缩到极低：

1. **批量二进制命令缓冲区（`submit_commands`）**：`ObjectNode`、`PbrMaterial`、`Light`、`Camera` 与 `Scene` 的响应式 setter 仅在 JS 侧置位脏标记。调用 `renderer.render()` 时，`CommandEncoder` 仅将发生变更的增量状态打包进一段 4 字节对齐的小端 `Uint8Array`，**每帧仅跨越 1 次 JS→WASM 边界**。
2. **WASM 线性内存零拷贝视图（`InstancedPool`）**：针对 10 万级以上动态实例，`InstancedPool` 直接把 Rust 端 `WebAssembly.Memory.buffer` 中的缓冲区映射为 `Float32Array` / `Uint32Array` 视图。每次进入写入回调都会校验 `memory.buffer` 引用身份（防范 `WebAssembly.Memory.grow()` 引起的缓冲区脱钩）以及 Rust `Vec` 底层指针，再结合 `DirtyMask` 仅将修改过的字节区间增量上传到 WebGPU。
3. **大体积二进制资产直通流**：`.glb` 模型、`.hdr` 环境贴图和 RGBA 纹理绕过小包命令编码器，直接流式送入 Rust 原生解码器，彻底避免将百万级顶点或像素留在 JavaScript GC 堆上。

## Rust Crate 分层架构（`mojing-org/mojing` 与 `mojing-org/gpujs`）

| Crate | 所属仓库 | 核心职责 |
| --- | --- | --- |
| **`mojing`** | [`mojing-org/mojing`](https://github.com/mojing-org/mojing) | 发布在 `crates.io` 的统一顶层 Rust Facade 伞包（`default = []`，可选 `features = ["native"]`），同时无缝支持原生与 `wasm32` 编译。 |
| **`mojing-core`** | [`mojing-org/mojing`](https://github.com/mojing-org/mojing) | 平台无关的核心渲染引擎，基于 `wgpu`、`glam`、`bytemuck`、`slotmap`、`gltf` 与 `image`。负责场景图拓扑求值、SAH BVH、HDR Render Graph、PBR/IBL/剔除/Bloom/ToneMap WGSL 着色器、GPU ID-Buffer 拾取器以及自定义 WGSL 预处理器与编译器。 |
| **`mojing-native`** | [`mojing-org/mojing`](https://github.com/mojing-org/mojing) | 原生 Metal / Vulkan / DX12 无头离屏渲染器（`HeadlessRenderer`），支撑自动化 Golden Image 像素级回归测试，并附带独立桌面演示示例。 |
| **`crates/gpujs-wasm`** | [`mojing-org/gpujs`](https://github.com/mojing-org/gpujs) | 直接依赖 `crates.io` 上 `mojing` 的轻薄浏览器端 `wasm-bindgen` 适配层：从 `<canvas>` 创建 WebGPU Surface、转发 `DEVICE_LOST` 回调、暴露 `submit_commands`、零拷贝 `pool_*_ptr/len` 访问器以及异步拾取/着色器编译 Promise。 |

## 声明式 5-Pass HDR Render Graph

每一帧都会在 `mojing-core` 内部按确定的拓扑顺序执行 5 个渲染阶段：

1. **`ShadowMapPass`**：将投射阴影的普通网格与实例化池渲染到方向光 Reverse-Z `Depth32Float` 阴影贴图（`512²`–`4096²`）中，并自动支持带顶点位移的 `'pbr-hook'` 自定义着色器。
2. **`ComputeCullingPass`**：在 GPU Compute Shader 中将紧凑的 48 字节 TRS 实例记录（10 万实例每帧仅 `4.8 MB`，相较 64 字节 `Mat4` 的 `6.4 MB` 节省 25% 带宽）展开为 `ObjectGpuData`，相对相机 6 个视锥平面执行包围球剔除（10 万立方体基准中剔除率约 `70%`：实绘 `30,012` vs 总计 `100,000`），并原子压缩可见索引到单一间接绘制缓冲区。
3. **`MainHdrPass`**：渲染到 `Rgba16Float`（支持动态 `4×` / `1×` MSAA）+ Reverse-Z `Depth32Float`（`[1, 0]`）目标：依次绘制 HDR 天空盒、不透明及 Alpha Mask 的 PBR/自定义网格、GPU 剔除后的间接绘制实例化池、按深度从后到前排序的透明网格，以及可选的冻结视锥调试线框。
4. **`BloomPass`**：通过 Karis 加权预滤波提取高光亮度，历经 6 级 Mipmap 降采样链与 9-tap Tent 升采样金字塔，重建平滑自然的物理泛光。
5. **`ToneMapCompositePass`**：应用线性曝光系数 `exposure`、叠加 Bloom 结果，执行 ACES Filmic / AgX / None 色调映射，并直接输出到显示交换链。

## WebGPU 与 Native 同构验证（Golden Image）

由于 `mojing-core` 不含任何浏览器专属 API，完全相同的 WGSL 着色器、命令解码器、Reverse-Z 数学、PBR BRDF、阴影、Bloom 与拾取逻辑会一字不差地同时运行在：

- **浏览器端**：通过 `gpujs-wasm` + WebGPU
- **无头 CI 环境**：通过 `mojing-native` + 离屏 `wgpu` 渲染

所有核心渲染特性——PBR 材质、HDR IBL、Reverse-Z 深度精度、PCF 软阴影、透明物体排序、Bloom 与 AgX 色调映射、GPU 视锥剔除以及自定义 WGSL 着色器——均受自动化 **Golden Image** 像素回归测试保护。

## WASM SIMD128 与体积工程

`gpujs-wasm` 的发布构建在极致压缩首屏网络体积的同时保持向量计算吞吐：

- **Cargo Release 配置**：`opt-level = "z"`、全量 LTO、`codegen-units = 1`、`panic = "abort"`。
- **WASM SIMD128 + `wasm-opt`**：启用 `simd128` 向量化指令，并使用 Binaryen `wasm-opt -Oz --enable-simd --converge --strip-debug --strip-producers` 做深度后处理优化。
- **编译期 WGSL 压缩**：构建脚本（`build.rs`）在编译期剥离内嵌 WGSL 着色器的注释与多余空白，在保持 100% 语义等价的前提下进一步减小二进制体积。
- **v0.1.1 实测产物体积**（由 CI 中的 `npm run check:budgets` 自动门禁校验）：
  - 核心 `.wasm`（原始 / gzip-9 / Brotli-11）：**`1,053.7 KB`** / **`418.7 KB`**（`< 500 KB` 上限） / **`328.3 KB`**
  - 懒加载 WebGL2 分包（原始 / gzip-9 / Brotli-11）：**`125.4 KB`** / **`28.2 KB`**（`< 60 KB` 上限） / **`23.8 KB`**（WebGPU 浏览器 `0 KB` 下载）
  - 运行时 npm 依赖数：**`0`**
