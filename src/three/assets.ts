import { BufferGeometry, DoubleSide, EnvironmentNode, Material, Mesh, MeshStandardNodeMaterial, Object3D, SRGBColorSpace } from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import {
  color, float, lights, mix, positionLocal, sin, time, vec3,
} from 'three/tsl';
import { mx_noise_float } from './noise';
import manifest from '@/data/web_manifest.json';
import { glassMaterial } from './materials';
import { enhanceMaterial } from './surfaces';
import { modelUrl, takePrefetched } from './prefetch';

/** Bundles exported from Blender (see villa-01/exports/web_manifest.json), re-optimised by scripts/optimize-assets.mjs. */
export const BUNDLES = Object.fromEntries(
  (manifest.bundles as { bundle: string; spaces: string[]; placeholder: boolean }[]).map((b) => [b.bundle, { spaces: b.spaces, placeholder: b.placeholder }]),
) as Record<BundleId, { spaces: string[]; placeholder: boolean }>;
export type BundleId = 'villa_shell' | 's01_exterior_entrance' | 's02_living' | 's03_dining_kitchen' | 's04_master_suite' | 's06_bedrooms' | 's07_media_study' | 's08_pool_lounge';

/** Bundles that together replace the procedural architecture stand-in. */
export const ARCH_BUNDLES: BundleId[] = ['villa_shell', 's01_exterior_entrance', 's08_pool_lounge'];

export type PlantAnchor = { name: string; kind: 'palm' | 'shrub_mass' | 'hedge'; height_m: number; radius_m: number; bed: string; blender: [number, number, number] };
export const PLANT_ANCHORS = manifest.planting_anchors as unknown as PlantAnchor[];

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);

function flameMaterial(geo: BufferGeometry) {
  // Flickering flame curtain: vertical fade with scrolling noise for the licks.
  const m = new MeshStandardNodeMaterial({ transparent: true, depthWrite: false, side: DoubleSide });
  const n = mx_noise_float(vec3(positionLocal.x.mul(6), positionLocal.y.mul(3).sub(time.mul(2.5)), time.mul(0.7)));
  // Height 0..1 up the flame from the mesh bounds (the exported flame meshes carry no UVs).
  geo.computeBoundingBox();
  const { min, max } = geo.boundingBox!;
  const h = positionLocal.y.sub(min.y).div(Math.max(1e-4, max.y - min.y)).clamp(0, 1);
  const a = float(1).sub(h).mul(n.mul(0.5).add(0.6)).clamp(0, 1);
  m.colorNode = color(0x000000);
  m.emissiveNode = mix(color(0xff5a12), color(0xffd27a), a).mul(a.mul(4).add(sin(time.mul(17)).mul(0.15)));
  m.opacityNode = a;
  return m;
}

/**
 * Light fittings. Exported emissive strengths (3-6) are night values; by day a lamp globe should
 * read as a faintly lit opal shell, not a white blob. updateFixtures() scales every fitting
 * between its day and night level each frame.
 */
type Fixture = { mat: MeshStandardNodeMaterial; day: number; night: number };
const fixtures: Fixture[] = [];
const FIXTURE_LEVELS: [RegExp, number, number][] = [
  [/^M_GLS_Globe_Opal/, 0.35, 2.2],
  [/^M_EMI_LED_3000K/, 0.25, 2.0],
  [/^M_EMI_Warm_2700K/, 0.2, 2.6],
  [/^M_FAB_Lampshade/, 0.08, 0.7],
  [/^M_PH_ModernCeilingLamp01_ModernCeilingGlobe/, 0.15, 2.4],
];
export function updateFixtures(night: number, interior: number) {
  // Indoors the eye adapts down, so fittings may glow a touch more by day.
  const k = Math.min(1, night * 1.4);
  for (const f of fixtures) f.mat.emissiveIntensity = (f.day * (1 + 0.5 * interior)) * (1 - k) + f.night * k;
}

/**
 * Baked daylight (Blender, Cycles diffuse direct+indirect, irradiance only) arrives as the glTF
 * occlusion texture on its own UV set (the loader keeps its texCoord channel), flagged in the material extras: {villa_lightmap: true, lightmap_scale: S}.
 * It becomes the material's lightMap; baked surfaces then ignore realtime lights and shadows
 * (the bake already has the sun) and keep the environment only for reflections.
 */
