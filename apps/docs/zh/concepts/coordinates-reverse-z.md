# 坐标系与 Reverse-Z 深度

理解坐标系约定与深度缓冲原理，能帮助你在构建大尺度场景、编写自定义 WGSL 着色器以及调试相机与阴影时少走弯路。

## 右手 Y-up 世界坐标系

`gpujs` 遵循与 glTF 2.0 和 Three.js 一致的**右手 Y-up 坐标系**：

- **`+X`**：向右
- **`+Y`**：向上
- **`+Z`**：指向屏幕外（观察者方向）
- **相机与节点默认朝向**：沿局部 **`-Z`** 方向向前看（调用 `camera.lookAt(target)` 或 `node.lookAt(target)` 时，会将局部 `-Z` 对准 `target`）
- **正面缠绕顺序（Front Face Winding）**：逆时针（CCW），默认开启背面剔除（`cullMode: 'back'`）
- **旋转角度单位**：`Euler`、`rotateX/Y/Z`、`SpotLight` 锥角与 `scene.environmentRotation` 统一使用**弧度（radians）**；唯有 `PerspectiveCamera` 的垂直视场角 `fov` 使用**角度（degrees）**，贴合图形学与日常直觉。

![左手坐标系与右手坐标系对比图示](/images/coordinate-system.jpg)

*左手坐标系（左）与右手坐标系（右）对比：`gpujs` 采用右侧的 **右手 Y-up 坐标系**（`+X` 向右、`+Y` 向上、`+Z` 朝向观察者，相机沿 `-Z` 向前看）。*

## 为什么采用 Reverse-Z `[1, 0]` 浮点深度？

在传统的 OpenGL / WebGL 管线中，NDC 深度范围为 `[-1, 1]`，写入深度缓冲后近平面对应 `0.0`，远平面对应 `1.0`。透视投影的非线性变换遵循 $z_{\text{ndc}} \propto 1 / z_{\text{view}}$，这意味着场景中绝大部分远景几何体都会被压缩在 `[0.99, 1.0]` 这一极窄区间内。

问题在于，IEEE 754 单精度浮点数（`f32`）的指数分布特性恰好相反：

- 在接近 **`1.0`** 的区间，相邻两个可表示浮点数的步长非常稀疏；
- 在接近 **`0.0`** 的区间，指数不断减小，精度呈**指数级加密**。

传统深度映射把"最需要精度的远距离区间"塞进了"浮点数最粗糙的区域"，结果一旦场景 `near` 设小或 `far` 设大，远处共面或贴近的建筑、道路和 CAD 零件就会产生严重的 **Z-Fighting（深度闪烁）**。

`gpujs` 全管线（包括主 HDR 通道、阴影深度通道与 GPU 拾取通道）原生采用 **Reverse-Z + `Depth32Float`**：

| 管线参数 | 传统正向深度（WebGL） | gpujs Reverse-Z（WebGPU） |
| --- | --- | --- |
| **NDC Z 范围** | `[-1.0, 1.0]` | `[0.0, 1.0]`（WebGPU 原生） |
| **近平面深度值** | `0.0` | **`1.0`** |
| **远平面深度值** | `1.0` | **`0.0`** |
| **深度纹理格式** | `Depth24Plus`（整型） | **`Depth32Float`**（32 位浮点） |
| **深度清除值** | `1.0` | **`0.0`** |
| **深度比较函数** | `LessEqual` | **`GreaterEqual`**（值越大越近） |

通过将近平面映射到 `1.0`、远平面映射到 `0.0`，透视投影的 `1 / z` 远距压缩恰好与 `f32` 接近 `0.0` 的超高浮点精度相互抵消，使得从几厘米到数万米范围内的深度分辨率都近乎均匀。

::: tip 延伸阅读
如果你想进一步了解底层数学推导与 `wgpu` 渲染状态配置，请参阅 [技术简报 01：wgpu 资源模型与 Reverse-Z](/zh/briefings/01-wgpu-and-reverse-z)。
:::

## 透视相机（`PerspectiveCamera`）最佳实践

得益于 Reverse-Z，`PerspectiveCamera` 的默认裁剪面范围直接设置为 `near = 0.05`、`far = 50_000`：

```ts
import { PerspectiveCamera } from '@gpujs-org/core';

// 参数顺序：fovDeg (默认 50), aspect (默认 1), near (默认 0.05), far (默认 50_000)
const camera = new PerspectiveCamera(50, 16 / 9, 0.05, 50_000);
camera.position.set(0, 4, 10);
camera.lookAt([0, 0, 0]);
```

实践建议：

1. **无需手动在 `resize` 时更新 `camera.aspect`**：`WebGPURenderer.render(scene, camera)` 会在每帧检测画布物理像素宽高比变化并自动同步 `camera.aspect`。
2. **依然不要把 `near` 设为 `0` 或极小值（如 `1e-5`）**：尽管 Reverse-Z 大幅改善了远距精度，`near` 仍决定近处的分辨率尺度，一般室内/模型展示使用 `0.05 ~ 0.1`，大尺度城市/地形使用 `0.1 ~ 0.5` 即可获得极佳效果。
3. **动态修改属性即刻生效**：`camera.fov`、`camera.near`、`camera.far`、`camera.layers` 与 `camera.position` / `quaternion` / `rotation` 均为响应式属性，修改后会在下一帧自动通过 64 字节 `UPDATE_CAMERA` 指令同步到 GPU。

## 正交相机（`OrthographicCamera`）最佳实践

工程制图、CAD 三视图、等距俯视角（Isometric）与 2D/UI 叠加层适合使用 `OrthographicCamera`：

```ts
import { OrthographicCamera } from '@gpujs-org/core';

// 参数顺序：left, right, top, bottom, near (默认 0.1), far (默认 1000)
const ortho = new OrthographicCamera(-10, 10, 10, -10, 0.1, 1000);
ortho.position.set(20, 20, 20);
ortho.lookAt([0, 0, 0]);
```

当视口尺寸变化时，可以根据画布宽高比调用 `setBounds(left, right, top, bottom)` 保持纵横比不拉伸：

```ts
function updateOrthoBounds(ortho: OrthographicCamera, width: number, height: number, halfHeight = 10) {
  const aspect = width / Math.max(height, 1);
  ortho.setBounds(-halfHeight * aspect, halfHeight * aspect, halfHeight, -halfHeight);
}
```

## 32 位图层掩码（`layers`）

所有 `ObjectNode`、`InstancedPool` 与 `Camera` 都内置了 32 位无符号整型 `layers` 掩码（默认值为 `1`，即 `1 << 0`）。仅当 `(object.layers & camera.layers) !== 0` 时对象才会被该相机渲染（或在 `scene.raycast()` 中被命中）：

```ts
const LAYER_WORLD = 1 << 0;
const LAYER_GIZMO = 1 << 1;

gizmoMesh.layers = LAYER_GIZMO;
mainCamera.layers = LAYER_WORLD | LAYER_GIZMO;
```

## 编写自定义 WGSL 时的 Reverse-Z 注意事项

- 使用 `CustomShaderMaterial` 的 `'raw'` 模式时，引擎注入的 `frame.view_proj` 已经包含 Reverse-Z 投影矩阵，顶点着色器照常输出 `frame.view_proj * world_pos` 即可。
- 如果在片元着色器中读取或比较深度值，请记住：**`1.0` 代表最近，`0.0` 代表最远**。
- 使用 `renderer.pick()` 时，GPU 拾取通道同样基于 Reverse-Z 浮点深度与 `frame.inv_view_proj` 逆矩阵精确还原世界坐标。
