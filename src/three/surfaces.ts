import { Color, MeshPhysicalNodeMaterial, RepeatWrapping, SRGBColorSpace, TextureLoader, type Material, type MeshStandardMaterial, type Texture } from 'three/webgpu';
import {
  abs, bumpMap, cameraViewMatrix, color, dot, float, fract, materialColor, mix, normalWorldGeometry, materialMetalness, materialRoughness, positionWorld, sin, smoothstep, texture, vec3, vec4,
} from 'three/tsl';
import { mx_fractal_noise_float, mx_noise_float } from './noise';
import TEXTURES from '@/data/textures.json';

// ---- CC0 photo texture sets (scripts/build-textures.mjs) -----------------------------------------
type Role = keyof typeof TEXTURES;
type SetInfo = { tile_m: number; hero: boolean; mean_srgb: number[]; rough_mean: number };
let texTier: 'low' | 'medium' | 'high' = 'medium';
export function setTextureTier(t: 'low' | 'medium' | 'high') { texTier = t; }
const texLoader = new TextureLoader();
const texCache = new Map<string, Texture>();
function mapOf(role: Role, kind: 'color' | 'normal' | 'orm') {
  const info = TEXTURES[role] as SetInfo;
  const res = texTier === 'high' && info.hero ? '2k' : '1k';
  const url = `/textures/${role}/${kind}_${res}.webp`;
  let t = texCache.get(url);
  if (!t) {
    t = texLoader.load(url);
    t.wrapS = t.wrapT = RepeatWrapping;
    t.anisotropy = texTier === 'low' ? 4 : 8;
    if (kind === 'color') t.colorSpace = SRGBColorSpace;
    texCache.set(url, t);
  }
  return t;
}

/**
 * Material -> photo set. 'photo' keeps the photographed colour (stone, oak, brass); 'tint' keeps
 * the designer's library colour and takes only the luminance detail from the photo (fabrics,
 * plaster, dark timbers), so the approved palette survives.
 */
const PHOTO_RULES: [RegExp, Role, 'photo' | 'tint', number?][] = [
  [/^M_STN_Marble_Calacatta/, 'marble_white_calacatta', 'photo', 1.4],
  [/^M_STN_Travertine_Filled/, 'marble_white_soft', 'tint', 1.2], // table tops: no tile joints
  [/^M_STN_Travertine/, 'travertine_honed', 'photo'],
  [/^M_STN_Limestone/, 'travertine_honed', 'tint'],
  [/^M_WD_Oak_WidePlank/, 'oak_planks_light', 'photo'],
  [/^M_WD_(Oak_Veneer|Teak)/, 'walnut_dark', 'tint'], // joinery and doors: continuous veneer, no plank joints
  [/^M_WD_Oak_CeilingPlank/, 'oak_planks_warm', 'tint'],
  [/^M_WD_Walnut/, 'walnut_dark', 'tint'],
  [/^M_FAB_Velvet/, 'fabric_velvet', 'tint'],
  [/^M_FAB_(Linen|Lampshade|Upholstery|Cotton)/, 'fabric_linen', 'tint'],
  [/^M_FAB_(Throw_Knit|Boucle)/, 'fabric_boucle', 'tint'],
  [/^M_FAB_Rug/, 'rug_wool_weave', 'tint'],
  [/^M_PLS_|^M_PNT_/, 'plaster_lime_fine', 'tint'],
  [/^M_MTL_Brass/, 'brass_brushed', 'photo'],
  [/^M_MTL_(Gold|Bronze)/, 'brass_brushed', 'tint'],
];

