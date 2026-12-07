struct FrameUniform {
    view: mat4x4<f32>,
    proj: mat4x4<f32>,
    view_proj: mat4x4<f32>,
    inv_view_proj: mat4x4<f32>,
    camera_pos: vec4<f32>,
    viewport_time: vec4<f32>,
    frustum_planes: array<vec4<f32>, 6>,
};

struct DirectionalLightGpu {
    direction_intensity: vec4<f32>,
    color_shadow_idx: vec4<f32>,
};

struct PunctualLightGpu {
    position_range: vec4<f32>,
    color_intensity: vec4<f32>,
    direction_type: vec4<f32>,
    cone_params: vec4<f32>,
};

struct LightUniformBuffer {
    counts: vec4<u32>,
    env_params: vec4<f32>,
    background_color: vec4<f32>,
    dir_lights: array<DirectionalLightGpu, 4>,
    punctual_lights: array<PunctualLightGpu, 64>,
};

struct ObjectGpuData {
    model: mat4x4<f32>,
    normal_matrix: mat4x4<f32>,
    base_color: vec4<f32>,
    user_data: vec4<f32>,
    ids: vec4<u32>,
};

@group(0) @binding(0)
var<uniform> frame: FrameUniform;

@group(0) @binding(1)
var<storage, read> lights: LightUniformBuffer;

@group(0) @binding(2)
var ibl_irradiance: texture_cube<f32>;

@group(0) @binding(3)
var ibl_prefilter: texture_cube<f32>;

@group(0) @binding(4)
var ibl_brdf_lut: texture_2d<f32>;

@group(0) @binding(5)
var ibl_sampler: sampler;

fn rotate_y(dir: vec3<f32>, angle: f32) -> vec3<f32> {
    let c = cos(angle);
    let s = sin(angle);
    return vec3<f32>(dir.x * c - dir.z * s, dir.y, dir.x * s + dir.z * c);
}

fn aces_filmic(x: vec3<f32>) -> vec3<f32> {
    let a = 2.51;
    let b = 0.03;
    let c = 2.43;
    let d = 0.59;
    let e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}
