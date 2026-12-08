# Inside the Creation of `gpujs`: Architecture, Trade-Offs & 0→1 Evolution

> **What you will unlock:** Lessons 01–05 gave you the 3D graphics building blocks. This final lesson pulls back the curtain on the **entire `gpujs` engineering journey** — explaining *why* the project combines Rust + `wgpu` + WASM + zero-dependency TypeScript, *how* the engine evolved milestone by milestone from an empty canvas to `v0.1.1`, and *where* every piece lives in the repository so you can read or contribute to the codebase with confidence.

## Real-World Analogy: Shipping Containers Across a Border

When a JavaScript frontend talks to a Rust WebAssembly engine, crossing the **JS ↔ WASM FFI border** is like passing through customs:
- Driving 10,000 tiny scooters across customs one by one (`mesh.setPosition()` → WASM call) causes a massive traffic jam.
- Packing every frame's scene changes into **1 sealed binary shipping container** (**Command Buffer**, 1 FFI crossing/frame) and letting 100,000 instances write straight into a **shared warehouse** (**Zero-Copy `WebAssembly.Memory`**) eliminates customs overhead completely!

## 1. The 5 Foundational Architectural Decisions ("Why Was It Built This Way?")

Every seemingly unusual design choice in `gpujs` exists to solve a concrete, measurable bottleneck:

