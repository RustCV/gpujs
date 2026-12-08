# 自定义 WGSL 着色器

`gpujs` 通过 **`CustomShaderMaterial`** 为开发者提供原生双模式 WGSL 着色器扩展能力：

- **`mode: 'pbr-hook'`（推荐）**：只需编写极短的顶点位移函数或片元属性修改钩子，即可无缝继承引擎完整的 **Cook-Torrance PBR、HDR IBL、多光源、Reverse-Z PCF 软阴影（含同步形变阴影！）、MSAA、Bloom 与 ACES/AgX 后处理**。
- **`mode: 'raw'`**：完全接管 `@vertex fn vs_main` 与 `@fragment fn fs_main`，同时自动获赠引擎注入的帧相机、光照、实例化对象与动态自定义 Uniform 绑定，适合全息能量罩、扫描特效、体积效果等非写实着色器。

你可以前往 [自定义 WGSL 在线演示](https://gpujs.org/playground/?demo=custom-wgsl&lang=zh) 直接在线编辑并实时编译 WGSL 代码。

## 引擎内置绑定规范（`@group(0) / (1) / (2)`）

两种模式下引擎会自动为你注入一致的渲染管线绑定，无需在用户 WGSL 中重复声明：

| Bind Group | `'raw'` 模式内置绑定 | `'pbr-hook'` 模式内置绑定 |
| --- | --- | --- |
| **`@group(0)`** | `frame: FrameUniform` (`@binding(0)`)、`lights: LightUniformBuffer` (`@binding(1)`)、`ibl_*` (`@binding(2..5)`)、`shadow*` (`@binding(6..8)`) | 同左，完整可用 |
| **`@group(1)`** | `@binding(0)` **`custom: array<vec4<f32>, 16>`**（256 字节自定义 Uniform 槽） | `@binding(0..6)` 标准 PBR 材质与贴图；`@binding(7)` **`custom: array<vec4<f32>, 16>`** |
| **`@group(2)`** | `@binding(0)` `objects: array<ObjectGpuData>`；`@binding(1)` `visible_indices: array<u32>` | 同左（由 `pbr.wgsl` 自动索引） |

常用字段速查：
- `frame.view_proj`、`frame.view`、`frame.proj`、`frame.inv_view_proj`
- `frame.camera_pos.xyz`（世界相机坐标）
- `frame.viewport_time`（`x = width`、`y = height`、`z = elapsedTimeSec`、`w = far`）
- `objects[visible_indices[in.instance_index]]`（包含 `model`、`normal_matrix`、`base_color`、`user_data`、`ids`）

## 模式一：`'pbr-hook'`（同步形变 PCF 软阴影）

在 `'pbr-hook'` 模式下，只需提供 `hook_vertex` 和/或 `hook_fragment` 函数（省略任一函数会自动注入恒等默认实现）。

### 钩子函数签名与结构体定义

```wgsl
struct PbrHookVertexInput {
    position: vec3<f32>,   // 局部空间顶点坐标
    normal: vec3<f32>,     // 局部空间顶点法线
    uv: vec2<f32>,         // 纹理坐标
    instance_id: u32,      // 实例索引
    time: f32,             // 渲染循环运行时间（秒）
};

struct PbrHookFragmentInput {
    base_color: vec4<f32>, // 线性 RGBA 反照率
    metallic: f32,         // 金属度 [0, 1]
    roughness: f32,        // 粗糙度 [0.04, 1]
    emissive: vec3<f32>,   // 线性自发光（> 1.0 可触发 Bloom）
    world_pos: vec3<f32>,  // 世界空间片元坐标
    world_normal: vec3<f32>, // 世界空间法线
    uv: vec2<f32>,         // 纹理坐标
    time: f32,             // 运行时间（秒）
};
```

### 实战：波浪形变且投射实时摆动软阴影的 PBR 材质

```ts
import { CustomShaderMaterial, Mesh, SphereGeometry } from '@gpujs-org/core';

const wavePbrMat = new CustomShaderMaterial({
  mode: 'pbr-hook',
  baseColor: [0.15, 0.55, 0.95, 1.0],
  metallic: 0.75,
  roughness: 0.22,
  // 按键插入顺序自动分配到 custom[0], custom[1] ...（最多 16 个 vec4 槽位）
  uniforms: {
    uWave: [0.16, 4.0, 2.5, 0.0],       // custom[0]: amplitude, freq, speed, pad
    uGlowColor: [0.1, 1.8, 3.2, 1.0],   // custom[1]: HDR 发光色调
  },
  vertexHookWgsl: /* wgsl */ `
    fn hook_vertex(v: PbrHookVertexInput) -> vec3<f32> {
      let amp = custom[0].x;
      let freq = custom[0].y;
      let speed = custom[0].z;
      let wave = sin(v.position.x * freq + v.time * speed)
               * cos(v.position.z * freq - v.time * speed);
      return v.normal * (wave * amp);
    }
  `,
  fragmentHookWgsl: /* wgsl */ `
    fn hook_fragment(f: PbrHookFragmentInput) -> PbrHookFragmentInput {
      var out = f;
      let pulse = 0.5 + 0.5 * sin(f.world_pos.y * 6.0 - f.time * 3.0);
      out.emissive = custom[1].rgb * pow(pulse, 4.0);
      return out;
    }
  `,
});

// 必须显式异步编译后再参与渲染
await renderer.compileCustomMaterial(wavePbrMat);

const waveSphere = new Mesh(SphereGeometry.create(1.0, 64, 48), wavePbrMat);
scene.add(waveSphere);
```

::: tip 阴影深度管线自动同步位移
编译 `'pbr-hook'` 材质时，引擎会自动用同一份 `vertexHookWgsl` 同步编译专属的 Reverse-Z 阴影深度着色器。因此在方向光照射下，上述波浪球投射到地面上的 PCF 软阴影轮廓会**实时跟随顶点形变摆动**！
:::

## 模式二：`'raw'`（全自定义 WGSL 全息菲涅尔特效）

```ts
import { CustomShaderMaterial, Mesh, SphereGeometry } from '@gpujs-org/core';

const holoMat = new CustomShaderMaterial({
  mode: 'raw',
  alphaMode: 'blend',
  cullMode: 'none',
  uniforms: {
    uRimColor: [0.15, 1.6, 2.8, 0.85], // custom[0]
    uScanSpeed: 3.5,                   // custom[1].x
  },
  vertexWgsl: /* wgsl */ `
    struct VertexIn {
      @location(0) position: vec3<f32>,
      @location(1) normal: vec3<f32>,
      @location(2) uv: vec2<f32>,
      @builtin(instance_index) instance_index: u32,
    };
    struct VertexOut {
      @builtin(position) clip_pos: vec4<f32>,
      @location(0) world_pos: vec3<f32>,
      @location(1) world_normal: vec3<f32>,
    };

    @vertex
    fn vs_main(in: VertexIn) -> VertexOut {
      let obj = objects[visible_indices[in.instance_index]];
      let wp = obj.model * vec4<f32>(in.position, 1.0);
      var out: VertexOut;
      out.clip_pos = frame.view_proj * wp;
      out.world_pos = wp.xyz;
      out.world_normal = normalize((obj.normal_matrix * vec4<f32>(in.normal, 0.0)).xyz);
      return out;
    }
  `,
  fragmentWgsl: /* wgsl */ `
    @fragment
    fn fs_main(
      @location(0) world_pos: vec3<f32>,
      @location(1) world_normal: vec3<f32>,
    ) -> @location(0) vec4<f32> {
      let V = normalize(frame.camera_pos.xyz - world_pos);
      let N = normalize(world_normal);
      let fresnel = pow(1.0 - abs(dot(N, V)), 3.0);
      let scan = 0.65 + 0.35 * sin(world_pos.y * 24.0 - frame.viewport_time.z * custom[1].x);
      let rgb = custom[0].rgb * fresnel * scan;
      return vec4<f32>(rgb, clamp(fresnel * custom[0].a, 0.05, 1.0));
    }
  `,
});

await renderer.compileCustomMaterial(holoMat);
const holoOrb = new Mesh(SphereGeometry.create(1.1, 48, 32), holoMat);
scene.add(holoOrb);
```

## 运行时高频更新 Uniform：`setUniform()`

每个 `CustomShaderMaterial` 拥有 16 个 `vec4<f32>` 槽位（`custom[0]` ~ `custom[15]`）。运行时调用 `setUniform()` 可按名称或数字槽位索引更新，变更会在下一帧自动打包进二进制命令流批量提交：

```ts
// 接受 number、[x, y]、[x, y, z]、[x, y, z, w] 或 Float32Array
wavePbrMat.setUniform('uWave', [0.22, 5.0, 3.0, 0.0]);
// 也支持直接使用数字槽位索引（0..15）
wavePbrMat.setUniform(1, [2.5, 0.4, 0.8, 1.0]);
```

## 非破坏性编译校验与 `SHADER_COMPILATION_ERROR` 捕获

在构建在线着色器编辑器或热重载工具时，最怕用户输错一行 WGSL 导致整个 WebGPU 设备报错甚至画面冻结。

`renderer.compileCustomMaterial()` 在底层使用 WebGPU `push_error_scope(Validation)` 严格隔离每一次编译：

```ts
import { CustomShaderMaterial, GpuJsError } from '@gpujs-org/core';

async function tryCompileUserShader(vertexWgsl: string, fragmentWgsl: string) {
  const candidate = new CustomShaderMaterial({
    mode: 'raw',
    vertexWgsl,
    fragmentWgsl,
  });

  try {
    await renderer.compileCustomMaterial(candidate);
    return candidate; // 编译通过，可安全替换旧材质
  } catch (err) {
    candidate.dispose();
    if (err instanceof GpuJsError && err.code === 'SHADER_COMPILATION_ERROR') {
      // err.message 包含精确的 WGSL 语法/类型诊断信息与行号
      console.error('WGSL 编译失败（原有场景继续正常渲染）：', err.message);
      return null;
    }
    throw err;
  }
}
```

即使传入完全语法错误的 WGSL，`compileCustomMaterial()` 也只会拒绝该 Promise 并返回结构化的 `SHADER_COMPILATION_ERROR`，**不会产生未捕获的浏览器 WebGPU 控制台告警，也不会中断现有场景的 60 FPS 渲染循环**。

## WebGL2 兼容后端着色器覆盖（`vertexGlsl` / `fragmentGlsl`）

当应用在不支持 WebGPU 的移动端或旧浏览器上自动运行在隔离式 WebGL2 兼容后端（`renderer.backend === 'webgl2'`）时，浏览器无法直接执行 WGSL。`CustomShaderMaterial` 提供两个可选的 **GLSL ES 3.00** 覆盖字段，让同一份材质代码透明兼容双后端：

- **`vertexGlsl?: string`** 与 **`fragmentGlsl?: string`**：同时提供时，WebGL2 后端会自动将其编译为 GLSL ES 3.00 着色程序，并注入内置 Uniform（`u_viewProj`、`u_model`、`u_cameraPos`、`u_time` 以及 `u_custom[16]`）；若存在语法错误，同样通过结构化 `GpuJsError('SHADER_COMPILATION_ERROR')` 上报。
- **省略时自动安全兜底**：如果你仅编写了 WGSL（`vertexWgsl` / `fragmentWgsl` 或 `vertexHookWgsl` / `fragmentHookWgsl`），WebGL2 后端不会报错崩溃，而是自动回退为内置 PBR 近似着色并保留 `baseColor`、`metallic` 与 `roughness`。

完整 GLSL ES 3.00 写法示例请参阅 [WebGL2 兼容与移动端适配](/zh/concepts/webgl2-compatibility)。
