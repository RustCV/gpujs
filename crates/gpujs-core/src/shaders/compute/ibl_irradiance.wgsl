const PI: f32 = 3.14159265359;

@group(0) @binding(0)
var env_cube: texture_cube<f32>;

@group(0) @binding(1)
var env_sampler: sampler;

@group(0) @binding(2)
var irradiance_out: texture_storage_2d_array<rgba16float, write>;

fn cube_face_dir(face: u32, uv: vec2<f32>) -> vec3<f32> {
    let a = uv.x * 2.0 - 1.0;
    let b = 1.0 - uv.y * 2.0;
    switch face {
        case 0u: { return normalize(vec3<f32>( 1.0,  b, -a)); }
        case 1u: { return normalize(vec3<f32>(-1.0,  b,  a)); }
        case 2u: { return normalize(vec3<f32>( a,  1.0, -b)); }
        case 3u: { return normalize(vec3<f32>( a, -1.0,  b)); }
        case 4u: { return normalize(vec3<f32>( a,  b,  1.0)); }
        default: { return normalize(vec3<f32>(-a,  b, -1.0)); }
    }
}

@compute @workgroup_size(8, 8, 1)
fn cs_irradiance(@builtin(global_invocation_id) gid: vec3<u32>) {
    let dims = textureDimensions(irradiance_out);
    if (gid.x >= dims.x || gid.y >= dims.y || gid.z >= 6u) {
        return;
    }

    let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + vec2<f32>(0.5)) / vec2<f32>(f32(dims.x), f32(dims.y));
    let normal = cube_face_dir(gid.z, uv);

    let up_ref = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(normal.y) < 0.999);
    let right = normalize(cross(up_ref, normal));
    let up = cross(normal, right);

    var irradiance = vec3<f32>(0.0);
    let phi_steps = 32u;
    let theta_steps = 12u;
    var sample_count = 0.0;

    for (var ip = 0u; ip < phi_steps; ip = ip + 1u) {
        let phi = (f32(ip) + 0.5) / f32(phi_steps) * 2.0 * PI;
        let cos_p = cos(phi);
        let sin_p = sin(phi);
        for (var it = 0u; it < theta_steps; it = it + 1u) {
            let theta = (f32(it) + 0.5) / f32(theta_steps) * (0.5 * PI);
            let sin_t = sin(theta);
            let cos_t = cos(theta);

            let tangent_sample = vec3<f32>(sin_t * cos_p, sin_t * sin_p, cos_t);
            let sample_dir = tangent_sample.x * right + tangent_sample.y * up + tangent_sample.z * normal;
            let radiance = textureSampleLevel(env_cube, env_sampler, sample_dir, 0.0).rgb;
            irradiance += radiance * cos_t * sin_t;
            sample_count += 1.0;
        }
    }

    irradiance = PI * irradiance / max(sample_count, 1.0);
    textureStore(irradiance_out, vec2<i32>(i32(gid.x), i32(gid.y)), i32(gid.z), vec4<f32>(irradiance, 1.0));
}