### Decision 1: Standalone Rust + `wgpu` Core (`Mojing` / 《墨经》), Zero-Dependency TypeScript SDK
- **Problem**: Heavy 3D workloads (binary `.glb` parsing, `.hdr` decoding, 50k-tri SAH BVH traversal, scene matrix updates, command encoding) create severe garbage-collection (GC) pauses and memory overhead in pure JavaScript. Meanwhile, desktop & CI verification needs headless GPU testing without launching a flaky browser.
- **Solution**: Extract the entire platform-agnostic rendering core into the standalone [**Mojing (`《墨经》`)**](https://github.com/mojing-org/mojing) Rust workspace (`mojing`, `mojing-core`, `mojing-native`, named after the 4th-century BCE Mohist classic that recorded humanity's earliest treatise on pinhole optics, shadows, and mirror reflection). `gpujs` consumes `mojing` directly from `crates.io`, compiles it to **WASM SIMD128** (`crates/gpujs-wasm`), and wraps it with a familiar Three.js-style **0-dependency TypeScript SDK** (`packages/gpujs`).
- **Bonus**: The exact same Rust code powers **`mojing-native`** (Metal / Vulkan / DX12), enabling automated **Headless Golden Image** pixel regression tests!

### Decision 2: Two-Tier Zero-Overhead JS ↔ WASM Bridge
```text
  TypeScript SDK (packages/gpujs)
   ├── Routine scene edits (nodes, materials, lights, cameras)
   │     └──► 4-byte-aligned Binary Command Buffer  ──► 1 submit_commands() / frame
   ├── Massive 100k+ dynamic instances (InstancedPool)
   │     └──► Direct Float32Array views over WebAssembly.Memory (0 copies!)
   │          (guarded against ArrayBuffer detachment on memory.grow())
   └── Large assets (.glb, .hdr, PNG/JPEG/WebP)
         └──► Stream raw Uint8Array straight into Rust native decoders (0 JS heap bloat)
```

### Decision 3: Strict Engineering Guardrails, Automated Tests & Golden Images
Why did `gpujs` stay rock-solid even as shaders, shadows, Bloom, picking, and custom WGSL piled up?
1. **Hard Technical Budgets**: Every release enforces strict non-negotiable engineering targets — Right-Handed Y-Up, Reverse-Z `[1, 0]`, `< 500 KB` gzip WASM budget, `< 60 KB` gzip WebGL2 lazy chunk budget, zero runtime npm dependencies, and compile-time 16-byte GPU struct layout assertions.
2. **Design-First Architecture**: Every subsystem begins with explicit API contracts, binary wire protocols, and memory layouts before implementation, ensuring modules fit together cleanly without patchwork refactors.
3. **Pixel-Level Golden Images**: Headless `mojing-native` renders deterministic reference scenes (PBR, Reverse-Z, PCF shadows, Bloom/AgX, GPU culling, Custom WGSL) and diffs pixels automatically so rendering regressions are caught immediately.

### Decision 4: Ruthless WASM Size Engineering (`328.3 KB` Brotli)
A common fear with Rust/WASM is *"won't the download be 5 MB?"* `gpujs` stays at **`418.7 KB` gzip-9 / `328.3 KB` Brotli-11** (including glTF, HDR, PNG/JPEG/WebP, PBR, IBL, Shadows, Bloom, BVH, Picking, and Custom WGSL!) by combining:
- Cargo release tuning (`lto = true`, `opt-level = "z"`, `codegen-units = 1`, `panic = "abort"`)
- Build-time WGSL comment/whitespace minifier (`crates/mojing-core/build.rs`)
- Binaryen `wasm-opt -Oz --enable-simd --strip-debug --converge`
- Automated CI enforcement (`npm run check:budgets`)

### Decision 5: Physically Isolated Lazy WebGL2 Backend for Mobile
- **Problem**: Many Android/HarmonyOS browsers and mobile WebViews either lack `navigator.gpu` or return `null` from `requestAdapter()`. Compiling `wgpu`'s GLES backend into Rust would bloat `.wasm` and pollute `mojing-core` with OpenGL constraints.
- **Solution**: Run a tiny **pre-WASM WebGPU probe** before downloading `.wasm`:
  - **WebGPU browser**: Downloads `0 KB` of WebGL2 code; runs full Rust/WASM WebGPU.
  - **Non-WebGPU mobile browser**: **Skips downloading the ~1 MB `.wasm` completely** and dynamically imports a **`28.2 KB` gzip (`23.8 KB` Brotli)** pure-TypeScript WebGL2 compatibility chunk (`packages/gpujs/src/backends/webgl2/`) that decodes the **exact same Binary Command Buffer**!

## 2. How `gpujs` Evolved From Day 1 to `v0.1.1` (7 Milestones)

Seeing the order in which the engine was constructed explains why every subsystem fits together so cleanly:

```text
  Stage 1: Core Engine Foundation
   └─► SlotMap Scene Graph · 4B Binary Command Buffer · Reverse-Z [1,0] · OrbitControls

  Stage 2: Physically-Based Materials & Native Assets
   └─► Cook-Torrance PBR · Compute HDR IBL · Rust .glb/.hdr/Image Decoders · Transparency

  Stage 3: 100k+ GPU-Driven Instancing
   └─► Zero-Copy InstancedPool (48B TRS) · Compute 6-Plane Culling · draw_indexed_indirect

  Stage 4: Cinema-Grade HDR Render Graph
   └─► 5-Pass Graph · Texel-Snapped PCF Soft Shadows · 4×/1× MSAA · 6-Level Karis Bloom · ACES/AgX

  Stage 5: Dual-Track Picking & Custom Shaders
   └─► 8-Bin Flat SAH BVH · O(1) GPU Rgba32Uint ID-Buffer · Dual-Mode Custom WGSL (Raw + PBR-Hook)

  Stage 6: Footprint Optimization, Docs & npm Packaging
   └─► 328.3 KB Brotli WASM · Bilingual VitePress Docs · Interactive Playground · @gpujs-org/core

  Stage 7 (v0.1.1): Universal Mobile Compatibility & Automated CI
   └─► Pre-WASM Probe + 28 KB Lazy WebGL2 Backend · Mobile HUD · GitHub Actions CI & Budget Guard
```

## 3. Repository Source Code Map (Where Everything Lives)

Now that you know *why* each subsystem exists, here is your exact map for exploring or contributing to the codebase:

```text
gpujs/
├── crates/
│   ├── gpujs-core/               # Platform-agnostic Rust + wgpu rendering core
│   │   ├── src/command/          # Binary Command Buffer decoder
│   │   ├── src/math/             # Reverse-Z projections, frustum planes, 8-bin SAH BVH
│   │   ├── src/scene/            # Flat topological Scene Graph & InstancedPool dirty ranges
│   │   ├── src/loader/           # Native Rust .glb & image decoders
│   │   ├── src/renderer/         # 5-Pass Render Graph, Shadows, Post-FX, GPU Picker
│   │   └── src/shader/           # Modular WGSL (#import/#ifdef): pbr, ibl, cull, bloom, tonemap
│   ├── gpujs-wasm/               # Thin wasm-bindgen browser adapter
│   └── gpujs-native/             # Desktop runner & Headless Golden Image test suite
├── packages/gpujs/               # Zero-dependency TypeScript SDK (@gpujs-org/core)
│   └── src/
│       ├── core/                 # CommandEncoder (packs 4B binary stream)
│       ├── backends/             # Pre-WASM selector, WasmWebGpuBackend, and lazy webgl2/
│       ├── scene/                # Scene, ObjectNode, Mesh, Camera, InstancedPool
│       ├── material/             # BasicMaterial, PbrMaterial, CustomShaderMaterial
│       └── renderer/             # WebGPURenderer orchestration & FinalizationRegistry cleanup
├── apps/
│   ├── playground/               # 6-demo interactive showcase + 3-engine Benchmark Arena
│   ├── website/                  # gpujs.org landing page with live 4-scene WebGPU hero
│   └── docs/                     # This bilingual VitePress developer documentation site
├── docs/                         # Architecture records & deep-dive technical briefings
└── scripts/                      # build-wasm, build-site, verify-budgets, verify-npm-package
```

## Congratulations — You Are Ready!

You now understand the complete mental model behind modern 3D graphics **and** the entire engineering architecture of `gpujs`. Where to go next:
- Build your first scene in 5 minutes: **[Quick Start](/guide/quick-start)**
- Explore the deep architecture & specs: **[Engine Architecture](/reference/architecture)** · **[WebGL2 Compatibility & Mobile](/concepts/webgl2-compatibility)** · **[API Reference](/reference/api)**
- Play with live 100k GPU culling, picking, and custom WGSL in your browser: **[Live Playground](https://gpujs.org/playground/?demo=pbr)**
- Want to contribute? Read **[CONTRIBUTING.md](https://github.com/mojing-org/gpujs/blob/main/CONTRIBUTING.md)**!
