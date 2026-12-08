---
name: Bug Report
about: Report a rendering issue, crash, WebGPU/WebGL2 compatibility bug, or API defect
title: 'fix: '
labels: ['bug']
assignees: ''
---

## Summary
A concise description of what went wrong and what you expected to happen.

## Environment
- **`@gpujs-org/core` version**: (e.g. `0.1.1`)
- **Active backend (`renderer.backend`)**: `webgpu` / `webgl2` / failed before initialization
- **Browser & version**: (e.g. Chrome 134, Safari 18, Android Chrome 157)
- **OS & Device / GPU**: (e.g. macOS 15 Apple M3, Windows 11 RTX 4070, Android Snapdragon 8 Gen 3)
- **Bundler / Runtime**: (e.g. Vite 6, Next.js, Bun, pnpm)

## Error Output (`GpuJsError` / Console)
If a structured `GpuJsError` was thrown, include `err.code` and `err.message`, plus any browser console or WebGPU validation messages:

```text
Paste error output here
```

## Minimal Reproduction
Provide a minimal code snippet or link (e.g., Playground URL query such as `https://gpujs.org/playground/?demo=pbr&backend=webgl2`):

```ts
// Minimal TypeScript reproduction
```

## Screenshots / Recordings
If applicable, attach screenshots or short recordings to help illustrate the visual issue.
