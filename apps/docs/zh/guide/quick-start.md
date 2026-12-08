# 5 分钟快速上手

本指南将带你从零搭建一个完整的交互式 WebGPU 3D 场景，包含：

- 带有 **4× MSAA、ACES 色调映射与物理 Bloom** 的 `WebGPURenderer`
- 旋转的金属质感 **PBR 立方体**（投射阴影）
- 接收 **Reverse-Z PCF 软阴影** 的哑光地面
- 主方向光 + 暖色补光点光源
- 支持阻尼惯性的 **`OrbitControls`** 相机交互与规范的资源清理

你也可以随时打开 [在线演示台（PBR 展台）](https://gpujs.org/playground/?demo=pbr&lang=zh) 查看实际渲染效果。

## 1. 准备画布容器

在 `index.html` 中放置一个占满视口的 `<canvas>` 元素：

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <title>gpujs 快速上手</title>
    <style>
      html,
      body {
        margin: 0;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: #0b0e14;
      }
      #viewport {
        width: 100%;
        height: 100%;
        display: block;
      }
    </style>
  </head>
  <body>
    <canvas id="viewport"></canvas>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

## 2. 编写主程序 `src/main.ts`

```ts
import {
  BoxGeometry,
  DirectionalLight,
  GpuJsError,
  Mesh,
  OrbitControls,
  PbrMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Scene,
  WebGPURenderer,
} from '@gpujs-org/core';

async function main() {
  const canvas = document.querySelector<HTMLCanvasElement>('#viewport')!;

  // 1. 异步初始化渲染器（支持 WebGPU 时启动 Rust/WASM 核心；移动端无 WebGPU 时自动懒加载 28 KB WebGL2 后端）
  let renderer: WebGPURenderer;
  try {
    renderer = await WebGPURenderer.create(canvas, {
      autoResize: true,
      maxDevicePixelRatio: 2,
      msaa: 4,
      toneMapping: 'aces',
      exposure: 1.0,
      bloom: {
        enabled: true,
        threshold: 1.0,
        intensity: 0.35,
      },
      // 默认 backend: 'auto', fallback: 'webgl2'（如需强制纯 WebGPU 可传 fallback: 'none'）
    });
    console.log(`gpujs 已就绪，当前后端：${renderer.backend}`);
  } catch (err) {
    if (err instanceof GpuJsError && (err.code === 'WEBGPU_UNAVAILABLE' || err.code === 'ADAPTER_NOT_FOUND')) {
      document.body.innerHTML =
        '<p style="color:#fff;padding:24px;">当前设备暂不支持 WebGPU 或 WebGL2，请升级浏览器或开启硬件加速。</p>';
      return;
    }
    throw err;
  }

  // 2. 创建场景与透视相机（Reverse-Z 默认近/远平面为 0.05..50,000）
  const scene = new Scene();
  scene.background = [0.05, 0.06, 0.09, 1.0];

  const camera = new PerspectiveCamera(
    50,
    canvas.clientWidth / Math.max(canvas.clientHeight, 1),
    0.05,
    50_000,
  );
  camera.position.set(3.2, 2.4, 4.2);

  // 3. 挂载零依赖阻尼轨道控制器
  const controls = new OrbitControls(camera, canvas, {
    target: [0, 0.6, 0],
    enableDamping: true,
    dampingFactor: 8.0,
    minDistance: 1.5,
    maxDistance: 20,
  });

  // 4. 创建旋转的 PBR 金属立方体（默认 castShadow = true, receiveShadow = true）
  const boxGeo = BoxGeometry.create(1.2, 1.2, 1.2);
  const boxMat = new PbrMaterial({
    baseColor: [0.95, 0.68, 0.24, 1.0],
    metallic: 0.85,
    roughness: 0.22,
    emissive: [0.06, 0.02, 0.0],
  });
  const cube = new Mesh(boxGeo, boxMat);
  cube.position.set(0, 0.9, 0);

  // 5. 创建接收阴影的哑光地面（PlaneGeometry 默认朝向 +Z，绕 X 旋转 -90° 平铺在 XZ 平面）
  const floorGeo = PlaneGeometry.create(14, 14);
  const floorMat = new PbrMaterial({
    baseColor: [0.18, 0.2, 0.25, 1.0],
    metallic: 0.05,
    roughness: 0.85,
  });
  const floor = new Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.castShadow = false;
  floor.receiveShadow = true;

  // 6. 添加投射软阴影的方向光与补光点光源
  const sun = new DirectionalLight({
    color: [1.0, 0.97, 0.92],
    intensity: 3.2,
    direction: [4, 7, 5],
    castShadow: true,
    shadowMapSize: 2048,
    shadowBounds: { left: -6, right: 6, bottom: -6, top: 6, near: 0.5, far: 30 },
  });

  const rimLight = new PointLight({
    color: [0.35, 0.65, 1.0],
    intensity: 8.0,
    position: [-2.5, 2.0, -2.5],
    range: 12.0,
  });

  scene.add(cube, floor, sun, rimLight);

  // 7. 启动渲染循环（dt 单位为秒，已自动上限钳制至 0.1s 防止切后台后动画跳变）
  renderer.setAnimationLoop((dt, elapsed) => {
    cube.rotateY(dt * 0.7);
    cube.position.y = 0.9 + Math.sin(elapsed * 2.0) * 0.15;
    controls.update(dt);
    renderer.render(scene, camera);
  });

  // 8. 页面卸载或 SPA 路由切换时显式释放事件与 GPU 资源
  window.addEventListener('beforeunload', () => {
    controls.dispose();
    boxGeo.dispose();
    boxMat.dispose();
    floorGeo.dispose();
    floorMat.dispose();
    renderer.dispose();
  });
}

main();
```

## 代码要点拆解

1. **无需手动处理 Resize 与相机宽高比**：当 `autoResize: true`（默认）时，`WebGPURenderer` 通过 `ResizeObserver` 自动调整 WebGPU Swapchain 物理像素尺寸，并在每次 `renderer.render(scene, camera)` 时同步更新 `PerspectiveCamera.aspect`。
2. **响应式变换零心智负担**：修改 `cube.position.y`、`cube.rotateY(...)` 或 `floor.rotation.x` 会自动设置脏标记，在 `render()` 时由二进制命令流批量提交给 Rust 核心组装世界矩阵，**无需手动调用 `updateMatrix()`**。
3. **默认自带软阴影与 HDR 质感**：`DirectionalLight` 开启 `castShadow: true` 后，Render Graph 会自动激活 `ShadowMapPass`；同时高光超过 `threshold` 的区域会通过 6 级物理 Bloom 自然泛光，再经 ACES 色调映射输出到屏幕。

## 接下来探索什么？

- 理解核心原理：[坐标系与 Reverse-Z 深度](/zh/concepts/coordinates-reverse-z) · [WebGL2 兼容与移动端适配](/zh/concepts/webgl2-compatibility)
- 加载外部资产：[加载 glTF 2.0 与 HDR 环境](/zh/tutorials/gltf-and-hdr)
- 挑战海量物体：[10 万级 GPU-Driven 实例化](/zh/tutorials/instancing-100k)
- 体验全部在线示例：[PBR 展台](https://gpujs.org/playground/?demo=pbr&lang=zh) · [层级动画](https://gpujs.org/playground/?demo=hierarchy&lang=zh) · [10 万实例化](https://gpujs.org/playground/?demo=instancing&lang=zh) · [双轨拾取](https://gpujs.org/playground/?demo=picking&lang=zh) · [自定义 WGSL](https://gpujs.org/playground/?demo=custom-wgsl&lang=zh)
