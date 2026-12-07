#import "common/frame.wgsl"
#import "common/brdf.wgsl"

struct PbrMaterialUniform {
    base_color: vec4<f32>,
    emissive_cutoff: vec4<f32>,
    pbr_params: vec4<f32>,       // x=metallic, y=roughness, z=normal_scale, w=ao_strength
    flags: vec4<u32>,            // x=tex_mask, y=alpha_mode (0=opaque,1=mask,2=blend), z=double_sided, w=unused
};

@group(1) @binding(0)
var<uniform> material: PbrMaterialUniform;

@group(1) @binding(1)
var base_color_tex: texture_2d<f32>;

@group(1) @binding(2)
var normal_tex: texture_2d<f32>;

@group(1) @binding(3)
var metallic_roughness_tex: texture_2d<f32>;

@group(1) @binding(4)
var occlusion_tex: texture_2d<f32>;

@group(1) @binding(5)
var emissive_tex: texture_2d<f32>;

@group(1) @binding(6)
var material_sampler: sampler;

@group(2) @binding(0)
var<storage, read> objects: array<ObjectGpuData>;

@group(2) @binding(1)
var<storage, read> visible_indices: array<u32>;

const FLAG_HAS_NORMAL_MAP: u32 = 2u;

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
    @location(2) world_tangent: vec4<f32>,
    @location(3) uv: vec2<f32>,
    @location(4) instance_color: vec4<f32>,
};

@vertex
fn vs_main(in: VertexInput) -> VertexOutput {
    let obj_idx = visible_indices[in.instance_index];
    let obj = objects[obj_idx];

    let world_pos4 = obj.model * vec4<f32>(in.position, 1.0);
    let world_normal = normalize((obj.normal_matrix * vec4<f32>(in.normal, 0.0)).xyz);
    let world_tangent_xyz = normalize((obj.model * vec4<f32>(in.tangent.xyz, 0.0)).xyz);

    var out: VertexOutput;
    out.clip_position = frame.view_proj * world_pos4;
    out.world_pos = world_pos4.xyz;
    out.world_normal = world_normal;
    out.world_tangent = vec4<f32>(world_tangent_xyz, in.tangent.w);
    out.uv = in.uv;
    out.instance_color = obj.base_color;
    return out;
}

