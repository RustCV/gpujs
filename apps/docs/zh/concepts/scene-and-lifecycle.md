# 场景图、渲染循环与资源释放

`gpujs` 采用**双层桥接架构**：开发者在 TypeScript 侧以熟悉的面向对象方式操作场景树，而真正的矩阵级联计算、空间索引、视锥剔除与 GPU 资源池全部运行在 Rust/WASM 核心中。

## 场景图层级：`Scene`、`ObjectNode` 与 `Mesh`

- **`ObjectNode`**：场景树的基础节点，拥有 `id`、`name`、`position`、`quaternion`、`rotation`、`scale`、`visible`、`layers`、`parent` 与 `children`。可用于组织空分组（Group）或作为 `.glb` 导入的层级骨架。
- **`Mesh`**：继承自 `ObjectNode`，将一份 `Geometry` 与一份 `Material` 绑定到节点上，并提供 `castShadow`（默认 `true`）和 `receiveShadow`（默认 `true`）开关。
- **`Scene`**：继承自 `ObjectNode`，作为整个 3D 世界的根节点，额外管理：
  - `scene.lights`：通过 `scene.add(light)` / `scene.remove(light)` 注册的分析光源
  - `scene.instancedPools`：通过 `scene.createInstancedPool(...)` 创建的 GPU 实例化池
  - `scene.background`、`scene.environmentIntensity`、`scene.environmentRotation`：背景与 HDR 环境控制

```ts
import { BoxGeometry, Mesh, ObjectNode, PbrMaterial, Scene } from '@gpujs-org/core';

const scene = new Scene();
const pivot = new ObjectNode(undefined, 'solar-pivot');
const planet = new Mesh(BoxGeometry.create(1, 1, 1), new PbrMaterial({ baseColor: [0.3, 0.7, 1.0, 1] }));
planet.name = 'planet-a';
planet.position.set(3, 0, 0);

pivot.add(planet);
scene.add(pivot);

// 按名称深度优先检索子节点
const found = scene.findByName('planet-a');
// 前序遍历整个子树
scene.traverse((node) => {
  console.log(node.id, node.name);
});
```

::: warning 严格防环校验
调用 `parent.add(child)` 时，引擎会自动沿祖先链检查是否构成自环或循环引用；如果检测到非法成环，会立即抛出错误码为 `'CYCLE_DETECTED'` 的 `GpuJsError`。另外，若 `child` 原本挂载在其他父节点下，`add()` 会自动将其从旧父节点安全剥离再挂载。
:::

