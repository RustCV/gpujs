const PI: f32 = 3.14159265359;
const INV_TWO_PI: f32 = 0.15915494309;
const INV_PI: f32 = 0.31830988618;

@group(0) @binding(0)
var equirect_tex: texture_2d<f32>;

@group(0) @binding(1)
var equirect_sampler: sampler;

@group(0) @binding(2)
var cube_out: texture_storage_2d_array<rgba16float, write>;

fn cube_face_dir(face: u32, uv: vec2<f32>) -> vec3<f32> {
    let a = uv.x * 2.0 - 1.0;
    let b = 1.0 - uv.y * 2.0;
    switch face {
        case 0u: { return normalize(vec3<f32>( 1.0,  b, -a)); } // +X
        case 1u: { return normalize(vec3<f32>(-1.0,  b,  a)); } // -X
        case 2u: { return normalize(vec3<f32>( a,  1.0, -b)); } // +Y
        case 3u: { return normalize(vec3<f32>( a, -1.0,  b)); } // -Y
        case 4u: { return normalize(vec3<f32>( a,  b,  1.0)); } // +Z
        default: { return normalize(vec3<f32>(-a,  b, -1.0)); } // -Z
    }
}

@compute @workgroup_size(8, 8, 1)
fn cs_equirect_to_cube(@builtin(global_invocation_id) gid: vec3<u32>) {
    let dims = textureDimensions(cube_out);
    if (gid.x >= dims.x || gid.y >= dims.y || gid.z >= 6u) {
        return;
    }

    let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + vec2<f32>(0.5)) / vec2<f32>(f32(dims.x), f32(dims.y));
    let dir = cube_face_dir(gid.z, uv);

    let phi = atan2(dir.z, dir.x);
    let theta = acos(clamp(dir.y, -1.0, 1.0));
    let eq_uv = vec2<f32>(phi * INV_TWO_PI + 0.5, theta * INV_PI);

    let color = textureSampleLevel(equirect_tex, equirect_sampler, eq_uv, 0.0);
    textureStore(cube_out, vec2<i32>(i32(gid.x), i32(gid.y)), i32(gid.z), vec4<f32>(color.rgb, 1.0));
}
