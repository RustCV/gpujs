/**
 * Self-contained GLSL ES 3.00 (`#version 300 es`) shader library strictly isolated
 * inside the pure-TypeScript WebGL2 compatibility backend.
 */

export interface GlslProgramSource {
  readonly vert: string;
  readonly frag: string;
}

const VERT_HEADER_COMMON = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in vec4 a_tangent;
`;

const VERT_INSTANCED_ATTRS = `
layout(location = 4) in vec4 a_instCol0;
layout(location = 5) in vec4 a_instCol1;
layout(location = 6) in vec4 a_instCol2;
layout(location = 7) in vec4 a_instCol3;
layout(location = 8) in vec4 a_instColor;
layout(location = 9) in uint a_instId;
`;

const FULLSCREEN_VERT = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 pos = vec2(float((gl_VertexID & 1) << 2) - 1.0, float((gl_VertexID & 2) << 1) - 1.0);
  v_uv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

export function buildBasicShaderSources(instanced: boolean): GlslProgramSource {
  const vert = `${VERT_HEADER_COMMON}${instanced ? VERT_INSTANCED_ATTRS : ''}
uniform mat4 u_viewProj;
${instanced ? '' : 'uniform mat4 u_model;'}
out vec4 v_instColor;
void main() {
  mat4 model = ${instanced ? 'mat4(a_instCol0, a_instCol1, a_instCol2, a_instCol3)' : 'u_model'};
  v_instColor = ${instanced ? 'a_instColor' : 'vec4(1.0)'};
  gl_Position = u_viewProj * (model * vec4(a_pos, 1.0));
}
`;
  const frag = `#version 300 es
precision highp float;
uniform vec4 u_baseColor;
in vec4 v_instColor;
out vec4 outColor;
void main() {
  vec4 c = u_baseColor * v_instColor;
  outColor = vec4(c.rgb * c.a, c.a);
}
`;
  return { vert, frag };
}

export function buildPbrShaderSources(instanced: boolean): GlslProgramSource {
  const vert = `${VERT_HEADER_COMMON}${instanced ? VERT_INSTANCED_ATTRS : ''}
uniform mat4 u_viewProj;
uniform mat4 u_shadowMatrix;
${instanced ? '' : 'uniform mat4 u_model;\nuniform mat3 u_normalMatrix;'}
out vec3 v_worldPos;
out vec3 v_normal;
out vec2 v_uv;
out vec4 v_tangent;
out vec4 v_instColor;
out vec4 v_shadowCoord;

void main() {
  mat4 model = ${instanced ? 'mat4(a_instCol0, a_instCol1, a_instCol2, a_instCol3)' : 'u_model'};
  vec4 wp = model * vec4(a_pos, 1.0);
  v_worldPos = wp.xyz;
  mat3 nMat = ${instanced ? 'transpose(inverse(mat3(model)))' : 'u_normalMatrix'};
  v_normal = normalize(nMat * a_normal);
  v_uv = a_uv;
  v_tangent = vec4(normalize(mat3(model) * a_tangent.xyz), a_tangent.w);
  v_instColor = ${instanced ? 'a_instColor' : 'vec4(1.0)'};
  v_shadowCoord = u_shadowMatrix * wp;
  gl_Position = u_viewProj * wp;
}
`;

  const frag = `#version 300 es
precision highp float;
precision highp int;

const float PI = 3.14159265359;
const int MAX_LIGHTS = 8;

uniform vec3 u_cameraPos;
uniform vec4 u_baseColor;
uniform vec4 u_pbrParams;     // metallic, roughness, normalScale, occlusionStrength
uniform vec4 u_emissiveAlpha; // emissive.rgb, alphaCutoff
uniform int u_alphaMode;      // 0=opaque, 1=mask, 2=blend
uniform int u_texFlags;       // bit0=base, 1=normal, 2=mr, 3=ao, 4=emissive
uniform float u_envIntensity;
uniform float u_envRotation;
uniform vec4 u_shadowParams;  // enabled, depthBias, normalBias, texelSize

uniform int u_lightCount;
uniform vec4 u_lightPosKind[MAX_LIGHTS];
uniform vec4 u_lightDirRange[MAX_LIGHTS];
uniform vec4 u_lightColorInt[MAX_LIGHTS];
uniform vec4 u_lightCone[MAX_LIGHTS];

