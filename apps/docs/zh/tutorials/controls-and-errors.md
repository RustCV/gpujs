# OrbitControls 与错误处理

本节介绍内置零依赖相机控制器 `OrbitControls` 的交互规范与参数配置，以及生产环境中必须做好的 `GpuJsError` 降级与 `DEVICE_LOST` 恢复机制。

## 零依赖阻尼 `OrbitControls`

`OrbitControls` 基于纯 TypeScript 球面坐标（`radius`, `phi`, `theta`）实现，**零第三方依赖**，与 `PerspectiveCamera` 和 `OrthographicCamera` 均可配合使用。

### 默认键鼠与触摸映射

| 操作方式 | 交互行为 |
| --- | --- |
| **鼠标左键拖拽** / **单指滑动** | 围绕 `target` 球面轨道旋转 |
| **鼠标右键拖拽** / **中键拖拽** / **Shift + 左键拖拽** | 沿当前屏幕平面平移 `target` 与相机 |
| **鼠标滚轮** | 以对数倍率平滑拉近/拉远 |
| **双指捏合 / 双指滑动** | 同步缩放与屏幕平面平移 |

::: tip 移动端手势防冲突配置
在移动端页面中，请务必为 `<canvas>` 设置 CSS 样式 `touch-action: none;`，防止单指旋转或双指缩放触发浏览器的下拉刷新或页面滚动。
:::

### 配置参数与常用方法

```ts
import { OrbitControls } from '@gpujs-org/core';

const controls = new OrbitControls(camera, canvas, {
  target: [0, 1.0, 0],          // 初始观察焦点（默认 [0, 0, 0]）
  enableDamping: true,          // 开启指数惯性阻尼（默认 true）
  dampingFactor: 8.0,           // 阻尼响应速度（默认 8.0，与帧率无关）
  rotateSpeed: 1.0,             // 旋转灵敏度（默认 1.0）
  panSpeed: 1.0,                // 平移灵敏度（默认 1.0）
  zoomSpeed: 1.0,               // 缩放灵敏度（默认 1.0）
  minDistance: 1.0,             // 最小缩放半径（默认 0.5）
  maxDistance: 120.0,           // 最大缩放半径（默认 500.0）
  minPolarAngle: 0.1,           // 最小俯仰角（距 +Y 顶轴弧度，默认 0.05）
  maxPolarAngle: Math.PI * 0.48, // 最大俯仰角（例如禁止穿入地面下方，默认 Math.PI - 0.05）
  enabled: true,                // 可随时临时关闭交互而不卸载监听器（默认 true）
});

// 每帧在渲染循环中推进阻尼插值并更新相机姿态
renderer.setAnimationLoop((dt) => {
  controls.update(dt);
  renderer.render(scene, camera);
});
```

### 聚焦切换、外部相机同步与安全清理

```ts
// 1. 平滑将焦点切换到新坐标（开启阻尼时会自然缓动过去）
controls.setTarget(4, 1.2, -2);

// 2. 如果外部代码直接修改了 camera.position，调用 syncFromCamera() 同步内部球面状态
camera.position.set(10, 8, 10);
controls.syncFromCamera();

// 3. 在 SPA 路由卸载 / 组件销毁时务必调用 dispose()，彻底移除 canvas 与 window 上的监听器
controls.dispose();
```

## 结构化错误体系：`GpuJsError`

`@gpujs-org/core` 的所有 JS 侧校验与 Rust/WASM 跨边界异常都会统一规范化为 **`GpuJsError`** 实例，你可以基于稳定的机器可读错误码 `err.code` 编写确定性分支，而无需脆弱地正则匹配报错文案。

### 全部 `GpuJsErrorCode` 错误码速查表

