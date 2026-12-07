# Dual-Track Picking (SAH BVH + GPU ID-Buffer)

No single picking algorithm fits every 3D interaction. Exact surface measurement needs triangle-accurate intersections synchronously on the CPU, whereas clicking or marquee-selecting across 100,000+ GPU-driven instances needs O(1) rasterized ID lookup on the GPU.

`gpujs` provides **both tracks out of the box** so you can choose the exact right tool per interaction.

> Try both CPU SAH BVH raycasting and GPU ID-Buffer click & marquee selection live in [Playground Demo 4: Dual-Track Picking](https://gpujs.org/playground/?demo=picking).

## When to Use Which Track?

| Capability | Track 1: CPU SAH BVH (`scene.raycast()`) | Track 2: GPU ID-Buffer (`renderer.pick()` / `pickRect()`) |
| --- | --- | --- |
| **Execution** | Synchronous in Rust (`< 0.5 ms` on 50k triangles) | Async on-demand GPU pass + FIFO readback queue |
| **Exact surface detail** | Yes: exact `point`, `normal`, `uv`, `triangleIndex`, `distance` | Returns `{ nodeId, instanceId, worldPosition }` |
| **Multi-hit pierce** | Yes (returns all hits sorted ascending by `distance`) | Front-most visible pixel(s) |
| **100k+ `InstancedPool`** | Standard scene meshes | **O(1)** for both meshes and 100k+ instanced pools |
| **Displaced WGSL shaders** | Uses base mesh triangles | Matches exact rasterized GPU silhouette |
| **Marquee box selection** | Not suited for pixel-region queries | Built-in `renderer.pickRect(x, y, w, h)` |
| **Ideal use cases** | Snapping, CAD measurement, decal placement, physics/AI LOS | Hover/click on 100k instances, editor box-select, displaced shaders |

## Track 1: Synchronous CPU SAH BVH Raycasting

Each geometry lazily builds a Surface Area Heuristic (SAH) Bounding Volume Hierarchy inside Rust the first time it is raycast, achieving **`< 0.5 ms`** query times on 50,000-triangle meshes.

Combine `camera.screenPointToRay()` with `scene.raycast()`:

```ts
canvas.addEventListener('pointerdown', (e) => {
  const rect = canvas.getBoundingClientRect();
  const ray = camera.screenPointToRay(
    e.clientX - rect.left,
    e.clientY - rect.top,
    rect.width,
    rect.height,
  );

  const hits = scene.raycast(ray, {
    layers: 0xffff_ffff,         // Optional 32-bit layer mask (default: all layers)
    maxDistance: 500,             // Optional max distance (default: Infinity)
    includeHidden: false,         // Optional include hidden nodes (default: false)
  });

  if (hits.length > 0) {
    const nearest = hits[0];
    console.log({
      nodeId: nearest.nodeId,
      distance: nearest.distance,
      point: nearest.point,           // [x, y, z] world-space hit point
      normal: nearest.normal,         // [nx, ny, nz] world-space surface normal
      uv: nearest.uv,                 // [u, v] interpolated texture coordinates
      triangleIndex: nearest.triangleIndex,
    });
  }
});
```

You can map `nearest.nodeId` back to your scene node by maintaining a `Map<number, ObjectNode>` keyed by `node.id`, or by traversing the scene.

## Track 2: O(1) GPU ID-Buffer Picking

`renderer.pick()` and `renderer.pickRect()` run an on-demand GPU ID pass (zero cost on frames when you are not picking) and serialize concurrent calls through an internal async FIFO queue so staging buffers are never double-mapped.

Coordinates `(x, y, width, height)` are **canvas-local CSS pixels** (top-left origin); `gpujs` automatically converts them to physical framebuffer pixels according to the active DPR.

### Single-Pixel Click / Hover Pick (`renderer.pick`)

```ts
canvas.addEventListener('click', async (e) => {
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;

  // Optional 3rd arg `camera` defaults to the last rendered camera
  const hit = await renderer.pick(x, y, camera);
  if (!hit) {
    console.log('Clicked background');
    return;
  }

  console.log('Picked:', {
    nodeId: hit.nodeId,               // Mesh.id or InstancedPool.id
    instanceId: hit.instanceId,       // 0 for regular Mesh, instance index for InstancedPool
    worldPosition: hit.worldPosition, // [x, y, z] unprojected from Reverse-Z depth
  });

  // Example: highlight the clicked instance in a 100k InstancedPool
  if (hit.nodeId === pool.id) {
    pool.writeColors(
      (buf) => {
        const o = hit.instanceId * 4;
        buf[o] = 2.0;
        buf[o + 1] = 0.7;
        buf[o + 2] = 0.1;
        buf[o + 3] = 1.0;
      },
      hit.instanceId,
      1,
    );
  }
});
```

### Marquee Box Selection (`renderer.pickRect`)

`renderer.pickRect(x, y, width, height, camera?)` reads back the rectangular ID region and returns a deduplicated array of `{ nodeId, instanceId }` pairs:

```ts
async function selectMarquee(x0: number, y0: number, x1: number, y1: number) {
  const left = Math.min(x0, x1);
  const top = Math.min(y0, y1);
  const width = Math.abs(x1 - x0);
  const height = Math.abs(y1 - y0);
  if (width < 2 || height < 2) return;

  const pickedIds = await renderer.pickRect(left, top, width, height, camera);
  console.log(`Selected ${pickedIds.length} unique object(s)/instance(s)`);

  for (const { nodeId, instanceId } of pickedIds) {
    // Apply selection highlight to matching Mesh or InstancedPool instance
    console.log(`  nodeId=${nodeId}, instanceId=${instanceId}`);
  }
}
```

::: tip Combining Marquee Selection with `OrbitControls`
When your user holds a modifier key (e.g. `Shift` or a toolbar "Box Select" mode) to drag a marquee rectangle, set `controls.enabled = false` during the drag and re-enable `controls.enabled = true` on `pointerup` so the camera stays locked while drawing the selection box.
:::