你也可以在 [层级动画在线示例](https://gpujs.org/playground/?demo=hierarchy&lang=zh) 中直观体验父子变换级联效果。

## 响应式数学基元：`Vec3`、`Quat`、`Euler`

在 `gpujs` 中，节点的 `position`（`Vec3`）、`scale`（`Vec3`）、`quaternion`（`Quat`）和 `rotation`（`Euler`）全部内置了轻量级变更通知回调：

- 修改任意分量（如 `node.position.x = 2`、`node.scale.set(2, 1, 2)`）或调用 `node.rotateX/Y/Z()`、`node.lookAt()` 时，节点自动置位脏标记。
- 修改 `node.rotation`（内在 XYZ 欧拉角，弧度）会自动同步更新 `node.quaternion`。
- **世界矩阵完全在 Rust 侧按拓扑顺序统一合成**，JS 侧无需维护 `4×4` 矩阵缓存，也无需调用 `updateMatrixWorld()`。

## 批处理二进制 Command Buffer（每帧仅 1 次 FFI）

直接逐属性调用 WASM 函数会产生显著的 JS ↔ WASM 边界开销。`gpujs` 将所有增量变更封装为 4 字节对齐的小端序二进制命令流：

1. **零即时 FFI 开销**：构造 `new Mesh()`、`node.position.set(...)`、`material.roughness = 0.2`、`light.intensity = 5` 时，**不会立即触发任何 WASM 调用**，仅在 JS 侧标记对象为脏。
2. **渲染前统一编码**：调用 `renderer.render(scene, camera)` 时，`WebGPURenderer` 遍历场景，仅对新建或变脏的资源编码紧凑二进制指令（例如节点变换 `SET_TRANSFORM_TRS` 仅 44 字节、材质更新 `UPDATE_PBR_MATERIAL` 仅 80 字节、灯光更新 `UPDATE_LIGHT` 仅 68 字节）。
3. **单次提交执行**：整个渲染帧的全部状态变更合并为一次 `wasm.submit_commands(bytes)` 提交，随后调用 `wasm.render(camera.id, elapsedSec)` 执行 GPU 渲染。

## 渲染循环与 `ResizeObserver`

`renderer.setAnimationLoop(callback)` 内置了生产级帧循环管理：

- 回调签名 `(dt: number, elapsed: number) => void`，单位均为秒。
- **`dt` 自动钳制至 `<= 0.1s`**：当用户切换浏览器标签页再切回时，不会因为巨大的帧间隔导致物理模拟或相机阻尼爆炸。
- 自动计算指数平滑的 `fps` 与 `cpuFrameTimeMs`，可通过 `renderer.getFrameStats()` 实时读取。
- 传入 `null` 即可停止循环：`renderer.setAnimationLoop(null)`。
- 默认 `autoResize: true` 会自动通过 `ResizeObserver` 监测 `<canvas>` CSS 尺寸变化并结合 `maxDevicePixelRatio`（默认 `2`）调整 Swapchain 物理分辨率；若需手动接管尺寸控制，可将 `autoResize: false` 并自行调用 `renderer.setSize(cssW, cssH, dpr?)`。

## 多场景切换隔离

单个 `WebGPURenderer` 实例可以安全渲染多个独立的 `Scene` 对象（例如主视图场景与预览切换场景）。

当 `renderer.render(sceneB, cameraB)` 检测到当前场景与上一帧 `sceneA` 不同时，渲染器会自动：

1. 隐藏上一场景 `sceneA` 的根节点、临时禁用其 `lights` 与 `instancedPools`；
2. 将 `sceneB` 的背景、HDR 环境参数、光源、实例化池与可见状态标记为脏并完整恢复。

这避免了不同场景间的光照串扰或残留网格闪烁，无需反复销毁重建资源。

## 双层 GPU 资源生命周期管理

WebGPU 显存与 WASM 堆内存不受 JavaScript 垃圾回收直接控制，因此 `gpujs` 提供了 **“显式确定性释放 + GC 安全网”** 双层机制：

1. **显式 `.dispose()`（推荐首选）**：
   以下所有持有 GPU/WASM 句柄的对象均提供幂等的 `.dispose()` 方法：
   - `Geometry.dispose()`
   - `Texture.dispose()`
   - `BasicMaterial.dispose()` / `PbrMaterial.dispose()` / `CustomShaderMaterial.dispose()`
   - `ObjectNode.dispose()` / `Mesh.dispose()`
   - `Light.dispose()`（含 `DirectionalLight` / `PointLight` / `SpotLight`）
   - `Camera.dispose()`
   - `InstancedPool.dispose()`
   - `OrbitControls.dispose()`（移除全部 DOM / `window` 事件监听）
   - `WebGPURenderer.dispose()`（停止循环、断开 `ResizeObserver` 并立即销毁整套 WebGPU 引擎状态）

   调用资源的 `.dispose()` 会向二进制命令流追加对应的 `DESTROY_*` 指令，并在下一次提交时立即释放对应显存；再次访问已销毁的资源会抛出 `GpuJsError('INVALID_HANDLE')`。

2. **`FinalizationRegistry` 兜底回收**：
   即便业务代码遗漏了某张纹理、几何体或节点的 `.dispose()`，渲染器在首次同步该对象时也会向 `FinalizationRegistry` 注册清理令牌。当对象被 JS 引擎 GC 回收时，回调会自动向命令流写入 `DESTROY_*` 指令，防止长时间运行的 SPA 发生隐性 VRAM 泄漏。

::: tip 最佳实践：SPA 组件卸载清理清单
在 React `useEffect` / Vue `onUnmounted` 卸载阶段，始终按"控制器 → 业务资源（可选）→ `renderer.dispose()`"顺序清理。调用 `renderer.dispose()` 会一次性释放该渲染器绑定的全部 Rust 与 WebGPU 底层对象。
:::