uniform sampler2D u_baseColorMap;
uniform sampler2D u_normalMap;
uniform sampler2D u_mrMap;
uniform sampler2D u_aoMap;
uniform sampler2D u_emissiveMap;
uniform sampler2D u_envMap;
uniform sampler2D u_shadowMap;

in vec3 v_worldPos;
in vec3 v_normal;
in vec2 v_uv;
in vec4 v_tangent;
in vec4 v_instColor;
in vec4 v_shadowCoord;

out vec4 outColor;

vec2 dirToEquirectUv(vec3 d) {
  float c = cos(u_envRotation);
  float s = sin(u_envRotation);
  vec3 rd = vec3(d.x * c - d.z * s, d.y, d.x * s + d.z * c);
  float phi = atan(rd.z, rd.x);
  float theta = acos(clamp(rd.y, -1.0, 1.0));
  return vec2(phi / (2.0 * PI) + 0.5, theta / PI);
}

vec3 sampleEnv(vec3 dir, float roughness) {
  vec2 uv = dirToEquirectUv(normalize(dir));
  // Soft multi-tap roughness approximation for equirectangular IBL on WebGL2
  float spread = roughness * roughness * 0.045;
  if (spread < 0.002) {
    return texture(u_envMap, uv).rgb;
  }
  vec3 sum = texture(u_envMap, uv).rgb * 0.4;
  sum += texture(u_envMap, vec2(fract(uv.x + spread), clamp(uv.y + spread * 0.5, 0.01, 0.99))).rgb * 0.15;
  sum += texture(u_envMap, vec2(fract(uv.x - spread), clamp(uv.y + spread * 0.5, 0.01, 0.99))).rgb * 0.15;
  sum += texture(u_envMap, vec2(fract(uv.x + spread), clamp(uv.y - spread * 0.5, 0.01, 0.99))).rgb * 0.15;
  sum += texture(u_envMap, vec2(fract(uv.x - spread), clamp(uv.y - spread * 0.5, 0.01, 0.99))).rgb * 0.15;
  return sum;
}

float distributionGGX(vec3 N, vec3 H, float roughness) {
  float a = roughness * roughness;
  float a2 = a * a;
  float NdotH = max(dot(N, H), 0.0);
  float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
  return a2 / max(PI * denom * denom, 1e-6);
}

float geometrySchlickGGX(float NdotV, float roughness) {
  float r = roughness + 1.0;
  float k = (r * r) * 0.125;
  return NdotV / max(NdotV * (1.0 - k) + k, 1e-6);
}

float geometrySmith(vec3 N, vec3 V, vec3 L, float roughness) {
  return geometrySchlickGGX(max(dot(N, V), 0.0), roughness) *
         geometrySchlickGGX(max(dot(N, L), 0.0), roughness);
}

