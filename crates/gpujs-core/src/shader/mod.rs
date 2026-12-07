use std::collections::{HashMap, HashSet};

use crate::error::{GpuJsError, GpuJsResult};

/// Zero-dependency WGSL module registry & preprocessor supporting `#import "path"` and
/// nested `#ifdef` / `#ifndef` / `#else` / `#endif` directives without pulling `naga_oil`
/// into the WASM bundle.
#[derive(Debug, Default)]
pub struct ShaderRegistry {
    modules: HashMap<String, String>,
}

impl ShaderRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a named WGSL module (e.g., `"common/frame.wgsl"`).
    pub fn register(&mut self, name: impl Into<String>, source: impl Into<String>) {
        self.modules.insert(name.into(), source.into());
    }

    /// Creates a registry pre-populated with all built-in `gpujs-core` WGSL modules.
    pub fn with_builtins() -> Self {
        let mut reg = Self::new();
        reg.register("common/frame.wgsl", include_str!("../shaders/common/frame.wgsl"));
        reg.register("common/brdf.wgsl", include_str!("../shaders/common/brdf.wgsl"));
        reg.register("pbr.wgsl", include_str!("../shaders/pbr.wgsl"));
        reg.register("skybox.wgsl", include_str!("../shaders/skybox.wgsl"));
        reg
    }

    /// Preprocesses an already-registered entry module with active `defines`.
    pub fn preprocess(&self, entry_name: &str, defines: &[&str]) -> GpuJsResult<String> {
        let source = self.modules.get(entry_name).ok_or_else(|| {
            GpuJsError::ShaderCompilationError {
                message: format!("Unknown shader module '{entry_name}'"),
                line: None,
            }
        })?;
        self.preprocess_source(entry_name, source, defines)
    }

    /// Preprocesses arbitrary WGSL source text using registered modules for `#import`.
    pub fn preprocess_source(
        &self,
        unit_name: &str,
        source: &str,
        defines: &[&str],
    ) -> GpuJsResult<String> {
        let define_set: HashSet<&str> = defines.iter().copied().collect();
        let mut included_once = HashSet::new();
        let mut active_stack = Vec::new();
        active_stack.push(unit_name.to_string());
        let mut out = String::with_capacity(source.len() * 2);
        self.expand_unit(
            unit_name,
            source,
            &define_set,
            &mut included_once,
            &mut active_stack,
            &mut out,
        )?;
        Ok(out)
    }

    fn expand_unit(
        &self,
        unit_name: &str,
        source: &str,
        defines: &HashSet<&str>,
        included_once: &mut HashSet<String>,
        active_stack: &mut Vec<String>,
        out: &mut String,
    ) -> GpuJsResult<()> {
        // Stack of (parent_active, branch_active, seen_else)
        let mut cond_stack: Vec<(bool, bool, bool)> = Vec::new();

        for (idx, raw_line) in source.lines().enumerate() {
            let line_no = (idx + 1) as u32;
            let trimmed = raw_line.trim();

            if let Some(rest) = trimmed.strip_prefix("#ifdef ") {
                let sym = rest.trim();
                let parent_active = cond_stack.last().is_none_or(|c| c.1);
                let active = parent_active && defines.contains(sym);
                cond_stack.push((parent_active, active, false));
                continue;
            }
            if let Some(rest) = trimmed.strip_prefix("#ifndef ") {
                let sym = rest.trim();
                let parent_active = cond_stack.last().is_none_or(|c| c.1);
                let active = parent_active && !defines.contains(sym);
                cond_stack.push((parent_active, active, false));
                continue;
            }
            if trimmed == "#else" {
                let Some((parent_active, branch_active, seen_else)) = cond_stack.last_mut() else {
                    return Err(GpuJsError::ShaderCompilationError {
                        message: format!("{unit_name}: unexpected #else without matching #ifdef"),
                        line: Some(line_no),
                    });
                };
                if *seen_else {
                    return Err(GpuJsError::ShaderCompilationError {
                        message: format!("{unit_name}: duplicate #else in conditional block"),
                        line: Some(line_no),
                    });
                }
                *seen_else = true;
                *branch_active = *parent_active && !*branch_active;
                continue;
            }
            if trimmed == "#endif" {
                if cond_stack.pop().is_none() {
                    return Err(GpuJsError::ShaderCompilationError {
                        message: format!("{unit_name}: unexpected #endif without matching #ifdef"),
                        line: Some(line_no),
                    });
                }
                continue;
            }

            let is_active = cond_stack.last().is_none_or(|c| c.1);
            if !is_active {
                continue;
            }

            if let Some(rest) = trimmed.strip_prefix("#import ") {
                let target = rest.trim().trim_matches('"').trim_matches('\'');
                if active_stack.iter().any(|s| s == target) {
                    return Err(GpuJsError::ShaderCompilationError {
                        message: format!("Circular #import detected: '{unit_name}' -> '{target}'"),
                        line: Some(line_no),
                    });
                }
                if included_once.contains(target) {
                    continue;
                }
                let imported_src = self.modules.get(target).ok_or_else(|| {
                    GpuJsError::ShaderCompilationError {
                        message: format!("{unit_name}: unknown #import target '{target}'"),
                        line: Some(line_no),
                    }
                })?;
                included_once.insert(target.to_string());
                active_stack.push(target.to_string());
                self.expand_unit(
                    target,
                    imported_src,
                    defines,
                    included_once,
                    active_stack,
                    out,
                )?;
                active_stack.pop();
                continue;
            }

            out.push_str(raw_line);
            out.push('\n');
        }

        if !cond_stack.is_empty() {
            return Err(GpuJsError::ShaderCompilationError {
                message: format!("{unit_name}: unclosed #ifdef/#ifndef block"),
                line: None,
            });
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preprocess_handles_diamond_imports_and_nested_ifdefs() {
        let mut reg = ShaderRegistry::new();
        reg.register("common.wgsl", "const PI: f32 = 3.14159;");
        reg.register(
            "a.wgsl",
            "#import \"common.wgsl\"\n#ifdef FOO\nconst A: f32 = 1.0;\n#else\nconst A: f32 = 2.0;\n#endif",
        );
        reg.register(
            "b.wgsl",
            "#import \"common.wgsl\"\n#ifndef BAR\nconst B: f32 = 3.0;\n#endif",
        );
        reg.register("main.wgsl", "#import \"a.wgsl\"\n#import \"b.wgsl\"\nfn main() {}");

        let out = reg.preprocess("main.wgsl", &["FOO"]).unwrap();
        assert_eq!(out.matches("const PI").count(), 1, "diamond import should dedup");
        assert!(out.contains("const A: f32 = 1.0;"));
        assert!(!out.contains("const A: f32 = 2.0;"));
        assert!(out.contains("const B: f32 = 3.0;"));
    }

    #[test]
    fn circular_import_returns_shader_compilation_error() {
        let mut reg = ShaderRegistry::new();
        reg.register("x.wgsl", "#import \"y.wgsl\"");
        reg.register("y.wgsl", "#import \"x.wgsl\"");
        let err = reg.preprocess("x.wgsl", &[]).unwrap_err();
        assert_eq!(err.code(), "SHADER_COMPILATION_ERROR");
        assert!(err.to_string().contains("Circular #import"));
    }

    #[test]
    fn unclosed_ifdef_is_rejected() {
        let reg = ShaderRegistry::new();
        let err = reg
            .preprocess_source("broken.wgsl", "#ifdef X\nconst A = 1;", &["X"])
            .unwrap_err();
        assert_eq!(err.code(), "SHADER_COMPILATION_ERROR");
    }
}