const lmCache = new Map<Material, Material>();
const NO_LIGHTS = lights([]);
/** Environment that only adds reflections: the bake already holds the sky's diffuse light. */
class ReflectionsOnlyEnvironment extends EnvironmentNode {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  setup(builder: any) {
    const ctx = builder.context, keep = ctx.iblIrradiance;
    ctx.iblIrradiance = vec3(0).toVar();
    super.setup(builder);
    ctx.iblIrradiance = keep;
    return undefined as never;
  }
}
export const baked = { count: 0 };
function applyLightmap(m: Material, src: Material): Material {
  const ex = src.userData ?? {};
  const s = src as MeshStandardNodeMaterial;
  if (!ex.villa_lightmap || !s.aoMap) return m;
  const hit = lmCache.get(m);
  if (hit) return hit;
  const t = m as MeshStandardNodeMaterial;
  t.lightMap = s.aoMap;
  t.lightMap.colorSpace = SRGBColorSpace; // encoded sRGB_encode(irradiance / S)
  t.lightMap.needsUpdate = true;
  t.lightMapIntensity = Number(ex.lightmap_scale ?? 1) * Math.PI; // Lambert divides irradiance by PI
  t.aoMap = null;
  t.lightsNode = NO_LIGHTS; // the sun is in the bake (one shared node, so baked materials share shaders)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (t as any).setupEnvironment = function (builder: any) {
    const env = MeshStandardNodeMaterial.prototype.setupEnvironment.call(this, builder) as EnvironmentNode | null;
    return env ? new ReflectionsOnlyEnvironment(env.envNode) : null;
  };
  t.userData = { ...t.userData, baked: true };
  t.needsUpdate = true;
  lmCache.set(m, m);
  return m;
}

const matName = (m: Material | Material[]) => (Array.isArray(m) ? m[0]?.name : m?.name) ?? '';

export async function loadBundle(id: BundleId, tier: 'high' | 'low', onBytes?: (loaded: number, total: number) => void): Promise<Object3D> {
  const url = modelUrl(id, tier);
  // Use the download the page started before the engine loaded, if there is one.
  const pre = takePrefetched(url, onBytes);
  const buf = pre ? await pre.catch(() => null) : null;
  const gltf = buf ? await loader.parseAsync(buf, '/models/') : await loader.loadAsync(url, (e) => onBytes?.(e.loaded, e.total));
  const root = gltf.scene;
  root.name = `GLB_${id}`;
  const hide: Object3D[] = [];
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const name = mesh.name, mat = matName(mesh.material);
    // The web draws its own terrain and animated water.
    if (/^WTR_|LND_SITE_Ground/.test(name) || mat === 'M_WTR_Pool') { hide.push(mesh); return; }
    mesh.castShadow = !/Curtain|Flame|LGT_|Glass/.test(name);
    mesh.receiveShadow = true;
    if (mat === 'M_EMI_Fire_Flame' || /FireFlames/.test(name)) { mesh.material = flameMaterial(mesh.geometry); mesh.castShadow = false; return; }
    // Transmission glass costs a second scene pass; a reflective tinted glass looks the same at villa scale.
    if (/^M_GLS_Clear_Glazing/.test(mat)) { mesh.material = glassMaterial; mesh.castShadow = false; return; }
    if (mat === 'M_FAB_Sheer_Linen') (mesh.material as Material).side = DoubleSide;
    const fl = FIXTURE_LEVELS.find(([re]) => re.test(mat));
    if (fl) {
      if (/Lampshade/.test(mat) && !Array.isArray(mesh.material)) mesh.material = enhanceMaterial(mesh.material);
      const fm = mesh.material as MeshStandardNodeMaterial;
      if (fm.emissive && fm.emissive.getHex() === 0) { fm.emissive.set(0xffd6a8); if (!fm.emissiveMap && fm.map) fm.emissiveMap = fm.map; }
      if (!fixtures.some((f) => f.mat === fm)) fixtures.push({ mat: fm, day: fl[1], night: fl[2] });
      fm.emissiveIntensity = fl[1];
      mesh.castShadow = false;
      return;
    }
    if (!Array.isArray(mesh.material)) mesh.material = applyLightmap(enhanceMaterial(mesh.material), mesh.material);
    if ((mesh.material as Material).userData?.baked) { mesh.receiveShadow = false; baked.count++; }
  });
  hide.forEach((o) => (o.visible = false));
  return root;
}