const W = (() => { const n = abs(normalWorldGeometry); const k = n.mul(n).mul(n).mul(n); return k.div(k.x.add(k.y).add(k.z)); })();
/** Triplanar sample in world space (metres / tile). */
function tri(t: Texture, scale: number) {
  const p = positionWorld.mul(1 / scale);
  return texture(t, p.zy).mul(W.x).add(texture(t, p.xz).mul(W.y)).add(texture(t, p.xy).mul(W.z));
}
/** Triplanar normal map, whiteout/UDN blend (Golus), returned in view space. */
function triNormal(t: Texture, scale: number, strength: number) {
  const p = positionWorld.mul(1 / scale);
  const nw = normalWorldGeometry;
  const tx = texture(t, p.zy).xy.mul(2).sub(1).mul(strength);
  const ty = texture(t, p.xz).xy.mul(2).sub(1).mul(strength);
  const tz = texture(t, p.xy).xy.mul(2).sub(1).mul(strength);
  const nx = vec3(nw.x, tx.y.add(nw.y), tx.x.add(nw.z));
  const ny = vec3(ty.x.add(nw.x), nw.y, ty.y.add(nw.z));
  const nz = vec3(tz.x.add(nw.x), tz.y.add(nw.y), nw.z);
  const n = nx.mul(W.x).add(ny.mul(W.y)).add(nz.mul(W.z)).normalize();
  return cameraViewMatrix.mul(vec4(n, 0)).xyz.normalize();
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const lum = (c: any) => dot(c, vec3(0.2126, 0.7152, 0.0722));

/**
 * Surface upgrade for materials exported from Blender. Most furniture and shell meshes come
 * without UVs and with flat colours, so detail is generated in world space, per material family:
 *
 *  - fabrics: velvet/boucle sheen (MeshPhysical sheen lobe), slub noise and a fine weave bump
 *  - timber: ring/grain streaks along the board, pores, per-board tone shifts, satin clearcoat
 *  - stone/plaster: low-frequency mottling, trowel or honed micro-relief, roughness breakup
 *  - metals: brushed anisotropic-looking streaks via roughness and tone variation
 *  - ceramic glazes: clearcoat over a slightly mottled body
 *
 * Baked or photo textures (when the GLB has them) are kept; micro-detail is layered on top.
 * Amplitudes are deliberately small: this is surface response, not a pattern you notice.
 */

type Family = 'velvet' | 'linen' | 'knit' | 'wool' | 'wood' | 'stone' | 'polished' | 'plaster' | 'brass' | 'metal' | 'glaze' | 'paper' | 'none';

function familyOf(name: string): Family {
  if (/^M_FAB_Velvet/.test(name)) return 'velvet';
  if (/^M_FAB_(Throw_Knit)/.test(name)) return 'knit';
  if (/^M_FAB_Rug/.test(name)) return 'wool';
  if (/^M_FAB_(Linen|Boucle|Lampshade|Upholstery|Cotton)/.test(name)) return 'linen';
  if (/^M_WD_/.test(name)) return 'wood';
  if (/^M_STN_Marble|^M_GLS_Black_Ceramic|Lacquer/.test(name)) return 'polished';
  if (/^M_STN_/.test(name)) return 'stone';
  if (/^M_PLS_|^M_PNT_/.test(name)) return 'plaster';
  if (/Brass|Gold|Bronze/.test(name)) return 'brass';
  if (/^M_MTL_/.test(name)) return 'metal';
  if (/^M_CER_/.test(name)) return 'glaze';
  if (/^M_PAP_/.test(name)) return 'paper';
  return 'none';
}

/** World-space position, scaled; the dominant axis of the geometric normal picks the "board" direction. */
const P = positionWorld;
const N = abs(normalWorldGeometry);

const cache = new Map<Material, Material>();

export function enhanceMaterial(src: Material): Material {
  const hit = cache.get(src);
  if (hit) return hit;
  const s = src as MeshStandardMaterial;
  const fam = typeof location !== 'undefined' && /[?&]plain\b/.test(location.search) ? 'none' : familyOf(s.name ?? ''); // ?plain: diagnostics, skip the upgrade
  if (fam === 'none' || !(s as { isMeshStandardMaterial?: boolean }).isMeshStandardMaterial) { cache.set(src, src); return src; }

  const m = new MeshPhysicalNodeMaterial({
    name: s.name,
    color: s.color,
    map: s.map,
    normalMap: s.normalMap,
    normalScale: s.normalScale,
    roughness: s.roughness,
    roughnessMap: s.roughnessMap,
    metalness: s.metalness,
    metalnessMap: s.metalnessMap,
    aoMap: s.aoMap,
    lightMap: s.lightMap,
    emissive: s.emissive,
    emissiveMap: s.emissiveMap,
    emissiveIntensity: s.emissiveIntensity,
    side: s.side,
    transparent: s.transparent,
    opacity: s.opacity,
    alphaTest: s.alphaTest,
  });
  const hasMap = !!s.map, hasNormal = !!s.normalMap;
  const rule = PHOTO_RULES.find(([re]) => re.test(s.name ?? ''));

  // Per-material scalars (material properties, not shader code).
  switch (fam) {
    case 'velvet': m.sheen = 1; m.sheenRoughness = 0.42; m.sheenColor = new Color(s.color).lerp(new Color(0xffffff), 0.45); break;
    case 'linen': case 'knit': case 'wool':
      m.sheen = fam === 'linen' ? 0.35 : 0.6; m.sheenRoughness = 0.7; m.sheenColor = new Color(s.color).lerp(new Color(0xffffff), 0.3); break;
    case 'wood': m.clearcoat = s.roughness < 0.5 ? 0.25 : 0; m.clearcoatRoughness = 0.35; break;
    case 'polished': m.clearcoat = 0.6; m.clearcoatRoughness = 0.08; break;
    case 'glaze': m.clearcoat = 1; m.clearcoatRoughness = 0.06; m.roughness = Math.max(0.35, s.roughness); break;
  }
  if (rule) {
    const [, role, mode] = rule;
    const info = TEXTURES[role] as SetInfo;
    if (mode === 'photo') {
      // 'photo' keeps the photographed hue, brought to the library material's brightness. The gain
      // rides in material.color (read by materialColor), so the shader stays shared.
      const meanLin = new Color().setRGB(info.mean_srgb[0], info.mean_srgb[1], info.mean_srgb[2], SRGBColorSpace);
      const meanL = 0.2126 * meanLin.r + 0.7152 * meanLin.g + 0.0722 * meanLin.b;
      const designerL = 0.2126 * s.color.r + 0.7152 * s.color.g + 0.0722 * s.color.b;
      const k = Math.min(1.6, Math.max(0.6, designerL / meanL));
      m.color = new Color(k, k, k);
    }
    m.map = null; m.normalMap = null; m.roughnessMap = null;
  }

  // Node graphs are built once per (family, photo set, flags) and the same node objects are
  // shared by every material that matches. three.js keys compiled shaders by node identity, so a
  // graph built per material meant ~240 separate shaders: ~8 s frozen on the first frame and a
  // stutter entering each room. Per-material values come in through materialColor /
  // materialRoughness / materialMetalness, which read each material's own properties.
  const key = [fam, rule ? `${rule[1]}:${rule[2]}:${rule[3] ?? 1}` : '-', hasMap && !rule ? 'map' : '', hasNormal && !rule ? 'nrm' : '', fam === 'brass' && rule?.[2] === 'tint' ? 'metal' : ''].join('|');
  let g = graphs.get(key);
  if (!g) { g = buildGraph(fam, hasMap && !rule, hasNormal && !rule, rule); graphs.set(key, g); }
  if (g.color) m.colorNode = g.color;
  if (g.roughness) m.roughnessNode = g.roughness;
  if (g.normal) m.normalNode = g.normal;
  if (g.metalness) m.metalnessNode = g.metalness;
  if (g.ao) m.aoNode = g.ao;
  cache.set(src, m);
  return m;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Graph = { color?: any; roughness?: any; normal?: any; metalness?: any; ao?: any };
const graphs = new Map<string, Graph>();

function buildGraph(fam: Family, hasMap: boolean, hasNormal: boolean, rule: (typeof PHOTO_RULES)[number] | undefined): Graph {
  const g: Graph = {};
  const base = materialColor; // colour × map, as exported
  const rough = materialRoughness;
  switch (fam) {
    case 'velvet': {
      // Pile catches light at grazing angles (sheen); slub noise breaks up the tone.
      const slub = mx_fractal_noise_float(P.mul(9), 3, 2, 0.5);
      g.color = base.mul(float(1).add(slub.mul(0.06)));
      g.roughness = float(0.88).add(slub.mul(0.05));
      if (!hasNormal) g.normal = bumpMap(mx_noise_float(P.mul(260)).mul(0.5).add(slub.mul(0.5)), float(0.0018));
      break;
    }
    case 'linen': case 'knit': case 'wool': {
      const k = fam === 'knit' ? 90 : fam === 'wool' ? 140 : 320;
      // Weave: two crossed sine ridges on the plane the face lies in, broken up by slub noise.
      const u = mix(P.x, P.z, N.x), v = mix(P.y, P.z, N.y);
      const weave = sin(u.mul(k)).mul(sin(v.mul(k))).mul(0.5).add(0.5);
      const slub = mx_fractal_noise_float(P.mul(fam === 'knit' ? 14 : 6), 3, 2, 0.5);
      g.color = base.mul(float(0.97).add(weave.mul(0.04)).add(slub.mul(0.05)));
      g.roughness = float(0.92);
      if (!hasNormal) g.normal = bumpMap(weave.mul(0.6).add(slub.mul(0.4)), float(fam === 'knit' ? 0.006 : 0.0015));
      break;
    }
    case 'wood': {
      // Long axis: boards run along the larger horizontal axis of the face.
      const along = mix(P.x, P.z, smoothstep(0.4, 0.6, N.x));
      const across = mix(P.z, P.x, smoothstep(0.4, 0.6, N.x)).add(P.y.mul(0.7));
      const warp = mx_noise_float(vec3(along.mul(0.35), across.mul(3), 0)).mul(0.6);
      const rings = fract(across.mul(38).add(warp.mul(6)));
      const grain = smoothstep(0.0, 0.25, rings).mul(smoothstep(1.0, 0.55, rings));
      const pores = mx_noise_float(vec3(along.mul(9), across.mul(420), 0)).mul(0.5).add(0.5);
      const board = mx_noise_float(vec3(along.mul(0.25).floor(), across.mul(5.5).floor(), 1.7));
      const tone = float(1).add(grain.sub(0.5).mul(0.16)).add(board.mul(0.09)).sub(pores.mul(0.05));
      g.color = hasMap ? base.mul(float(1).add(pores.sub(0.5).mul(0.06))) : base.mul(tone);
      g.roughness = rough.add(pores.mul(0.12)).sub(grain.mul(0.05)).clamp(0.2, 1);
      if (!hasNormal) g.normal = bumpMap(grain.mul(0.4).add(pores.mul(0.6)), float(0.0012));
      break;
    }
    case 'polished': {
      const cloud = mx_fractal_noise_float(P.mul(1.8), 4, 2, 0.5);
      g.color = hasMap ? base : base.mul(float(1).add(cloud.mul(0.05)));
      g.roughness = rough.add(mx_noise_float(P.mul(22)).mul(0.04)).clamp(0.05, 1);
      break;
    }
    case 'stone': {
      const mottling = mx_fractal_noise_float(P.mul(2.2), 4, 2, 0.5);
      const pits = smoothstep(0.55, 0.8, mx_noise_float(P.mul(55)).mul(0.5).add(0.5));
      g.color = base.mul(float(1).add(mottling.mul(0.07)).sub(pits.mul(0.05)));
      g.roughness = rough.add(mottling.mul(0.06)).add(pits.mul(0.15)).clamp(0.1, 1);
      if (!hasNormal) g.normal = bumpMap(mottling.mul(0.3).sub(pits.mul(0.7)), float(0.0015));
      break;
    }
    case 'plaster': {
      // Lime plaster: soft cloudy tone and broad trowel marks; reads as hand-finished, not as noise.
      const cloud = mx_fractal_noise_float(P.mul(0.9), 4, 2, 0.55);
      const trowel = mx_fractal_noise_float(vec3(P.x.add(P.z).mul(3), P.y.mul(7), P.x.sub(P.z).mul(3)), 3, 2, 0.5);
      g.color = base.mul(float(1).add(cloud.mul(0.045)).add(trowel.mul(0.02)));
      g.roughness = rough.add(trowel.mul(0.08)).clamp(0.3, 1);
      g.normal = bumpMap(trowel.mul(0.7).add(mx_noise_float(P.mul(140)).mul(0.3)), float(0.0012));
      break;
    }
    case 'brass': case 'metal': {
      const brush = mx_noise_float(vec3(P.x.mul(400), P.y.mul(6), P.z.mul(400)));
      const patina = mx_fractal_noise_float(P.mul(4), 3, 2, 0.5);
      g.color = base.mul(float(1).add(brush.mul(0.04)).add(patina.mul(fam === 'brass' ? 0.06 : 0.02)));
      g.roughness = rough.add(brush.mul(0.08)).add(patina.mul(0.05)).clamp(0.08, 1);
      break;
    }
    case 'glaze': {
      const body = mx_fractal_noise_float(P.mul(16), 3, 2, 0.5);
      g.color = base.mul(float(1).add(body.mul(0.05)));
      break;
    }
    case 'paper': {
      g.color = base.mul(float(1).add(mx_noise_float(P.mul(30)).mul(0.04)));
      g.roughness = float(0.85);
      break;
    }
  }
  if (rule) Object.assign(g, photoGraph(rule[1], rule[2], rule[3] ?? 1));
  return g;
}

function photoGraph(role: Role, mode: 'photo' | 'tint', tileMul: number): Graph {
  const info = TEXTURES[role] as SetInfo;
  const tile = info.tile_m * tileMul;
  const col = tri(mapOf(role, 'color'), tile).rgb;
  const orm = tri(mapOf(role, 'orm'), tile);
  // Macro variation breaks the repeat at room scale.
  const macro = mx_fractal_noise_float(positionWorld.mul(0.35), 3, 2, 0.5).mul(0.06).add(1);
  const meanLin = new Color().setRGB(info.mean_srgb[0], info.mean_srgb[1], info.mean_srgb[2], SRGBColorSpace);
  const meanL = 0.2126 * meanLin.r + 0.7152 * meanLin.g + 0.0722 * meanLin.b;
  // photo: photographed colour × brightness gain (material.color). tint: library colour
  // (material.color) × the photo's luminance detail.
  const g: Graph = {
    color: (mode === 'photo' ? col.mul(materialColor) : materialColor.mul(lum(col).div(meanL).clamp(0.4, 1.8))).mul(macro),
    // Keep the authored overall gloss, with the photo's breakup around it.
    roughness: orm.g.div(info.rough_mean).mul(materialRoughness).clamp(0.04, 1),
    ao: orm.r.mul(0.6).add(0.4),
  };
  if (/brass/.test(role)) g.metalness = mode === 'photo' ? orm.b : materialMetalness;
  // Fabric weave is finer than a pixel at room distance: a strong normal map there turns into
  // speckle (specular aliasing on boucle and knit), so fabrics get a gentle bump.
  const strength = /boucle/.test(role) ? 0.35 : /fabric|rug/.test(role) ? 0.55 : /plaster/.test(role) ? 0.6 : 0.8;
  g.normal = triNormal(mapOf(role, 'normal'), tile, strength);
  return g;
}

/** A texture used as-is but sampled in world space (for meshes that have no UVs). */
export const worldTexture = (t: Texture, scale: number) => texture(t, P.xz.mul(scale));
export const _keep = color; // tree-shake guard for TSL typings