@fragment
fn fs_main(in: VertexOutput, @builtin(front_facing) is_front: bool) -> @location(0) vec4<f32> {
    // Evaluate all implicit-derivative texture samples and screen-space derivatives
    // in strictly uniform control flow BEFORE any `discard` or non-uniform branches
    // (required by WebGPU / Tint WGSL uniformity validation).
    let base_sample = textureSample(base_color_tex, material_sampler, in.uv);
    let normal_sample = textureSample(normal_tex, material_sampler, in.uv);
    let mr_sample = textureSample(metallic_roughness_tex, material_sampler, in.uv);
    let ao_sample = textureSample(occlusion_tex, material_sampler, in.uv).r;
    let emissive_sample = textureSample(emissive_tex, material_sampler, in.uv).rgb;

    let dp1 = dpdx(in.world_pos);
    let dp2 = dpdy(in.world_pos);
    let duv1 = dpdx(in.uv);
    let duv2 = dpdy(in.uv);

    let base_color = base_sample * material.base_color * in.instance_color;

    // Alpha Mode: 1 = Mask
    if (material.flags.y == 1u && base_color.a < material.emissive_cutoff.w) {
        discard;
    }

    let roughness = clamp(mr_sample.g * material.pbr_params.y, 0.04, 1.0);
    let metallic = clamp(mr_sample.b * material.pbr_params.x, 0.0, 1.0);
    let ao = mix(1.0, ao_sample, material.pbr_params.w);
    let emissive = emissive_sample * material.emissive_cutoff.rgb;

    var geom_n = normalize(in.world_normal);
    if (!is_front && material.flags.z != 0u) {
        geom_n = -geom_n;
    }

    var n = geom_n;
    if ((material.flags.x & FLAG_HAS_NORMAL_MAP) != 0u) {
        let map_n = normal_sample.xyz * 2.0 - vec3<f32>(1.0);
        let scaled_n = normalize(vec3<f32>(
            map_n.x * material.pbr_params.z,
            map_n.y * material.pbr_params.z,
            map_n.z
        ));

        let t_len = length(in.world_tangent.xyz);
        if (t_len > 1e-4) {
            let t = normalize(in.world_tangent.xyz - geom_n * dot(geom_n, in.world_tangent.xyz));
            let b = cross(geom_n, t) * in.world_tangent.w;
            n = normalize(t * scaled_n.x + b * scaled_n.y + geom_n * scaled_n.z);
        } else {
            // Screen-space derivative cotangent frame fallback (using precomputed uniform derivatives)
            let dp2perp = cross(dp2, geom_n);
            let dp1perp = cross(geom_n, dp1);
            let t_raw = dp2perp * duv1.x + dp1perp * duv2.x;
            let b_raw = dp2perp * duv1.y + dp1perp * duv2.y;
            let inv_max = inverseSqrt(max(dot(t_raw, t_raw), dot(b_raw, b_raw)) + 1e-8);
            n = normalize(t_raw * inv_max * scaled_n.x + b_raw * inv_max * scaled_n.y + geom_n * scaled_n.z);
        }
    }

    let v = normalize(frame.camera_pos.xyz - in.world_pos);
    let ndotv = max(dot(n, v), 1e-4);
    let f0 = mix(vec3<f32>(0.04), base_color.rgb, metallic);

    var lo = vec3<f32>(0.0);

    // Directional Lights (up to 4)
    let dir_count = min(lights.counts.x, 4u);
    for (var i = 0u; i < dir_count; i = i + 1u) {
        let dl = lights.dir_lights[i];
        let l = normalize(dl.direction_intensity.xyz);
        let radiance = dl.color_shadow_idx.rgb * dl.direction_intensity.w;
        lo += evaluate_brdf(n, v, l, base_color.rgb, metallic, roughness, f0) * radiance;
    }

    // Point & Spot Lights (up to 64)
    let punctual_count = min(lights.counts.y, 64u);
    for (var i = 0u; i < punctual_count; i = i + 1u) {
        let pl = lights.punctual_lights[i];
        let to_light = pl.position_range.xyz - in.world_pos;
        let dist = length(to_light);
        if (pl.position_range.w > 0.0 && dist >= pl.position_range.w) {
            continue;
        }
        let l = to_light / max(dist, 1e-4);
        var atten = evaluate_range_attenuation(dist, pl.position_range.w);

        if (pl.direction_type.w > 0.5) {
            let cos_angle = dot(-l, normalize(pl.direction_type.xyz));
            let spot_factor = clamp((cos_angle - pl.cone_params.y) * pl.cone_params.z, 0.0, 1.0);
            atten *= spot_factor * spot_factor;
        }

        if (atten > 1e-5) {
            let radiance = pl.color_intensity.rgb * pl.color_intensity.w * atten;
            lo += evaluate_brdf(n, v, l, base_color.rgb, metallic, roughness, f0) * radiance;
        }
    }

    // Image-Based Lighting (Split-Sum Approximation, explicit LOD sampling for uniformity safety)
    var ambient = vec3<f32>(0.03) * base_color.rgb * ao;
    if (lights.counts.z != 0u) {
        let env_rot = lights.env_params.y;
        let n_env = rotate_y(n, env_rot);
        let r_env = rotate_y(reflect(-v, n), env_rot);

        let f_ibl = fresnel_schlick_roughness(ndotv, f0, roughness);
        let kd_ibl = (vec3<f32>(1.0) - f_ibl) * (1.0 - metallic);

        let irradiance = textureSampleLevel(ibl_irradiance, ibl_sampler, n_env, 0.0).rgb;
        let diffuse_ibl = irradiance * base_color.rgb;

        let max_prefilter_lod = 4.0;
        let prefiltered = textureSampleLevel(ibl_prefilter, ibl_sampler, r_env, roughness * max_prefilter_lod).rgb;
        let brdf = textureSampleLevel(ibl_brdf_lut, ibl_sampler, vec2<f32>(ndotv, roughness), 0.0).rg;
        let specular_ibl = prefiltered * (f_ibl * brdf.x + brdf.y);

        ambient = (kd_ibl * diffuse_ibl + specular_ibl) * ao * lights.env_params.x;
    }

    var color = ambient + lo + emissive;
#ifndef HDR_OUTPUT
    color = aces_filmic(color);
#endif
    let out_alpha = select(1.0, base_color.a, material.flags.y == 2u);
    return vec4<f32>(color, out_alpha);
}