| 错误码 (`code`) | 触发原因 | 建议处理方式 |
| --- | --- | --- |
| `'WEBGPU_UNAVAILABLE'` | 浏览器无 `navigator.gpu`（旧版浏览器、非 HTTPS 域名或已禁用 WebGPU） | 展示友好的浏览器升级/兼容性降级提示卡片 |
| `'ADAPTER_NOT_FOUND'` | 存在 `navigator.gpu`，但无法获取可用物理 GPU 适配器（如黑名单驱动、无头虚拟机） | 提示用户检查显卡驱动或硬件加速设置 |
| `'DEVICE_LOST'` | WebGPU 设备丢失、驱动重置（TDR）、显存耗尽或未恢复的管线故障 | 监听 `renderer.onDeviceLost()`，清理旧实例并按需重建或提示刷新 |
| `'INVALID_HANDLE'` | 访问已 `dispose()` 的渲染器/资源，或在 `WebGPURenderer.create()` 之前调用 `loadGLB()`/`setEnvironmentHDR()` | 检查资源生命周期与初始化先后顺序 |
| `'CYCLE_DETECTED'` | `node.add(child)` 导致节点将自身或祖先节点作为子节点，形成层级环路 | 修正场景图父子挂载逻辑 |
| `'BUFFER_LAYOUT_ERROR'` | `Geometry.fromAttributes()` 属性数组长度不合法，或 `Texture.fromTypedArray()` 字节长度不等于 `w * h * 4` | 检查输入缓冲的长度与对齐关系 |
| `'OUT_OF_BOUNDS'` | 顶点索引越界、`InstancedPool` 容量 `<= 0`、`setCount` / `markDirtyRange` / `setInstanceVisible` 超出容量范围 | 校验索引或先调用 `pool.reserve()` 扩容 |
| `'ASSET_DECODE_ERROR'` | 贴图、`.hdr` 或 `.glb` 网络拉取返回非 2xx 状态码，或二进制文件损坏/格式不支持 | 提示用户文件损坏或检查资源路径与 CORS 响应头 |
| `'SHADER_COMPILATION_ERROR'` | `CustomShaderMaterial` 的 WGSL 存在语法、类型或一致性控制流校验错误 | 向开发者展示 `err.message` 中的具体 WGSL 行号，保留原有正常材质 |
| `'COMMAND_DECODE_ERROR'` | Rust 侧二进制命令解码器收到非法指令流（通常为不匹配的包版本） | 检查 `@gpujs-org/core` JS 与 WASM 产物版本是否一致 |

## 生产级初始化降级、严格模式与 `onDeviceLost()` 恢复模板

默认情况下（`fallback: 'webgl2'`），当浏览器不支持 WebGPU 或无法获取 GPU 适配器时，`WebGPURenderer.create()` 会跳过 `.wasm` 下载并自动懒加载 `28.2 KB` gzip 的隔离式 WebGL2 兼容后端（详见 [WebGL2 兼容与移动端适配](/zh/concepts/webgl2-compatibility)）。

如果你的业务需要**严格仅限 WebGPU**（或需处理 WebGPU 与 WebGL2 均不可用的极端环境），可通过 `fallback: 'none'` 与 `GpuJsError` 编写确定性容错逻辑：

```ts
import { GpuJsError, WebGPURenderer } from '@gpujs-org/core';

export async function createResilientRenderer(
  canvas: HTMLCanvasElement,
  onFallbackBanner: (reason: string) => void,
  onRecoverRequested: () => void,
  strictWebGpuOnly = false,
): Promise<WebGPURenderer | null> {
  try {
    const renderer = await WebGPURenderer.create(canvas, {
      msaa: 4,
      toneMapping: 'aces',
      // 传入 fallback: 'none' 时禁止降级至 WebGL2，不可用则直接抛出结构化 GpuJsError
      fallback: strictWebGpuOnly ? 'none' : 'webgl2',
    });

    console.info(`[gpujs] 已就绪，当前渲染后端: ${renderer.backend}`);

    // 订阅异步 GPU 设备丢失事件（返回取消订阅函数）
    const unsubscribe = renderer.onDeviceLost((err) => {
      console.error(`[gpujs] GPU 设备丢失 (${err.code}):`, err.message);
      unsubscribe();
      renderer.dispose();
      onRecoverRequested();
    });

    return renderer;
  } catch (rawErr) {
    const err = GpuJsError.fromUnknown(rawErr);

    switch (err.code) {
      case 'WEBGPU_UNAVAILABLE':
        onFallbackBanner('您的浏览器暂不支持所需的图形后端，请使用新版 Chrome / Edge / Safari 并在 HTTPS 环境下访问。');
        return null;
      case 'ADAPTER_NOT_FOUND':
        onFallbackBanner('未检测到可用的 GPU 适配器，请确认浏览器已开启硬件加速。');
        return null;
      default:
        onFallbackBanner(`3D 引擎初始化失败 (${err.code})：${err.message}`);
        return null;
    }
  }
}
```

::: tip 善用 `GpuJsError.fromUnknown()`
当你把 `@gpujs-org/core` 封装进自己的业务异步初始化流程时，可以使用 `GpuJsError.fromUnknown(err)` 将任意捕获的未知异常（包括来自 WASM 边界的对象）统一转换为标准的 `GpuJsError` 实例，方便上报监控系统。
:::
