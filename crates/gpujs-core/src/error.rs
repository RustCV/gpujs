use thiserror::Error;

/// Structured error type shared across `gpujs-core`, `gpujs-native`, and `gpujs-wasm`.
#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum GpuJsError {
    #[error("WebGPU is unavailable in this environment: {0}")]
    WebGpuUnavailable(String),

    #[error("Failed to acquire a compatible GPU adapter: {0}")]
    AdapterNotFound(String),

    #[error("GPU device was lost: {0}")]
    DeviceLost(String),

    #[error("Invalid or disposed resource handle ({kind}, id={id})")]
    InvalidHandle { kind: &'static str, id: u32 },

    #[error("Scene hierarchy cycle detected while parenting child {child} under parent {parent}")]
    CycleDetected { child: u32, parent: u32 },

    #[error("Invalid buffer layout: {0}")]
    BufferLayoutError(String),

    #[error("Index or range out of bounds: {0}")]
    OutOfBounds(String),

    #[error("Failed to decode asset: {0}")]
    AssetDecodeError(String),

    #[error("Shader compilation failed{}: {message}", line.map(|l| format!(" at line {l}")).unwrap_or_default())]
    ShaderCompilationError {
        message: String,
        line: Option<u32>,
    },

    #[error("Invalid command buffer stream: {0}")]
    CommandDecodeError(String),
}

impl GpuJsError {
    /// Machine-readable error code guaranteed by `specs/001-core-scene-and-renderer/spec.md`.
    pub fn code(&self) -> &'static str {
        match self {
            Self::WebGpuUnavailable(_) => "WEBGPU_UNAVAILABLE",
            Self::AdapterNotFound(_) => "ADAPTER_NOT_FOUND",
            Self::DeviceLost(_) => "DEVICE_LOST",
            Self::InvalidHandle { .. } => "INVALID_HANDLE",
            Self::CycleDetected { .. } => "CYCLE_DETECTED",
            Self::BufferLayoutError(_) => "BUFFER_LAYOUT_ERROR",
            Self::OutOfBounds(_) => "OUT_OF_BOUNDS",
            Self::AssetDecodeError(_) => "ASSET_DECODE_ERROR",
            Self::ShaderCompilationError { .. } => "SHADER_COMPILATION_ERROR",
            Self::CommandDecodeError(_) => "COMMAND_DECODE_ERROR",
        }
    }
}

pub type GpuJsResult<T> = Result<T, GpuJsError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn error_codes_match_specification() {
        assert_eq!(
            GpuJsError::WebGpuUnavailable("no navigator.gpu".into()).code(),
            "WEBGPU_UNAVAILABLE"
        );
        assert_eq!(
            GpuJsError::AdapterNotFound("none".into()).code(),
            "ADAPTER_NOT_FOUND"
        );
        assert_eq!(GpuJsError::DeviceLost("reset".into()).code(), "DEVICE_LOST");
        assert_eq!(
            GpuJsError::InvalidHandle {
                kind: "node",
                id: 42
            }
            .code(),
            "INVALID_HANDLE"
        );
        assert_eq!(
            GpuJsError::CycleDetected {
                child: 1,
                parent: 2
            }
            .code(),
            "CYCLE_DETECTED"
        );
        assert_eq!(
            GpuJsError::BufferLayoutError("mismatch".into()).code(),
            "BUFFER_LAYOUT_ERROR"
        );
        assert_eq!(GpuJsError::OutOfBounds("oob".into()).code(), "OUT_OF_BOUNDS");
        assert_eq!(
            GpuJsError::AssetDecodeError("bad glb".into()).code(),
            "ASSET_DECODE_ERROR"
        );
        assert_eq!(
            GpuJsError::ShaderCompilationError {
                message: "unexpected token".into(),
                line: Some(12)
            }
            .code(),
            "SHADER_COMPILATION_ERROR"
        );
        assert_eq!(
            GpuJsError::CommandDecodeError("truncated".into()).code(),
            "COMMAND_DECODE_ERROR"
        );
    }

    #[test]
    fn shader_error_formats_line_number_when_present() {
        let err = GpuJsError::ShaderCompilationError {
            message: "unknown identifier".into(),
            line: Some(7),
        };
        assert_eq!(
            err.to_string(),
            "Shader compilation failed at line 7: unknown identifier"
        );
    }
}
