# 3D Interaction & Dual-Track Picking: Raycasting, SAH BVH & GPU ID-Buffer

> **What you will unlock:** After this lesson, you will understand how clicking a 2D mouse pixel `(x, y)` shoots a 3D laser ray into the world (`screenPointToRay`), why brute-force triangle testing stalls on complex CAD models, how **SAH BVH** cuts 50,000 triangles down to `< 0.5 ms`, and why 100,000 dynamic instances require `gpujs`'s second track — **O(1) GPU `Rgba32Uint` ID-Buffer Picking**.

## Real-World Analogy: Searching a Library vs Looking Up a Color-Coded Map

How do you find which 3D object the user just clicked? There are two completely different strategies — and `gpujs` builds **both**:
1. **CPU Track (Raycasting + SAH BVH)** = **A Library Card Catalog**: Shoot an invisible laser beam from the camera through the cursor. Instead of checking every single book (triangle) in the library, follow a binary tree of nested room boxes (**BVH**) so you only inspect ~20 triangles out of 50,000!
2. **GPU Track (ID-Buffer)** = **Paint-by-Numbers**: Have the GPU secretly render the scene into an offscreen image where instead of lighting and color, every pixel literally stores `(nodeId, instanceId, depthBits)`. Clicking `(x, y)` or marquee-dragging a rectangle simply reads those exact integers in **O(1)** time — even across **100,000 moving cubes**!

## 1. From 2D Mouse Click to 3D Laser Ray (`screenPointToRay`)

In Lesson 01 we multiplied a 3D point by `Projection × View` to project it onto the 2D screen. Picking runs that math **in reverse**:
1. Convert mouse CSS coordinates `(x, y)` into Normalized Device Coordinates `ndcX ∈ [-1, 1]`, `ndcY ∈ [-1, 1]`.
2. Multiply two clip-space points — one on the near plane, one on the far plane — by the **inverse View-Projection matrix (`invViewProj`)**.
3. Subtract them and normalize → you have a 3D **Ray** (`origin` + `direction`) shooting straight through the clicked pixel!

## 2. Track 1: Exact CPU Raycasting & 8-Bin SAH BVH

Once you have a ray, testing it against a triangle uses the **Möller–Trumbore** algorithm, which returns both hit distance `t` and **barycentric coordinates `(u, v)`** (giving exact interpolated surface normals and texture UVs on that triangle).

### Why Brute Force Fails & How BVH Solves It
Testing 1 ray against 50,000 triangles takes 50,000 math checks (`~10–20 ms` in JS).
Instead, `gpujs` lazily builds a **Bounding Volume Hierarchy (BVH)** inside Rust the first time you raycast a geometry:

```text
                [ Root AABB: entire 50,000-tri torus ]
                        /                    \
             [ Left Half Box ]          [ Right Half Box ]
               /           \              (Ray misses! Skip
        [ Quarter Box ]  [ ... ]          25,000 tris at once!)
            │
      Only ~18 triangles tested!  ==>  < 0.5 ms total (0.10 ms typical)!
```

- **AABB (Axis-Aligned Bounding Box)**: A simple 6-number box (`minX..maxZ`). Ray-vs-AABB intersection takes only a few SIMD comparisons.
- **8-Bin SAH (Surface Area Heuristic)**: Rather than blindly splitting boxes at the midpoint, `gpujs` evaluates 8 candidate split planes along each axis and picks the split minimizing expected ray-intersection cost (proportional to child box surface area × triangle count).
- **Flat Cache-Friendly Array**: Rust stores BVH nodes in a contiguous `Vec<BvhNode>` (zero heap pointers), making traversal blistering fast (`0.10 ms` average on a 51,200-triangle torus!).

## 3. Track 2: O(1) GPU ID-Buffer Picking (`pick` & `pickRect`)

CPU BVH is unbeatable for exact triangle normals on static CAD meshes — **but** what if you have **100,000 animated cubes** in an `InstancedPool`, or a custom vertex-displaced WGSL wave, or the user drags a **Shift+Drag marquee box** covering 4,000 cubes?
Rebuilding a CPU BVH every frame for 100k moving instances or displaced vertices would destroy 60 FPS!

