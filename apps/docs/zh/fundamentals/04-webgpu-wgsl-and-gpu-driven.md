# 04 · 现代 GPU 与 GPU-Driven 革命：WebGPU、WGSL 与间接绘制

> **本课收获：** 读完后你将彻底搞懂传统 WebGL 为什么画 10 万个物体就会卡死、WebGPU 的 `Device`/`Queue`/`BindGroup`/`StorageBuffer`/`Compute Shader` 到底是什么、为什么文档反复强调 WGSL 16 字节对齐，以及 `gpujs` 如何用 **Compute 视锥剔除 + 单次 `draw_indexed_indirect`** 流畅渲染 10 万级动态 PBR 立方体。

## 一句话生活类比：打 10 万通电话 vs 贴一张总货单

假设你手下有 10 万名手速极快的工厂工人（GPU 核心）：
- **传统 CPU 驱动（WebGL）**：单线程 JS 经理挨个给工人打电话——“把 1 号箱刷红并搬过去！把 2 号箱刷蓝并搬过去！……”工人干活很快，但经理光拨号就用光了整整 16.6 毫秒（**Draw Call 瓶颈**）。
- **现代 GPU-Driven（`gpujs` + WebGPU）**：经理直接把一张**二进制总货单（`StorageBuffer`）**扔到工厂门口，按一次电铃（**Compute Shader + 1 次 `draw_indexed_indirect`**）。几千个 GPU 线程瞬间并行检查全部 10 万个箱子，把相机背后看不见的 70% 直接划掉，把剩下的 3 万个紧凑打包，一口气全部画完！

---

## 1. WebGPU 核心资源模型（`wgpu`）

WebGPU 彻底抛弃了 WebGL 容易出错的全局状态机（`gl.bindTexture`、`gl.enable`），改用贴近现代 Metal / Vulkan / DX12 硬件的显式不可变对象：

| WebGPU / `wgpu` 对象 | 大白话含义 |
| :--- | :--- |
| **`Adapter`** | 你电脑或手机上的物理显卡（如 Apple M3、NVIDIA RTX）。 |
| **`Device`** | 逻辑设备句柄，用来在显存中申请 Buffer、Texture、Shader 和 Pipeline。 |
| **`Queue`** | 命令传送带（`queue.write_buffer`、`queue.submit`），把录制好的命令批次送进显卡执行。 |
| **`Buffer`（`Uniform` vs `Storage`）** | 显存字节数组。`UniformBuffer` 小而只读（`<= 64 KB`，存相机/帧参数）；`StorageBuffer` 极大且可读写（上百 MB，装 10 万实例数据！）。 |
| **`BindGroup`** | 提前校验好的一组 Buffer + 贴图 + 采样器打包袋，1 次绑定到位（`@group(0)` 帧/灯光/IBL、`@group(1)` 材质、`@group(2)` 物体/实例）。 |
| **`RenderPipeline` / `ComputePipeline`** | 提前编译好的不可变硬件状态 + WGSL 机器码（渲染时零重编译卡顿）。 |

---

## 2. 着色器与 WGSL（顶点、片元与计算着色器）

**着色器（Shader）**是用 **WGSL**（WebGPU Shading Language，强类型、风格接近 Rust）编写的微型程序，在显卡数千个核心上同时并发执行：

1. **顶点着色器（`@vertex`）**：把模型顶点变换到裁剪空间。
2. **片元着色器（`@fragment`）**：计算三角形覆盖的每个像素最终颜色。
3. **计算着色器（`@compute`）**：**脱离画三角形的通用 GPU 并行计算**！`gpujs` 用它完成了三件大事：
   - 预计算 HDR IBL 环境贴图（`ibl.wgsl`）
   - 自动生成多级纹理 Mipmap（`mipmap.wgsl`）
   - 展开 48 字节 TRS 并对 10 万实例执行 6 平面视锥剔除（`cull.wgsl`）

### 为什么文档反复警告 16 字节对齐（`vec3` 陷阱）？
在 WGSL 的 `uniform` 和 `storage` 结构体里，**`vec3<f32>` 虽然只有 12 字节，却要求 16 字节对齐**！如果 Rust 端随意排列字段，后面所有变量都会读成乱码。
所以 `gpujs` 在宪法第 5 条强制规定：**所有 GPU 结构体统一采用经过编译期字节偏移断言校验的 16 字节对齐 `[f32; 4]` 布局**，从根源消灭静默显存错位 Bug。

---

## 3. `gpujs` 如何用 1 次 Indirect Draw 画出 10 万个动态立方体？

追踪 `InstancedPool` 在每一帧的完整数据流：