vec3 fresnelSchlick(float cosTheta, vec3 F0) {
  return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

vec3 fresnelSchlickRoughness(float cosTheta, vec3 F0, float roughness) {
  return F0 + (max(vec3(1.0 - roughness), F0) - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

float computeShadowFactor(vec3 N, vec3 L) {
  if (u_shadowParams.x < 0.5) return 1.0;
  vec3 proj = v_shadowCoord.xyz / max(v_shadowCoord.w, 1e-6);
  proj = proj * 0.5 + 0.5;
  if (proj.x < 0.0 || proj.x > 1.0 || proj.y < 0.0 || proj.y > 1.0 || proj.z > 1.0) {
    return 1.0;
  }
  float NdotL = max(dot(N, L), 0.0);
  float bias = max(u_shadowParams.y * 2.5, u_shadowParams.y * (1.0 - NdotL) * 6.0);
  float texel = u_shadowParams.w;
  float shadow = 0.0;
  for (int x = -1; x <= 1; x++) {
    for (int y = -1; y <= 1; y++) {
      float depth = texture(u_shadowMap, proj.xy + vec2(float(x), float(y)) * texel).r;
      shadow += (proj.z - bias <= depth) ? 1.0 : 0.0;
    }
  }
  return shadow / 9.0;
}

void main() {
  vec4 albedo = u_baseColor * v_instColor;
  if ((u_texFlags & 1) != 0) {
    albedo *= texture(u_baseColorMap, v_uv);
  }
  if (u_alphaMode == 1 && albedo.a < u_emissiveAlpha.w) {
    discard;
  }

  float metallic = u_pbrParams.x;
  float roughness = u_pbrParams.y;
  if ((u_texFlags & 4) != 0) {
    vec4 mr = texture(u_mrMap, v_uv);
    roughness *= mr.g;
    metallic *= mr.b;
  }
  roughness = clamp(roughness, 0.045, 1.0);
  metallic = clamp(metallic, 0.0, 1.0);

  vec3 N = normalize(v_normal);
  if (!gl_FrontFacing) N = -N;
  if ((u_texFlags & 2) != 0) {
    vec3 T = normalize(v_tangent.xyz - N * dot(v_tangent.xyz, N));
    vec3 B = cross(N, T) * (v_tangent.w < 0.0 ? -1.0 : 1.0);
    vec3 mapN = texture(u_normalMap, v_uv).xyz * 2.0 - 1.0;
    mapN.xy *= u_pbrParams.z;
    N = normalize(T * mapN.x + B * mapN.y + N * mapN.z);
  }

  float ao = 1.0;
  if ((u_texFlags & 8) != 0) {
    ao = mix(1.0, texture(u_aoMap, v_uv).r, u_pbrParams.w);
  }

  vec3 emissive = u_emissiveAlpha.rgb;
  if ((u_texFlags & 16) != 0) {
    emissive *= texture(u_emissiveMap, v_uv).rgb;
  }

  vec3 V = normalize(u_cameraPos - v_worldPos);
  vec3 F0 = mix(vec3(0.04), albedo.rgb, metallic);
  vec3 Lo = vec3(0.0);
  bool usedShadow = false;

  for (int i = 0; i < MAX_LIGHTS; i++) {
    if (i >= u_lightCount) break;
    int kind = int(u_lightPosKind[i].w + 0.5);
    vec3 L;
    float attenuation = 1.0;
    float shadow = 1.0;

    if (kind == 0) {
      L = normalize(u_lightDirRange[i].xyz);
      if (!usedShadow) {
        shadow = computeShadowFactor(N, L);
        usedShadow = true;
      }
    } else {
      vec3 toLight = u_lightPosKind[i].xyz - v_worldPos;
      float dist = length(toLight);
      L = toLight / max(dist, 1e-5);
      float range = max(u_lightDirRange[i].w, 0.001);
      float ratio = clamp(dist / range, 0.0, 1.0);
      float smoothFalloff = max(1.0 - ratio * ratio * ratio * ratio, 0.0);
      attenuation = (smoothFalloff * smoothFalloff) / max(dist * dist + 1.0, 0.001);
      if (kind == 2) {
        vec3 spotDir = normalize(-u_lightDirRange[i].xyz);
        float theta = dot(L, spotDir);
        float eps = max(u_lightCone[i].x - u_lightCone[i].y, 1e-4);
        attenuation *= clamp((theta - u_lightCone[i].y) / eps, 0.0, 1.0);
      }
    }

    float NdotL = max(dot(N, L), 0.0);
    if (NdotL > 0.0) {
      vec3 H = normalize(V + L);
      float NDF = distributionGGX(N, H, roughness);
      float G = geometrySmith(N, V, L, roughness);
      vec3 F = fresnelSchlick(max(dot(H, V), 0.0), F0);
      vec3 spec = (NDF * G * F) / max(4.0 * max(dot(N, V), 0.0) * NdotL, 1e-5);
      vec3 kD = (vec3(1.0) - F) * (1.0 - metallic);
      vec3 radiance = u_lightColorInt[i].rgb * u_lightColorInt[i].w * attenuation;
      Lo += (kD * albedo.rgb / PI + spec) * radiance * NdotL * shadow;
    }
  }

  // Approximate HDR IBL (diffuse hemisphere irradiance + specular reflection)
  vec3 R = reflect(-V, N);
  vec3 F_ibl = fresnelSchlickRoughness(max(dot(N, V), 0.0), F0, roughness);
  vec3 kD_ibl = (vec3(1.0) - F_ibl) * (1.0 - metallic);
  vec3 envDiff = (sampleEnv(N, 0.95) * 0.65 + sampleEnv(vec3(0.0, 1.0, 0.0), 1.0) * 0.35);
  vec3 envSpec = sampleEnv(R, roughness);
  vec3 ambient = (kD_ibl * envDiff * albedo.rgb + F_ibl * envSpec * (1.0 - roughness * 0.45)) * u_envIntensity * ao;

  vec3 color = ambient + Lo + emissive;
  float alpha = u_alphaMode == 2 ? albedo.a : 1.0;
  outColor = vec4(color * alpha, alpha);
}
`;
  return { vert, frag };
}

export function buildShadowShaderSources(instanced: boolean): GlslProgramSource {
  const vert = `${VERT_HEADER_COMMON}${instanced ? VERT_INSTANCED_ATTRS : ''}
uniform mat4 u_lightVP;
${instanced ? '' : 'uniform mat4 u_model;'}
void main() {
  mat4 model = ${instanced ? 'mat4(a_instCol0, a_instCol1, a_instCol2, a_instCol3)' : 'u_model'};
  gl_Position = u_lightVP * (model * vec4(a_pos, 1.0));
}
`;
  const frag = `#version 300 es
precision highp float;
void main() {}
`;
  return { vert, frag };
}

export function buildSkyboxShaderSources(): GlslProgramSource {
  const vert = `#version 300 es
precision highp float;
out vec2 v_ndc;
void main() {
  vec2 pos = vec2(float((gl_VertexID & 1) << 2) - 1.0, float((gl_VertexID & 2) << 1) - 1.0);
  v_ndc = pos;
  gl_Position = vec4(pos, 0.999999, 1.0);
}
`;
  const frag = `#version 300 es
precision highp float;
const float PI = 3.14159265359;
uniform mat4 u_invViewProj;
uniform sampler2D u_envMap;
uniform float u_envRotation;
uniform float u_skyBlur;
uniform float u_skyIntensity;
in vec2 v_ndc;
out vec4 outColor;

vec2 dirToUv(vec3 d) {
  float c = cos(u_envRotation);
  float s = sin(u_envRotation);
  vec3 rd = vec3(d.x * c - d.z * s, d.y, d.x * s + d.z * c);
  return vec2(atan(rd.z, rd.x) / (2.0 * PI) + 0.5, acos(clamp(rd.y, -1.0, 1.0)) / PI);
}

void main() {
  vec4 nearP = u_invViewProj * vec4(v_ndc, -1.0, 1.0);
  vec4 farP = u_invViewProj * vec4(v_ndc, 1.0, 1.0);
  vec3 dir = normalize(farP.xyz / farP.w - nearP.xyz / nearP.w);
  vec2 uv = dirToUv(dir);
  float spread = u_skyBlur * 0.025;
  vec3 col = texture(u_envMap, uv).rgb;
  if (spread > 0.001) {
    col = col * 0.4 +
      texture(u_envMap, vec2(fract(uv.x + spread), clamp(uv.y + spread * 0.5, 0.01, 0.99))).rgb * 0.15 +
      texture(u_envMap, vec2(fract(uv.x - spread), clamp(uv.y + spread * 0.5, 0.01, 0.99))).rgb * 0.15 +
      texture(u_envMap, vec2(fract(uv.x + spread), clamp(uv.y - spread * 0.5, 0.01, 0.99))).rgb * 0.15 +
      texture(u_envMap, vec2(fract(uv.x - spread), clamp(uv.y - spread * 0.5, 0.01, 0.99))).rgb * 0.15;
  }
  outColor = vec4(col * u_skyIntensity, 1.0);
}
`;
  return { vert, frag };
}

export function buildBloomPrefilterShaderSources(): GlslProgramSource {
  const frag = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform float u_threshold;
uniform float u_knee;
in vec2 v_uv;
out vec4 outColor;
void main() {
  vec3 c = texture(u_src, v_uv).rgb;
  float br = max(c.r, max(c.g, c.b));
  float knee = max(u_knee, 1e-4);
  float soft = clamp(br - u_threshold + knee, 0.0, 2.0 * knee);
  soft = (soft * soft) / (4.0 * knee);
  float contrib = max(soft, br - u_threshold) / max(br, 1e-5);
  outColor = vec4(c * max(contrib, 0.0), 1.0);
}
`;
  return { vert: FULLSCREEN_VERT, frag };
}

export function buildBloomBlurShaderSources(): GlslProgramSource {
  const frag = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_texelDir;
in vec2 v_uv;
out vec4 outColor;
void main() {
  vec3 c = texture(u_src, v_uv).rgb * 0.227027;
  c += texture(u_src, v_uv + u_texelDir * 1.384615).rgb * 0.316216;
  c += texture(u_src, v_uv - u_texelDir * 1.384615).rgb * 0.316216;
  c += texture(u_src, v_uv + u_texelDir * 3.230769).rgb * 0.070270;
  c += texture(u_src, v_uv - u_texelDir * 3.230769).rgb * 0.070270;
  outColor = vec4(c, 1.0);
}
`;
  return { vert: FULLSCREEN_VERT, frag };
}

export function buildToneMapShaderSources(): GlslProgramSource {
  const frag = `#version 300 es
precision highp float;
uniform sampler2D u_hdrTex;
uniform sampler2D u_bloomTex;
uniform float u_exposure;
uniform float u_bloomIntensity;
uniform int u_toneMode; // 0=aces, 1=agx, 2=none
in vec2 v_uv;
out vec4 outColor;

vec3 acesFilmic(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

vec3 agxToneMap(vec3 val) {
  const mat3 agx_mat = mat3(
    0.84247906, 0.04232824, 0.04237565,
    0.07843360, 0.87846864, 0.07843360,
    0.07922375, 0.07916613, 0.87914297
  );
  const mat3 agx_inv = mat3(
    1.19687900, -0.05289685, -0.05297163,
    -0.09802088, 1.15190313, -0.09804345,
    -0.09902974, -0.09896118, 1.15107367
  );
  vec3 v = max(agx_mat * max(val, vec3(0.0)), vec3(1e-6));
  v = clamp((log2(v) + 12.47393) / (4.026069 + 12.47393), 0.0, 1.0);
  vec3 v2 = v * v;
  vec3 v4 = v2 * v2;
  vec3 poly = 15.5 * v4 * v2 - 40.14 * v4 * v + 31.96 * v4 - 6.868 * v2 * v + 0.4298 * v2 + 0.1191 * v - 0.00232;
  return clamp(pow(max(agx_inv * poly, vec3(0.0)), vec3(2.2)), 0.0, 1.0);
}

vec3 linearToSrgb(vec3 c) {
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, step(c, vec3(0.0031308)));
}

void main() {
  vec4 hdr = texture(u_hdrTex, v_uv);
  vec3 bloom = u_bloomIntensity > 0.001 ? texture(u_bloomTex, v_uv).rgb * u_bloomIntensity : vec3(0.0);
  // Un-premultiply before tone mapping so transparent background stays clean
  float a = clamp(hdr.a, 0.0, 1.0);
  vec3 col = a > 1e-4 ? (hdr.rgb / a) : vec3(0.0);
  col = (col + bloom) * u_exposure;
  if (u_toneMode == 0) col = acesFilmic(col);
  else if (u_toneMode == 1) col = agxToneMap(col);
  else col = clamp(col, 0.0, 1.0);
  col = linearToSrgb(col);
  outColor = vec4(col * a, a);
}
`;
  return { vert: FULLSCREEN_VERT, frag };
}

export function buildPickingShaderSources(instanced: boolean): GlslProgramSource {
  const vert = `${VERT_HEADER_COMMON}${instanced ? VERT_INSTANCED_ATTRS : ''}
uniform mat4 u_viewProj;
${instanced ? '' : 'uniform mat4 u_model;'}
flat out uint v_instId;
void main() {
  mat4 model = ${instanced ? 'mat4(a_instCol0, a_instCol1, a_instCol2, a_instCol3)' : 'u_model'};
  v_instId = ${instanced ? 'a_instId' : '0u'};
  gl_Position = u_viewProj * (model * vec4(a_pos, 1.0));
}
`;
  const frag = `#version 300 es
precision highp float;
precision highp int;
uniform uint u_nodeId;
flat in uint v_instId;
out uvec4 outId;
void main() {
  outId = uvec4(u_nodeId, v_instId, floatBitsToUint(gl_FragCoord.z), 1u);
}
`;
  return { vert, frag };
}
