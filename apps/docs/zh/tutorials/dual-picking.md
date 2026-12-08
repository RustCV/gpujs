# 双轨拾取（SAH BVH + GPU ID-Buffer）

在实际 3D 交互应用中，很难用单一拾取算法通吃所有需求：CAD 建模与贴花需要**毫秒级同步的精确三角面、插值法线与 UV**，而十万级动态实例化和矩形框选则需要**与几何复杂度无关的 $O(1)$ 像素级拾取**。

因此 `gpujs` 原生内置了**双轨拾取系统**，你可以在同一个场景中按需自由组合。直接体验可前往 [双轨拾取在线演示](https://gpujs.org/playground/?demo=picking&lang=zh)。

## 选型对照：CPU SAH BVH vs GPU ID-Buffer

| 对比维度 | CPU 轨道：`scene.raycast()` | GPU 轨道：`renderer.pick()` / `pickRect()` |
| --- | --- | --- |
| **底层实现** | Rust 8-Bin SAH BVH + Möller–Trumbore 求交（按几何体懒构建缓存） | 离屏 `Rgba32Uint` ID+Reverse-Z 深度位打包缓冲 + 异步只读回读 |
| **调用方式** | **完全同步**，零异步延迟 | 异步 `Promise`（内置 FIFO 队列防并发 Staging Buffer 冲突） |
| **典型耗时** | 5 万面网格单次求交 **`< 0.5 ms`** | $O(1)$ 与实例数量无关，天然支持 10 万级 `InstancedPool` |
| **返回字段** | `nodeId`、`distance`、`point`、`normal`、`uv`、`triangleIndex` | `pick`: `nodeId`、`instanceId`、`worldPosition`<br>`pickRect`: 去重后的 `{ nodeId, instanceId }[]` |
| **典型场景** | 鼠标悬停实时吸附、表面法线放置、精准三角面检测、射线遮挡判定 | 海量 `InstancedPool` 点选、Shift+拖拽矩形框选、含顶点形变物体的屏幕命中 |

## 轨道一：CPU 同步 SAH BVH 光线投射

通过 `camera.screenPointToRay()` 将画布局部 CSS 坐标投射为世界空间射线，再交给 `scene.raycast()` 同步执行求交：

```ts
import { PerspectiveCamera, Scene } from '@gpujs-org/core';

canvas.addEventListener('pointermove', (e) => {
  const rect = canvas.getBoundingClientRect();
  const cssX = e.clientX - rect.left;
  const cssY = e.clientY - rect.top;

  // 1. 生成世界空间射线（同时支持 PerspectiveCamera 与 OrthographicCamera）
  const ray = camera.screenPointToRay(cssX, cssY, rect.width, rect.height);

  // 2. 同步求交，结果按世界空间 distance 由近到远升序排列
  const hits = scene.raycast(ray, {
    layers: 0xffff_ffff,   // 可选：32 位图层掩码，默认全选
    maxDistance: 500,      // 可选：最大命中距离，默认 Infinity
    includeHidden: false,  // 可选：是否检测 visible = false 的节点，默认 false
  });

  if (hits.length > 0) {
    const hit = hits[0];
    console.log({
      nodeId: hit.nodeId,           // 命中的 ObjectNode / Mesh ID
      distance: hit.distance,       // 射线起点到交点的世界距离
      point: hit.point,             // 世界坐标 [x, y, z]
      normal: hit.normal,           // 经过逆转置法线矩阵变换的单位世界法线
      uv: hit.uv,                   // 重心插值纹理坐标 [u, v]
      triangleIndex: hit.triangleIndex,
    });
  }
});
```

::: info 懒构建与内存友好
普通网格在不调用 `scene.raycast()` 时不会占用任何 BVH 内存；只有首次射线粗筛通过该节点的 AABB 时，Rust 核心才会为其对应的 `Geometry` 构建 32 字节扁平节点 SAH BVH 并全局缓存复用。多个共享同一 `Geometry` 的 `Mesh` 只构建一次 BVH。
:::

## 轨道二：GPU 单点拾取与世界坐标还原

对 `InstancedPool` 中的单个实例或任意可见网格执行像素级拾取时，调用 `renderer.pick(cssX, cssY, camera?)`：

```ts
canvas.addEventListener('click', async (e) => {
  const rect = canvas.getBoundingClientRect();
  const cssX = e.clientX - rect.left;
  const cssY = e.clientY - rect.top;

  // 传入画布局部 CSS 坐标即可，渲染器会自动按 DPR 换算到物理像素
  const hit = await renderer.pick(cssX, cssY, camera);
  if (!hit) {
    console.log('点击了空白背景');
    return;
  }

  console.log('GPU 命中:', {
    nodeId: hit.nodeId,               // 普通 Mesh 为 node.id，InstancedPool 为 pool.id
    instanceId: hit.instanceId,       // 普通 Mesh 为 0，InstancedPool 为原始逻辑实例索引
    worldPosition: hit.worldPosition, // 由 Reverse-Z 深度反投影还原的精确世界坐标
  });
});
```

## 完整实战：Shift + 拖拽矩形框选高亮 `InstancedPool`

下面的完整示例演示如何将 `OrbitControls` 与 `renderer.pickRect()` 组合，实现 CAD/编辑器常见的 **Shift + 左键拖拽框选** 并高亮命中的实例：

```ts
import { InstancedPool, OrbitControls, PerspectiveCamera, WebGPURenderer } from '@gpujs-org/core';

export function setupMarqueeSelection(
  canvas: HTMLCanvasElement,
  overlayBox: HTMLDivElement, // position: fixed; pointer-events: none; 虚线选框 DOM
  renderer: WebGPURenderer,
  camera: PerspectiveCamera,
  controls: OrbitControls,
  pool: InstancedPool,
) {
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let selected = new Set<number>();

  const applyHighlight = (nextSelected: Set<number>) => {
    const affected = new Set<number>([...selected, ...nextSelected]);
    if (affected.size === 0) return;

    let minIdx = Number.POSITIVE_INFINITY;
    let maxIdx = -1;
    for (const idx of affected) {
      if (idx < minIdx) minIdx = idx;
      if (idx > maxIdx) maxIdx = idx;
    }

    // 仅更新并上传受影响区间的颜色切片
    pool.writeColors(
      (buf) => {
        for (const idx of affected) {
          const o = idx * 4;
          if (nextSelected.has(idx)) {
            buf[o] = 1.0;
            buf[o + 1] = 0.85;
            buf[o + 2] = 0.15;
            buf[o + 3] = 1.0;
          } else {
            buf[o] = 0.25;
            buf[o + 1] = 0.55;
            buf[o + 2] = 0.9;
            buf[o + 3] = 1.0;
          }
        }
      },
      minIdx,
      maxIdx - minIdx + 1,
    );
    selected = nextSelected;
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button === 0 && e.shiftKey) {
      dragging = true;
      controls.enabled = false; // 框选期间暂停 OrbitControls 平移/旋转
      startX = e.clientX;
      startY = e.clientY;
      overlayBox.style.display = 'block';
      overlayBox.style.left = `${startX}px`;
      overlayBox.style.top = `${startY}px`;
      overlayBox.style.width = '0px';
      overlayBox.style.height = '0px';
    }
  });

  window.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const x = Math.min(startX, e.clientX);
    const y = Math.min(startY, e.clientY);
    const w = Math.abs(e.clientX - startX);
    const h = Math.abs(e.clientY - startY);
    overlayBox.style.left = `${x}px`;
    overlayBox.style.top = `${y}px`;
    overlayBox.style.width = `${w}px`;
    overlayBox.style.height = `${h}px`;
  });

  window.addEventListener('pointerup', async (e) => {
    if (!dragging) return;
    dragging = false;
    controls.enabled = true;
    overlayBox.style.display = 'none';

    const rect = canvas.getBoundingClientRect();
    const x = Math.min(startX, e.clientX) - rect.left;
    const y = Math.min(startY, e.clientY) - rect.top;
    const w = Math.abs(e.clientX - startX);
    const h = Math.abs(e.clientY - startY);
    if (w < 3 || h < 3) return;

    // GPU ID-Buffer 框选：返回区域内所有去重后的 { nodeId, instanceId }
    const hits = await renderer.pickRect(x, y, w, h, camera);
    const nextSelected = new Set<number>();
    for (const item of hits) {
      if (item.nodeId === pool.id) {
        nextSelected.add(item.instanceId);
      }
    }
    applyHighlight(nextSelected);
  });
}
```

::: tip 并发调用完全安全
如果在前一次 `renderer.pick()` 或 `pickRect()` 尚未返回时又触发了新的拾取请求，`WebGPURenderer` 内部会自动通过异步 FIFO 队列串行调度，不会产生 WebGPU Staging Buffer 重复映射错误，也不会干扰 `requestAnimationFrame` 主渲染循环。
:::
