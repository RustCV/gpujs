# 10 万级 GPU-Driven 实例化

当场景中需要同时渲染数万乃至十万级动态物体（如工业数字孪生设备群、物流仓储货箱、植被、建筑幕墙或粒子集群）时，逐个创建 `Mesh` 节点或使用传统 CPU 组装矩阵的 `InstancedMesh` 往往会迅速触发 CPU 瓶颈。

`gpujs` 提供的 **`InstancedPool`** 结合了 **WASM 线性内存零拷贝写入**、**48 字节紧凑 TRS 布局**、**增量脏区间上传** 与 **GPU Compute 视锥剔除 + Indirect Draw**，可在单次 DrawCall 内稳定以 60 FPS 驱动 10 万动态 PBR 实例。

你可以直接访问 [10 万实例演示](https://gpujs.org/playground/?demo=instancing&lang=zh) 或 [10 万立方体压测](https://gpujs.org/playground/?demo=benchmark&lang=zh) 亲自检验浏览器中的实时剔除效果。

## 核心架构优势与实测数据

| 优化维度 | 传统 CPU `InstancedMesh`（64B Mat4） | gpujs `InstancedPool`（默认 48B TRS） |
| --- | --- | --- |
| **10 万实例单帧上传带宽** | `6.4 MB/帧`（16 `f32`/实例） | **`4.8 MB/帧`**（12 `f32`/实例，节省 **25%**） |
| **矩阵组装位置** | JS 主线程逐实例计算 `Matrix4.compose()` | GPU Compute Shader 并行展开 + 12 ALU 零求逆法线矩阵 |
| **跨边界数据拷贝** | 频繁序列化或拷贝大数组 | 直接返回指向 `WebAssembly.Memory.buffer` 的零拷贝视图 |
| **视锥剔除** | 无逐实例剔除（全量送入顶点着色器） | GPU 6 平面视锥剔除：实测剔除 **`70%`**（绘制 **`30,012`** vs `100,000`） |
| **局部更新能力** | 往往需要整块缓冲区重新上传 | `DirtyMask` + `markDirtyRange` 仅上传实际变动的字节切片 |

## 1. 创建 `InstancedPool` 与选择 `transformMode`

通过 `scene.createInstancedPool()` 创建实例化池：

```ts
import { BoxGeometry, PbrMaterial, Scene } from '@gpujs-org/core';

const pool = scene.createInstancedPool({
  geometry: BoxGeometry.create(0.8, 0.8, 0.8),
  material: new PbrMaterial({ baseColor: [1, 1, 1, 1], metallic: 0.4, roughness: 0.35 }),
  capacity: 100_000,      // 初始最大容量（后续可通过 reserve() 无损扩容）
  transformMode: 'trs',   // 'trs'（默认，48B）或 'mat4'（64B）
  gpuCulling: true,       // 默认 true：开启 Compute 视锥剔除与 Indirect Draw 压缩
});

// 指定当前活跃实例数量 [0..count)
pool.setCount(100_000);
```

### `'trs'`（48B）与 `'mat4'`（64B）布局说明

- **`'trs'`（推荐默认，`transformStride === 12`）**：每个实例占 12 个 `f32`（3 个 16 字节对齐向量）：
  `[px, py, pz, 0, qx, qy, qz, qw, sx, sy, sz, 0]`
  直接写入位置、单位四元数和缩放即可，彻底省去 JS 侧矩阵乘法，并降低 25% 传输带宽。
- **`'mat4'`（`transformStride === 16`）**：每个实例占 16 个 `f32`，列主序（column-major）4×4 世界矩阵。适合你已有外部物理引擎（如 Rapier/PhysX）直接输出 4×4 矩阵的场景。

## 2. 零拷贝写入：`writeTransforms`、`writeColors`、`writeUserData`

为了防止任何 WASM 堆扩容导致 `ArrayBuffer` 分离（detached），所有零拷贝写入都在同步回调函数内完成：

```ts
// 初始化 10 万个立方体的位置、旋转、缩放与逐实例线性 RGBA 颜色
pool.writeTransforms((buf, count, stride) => {
  const side = Math.ceil(Math.cbrt(count));
  const spacing = 2.0;
  const half = (side - 1) * spacing * 0.5;

  for (let i = 0; i < count; i++) {
    const x = (i % side) * spacing - half;
    const y = (Math.floor(i / side) % side) * spacing - half;
    const z = Math.floor(i / (side * side)) * spacing - half;
    const o = i * stride; // 'trs' 模式下 stride === 12

    // Position (vec4, w 为填充)
    buf[o] = x;
    buf[o + 1] = y;
    buf[o + 2] = z;
    buf[o + 3] = 0;

    // Quaternion (单位四元数 x, y, z, w)
    buf[o + 4] = 0;
    buf[o + 5] = 0;
    buf[o + 6] = 0;
    buf[o + 7] = 1;

    // Scale (vec4, w 为填充)
    buf[o + 8] = 1;
    buf[o + 9] = 1;
    buf[o + 10] = 1;
    buf[o + 11] = 0;
  }
});

pool.writeColors((buf, count) => {
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    buf[o] = (i % 97) / 97;
    buf[o + 1] = 0.45 + ((i % 31) / 31) * 0.4;
    buf[o + 2] = 0.85;
    buf[o + 3] = 1.0;
  }
});
```

::: danger 切勿缓存回调中的 `buf` 视图！
`buf` 直接指向实时的 `WebAssembly.Memory.buffer`。**任何**后续 WASM 内存分配（如 `pool.reserve()`、创建新池或调用 `scene.loadGLB()`）都可能触发 `WebAssembly.Memory.grow()`，瞬间让旧 `ArrayBuffer` 变为 detached（`byteLength === 0`）。
每次进入 `writeTransforms` / `writeColors` / `writeUserData` 时，底层桥接都会自动校验并安全重绑视图——因此请**只在回调内部同步使用 `buf`**，绝不要将其保存到外部变量。
:::

## 3. 局部增量更新（`DirtyMask` 与单实例显隐）

如果一帧中只有前 500 个实例移动，无需重新上传全部 10 万个实例的数据！只需传入 `dirtyStart` 和 `dirtyCount`：

```ts
// 仅更新并上传索引 [1000, 1500) 的 500 个实例变换
pool.writeTransforms(
  (buf, _count, stride) => {
    for (let i = 1000; i < 1500; i++) {
      const o = i * stride;
      buf[o + 1] += 0.05; // 修改 Y 坐标
    }
  },
  1000, // dirtyStart
  500,  // dirtyCount
);
```

也可以配合 `DirtyMask` 显式标记需要上传的缓冲区位掩码：

```ts
import { DirtyMask } from '@gpujs-org/core';

// DirtyMask 常量：TRANSFORMS (1) | COLORS (2) | USER_DATA (4) | FLAGS (8) | ALL (15)
pool.markDirtyRange(0, 64, DirtyMask.TRANSFORMS | DirtyMask.COLORS);

// 单独切换第 42 号实例的可见性（仅上传 4 字节 flags 切片）
pool.setInstanceVisible(42, false);
```

## 4. 无损动态扩容：`reserve()`

当业务运行期需要增加更多实例超过初始 `capacity` 时，调用 `pool.reserve(newCapacity)` 即可同步扩容 Rust 暂存缓冲区与 GPU Storage Buffer，同时**完整保留 `[0..oldCapacity)` 中的全部已有变换、颜色、用户数据与可见性标志**：

```ts
if (neededCount > pool.capacity) {
  pool.reserve(Math.ceil(neededCount * 1.5));
}
pool.setCount(neededCount);
// 扩容后旧缓存视图已自动失效，下一次 writeTransforms 会安全绑定到新内存地址
```

## 5. 实时遥测与视锥剔除调试

`WebGPURenderer` 内置了零管线停顿的 Ping-Pong 双缓冲异步统计回读，通过 `renderer.getFrameStats()` 即可在 HUD 上展示精准的 GPU 剔除效率：

```ts
renderer.setAnimationLoop((dt) => {
  controls.update(dt);
  renderer.render(scene, camera);

  const stats = renderer.getFrameStats();
  // stats.totalInstances   — 活跃实例总数（如 100000）
  // stats.visibleInstances — 通过 GPU 视锥剔除后实际绘制的数量（如 30012）
  // stats.culledRatio      — 剔除比例 [0, 1]（如 0.70）
  // stats.drawCalls        — 本帧提交的 DrawCall 次数
  // stats.cpuFrameTimeMs   — 指数平滑后的单帧 CPU 耗时（ms）
  // stats.fps              — 指数平滑后的实时帧率
});
```

你还可以随时开启**视锥冻结可视化调试**，锁定当前剔除视锥并绘制线框，随后移动相机从旁观视角检查 GPU 视锥剔除的精确边界：

```ts
// 冻结剔除视锥并显示调试线框
renderer.setFreezeCullingFrustum(true);

// 恢复跟随主相机正常剔除
renderer.setFreezeCullingFrustum(false);
```

::: tip 阴影与实例化池联动
`InstancedPool` 默认支持 `castShadow = true` 和 `receiveShadow = true`。引擎为每个池分配了独立的阴影剔除参数与间接绘制缓冲，确保即使物体位于主相机视野外、但仍处于方向光视锥内时，它投射进主视野的软阴影依然完整准确，绝不会突然消失。
:::
