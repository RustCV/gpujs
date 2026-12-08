# Security Policy

## Supported Versions

Security fixes are released for the latest minor release line of `@gpujs-org/core`:

| Version | Supported |
| :--- | :---: |
| `0.1.x` | ✅ Active |
| `< 0.1.0` | ❌ Unsupported |

---

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues or pull requests.**

Instead, please disclose potential vulnerabilities privately via GitHub Security Advisories:

- **Private Advisory Portal**: <https://github.com/mojing-org/gpujs/security/advisories/new>

When reporting an issue, please include as much of the following as possible so we can reproduce and patch it quickly:

1. Affected package version (`@gpujs-org/core` version or Rust crate commit SHA).
2. Target environment (Browser + version, OS, GPU/driver, and active backend: `webgpu` vs `webgl2`).
3. Minimal reproduction steps, malformed asset sample (e.g., `.glb`, `.hdr`, image, or WGSL/GLSL snippet), or proof-of-concept script.
4. Potential impact (e.g., WASM memory corruption, out-of-bounds buffer read/write, denial of service, XSS in docs/playground).

### Response Timeline

- **Acknowledgment**: Within **3 business days**.
- **Triage & Fix Plan**: Within **7 business days**.
- **Coordinated Disclosure**: Once a patched release is verified and published to npm, we will publish the security advisory and credit the reporter (unless anonymity is requested).
