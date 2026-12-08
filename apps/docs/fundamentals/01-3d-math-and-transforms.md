# 01 · 3D Space & Transforms: Coordinates, Vectors, Matrices & MVP

> **Zero prerequisites assumed.** If you have written HTML/CSS or TypeScript, you already know 2D coordinates `(x, y)`. This lesson expands that mental model into 3D space so you can effortlessly understand `ObjectNode`, `PerspectiveCamera`, `Vec3`, `Quat`, `Euler`, and why `gpujs` never asks you to call `updateMatrixWorld()`.

## Real-World Analogy: Directing a Movie Set

Think of building a 3D scene like setting up a film studio:
- Every prop (a car, a helmet, a solar system planet) is designed around its **own origin** (`(0, 0, 0)` in **Local Space**).
- You place props on the studio floor, rotate them, and scale them (**Model Transform → World Space**).
- You place a camera on a tripod and point it at the actors (**View Transform → Camera Space**).
- The camera lens compresses the 3D scene into a flat rectangular frame with perspective — near objects look big, distant objects look small (**Projection Transform → Clip / Screen Space**).

That four-step journey — **Local → World → View → Clip (MVP)** — is the backbone of every 3D engine ever written.

---

## 1. Right-Handed Y-Up Coordinate System

In 2D CSS, `+X` goes right and `+Y` goes **down**. In 3D graphics, engines must agree on which axis points up and which way the third axis (`Z`) points.

`gpujs` uses the **Right-Handed Y-Up** convention (the exact same convention as **Three.js** and **glTF 2.0**):

```text
                +Y (Up)
                 │
                 │
                 │
                 └───────────► +X (Right)
                /
               /
              ▼
            +Z (Out of the screen, toward your eyes)
           -Z (Into the screen, forward direction of a camera)
```

Hold up your right hand:
- Point your **thumb** right (`+X`).
- Point your **index finger** up (`+Y`).
- Your **middle finger** naturally points back toward your face (`+Z`).
- Therefore, looking **forward** into the screen means looking down **`-Z`**.

![Left-Handed vs Right-Handed Y-Up Coordinate System](/images/coordinate-system.jpg)

*Left-Handed vs Right-Handed coordinate systems — **`gpujs` uses the Right-Handed Y-Up system (right side)**, where `+X` points right, `+Y` points up, and `+Z` points out of the screen toward the viewer.*

::: tip Why `gpujs` Uses Right-Handed Y-Up
99% of web 3D assets (`.glb` / glTF 2.0 models from Blender, Sketchfab, Khronos) and Three.js tutorials are authored in Right-Handed Y-Up. Adopting the exact same convention means zero axis-flipping surprises when you load `DamagedHelmet.glb` or port Three.js scenes to `@gpujs-org/core`.
:::

---

## 2. Vectors, Positions & Directions (`Vec3`)

A 3D vector `(x, y, z)` does two distinct jobs depending on context:
1. **Point (Position)**: A location in space, e.g. `cube.position.set(2, 1, -3)`.
2. **Direction / Offset**: An arrow pointing somewhere, e.g. a surface normal `(0, 1, 0)` pointing straight up, or sunlight direction `[0.6, 0.85, 0.45]`.

Two vector operations appear everywhere in 3D shaders and physics:
- **Dot Product (`dot(A, B)`)**: Measures how aligned two unit directions are (`1.0` = identical direction, `0.0` = perpendicular `90°`, `-1.0` = opposite). Lighting uses `max(dot(Normal, LightDir), 0.0)` to decide how brightly a surface faces the sun!
- **Cross Product (`cross(A, B)`)**: Produces a new vector perpendicular to both `A` and `B`. Cameras use it to compute their "Right" vector from "Forward" and "Up".

---

## 3. Rotation: Why Both `Euler` and `Quat` Exist

Moving (`position`) and resizing (`scale`) are simple 3-number vectors (`Vec3`). Rotation is trickier:

- **Euler Angles (`Euler(x, y, z)` in radians)**: Intuitive for humans ("turn 45° around Y"). However, sequential axis rotations suffer from **Gimbal Lock** (two axes align and lose a degree of freedom) and interpolate unevenly.
- **Quaternions (`Quat(x, y, z, w)`)**: A 4-number mathematical representation of a 3D rotation around an arbitrary axis. They have **zero Gimbal Lock**, compose cleanly, and smoothly interpolate (**Slerp**).

In `gpujs`, every `ObjectNode` gives you **both** and keeps them automatically synchronized:
- Write `cube.rotateY(dt)` or `cube.rotation.x = -Math.PI / 2` for human ergonomics.
- Underneath, `gpujs` packs the compact **TRS** tuple — **T**ranslation (`vec3`), **R**otation (`quat`), **S**cale (`vec3`) — and sends it to Rust/GPU.

---

## 4. Matrices & The MVP Transform Pipeline

