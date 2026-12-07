struct FrameUniform {
    view: mat4x4<f32>,
    proj: mat4x4<f32>,
    view_proj: mat4x4<f32>,
    inv_view_proj: mat4x4<f32>,
    camera_pos: vec4<f32>,
    viewport_time: vec4<f32>,
    frustum_planes: array<vec4<f32>, 6>,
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

@group(2) @binding(0)
var<storage, read> objects: array<ObjectGpuData>;

@group(2) @binding(1)
var<storage, read> visible_indices: array<u32>;

struct VertexInput {
    @location(0) position: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) uv: vec2<f32>,
    @location(3) tangent: vec4<f32>,
    @builtin(instance_index) instance_index: u32,
};

struct VertexOutput {
    @builtin(position) clip_position: vec4<f32>,
    @location(0) world_pos: vec3<f32>,
    @location(1) world_normal: vec3<f32>,
    @location(2) uv: vec2<f32>,
    @location(3) base_color: vec4<f32>,
};

@vertex
fn vs_main(in: VertexInput) -> VertexOutput {
    let obj_idx = visible_indices[in.instance_index];
    let obj = objects[obj_idx];

    let world_pos4 = obj.model * vec4<f32>(in.position, 1.0);
    let world_normal = normalize((obj.normal_matrix * vec4<f32>(in.normal, 0.0)).xyz);

    var out: VertexOutput;
    out.clip_position = frame.view_proj * world_pos4;
    out.world_pos = world_pos4.xyz;
    out.world_normal = world_normal;
    out.uv = in.uv;
    out.base_color = obj.base_color;
    return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
    let n = normalize(in.world_normal);
    let v = normalize(frame.camera_pos.xyz - in.world_pos);
    let light_dir = normalize(vec3<f32>(0.55, 0.85, 0.65));

    // Hemisphere + key directional + crisp Fresnel rim for Week 1 baseline visibility
    let ndotl = max(dot(n, light_dir), 0.0);
    let hemi = mix(vec3<f32>(0.12, 0.14, 0.18), vec3<f32>(0.32, 0.36, 0.44), n.y * 0.5 + 0.5);
    let half_vec = normalize(light_dir + v);
    let spec = pow(max(dot(n, half_vec), 0.0), 48.0) * 0.35;
    let rim = pow(1.0 - max(dot(n, v), 0.0), 3.0) * 0.18;

    let lit = in.base_color.rgb * (hemi + vec3<f32>(0.88, 0.86, 0.82) * ndotl) + vec3<f32>(spec + rim);
    return vec4<f32>(lit, in.base_color.a);
}
