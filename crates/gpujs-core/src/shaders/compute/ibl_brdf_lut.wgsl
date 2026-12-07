const PI: f32 = 3.14159265359;

@group(0) @binding(0)
var brdf_lut_out: texture_storage_2d<rgba16float, write>;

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

fn importance_sample_ggx(xi: vec2<f32>, roughness: f32) -> vec3<f32> {
    let a = roughness * roughness;
    let phi = 2.0 * PI * xi.x;
    let cos_theta = sqrt((1.0 - xi.y) / (1.0 + (a * a - 1.0) * xi.y));
    let sin_theta = sqrt(max(1.0 - cos_theta * cos_theta, 0.0));
    return vec3<f32>(cos(phi) * sin_theta, sin(phi) * sin_theta, cos_theta);
}

fn geom_schlick_ggx_ibl(ndotv: f32, roughness: f32) -> f32 {
    let k = (roughness * roughness) * 0.5;
    return ndotv / max(ndotv * (1.0 - k) + k, 1e-5);
}

fn geom_smith_ibl(ndotv: f32, ndotl: f32, roughness: f32) -> f32 {
    return geom_schlick_ggx_ibl(ndotv, roughness) * geom_schlick_ggx_ibl(ndotl, roughness);
}

@compute @workgroup_size(8, 8, 1)
fn cs_brdf_lut(@builtin(global_invocation_id) gid: vec3<u32>) {
    let dims = textureDimensions(brdf_lut_out);
    if (gid.x >= dims.x || gid.y >= dims.y) {
        return;
    }

    let ndotv = max((f32(gid.x) + 0.5) / f32(dims.x), 1e-3);
    let roughness = max((f32(gid.y) + 0.5) / f32(dims.y), 1e-3);

    let v = vec3<f32>(sqrt(max(1.0 - ndotv * ndotv, 0.0)), 0.0, ndotv);
    var a_acc = 0.0;
    var b_acc = 0.0;
    let sample_count = 128u;

    for (var i = 0u; i < sample_count; i = i + 1u) {
        let xi = hammersley(i, sample_count);
        let h = importance_sample_ggx(xi, roughness);
        let l = normalize(2.0 * dot(v, h) * h - v);

        let ndotl = max(l.z, 0.0);
        let ndoth = max(h.z, 0.0);
        let vdoth = max(dot(v, h), 0.0);

        if (ndotl > 0.0) {
            let g = geom_smith_ibl(ndotv, ndotl, roughness);
            let g_vis = (g * vdoth) / max(ndoth * ndotv, 1e-5);
            let fc = pow(1.0 - vdoth, 5.0);
            a_acc += (1.0 - fc) * g_vis;
            b_acc += fc * g_vis;
        }
    }

    let scale = a_acc / f32(sample_count);
    let bias = b_acc / f32(sample_count);
    textureStore(brdf_lut_out, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(scale, bias, 0.0, 1.0));
}
