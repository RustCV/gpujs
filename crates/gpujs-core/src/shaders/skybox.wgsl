#import "common/frame.wgsl"

struct SkyboxVertexOut {
    @builtin(position) clip_position: vec4<f32>,
    @location(0) ndc: vec2<f32>,
};

@vertex
fn vs_skybox(@builtin(vertex_index) vid: u32) -> SkyboxVertexOut {
    // Full-screen triangle placed on Reverse-Z far plane (z = 0.0)
    var pos = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -1.0),
        vec2<f32>( 3.0, -1.0),
        vec2<f32>(-1.0,  3.0),
    );
    let p = pos[vid];
    var out: SkyboxVertexOut;
    out.clip_position = vec4<f32>(p, 0.0, 1.0);
    out.ndc = p;
    return out;
}

@fragment
fn fs_skybox(in: SkyboxVertexOut) -> @location(0) vec4<f32> {
    // Unproject NDC at Reverse-Z depth 0.5 -> world ray direction
    let world_near = frame.inv_view_proj * vec4<f32>(in.ndc, 1.0, 1.0);
    let world_far = frame.inv_view_proj * vec4<f32>(in.ndc, 0.5, 1.0);
    let dir = normalize((world_far.xyz / world_far.w) - (world_near.xyz / world_near.w));
    let rot_dir = rotate_y(dir, lights.env_params.y);

    let lod = lights.env_params.z * 4.0;
    var color = textureSampleLevel(ibl_prefilter, ibl_sampler, rot_dir, lod).rgb * lights.env_params.w;
#ifndef HDR_OUTPUT
    color = aces_filmic(color);
#endif
    return vec4<f32>(color, 1.0);
}
