# 加载 glTF 2.0 与 HDR 环境

`gpujs` 在 Rust 核心内原生内置了 **glTF 2.0 二进制（`.glb`）** 与 **Radiance HDR（`.hdr`）** 解码管线，无需安装任何第三方 Loader 插件，即可实现高速解析、低 JS 内存占用与 GPU Compute IBL 环境光照预计算。

你也可以先在 [PBR 展台在线演示](https://gpujs.org/playground/?demo=pbr&lang=zh) 中体验真实的 `.glb` 模型与 HDR 环境光渲染效果。

## 为什么推荐在 Rust/WASM 侧解析 `.glb` 与 `.hdr`？

传统纯 JS 解析大型 `.glb` 模型时，往往需要在主线程分配大量临时 JSON 对象、解码图片并反复复制顶点与索引缓冲，容易引起明显的 GC 卡顿。

在 `gpujs` 中：

- 调用 `scene.loadGLB()` 时，原始二进制字节直接移交给 Rust 核心解析顶点（含自动法线/切线补全）、纹理（PNG/JPEG/WebP）与 PBR 材质并直传 WebGPU；JS 侧仅生成轻量的 `ObjectNode` 镜像树，供你执行变换与按名称检索。
- 调用 `scene.setEnvironmentHDR()` 时，Rust 侧完成 `.hdr` 解码并转换为 `Rgba16Float`，随后由 4 个 WebGPU Compute Shader 自动生成漫反射辐照度图与 5 级镜面反射预滤波立方体贴图。

::: warning 初始化顺序要求
`scene.loadGLB()` 与 `scene.setEnvironmentHDR()` 需要直接与活跃的 WebGPU 设备通信，因此**必须先 `await WebGPURenderer.create(canvas)`**，再调用这两个方法；否则会抛出 `GpuJsError('INVALID_HANDLE')`。
:::

## 基础用法：加载模型与 HDR 环境

```ts
import {
  DirectionalLight,
  OrbitControls,
  PerspectiveCamera,
  Scene,
  WebGPURenderer,
} from '@gpujs-org/core';

const canvas = document.querySelector<HTMLCanvasElement>('#viewport')!;
const renderer = await WebGPURenderer.create(canvas, {
  msaa: 4,
  toneMapping: 'agx',
  bloom: { enabled: true, threshold: 1.1, intensity: 0.3 },
});

const scene = new Scene();
const camera = new PerspectiveCamera(45, canvas.clientWidth / canvas.clientHeight, 0.05, 50_000);
camera.position.set(0, 1.5, 4.0);
const controls = new OrbitControls(camera, canvas, { target: [0, 0.5, 0] });

// 1. 加载 Radiance .hdr 环境贴图并开启虚化天空盒
await scene.setEnvironmentHDR('/assets/studio_4k.hdr');
scene.environmentIntensity = 1.15;
scene.environmentRotation = 0.4;
scene.background = { type: 'skybox', blur: 0.3, intensity: 0.9 };

// 2. 加载 .glb 模型（返回已自动添加到 scene 的根 ObjectNode）
const modelRoot = await scene.loadGLB('/assets/DamagedHelmet.glb');
modelRoot.position.set(0, 0.5, 0);

// 3. 通过节点名精准控制导入模型的子部件
const visor = modelRoot.findByName('Helmet_Visor');
if (visor) {
  visor.visible = true;
}

// 4. 叠加一盏投射软阴影的主方向光强化立体感
const keyLight = new DirectionalLight({
  direction: [4, 7, 5],
  intensity: 2.2,
  castShadow: true,
});
scene.add(keyLight);

renderer.setAnimationLoop((dt) => {
  modelRoot.rotateY(dt * 0.35);
  controls.update(dt);
  renderer.render(scene, camera);
});
```

## 实战：支持拖拽本地 `.glb` 与 `.hdr` 预览器

`scene.loadGLB()` 和 `scene.setEnvironmentHDR()` 除了接受 URL 字符串，还原生接受 `ArrayBuffer` 和 `Uint8Array`，这使得实现一个零后端上传的**本地拖拽资产检视器**极其简洁：

```ts
import { GpuJsError, ObjectNode, Scene } from '@gpujs-org/core';

export function bindLocalAssetDrop(
  canvas: HTMLCanvasElement,
  scene: Scene,
  onStatus: (msg: string) => void,
): () => void {
  let activeModel: ObjectNode | null = null;

  const onDragOver = (e: DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  };

  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;

    for (const file of files) {
      const lower = file.name.toLowerCase();
      try {
        const buffer = await file.arrayBuffer();

        if (lower.endsWith('.glb')) {
          // 清理上一个本地导入的模型子树，释放 GPU 显存
          if (activeModel) {
            activeModel.traverse((node) => node.dispose());
            activeModel = null;
          }
          onStatus(`正在解析 ${file.name}...`);
          activeModel = await scene.loadGLB(buffer);
          onStatus(`已加载模型：${file.name}`);
        } else if (lower.endsWith('.hdr')) {
          onStatus(`正在预计算 HDR IBL：${file.name}...`);
          await scene.setEnvironmentHDR(buffer);
          scene.background = { type: 'skybox', blur: 0.25, intensity: 1.0 };
          onStatus(`已切换环境光：${file.name}`);
        } else {
          onStatus(`暂不支持的文件类型：${file.name}（请拖入 .glb 或 .hdr）`);
        }
      } catch (err) {
        if (err instanceof GpuJsError && err.code === 'ASSET_DECODE_ERROR') {
          onStatus(`资产解码失败（${file.name}）：${err.message}`);
        } else {
          throw err;
        }
      }
    }
  };

  canvas.addEventListener('dragover', onDragOver);
  canvas.addEventListener('drop', onDrop);

  return () => {
    canvas.removeEventListener('dragover', onDragOver);
    canvas.removeEventListener('drop', onDrop);
  };
}
```

## 常见排障与优化提示

1. **为什么只支持 `.glb` 而不是分离式 `.gltf + .bin`？**
   `.glb` 是自包含的单文件二进制 glTF 2.0 封装格式，避免了多文件相对路径寻址和并发请求瀑布流。如果你的资产是 `.gltf` + 外部贴图，可以使用 `gltf-transform copy input.gltf output.glb` 一键打包为 `.glb`。
2. **动态旋转 HDR 环境光是否昂贵？**
   完全零额外开销！修改 `scene.environmentRotation` 仅向着色器写入 1 个浮点弧度参数，在采样立方体贴图前实时旋转方向向量，**不会重新触发 Compute IBL 预计算**。
3. **如何快速查看导入模型的层级结构？**
   使用 `modelRoot.traverse((node) => console.log(node.id, node.name))` 即可打印完整节点树，再用 `modelRoot.findByName('PartName')` 获取目标子节点句柄进行隐藏、平移或旋转。