A **`4×4` Matrix (`Mat4`)** packs translation, rotation, and scale into a single grid of 16 floats so the GPU can transform millions of vertices in parallel with one hardware instruction (`mat4 * vec4`).

```text
  Local Vertex        Model Matrix (M)        View Matrix (V)        Projection Matrix (P)
  [x, y, z, 1]  ───►   World Space      ───►   Camera Space     ───►      Clip Space
  (prop origin)       (studio floor)          (camera at 0,0,0)       (perspective frustum)
                                                                               │
                                                                    Perspective Divide (/ w)
                                                                               ▼
                                                                     NDC -> Screen Pixels
```

- **Parent-Child Hierarchy (Scene Graph)**: When a Moon is a child of Earth (`earth.add(moon)`), its world transform is simply:
  `WorldMatrix(moon) = WorldMatrix(earth) × LocalMatrix(moon)`
  Move or rotate Earth, and the Moon orbits with it automatically!
- **Why `Normal Matrix` Exists**: If you scale a sphere non-uniformly (e.g. `scale(2, 0.5, 1)`), transforming surface normals by `Model` skews them so they are no longer perpendicular to the surface. Shaders therefore use the **inverse-transpose** of the upper `3×3` model matrix (`normal_matrix`) to keep lighting physically accurate.

---

## 5. Why `gpujs` Designs Scene Transforms This Way

| Traditional WebGL / JS Engine | How `gpujs` Solves It | Why It Matters |
| :--- | :--- | :--- |
| Recursive tree of JS objects with `Rc`/`RefCell` or JS `Object3D.children` traversal + manual `updateMatrixWorld()` | **Flat topologically ordered arrays in Rust** (`crates/gpujs-core/src/scene/`) backed by `SlotMap` generational handles | Parents always precede children in linear RAM — one cache-friendly loop computes all world matrices with zero pointer chasing. |
| Mutating transforms invokes matrix math immediately on JS main thread | Reactive `Vec3`/`Quat`/`Euler` flip a single **dirty bit**; `renderer.render()` batches all deltas into 1 binary Command Buffer | Zero wasted math if you edit `position.x`, `y`, `z` multiple times per frame; only **1 JS→WASM crossing per frame**. |
| Storing 64-byte `Mat4` per instance (`6.4 MB` / 100k instances) | Compact **48-byte TRS** (`position` + `quat` + `scale`) expanded to `Mat4` on the GPU | Cuts CPU→GPU upload bandwidth by **25%** (`4.8 MB` vs `6.4 MB` per frame). |

---

## 6. Minimal Code Example & Source Map

```ts
import { BoxGeometry, Mesh, ObjectNode, PbrMaterial, PerspectiveCamera, Scene } from '@gpujs-org/core';

const scene = new Scene();
const pivot = new ObjectNode(); // Invisible parent node at (0, 0, 0)
const satellite = new Mesh(BoxGeometry.create(0.5, 0.5, 0.5), new PbrMaterial());

// Position satellite 3 units away in pivot's Local Space
satellite.position.set(3, 0, 0);
pivot.add(satellite);
scene.add(pivot);

// Rotating the parent automatically orbits the child in World Space — no updateMatrixWorld() needed!
pivot.rotateY(0.02);

// Camera builds View (from position + lookAt) and Projection (from fov, aspect, near, far)
const camera = new PerspectiveCamera(50, 16 / 9, 0.05, 50_000);
camera.position.set(0, 4, 8);
camera.lookAt([0, 0, 0]);
```

- **Where this lives in the repo**:
  - Reactive TS math primitives: `packages/gpujs/src/math/index.ts`
  - Rust SIMD math & camera projections: `crates/gpujs-core/src/math/mod.rs`
  - Flat topological scene graph: `crates/gpujs-core/src/scene/mod.rs`

---

## Key Terms Glossary

| Term | Plain Meaning |
| :--- | :--- |
| **Local / World Space** | Coordinates relative to an object's own center vs relative to the entire scene origin. |
| **MVP (`M`, `V`, `P`)** | Model, View, and Projection `4×4` matrices turning 3D geometry into 2D screen positions. |
| **Quaternion (`Quat`)** | Gimbal-lock-free 4-component rotation used internally for smooth, exact 3D orientation. |
| **TRS** | Compact 12-float representation of Translation (3), Rotation quaternion (4), and Scale (3) + padding. |
| **Frustum** | The truncated 3D pyramid representing everything currently inside the camera's field of view. |

## Next Steps Unlocked
- Continue to **[02 · How a Pixel Is Born: Meshes, Rasterization & Reverse-Z](/fundamentals/02-gpu-pipeline-and-depth)**
- You can now comfortably read: [Coordinates & Reverse-Z](/concepts/coordinates-reverse-z) · [Scene Graph & Lifecycle](/concepts/scene-and-lifecycle) · [OrbitControls & Error Handling](/tutorials/controls-and-errors)