That is why `gpujs` adds an on-demand **GPU ID-Buffer Pass**:

```text
  User clicks (x, y) or drags marquee (x, y, w, h)
               │
               ▼
  [GpuPickingPass]  (runs ONLY when pick() / pickRect() is called — 0 ms idle cost!)
   Renders scene into offscreen Rgba32Uint texture (16 bytes/pixel):
     • R = nodeId (u32)
     • G = instanceId (u32)
     • B = bitcast<u32>(Reverse-Z depth f32)   <-- exact 32-bit IEEE-754 depth bits!
     • A = 1u (hit flag)
               │
               ▼
  Copy ONLY the 1×1 pixel (or w×h marquee rect) to a small staging buffer -> Readback
               │
               ▼
  Reconstruct exact 3D worldPosition from (x, y, Reverse-Z depth) via invViewProj!
```

### When Should You Use Which Track?

| Requirement | Best Choice | Why |
| :--- | :--- | :--- |
| Exact triangle index, surface normal, or UV (e.g. placing decals / CAD measurements) | **`scene.raycast(ray)`** (CPU SAH BVH) | Synchronous, `< 0.5 ms` on 50k tris, returns exact barycentric `normal`, `uv`, and `triangleIndex`. |
| Selecting among 100,000 moving instances (`InstancedPool`) | **`await renderer.pick(x, y)`** (GPU ID-Buffer) | O(1) time regardless of instance count; automatically honors GPU frustum culling & vertex displacement! |
| Box / Marquee multi-selection (`Shift+Drag`) | **`await renderer.pickRect(x, y, w, h)`** (GPU ID-Buffer) | Reads the rectangle once and deduplicates `(nodeId, instanceId)` pairs in Rust. |

## 4. Minimal Code Example & Source Map

```ts
// Track 1: Synchronous CPU SAH BVH raycast (exact triangle & normal)
const ray = camera.screenPointToRay(cssX, cssY, canvas.clientWidth, canvas.clientHeight);
const cpuHits = scene.raycast(ray, { maxDistance: 500 });
if (cpuHits.length > 0) {
  console.log('Triangle:', cpuHits[0].triangleIndex, 'Normal:', cpuHits[0].normal);
}

// Track 2: O(1) GPU ID-Buffer single-pixel pick & marquee selection (100k+ instances)
const gpuHit = await renderer.pick(cssX, cssY, camera);
if (gpuHit) {
  console.log('Node:', gpuHit.nodeId, 'Instance:', gpuHit.instanceId, 'World:', gpuHit.worldPosition);
}
const selected = await renderer.pickRect(rectX, rectY, rectW, rectH, camera);
```

- **Where this lives in the repo**:
  - Rust 8-bin flat SAH BVH: `crates/mojing-core/src/math/bvh.rs` & `crates/mojing-core/src/scene/raycast.rs`
  - GPU `Rgba32Uint` ID-Buffer picker: `crates/mojing-core/src/renderer/picking.rs` & `shader/picking.wgsl`
  - Isolated WebGL2 fallback BVH & ID picker: `packages/gpujs/src/backends/webgl2/bvh.ts` & `webgl2-backend.ts`

## Key Terms Glossary

| Term | Plain Meaning |
| :--- | :--- |
| **Unprojection** | Reversing the camera matrix (`invViewProj`) to turn a 2D pixel click into a 3D ray or world point. |
| **AABB** | Axis-Aligned Bounding Box — fast outer box used to quickly reject ray misses. |
| **SAH BVH** | Surface-Area-Heuristic Bounding Volume Hierarchy — binary tree accelerating ray-triangle intersection by 1000×. |
| **ID-Buffer** | Offscreen integer texture storing object/instance IDs per pixel for O(1) GPU picking and marquee selection. |

## Next Steps Unlocked
- Continue to **[Inside the Creation of `gpujs`: Architecture, Trade-Offs & Evolution](/fundamentals/how-gpujs-was-built)**
- You can now comfortably read: [Dual-Track Picking (BVH + GPU)](/tutorials/dual-picking) · [Dual Picking & Custom WGSL Briefing](/briefings/dual-picking-and-custom-wgsl)