```text
  JavaScript / TypeScript（主线程）
  将紧凑 48 字节 TRS（位置 + 四元数 + 缩放 = 12 个 float）
  零拷贝直写进 WebAssembly.Memory（4.8 MB/帧，比 64B Mat4 省 25% 带宽！）
               │
               ▼  增量上传（DirtyMask 只传真正修改过的区间）
  GPU StorageBuffer: raw_trs[0..100_000]
               │
               ▼
  [ComputeCullingPass: @compute @workgroup_size(64)]
   线程 i（10 万个 GPU 线程并行）：
   1. 读取 raw_trs[i]，在 GPU 内并行展开 4×4 模型矩阵与法线矩阵
   2. 用包围球与相机 6 个视锥平面做相交判定
   3. 在画面外（典型视角约 70%）？直接跳过！
   4. 在画面内？调用 atomicAdd() 原子累加 indirect.instance_count，
      把索引 i 紧密写入 visible_indices[slot]！
               │
               ▼
  [MainHdrPass: pass.draw_indexed_indirect(indirect_buf, 0)]
   CPU 甚至根本不知道到底活下来多少个立方体！
   GPU 直接从显存读出 indirect.instance_count，
   仅用 1 次硬件绘制调用画出真正可见的 ~30,012 个立方体！
```

### 相比传统 `InstancedMesh` 的三大代差优势
1. **传输带宽直降 25%**：每实例 48 B TRS（`4.8 MB/帧`）对比 64 B `Mat4`（`6.4 MB/帧`），60 FPS 下每秒少传 `96 MB`。
2. **顶点计算量直降 3.3 倍**：约 70% 视锥外实例在进入顶点着色器前就被 Compute Shader 精准剔除（实绘 `30,012` vs `100,000`）。
3. **零 CPU 等待停顿**：`draw_indexed_indirect` 全程在显存闭环，CPU 无需回读剔除结果，彻底消除管线气泡。

---

## 4. 最小示例与仓库源码落点

```ts
import { BoxGeometry, DirtyMask, PbrMaterial } from '@gpujs-org/core';

const pool = scene.createInstancedPool({
  geometry: BoxGeometry.create(0.5, 0.5, 0.5),
  material: new PbrMaterial({ metallic: 0.75, roughness: 0.25 }),
  capacity: 100_000,
  transformMode: 'trs', // 每实例 48 字节（pos3+pad, quat4, scale3+pad）
  gpuCulling: true,     // 开启 6 平面 Compute 视锥剔除 + 间接绘制
});
pool.setCount(100_000);

// 零拷贝直写 WASM 线性内存
pool.writeTransforms((buf, count, stride) => {
  for (let i = 0; i < count; i++) {
    const o = i * stride;
    buf[o] = (i % 316) * 0.9;
    buf[o + 1] = 0;
    buf[o + 2] = Math.floor(i / 316) * 0.9;
    buf[o + 7] = 1; // 单位四元数 w
    buf[o + 8] = buf[o + 9] = buf[o + 10] = 1;
  }
});
pool.markDirtyRange(0, 100_000, DirtyMask.TRANSFORMS);
```

- **对应源码位置**：
  - GPU 视锥剔除计算着色器：`crates/gpujs-core/src/shader/cull.wgsl`
  - TS 零拷贝视图安全重绑定：`packages/gpujs/src/scene/instanced-pool.ts`
  - Rust 脏区间合并与扩容：`crates/gpujs-core/src/scene/instanced_pool.rs`

---

## 本节速查词汇表

| 术语 | 大白话解释 |
| :--- | :--- |
| **Draw Call** | CPU 发给 GPU 的一次“画一批几何体”指令，过多会拖垮主线程。 |
| **StorageBuffer** | 显存里的超大数组，可被 Compute Shader 并行读写。 |
| **Compute Shader** | 不画三角形、专门在显卡上跑通用并行算法（剔除、IBL、物理）的着色器。 |
| **间接绘制（Indirect Draw）** | 绘制数量直接由显存缓冲区决定，CPU 无需过问的现代 GPU 绘制模式。 |
| **BindGroup** | 提前打包校验好的显存缓冲与贴图集合，一次插到 `@group(0..2)` 槽位。 |
| **WGSL** | WebGPU 原生着色语言，强类型、安全且语法贴近 Rust。 |

## 学完本课可直接继续阅读
- 下一课：**[05 · 3D 交互与拾取原理：射线反投影、SAH BVH 与 GPU ID-Buffer](/zh/fundamentals/05-raycasting-bvh-and-picking)**
- 已解锁的进阶文档：[10 万级 GPU-Driven 实例化](/zh/tutorials/instancing-100k) · [自定义 WGSL 着色器](/zh/tutorials/custom-wgsl) · [技术简报 03](/zh/briefings/03-gpu-driven-culling-indirect)
