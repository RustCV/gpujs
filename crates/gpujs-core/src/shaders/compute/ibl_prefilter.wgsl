const PI: f32 = 3.14159265359;

struct PrefilterParams {
    roughness: f32,
    sample_count: u32,
    _pad0: u32,
    _pad1: u32,
};

@group(0) @binding(0)
var env_cube: texture_cube<f32>;

@group(0) @binding(1)
var env_sampler: sampler;

@group(0) @binding(2)
var prefilter_out: texture_storage_2d_array<rgba16float, write>;

@group(0) @binding(3)
var<uniform> params: PrefilterParams;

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

fn radical_inverse_vdc(bits_in: u32) -> f32 {
    var bits = bits_in;
    bits = (bits << 16u) | (bits >> 16u);
    bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
    bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
    bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
    bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
    return f32(bits) * 2.3283064365386963e-10;
}

fn hammersley(i: u32, n: u32) -> vec2<f32> {
    return vec2<f32>(f32(i) / f32(n), radical_inverse_vdc(i));
}

fn importance_sample_ggx(xi: vec2<f32>, n: vec3<f32>, roughness: f32) -> vec3<f32> {
    let a = roughness * roughness;
    let phi = 2.0 * PI * xi.x;
    let cos_theta = sqrt((1.0 - xi.y) / (1.0 + (a * a - 1.0) * xi.y));
    let sin_theta = sqrt(max(1.0 - cos_theta * cos_theta, 0.0));

    let h = vec3<f32>(cos(phi) * sin_theta, sin(phi) * sin_theta, cos_theta);
    let up = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(n.z) < 0.999);
    let tangent = normalize(cross(up, n));
    let bitangent = cross(n, tangent);
    return normalize(tangent * h.x + bitangent * h.y + n * h.z);
}

@compute @workgroup_size(8, 8, 1)
fn cs_prefilter(@builtin(global_invocation_id) gid: vec3<u32>) {
    let dims = textureDimensions(prefilter_out);
    if (gid.x >= dims.x || gid.y >= dims.y || gid.z >= 6u) {
        return;
    }

    let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + vec2<f32>(0.5)) / vec2<f32>(f32(dims.x), f32(dims.y));
    let n = cube_face_dir(gid.z, uv);
    let r = n;
    let v = r;

    var prefiltered = vec3<f32>(0.0);
    var total_weight = 0.0;
    let count = max(params.sample_count, 1u);

    for (var i = 0u; i < count; i = i + 1u) {
        let xi = hammersley(i, count);
        let h = importance_sample_ggx(xi, n, params.roughness);
        let l = normalize(2.0 * dot(v, h) * h - v);
        let ndotl = max(dot(n, l), 0.0);
        if (ndotl > 0.0) {
            prefiltered += textureSampleLevel(env_cube, env_sampler, l, 0.0).rgb * ndotl;
            total_weight += ndotl;
        }
    }

    prefiltered = prefiltered / max(total_weight, 1e-4);
    textureStore(prefilter_out, vec2<i32>(i32(gid.x), i32(gid.y)), i32(gid.z), vec4<f32>(prefiltered, 1.0));
}
