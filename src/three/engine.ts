import {
  AgXToneMapping, Color, DirectionalLight, Fog, HemisphereLight, MathUtils, PCFShadowMap, PMREMGenerator,
  PerspectiveCamera, Scene, Vector2, Vector3, WebGPURenderer, Object3D, RenderTarget, CatmullRomCurve3, Box3, Mesh,
} from 'three/webgpu';
import { buildPipeline } from './pipeline';
import { setTextureTier } from './surfaces';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { BackSide, MeshBasicNodeMaterial, SphereGeometry, type DataTexture } from 'three/webgpu';
import { color as tslColor, cos, equirectUV, float as tslFloat, min as tslMin, mix as tslMix, positionWorldDirection, sin as tslSin, texture as tslTexture, uniform, vec3 as tslVec3 } from 'three/tsl';
import { SkyMesh } from 'three/addons/objects/SkyMesh.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CHAPTERS, PATH, STOP_INDEX } from '@/data/chapters';
import config from '@/data/villa_config.json';
import manifest from '@/data/web_manifest.json';
import { b2t } from './coords';
import { PROFILES, QualityGovernor, TIER_LABEL, detectTier, type QualityProfile } from './quality';
import { buildShell } from './shell';
import { wind } from './garden';
import { buildBackdrop, haze } from './backdrop';
import { ALL_BUNDLES } from './prefetch';
import { ARCH_BUNDLES, BUNDLES, loadBundle, updateFixtures, type BundleId } from './assets';
import { Ambience } from './audio';

export type TimeOfDay = 'day' | 'golden' | 'night';
export type HotspotScreen = { id: string; x: number; y: number; visible: boolean };
export type FrameInfo = { progress: number; chapter: number; fade: number; hotspots: HotspotScreen[] };
export type EngineInfo = { backend: 'WebGPU' | 'WebGL 2'; tier: string; fps: number; pixelRatio: number };

type Keyframe = {
  sunElev: number; sunAz: number; keyElev: number; keyAz: number; keyI: number; keyColor: number;
  hemi: number; exposure: number; env: number; turbidity: number; rayleigh: number; night: number; fog: number; wind: number;
};
const TOD: Keyframe[] = [
  // Light ratios, not absolute photometry: sun : sky ~ 6:1 at noon, ~3:1 at sunset. Colours are
  // kept close to neutral (AgX and the grade add warmth back) so whites stay white.
  { sunElev: 52, sunAz: 205, keyElev: 52, keyAz: 205, keyI: 3.2, keyColor: 0xffeedc, hemi: 0.18, exposure: 1.3, env: 0.55, turbidity: 2.2, rayleigh: 1.0, night: 0, fog: 0xc9d6df, wind: 1 },
  { sunElev: 10, sunAz: 255, keyElev: 15, keyAz: 252, keyI: 3.2, keyColor: 0xffb877, hemi: 0.14, exposure: 1.3, env: 0.75, turbidity: 5.5, rayleigh: 2.2, night: 0.3, fog: 0xcfb59c, wind: 0.8 },
  { sunElev: -14, sunAz: 270, keyElev: 38, keyAz: 120, keyI: 0.35, keyColor: 0x9fb4e6, hemi: 0.05, exposure: 1.6, env: 0.7, turbidity: 1.5, rayleigh: 0.4, night: 1, fog: 0x0d1420, wind: 0.5 },
];
const TOD_INDEX: Record<TimeOfDay, number> = { day: 0, golden: 1, night: 2 };

const smooth = (a: number, b: number, x: number) => { const t = MathUtils.clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
/** Blender azimuth (clockwise from +Y north) + elevation -> three.js unit vector. */
function dirFrom(elevDeg: number, azDeg: number, out = new Vector3()) {
  const e = MathUtils.degToRad(elevDeg), a = MathUtils.degToRad(azDeg);
  return b2t(Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e), out).normalize();
}

export async function createEngine(canvas: HTMLCanvasElement, opts: { reducedMotion: boolean; onProgress?: (label: string, f: number) => void }) {
  const debug = typeof location !== 'undefined' && /[?&]debug\b/.test(location.search);
  // GPU timestamp queries only in ?debug: they cost a little and must be read back every frame.
  const renderer = new WebGPURenderer({ canvas, antialias: true, powerPreference: 'high-performance', trackTimestamp: debug });
  await renderer.init();
  performance.mark('villa:renderer-init');
  const isWebGPU = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true;
  const profile: QualityProfile = { ...PROFILES[detectTier(isWebGPU)] };
  if (debug) {
    // Diagnostics: ?ao=none|gtao-half|gtao-full, ?ssr=0|1, ?bloom=0|1 override single effects.
    const sp = new URLSearchParams(location.search);
    const ao = sp.get('ao'); if (ao === 'none' || ao === 'gtao-half' || ao === 'gtao-full') profile.ao = ao;
    if (sp.has('ssr')) profile.ssr = sp.get('ssr') === '1';
    if (sp.has('bloom')) profile.bloom = sp.get('bloom') === '1';
  }
  setTextureTier(profile.tier);
  const basePR = () => Math.min(window.devicePixelRatio || 1, profile.maxPixelRatio);
  renderer.setPixelRatio(basePR());
  renderer.toneMapping = AgXToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  try { localStorage.setItem('villa.loading', '1'); } catch {}

  const scene = new Scene();
  const camera = new PerspectiveCamera(40, 1, 0.05, 3000);
  scene.fog = new Fog(0xd9a988, 70, 420);

  // ---- Sky, environment, lights ---------------------------------------------------------
  const sky = new SkyMesh();
  sky.scale.setScalar(1500);
  (sky.material as { fog?: boolean }).fog = false;
  scene.add(sky);
  // Image-based lighting from photographed skies (Poly Haven, CC0): a clear coastal day and a
  // low-sun sunrise/sunset, cross-faded with time of day and rotated so each photo's sun sits
  // where the key light is. The sun disc is clamped out of the IBL (the key light carries it).
  // The procedural SkyMesh stays as the visible sky so the sun disc and the light always agree.
  const envSky = new SkyMesh();
  envSky.scale.setScalar(1500);
  envSky.cloudCoverage.value = 0;
  const envScene = new Scene();
  const ibl = { mixToSunset: uniform(1), level: uniform(1), nightTint: uniform(0), rotDay: uniform(0), rotSunset: uniform(0) };
  const HDRI = { day: { url: '/hdri/spiaggia_di_mondello_1k.hdr', sunU: 0.6011 }, sunset: { url: '/hdri/umhlanga_sunrise_1k.hdr', sunU: 0.6001 } };
  const hdrLoader = new HDRLoader();
  hdrLoader.loadAsync(HDRI.day.url).then((dayTex) => {
    const sunsetTex = dayTex; // day-only build: the sunset HDRI is not downloaded
    const look = (t: DataTexture, rot: typeof ibl.rotDay) => {
      const d = positionWorldDirection;
      const r = tslVec3(d.x.mul(cos(rot)).sub(d.z.mul(tslSin(rot))), d.y, d.x.mul(tslSin(rot)).add(d.z.mul(cos(rot))));
      return tslMin(tslTexture(t, equirectUV(r)).rgb, tslFloat(24));
    };
    const m = new MeshBasicNodeMaterial({ side: BackSide, depthWrite: false });
    const c = tslMix(look(dayTex as DataTexture, ibl.rotDay), look(sunsetTex as DataTexture, ibl.rotSunset), ibl.mixToSunset);
    // The Mondello sky is quite blue; a slight warm filter keeps white walls from reading grey-blue.
    m.colorNode = tslMix(c, c.dot(tslVec3(0.2, 0.7, 0.1)).mul(tslColor(0x4a6aa8)), ibl.nightTint).mul(ibl.level).mul(tslColor(0xfff1e2));
    envScene.remove(envSky);
    envScene.add(new Mesh(new SphereGeometry(100, 64, 32), m));
    envDirty = true;
  }).catch((e) => console.warn('[villa] HDRI failed, using the procedural sky for lighting', e));
  envScene.add(envSky);
  /** Rotation that puts a photo's sun (at texture u) on the current sun azimuth. */
  const rotFor = (sunU: number, sunDir: Vector3) => (sunU - 0.5) * Math.PI * 2 - Math.atan2(sunDir.z, sunDir.x);
  const pmrem = new PMREMGenerator(renderer);
  let envRT: RenderTarget | null = null;

  const hemi = new HemisphereLight(0xdfe8ff, 0x5a4a32, 0.4);
  scene.add(hemi);
  const key = new DirectionalLight(0xffffff, 3);
  key.castShadow = true;
  key.shadow.mapSize.setScalar(profile.shadowMapSize);
  // The shadow frustum follows the camera (see fitShadow) so texels stay small where you look.
  const ext = profile.shadowExtent;
  Object.assign(key.shadow.camera, { left: -ext, right: ext, top: ext, bottom: -ext, near: 1, far: 260 });
  key.shadow.bias = -0.0002;
  key.shadow.normalBias = 0.02;
  key.shadow.radius = profile.tier === 'low' ? 1 : 3;
  const plotCentre = b2t(18, 14, 0);
  key.target.position.copy(plotCentre);
  scene.add(key, key.target);

  opts.onProgress?.('Building the villa', 0.1);
  const shell = buildShell(profile.tier);
  scene.add(shell.root);
  const backdrop = buildBackdrop(profile);
  if (!location.search.includes('nobackdrop')) scene.add(backdrop.root);
  if (location.search.includes('noshadow')) key.castShadow = false;

  // ---- Frame graph (AO, SSR, TRAA, bloom, grade): see pipeline.ts -----------------------------
  let pipeline = buildPipeline(renderer, scene, camera, profile);
  const setBloom = (on: boolean) => pipeline.setBloom(on);

  // Sun shadow frustum centred a little ahead of the camera, snapped to whole texels so the
  // shadow edges do not crawl as the camera glides.
  const lightDir = new Vector3(), lightRight = new Vector3(), lightUp = new Vector3(), focus = new Vector3();
  const shadowFit = !location.search.includes('noshadowfit');
  if (!shadowFit) Object.assign(key.shadow.camera, { left: -26, right: 26, top: 26, bottom: -26 });
  function fitShadow() {
    if (!shadowFit) return;
    camera.getWorldDirection(focus);
    focus.y = 0;
    focus.normalize().multiplyScalar(ext * 0.45).add(camera.position);
    focus.y = 0;
    lightDir.subVectors(key.position, key.target.position).normalize();
    lightRight.crossVectors(lightDir, camera.up).normalize();
    lightUp.crossVectors(lightRight, lightDir).normalize();
    const texel = (2 * ext) / profile.shadowMapSize;
    const r = Math.round(focus.dot(lightRight) / texel) * texel - focus.dot(lightRight);
    const u = Math.round(focus.dot(lightUp) / texel) * texel - focus.dot(lightUp);
    focus.addScaledVector(lightRight, r).addScaledVector(lightUp, u);
    key.target.position.copy(focus);
    key.position.copy(focus).addScaledVector(lightDir, 120);
    key.target.updateMatrixWorld();
  }

  // ---- Adaptive quality ---------------------------------------------------------------------
  const governor = new QualityGovernor((scale, level) => {
    renderer.setPixelRatio(basePR() * scale);
    setBloom(profile.bloom && level < 1);
  });

  // ---- Time of day --------------------------------------------------------------------------
  // Daytime only (art direction): Sunset and Night keyframes are kept for reference, not exposed.
  let tod = TOD_INDEX.day;
  let fixtureLevel = 0;
  let baseExposure = 0.8;
  let baseEnv = 0.8;
  let interiorMix = 0;
  let evSmooth = -3.47;
  /** Frames left in which smoothed state (exposure, interior mix, doors) snaps instead of easing: set after a cut. */
  let snapFrames = 0;
  // Exposure per tour stop, EV relative to the living room (web_manifest.lightmaps).
  const LM = (manifest as unknown as { lightmaps?: { bundles: Record<string, { exposure_ev_vs_living: number }> } }).lightmaps?.bundles ?? {};
  const evOf = (b: string, fallback: number) => LM[b]?.exposure_ev_vs_living ?? fallback;
  const EV_OUTDOOR = evOf('s01_exterior_entrance', -3.47);
  const EV_COMPRESS = 0.8;
  const CHAPTER_EV: Record<string, number> = {
    arrival: EV_OUTDOOR, front_door: EV_OUTDOOR, foyer: -0.6, living: evOf('s02_living', 0), dining: evOf('s03_dining_kitchen', 0),
    kitchen: evOf('s03_dining_kitchen', 0), master: evOf('s04_master_suite', 1.8), bedrooms: evOf('s06_bedrooms', 1.6),
    amenities: Math.min(3.0, evOf('s07_media_study', 3.0)), terrace: -2.6, pool: EV_OUTDOOR, booking: EV_OUTDOOR,
  };
  const sceneEV = (p: number) => {
    if (p <= 0) return EV_OUTDOOR;
    const i = Math.min(CHAPTERS.length - 1, Math.floor(p)), f = p - i;
    const a = CHAPTER_EV[CHAPTERS[i].id] ?? 0, b = CHAPTER_EV[CHAPTERS[Math.min(CHAPTERS.length - 1, i + 1)].id] ?? a;
    return MathUtils.lerp(a, b, smooth(0.2, 0.8, f));
  };
  let todTarget = tod;
  let envDirty = true;
  let lastEnv = 0;
  const tmp = new Vector3();
  function applyTimeOfDay() {
    const i = Math.min(1, Math.floor(tod)), f = tod - i;
    const a = TOD[i], b = TOD[i + 1];
    const L = (k: keyof Keyframe) => MathUtils.lerp(a[k], b[k], f);
    const C = (k: 'keyColor' | 'fog') => new Color(a[k]).lerp(new Color(b[k]), f);
    dirFrom(L('sunElev'), L('sunAz'), tmp);
    sky.sunPosition.value.copy(tmp);
    envSky.sunPosition.value.copy(tmp);
    for (const s of [sky, envSky]) { s.turbidity.value = L('turbidity'); s.rayleigh.value = L('rayleigh'); }
    ibl.rotDay.value = rotFor(HDRI.day.sunU, tmp);
    ibl.rotSunset.value = rotFor(HDRI.sunset.sunU, tmp);
    ibl.mixToSunset.value = MathUtils.clamp(tod, 0, 1);
    ibl.nightTint.value = MathUtils.clamp(tod - 1, 0, 1);
    ibl.level.value = MathUtils.lerp(1, 0.05, MathUtils.clamp(tod - 1, 0, 1));
    sky.cloudCoverage.value = 0.35;
    dirFrom(L('keyElev'), L('keyAz'), tmp);
    key.position.copy(key.target.position).addScaledVector(tmp, 120);
    key.intensity = L('keyI');
    key.color.copy(C('keyColor'));
    hemi.intensity = L('hemi');
    baseExposure = L('exposure');
    baseEnv = L('env');
    (scene.fog as Fog).color.copy(C('fog'));
    haze.color.value.copy(C('fog')).lerp(new Color(0xffffff), 0.12 * (1 - MathUtils.clamp(tod - 1, 0, 1)));
    haze.light.value = MathUtils.lerp(MathUtils.lerp(1, 0.72, MathUtils.clamp(tod, 0, 1)), 0.07, MathUtils.clamp(tod - 1, 0, 1));
    const night = L('night');
    shell.night.value = night;
    for (const l of shell.lights) l.intensity = night * 22 * (l.userData.weight as number);
    fixtureLevel = night;
    wind.value = L('wind');
    ambience.mix(waterProximity, night);
  }

  // ---- Assets ---------------------------------------------------------------------------------
  const BUNDLE_BYTES_GUESS = 2e6; // used only if the server sends no Content-Length
  const loaded = new Map<BundleId, Promise<Object3D | null>>();
  function ensureBundle(id: BundleId, onBytes?: (loaded: number, total: number) => void) {
    if (!loaded.has(id)) {
      loaded.set(id, loadBundle(id, profile.modelTier, onBytes).then((root) => {
        scene.add(root);
        rigDoors(root);
        let authoredWalls = false;
        root.traverse((o) => { if (/Boundary|Privacy|PerimeterWall/.test(o.name)) authoredWalls = true; });
        if (authoredWalls) shell.boundary.visible = false;
        for (const sp of BUNDLES[id]?.spaces ?? []) shell.roomSurfaces.get(sp)?.forEach((m) => (m.visible = false));
        return root;
      }).catch((e) => { console.warn(`[villa] ${id} failed to load`, e); return null; }));
    }
    return loaded.get(id)!;
  }

  // ---- Camera rig: one continuous path through the villa ---------------------------------------
  const ambience = new Ambience();
  let waterProximity = 0;
  const pose = { pos: new Vector3(), target: new Vector3(), lens: 24 };
  const posCurve = new CatmullRomCurve3(PATH.map((w) => b2t(...w.pos)), false, 'centripetal');
  const lookCurve = new CatmullRomCurve3(PATH.map((w) => b2t(...w.look)), false, 'centripetal');
  // Arc-length table so the walk keeps a steady pace however the waypoints are spaced.
  const SAMPLES_PER_SEG = 40, segs = PATH.length - 1, nS = segs * SAMPLES_PER_SEG;
  const arc = new Float32Array(nS + 1);
  { const a = new Vector3(), b = new Vector3(); posCurve.getPoint(0, a);
    for (let j = 1; j <= nS; j++) { posCurve.getPoint(j / nS, b); arc[j] = arc[j - 1] + a.distanceTo(b); a.copy(b); } }
  const lengthAtWaypoint = (k: number) => arc[k * SAMPLES_PER_SEG];
  const tAtLength = (L: number) => {
    let lo = 0, hi = nS;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (arc[mid] < L) lo = mid; else hi = mid; }
    const f = arc[hi] > arc[lo] ? (L - arc[lo]) / (arc[hi] - arc[lo]) : 0;
    return (lo + f) / nS;
  };
  const stopLens = (i: number) => PATH[STOP_INDEX[i]].lens ?? 24;
  const fade = 0;

  function computePose(p: number) {
    if (p < 0) {
      // Intro: a slow dolly towards the opening frame.
      const k = smooth(0, 1, p + 1);
      posCurve.getPoint(0, pose.pos);
      lookCurve.getPoint(0, pose.target);
      const back = tmp.subVectors(pose.pos, pose.target).setY(0).normalize();
      pose.pos.addScaledVector(back, (1 - k) * 3.2);
      pose.pos.y -= (1 - k) * 0.15;
      pose.lens = stopLens(0) + (1 - k) * 2;
      return;
    }
    const last = CHAPTERS.length - 1;
    const i = Math.min(Math.floor(p), last - 1), f = Math.min(1, p - i);
    const e = smooth(0.06, 0.94, f);
    const La = lengthAtWaypoint(STOP_INDEX[i]), Lb = lengthAtWaypoint(STOP_INDEX[i + 1]);
    const t = tAtLength(MathUtils.lerp(La, Lb, e));
    posCurve.getPoint(t, pose.pos);
    lookCurve.getPoint(t, pose.target);
    pose.lens = MathUtils.lerp(stopLens(i), stopLens(i + 1), e);
  }

  // ---- Doors that open as you approach -----------------------------------------------------------
  type Swinger = { obj: Object3D; base: number; angle: number; centre: Vector3; open: number };
  type Slider = { obj: Object3D; base: Vector3; travel: number; centre: Vector3; open: number };
  const swingers: Swinger[] = [];
  const sliders: Slider[] = [];
  const frontDoor = (manifest as unknown as { front_door?: { node: string; open_angle_deg: number; pivot_xy_blender: [number, number] } }).front_door;
  /** Doors on the walk that the Blender path assumes are open (leaf hidden = pocketed). */
  const OPEN_LEAVES = /DoorLeaf_(I01_02|E05_02|E05_03|G02_04)$/;
  function rigDoors(root: Object3D) {
    const pivot = frontDoor && root.getObjectByName(frontDoor.node);
    if (pivot) {
      // Pivot node sits on the hinge axis; +Y opens into the foyer.
      const [hx, hy] = frontDoor.pivot_xy_blender;
      swingers.push({ obj: pivot, base: pivot.rotation.y, angle: MathUtils.degToRad(frontDoor.open_angle_deg), centre: b2t(hx + 0.5, hy, 1.6), open: 0 });
    }
    root.traverse((o) => { if (OPEN_LEAVES.test(o.name)) o.visible = false; });
    // Sliding glass on the great room's two facades (G01 north, G02 south).
    root.traverse((o) => {
      if (!(o as Mesh).isMesh || !/Glass_G0[12]_/.test(o.name)) return;
      const box = new Box3().setFromObject(o);
      const w = box.max.x - box.min.x;
      if (w > 2.6) return; // fixed lights, not sliders
      sliders.push({ obj: o, base: o.position.clone(), travel: -w * 0.92, centre: box.getCenter(new Vector3()), open: 0 });
    });
  }
  function updateDoors(dt: number) {
    const k = snapFrames > 0 ? 1 : 1 - Math.exp(-dt * 2.2);
    // On the tour the front door is choreographed: closed at the "front_door" stop, swinging open
    // over the first part of the scroll towards the foyer. In free roam it opens on proximity.
    const doorStop = CHAPTERS.findIndex((c) => c.id === 'front_door');
    for (const d of swingers) {
      const dist = Math.hypot(camera.position.x - d.centre.x, camera.position.z - d.centre.z);
      const proximity = 1 - smooth(1.8, 6, dist);
      const want = mode === 'tour' && doorStop >= 0 && progress < doorStop + 1.5
        ? smooth(doorStop + 0.08, doorStop + 0.45, progress)
        : proximity;
      d.open += (want - d.open) * k;
      d.obj.rotation.y = d.base + d.angle * smooth(0, 1, d.open);
    }
    for (const s of sliders) {
      const dist = Math.hypot(camera.position.x - s.centre.x, camera.position.z - s.centre.z);
      s.open += (1 - smooth(1.4, 3.2, dist) - s.open) * k;
      s.obj.position.x = s.base.x + s.travel * smooth(0, 1, s.open);
    }
  }

  // Interior = camera inside a room footprint (drives exposure compensation).
  const rooms = (config as unknown as { rooms: { rect: [number, number, number, number] }[] }).rooms.map((r) => r.rect);
  const isInterior = (p: Vector3) => { const x = p.x, y = -p.z; return rooms.some((r) => x > r[0] && x < r[1] && y > r[2] && y < r[3]); };

  function applyLens(lens: number) {
    const aspect = camera.aspect;
    const hHalf = Math.atan(18 / lens);
    let v = 2 * Math.atan(Math.tan(hHalf) / Math.max(aspect, 1));
    if (aspect < 1) v = Math.min(2 * hHalf * 1.15, MathUtils.degToRad(80)); // portrait phones
    camera.fov = MathUtils.radToDeg(v);
    camera.updateProjectionMatrix();
  }

  // ---- Free roam ------------------------------------------------------------------------------
  const controls = new OrbitControls(camera, canvas);
  controls.enabled = false;
  controls.enableDamping = true;
  controls.maxPolarAngle = MathUtils.degToRad(88);
  controls.minDistance = 0.3;
  controls.maxDistance = 22;
  let mode: 'tour' | 'explore' = 'tour';
  let returnBlend = 1;
  const returnFrom = { pos: new Vector3(), target: new Vector3() };

  // ---- State and loop -------------------------------------------------------------------------
  let progress = -1, progressTarget = -1;
  const pointer = new Vector2(), pointerSmooth = new Vector2();
  const onPointer = (e: PointerEvent) => pointer.set((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1);
  window.addEventListener('pointermove', onPointer);

  // ---- ?debug: GPU timing and feature switches (see components/DebugPanel.tsx) ---------------
  const dbg = { gpu: [] as number[], cpu: [] as number[], draws: 0, tris: 0, timer: false, resolving: false, holdGovernor: false };
  const variant = { ao: profile.ao, ssr: profile.ssr, bloom: profile.bloom };
  const rebuildPipeline = () => {
    pipeline.dispose();
    pipeline = buildPipeline(renderer, scene, camera, { ...profile, ...variant });
  };
  const poolMesh = () => scene.getObjectByName('WTR_S08_PoolWater');
  const features: Record<DebugFeature, { label: string; get(): boolean; set(on: boolean): void }> = {
    resolution: { label: basePR() > 1 ? `Full resolution (×${basePR().toFixed(2)} vs ×1)` : 'Resolution (already ×1)', get: () => renderer.getPixelRatio() > 1.001 || basePR() <= 1, set: (on) => renderer.setPixelRatio(on ? basePR() : 1) },
    shadows: { label: 'Sun shadows', get: () => key.castShadow, set: (on) => { key.castShadow = on; } },
    ao: { label: profile.ao === 'none' ? 'Ambient occlusion (off in this profile)' : 'AO + pre-pass + TRAA', get: () => variant.ao !== 'none', set: (on) => { if (profile.ao === 'none') return; variant.ao = on ? profile.ao : 'none'; if (!on) variant.ssr = false; else variant.ssr = profile.ssr; rebuildPipeline(); } },
    ssr: { label: profile.ssr ? 'Screen-space reflections' : 'Reflections (off in this profile)', get: () => variant.ssr, set: (on) => { if (!profile.ssr || variant.ao === 'none') return; variant.ssr = on; rebuildPipeline(); } },
    bloom: { label: profile.bloom ? 'Bloom' : 'Bloom (off in this profile)', get: () => variant.bloom, set: (on) => { if (!profile.bloom) return; variant.bloom = on; rebuildPipeline(); } },
    pool: { label: 'Pool water', get: () => poolMesh()?.visible ?? false, set: (on) => { const m = poolMesh(); if (m) m.visible = on; } },
    backdrop: { label: 'Hills backdrop', get: () => backdrop.root.visible, set: (on) => { backdrop.root.visible = on; } },
  };
  const listeners = new Set<(f: FrameInfo) => void>();
  const projected = new Vector3();
  const resize = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();

  let last = performance.now();
  const lookAt = new Vector3();
  const right = new Vector3();
  applyTimeOfDay();

  let frameNo = 0;
  const slowFrames: { at: number; ms: number; builds?: number; pipelines?: number; vs?: number; fs?: number }[] = [];
  if (debug) Object.assign(window as object, { __villaSlow: slowFrames, __villaRenderer: renderer, __villaScene: scene });
  const frameWaiters = new Set<() => void>();
  // WebGPU: draw nothing behind the loading screen until every shader is precompiled (below).
  // Drawing the stand-in shell meanwhile built ~110 shaders one at a time, which blocked frames
  // for ~8 s. One "prime" frame with the scene hidden sets up the post passes and their shaders.
  const precompileOn = isWebGPU && !location.search.includes('noprecompile');
  let holdRender = precompileOn;
  let primeFrame = precompileOn;
  let compiling = false;
  if (precompileOn) setTimeout(() => { holdRender = false; }, 45000); // safety: never stay blank
  const jumpTo = (p: number) => { progress = progressTarget = p; snapFrames = 3; };
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    if (!dbg.holdGovernor) governor.sample(now - last, now);
    dbg.cpu.push(now - last); if (dbg.cpu.length > 60) dbg.cpu.shift();
    last = now;

    if (Math.abs(todTarget - tod) > 1e-3) {
      tod += (todTarget - tod) * (1 - Math.exp(-dt * 1.6));
      if (Math.abs(todTarget - tod) < 2e-3) tod = todTarget;
      applyTimeOfDay();
      envDirty = true;
    }
    // Not during precompile: compileAsync leaves the pass's render target and MRT set on the
    // renderer between awaits, and a PMREM render then built the sky shader against the pre-pass
    // outputs (an invalid pipeline that broke the pre-pass every frame).
    if (envDirty && !compiling && now - lastEnv > 400) {
      envRT?.dispose();
      envRT = pmrem.fromScene(envScene, 0, 0.1, 2000) as unknown as RenderTarget;
      scene.environment = envRT.texture;
      envDirty = false;
      lastEnv = now;
    }

    // Lenis already smooths the scroll; the camera follows it closely so the two don't drift apart.
    progress += (progressTarget - progress) * (1 - Math.exp(-dt * (progress < 0 ? 1.2 : 10)));
    const chapter = Math.round(MathUtils.clamp(progress, 0, CHAPTERS.length - 1));
    for (let k = Math.max(0, chapter - 1); k <= Math.min(CHAPTERS.length - 1, chapter + 1); k++) CHAPTERS[k].bundles?.forEach((id) => ensureBundle(id));

    // Interior exposure compensation, blended with the tour position.
    const wantInterior = isInterior(camera.position) ? 1 : 0;
    interiorMix += (wantInterior - interiorMix) * (snapFrames > 0 ? 1 : 1 - Math.exp(-dt * 3));
    // AgX + AO-limited sky light: indoors the camera opens up a little, as a photographer would.
    // Per-scene exposure from the daylight bake: sky-lit rooms sit up to ~5 EV below the sunlit
    // exterior. A photographer opens up indoors, but not all the way (EV_COMPRESS), so windows
    // still glow. Realtime-lit objects (decor, plants) get sky light scaled to the room's level
    // so they sit in the baked room instead of looking lit by the open sky.
    const ev = mode === 'tour' ? sceneEV(progress) : MathUtils.lerp(EV_OUTDOOR, 0.3, interiorMix);
    evSmooth += (ev - evSmooth) * (snapFrames > 0 ? 1 : 1 - Math.exp(-dt * 2.5));
    if (snapFrames > 0) snapFrames--;
    const open = (evSmooth - EV_OUTDOOR) * EV_COMPRESS;
    renderer.toneMappingExposure = baseExposure * Math.pow(2, open);
    scene.environmentIntensity = baseEnv * Math.pow(2, -(evSmooth - EV_OUTDOOR));

    if (mode === 'tour') {
      computePose(progress);
      pointerSmooth.lerp(pointer, 1 - Math.exp(-dt * 2));
      lookAt.copy(pose.target);
      if (!opts.reducedMotion) {
        // Handheld drift and pointer parallax: small, so composition stays intact.
        const tt = now / 1000;
        right.subVectors(pose.target, pose.pos).cross(camera.up).normalize();
        pose.pos.addScaledVector(right, Math.sin(tt * 0.21) * 0.06 + pointerSmooth.x * 0.12);
        pose.pos.y += Math.sin(tt * 0.17) * 0.04 - pointerSmooth.y * 0.06;
      }
      if (returnBlend < 1) {
        returnBlend = Math.min(1, returnBlend + dt / 1.4);
        const e = smooth(0, 1, returnBlend);
        pose.pos.lerpVectors(returnFrom.pos, pose.pos, e);
        lookAt.lerpVectors(returnFrom.target, lookAt, e);
      }
      camera.position.copy(pose.pos);
      camera.lookAt(lookAt);
      applyLens(pose.lens);
    } else {
      controls.update(dt);
      // Keep free roam on the property: target and camera stay inside the plot, above the ground.
      controls.target.x = MathUtils.clamp(controls.target.x, 0.5, 35.5);
      controls.target.z = MathUtils.clamp(controls.target.z, -27.5, -0.5);
      controls.target.y = MathUtils.clamp(controls.target.y, 0, 4);
      camera.position.x = MathUtils.clamp(camera.position.x, -0.5, 36.5);
      camera.position.z = MathUtils.clamp(camera.position.z, -28.5, 0.5);
      camera.position.y = MathUtils.clamp(camera.position.y, 0.4, 9);
    }
    updateDoors(dt);

    const poolCentre = b2t(17.75, 7, 0, projected);
    waterProximity = MathUtils.clamp(1 - camera.position.distanceTo(poolCentre) / 22, 0, 1);
    if (ambience.enabled && Math.random() < 0.02) ambience.mix(waterProximity, shell.night.value);

    fitShadow();
    updateFixtures(fixtureLevel, interiorMix);
    const tr0 = debug ? performance.now() : 0;
    if (primeFrame) {
      primeFrame = false;
      const shown = scene.children.map((c) => c.visible);
      scene.children.forEach((c) => { c.visible = false; });
      pipeline.render();
      scene.children.forEach((c, i) => { c.visible = shown[i]; });
    } else if (!holdRender) pipeline.render();
    if (debug) {
      const ms = performance.now() - tr0;
      if (ms > 80) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const r = renderer as any;
        slowFrames.push({ at: Math.round(tr0), ms: Math.round(ms), builds: r._nodes?.nodeBuilderCache?.size, pipelines: r._pipelines?.caches?.size, vs: r._pipelines?.programs?.vertex?.size, fs: r._pipelines?.programs?.fragment?.size });
      }
    }
    // Timeline marks for the first frames (read with performance.getEntriesByType('mark')).
    frameWaiters.forEach((f) => f());
    if (frameNo < 60) { frameNo++; if (frameNo === 1 || frameNo === 10 || frameNo === 60) performance.mark(`villa:frame-${frameNo}`); }
    if (debug) {
      const ri = renderer.info.render as { drawCalls?: number; calls?: number; triangles: number };
      dbg.draws = ri.drawCalls ?? ri.calls ?? 0;
      dbg.tris = ri.triangles;
      if (!dbg.resolving) {
        dbg.resolving = true;
        renderer.resolveTimestampsAsync('render').then((ms) => {
          if (typeof ms === 'number' && ms > 0) { dbg.timer = true; dbg.gpu.push(ms); if (dbg.gpu.length > 60) dbg.gpu.shift(); }
        }).catch(() => {}).finally(() => { dbg.resolving = false; });
      }
    }

    if (listeners.size) {
      const hs: HotspotScreen[] = [];
      for (let k = 0; k < CHAPTERS.length; k++) {
        for (const h of CHAPTERS[k].hotspots ?? []) {
          b2t(h.at[0], h.at[1], h.at[2], projected).project(camera);
          const near = Math.abs(progress - k) < 0.15 && mode === 'tour';
          hs.push({ id: h.id, x: (projected.x * 0.5 + 0.5) * canvas.clientWidth, y: (-projected.y * 0.5 + 0.5) * canvas.clientHeight, visible: near && projected.z < 1 && Math.abs(projected.x) < 0.95 && Math.abs(projected.y) < 0.95 });
        }
      }
      const info: FrameInfo = { progress, chapter, fade, hotspots: hs };
      listeners.forEach((l) => l(info));
    }
  });

  // The authored architecture replaces the procedural stand-in; if any part fails, the stand-in stays.
  // Loading has two real stages behind the loading screen:
  //  1. every bundle is downloaded and parsed (0.3 to 0.7, by bytes);
  //  2. warm-up: the camera visits each scene for a couple of frames through the real post
  //     pipeline, so WebGPU builds every shader now (0.7 to 1) rather than on the first frame
  //     (which used to freeze for ~8 s) or when the visitor first enters a room (a stutter).
  //     renderer.compileAsync can't do this: the post passes use their own render targets and
  //     contexts, so their shaders differ from what it compiles.
  const first: BundleId[] = [...ALL_BUNDLES];
  const bytes = new Map<BundleId, [number, number]>();
  const report = () => {
    let got = 0, all = 0;
    for (const id of first) {
      const [l, t] = bytes.get(id) ?? [0, 0];
      const total = t || BUNDLE_BYTES_GUESS;
      got += Math.min(l, total); all += total;
    }
    opts.onProgress?.('Loading the residence', 0.3 + 0.4 * (all ? got / all : 0));
  };
  opts.onProgress?.('Loading the residence', 0.3);
  const arch = await Promise.all(first.map((id) => ensureBundle(id, (l, t) => { bytes.set(id, [l, t]); report(); })));
  if (arch.slice(0, ARCH_BUNDLES.length).every(Boolean)) shell.arch.visible = false;
  performance.mark('villa:bundles-loaded');

  // Precompile (WebGPU): every mesh's shaders for both scene passes are handed to the GPU at once
  // with createRenderPipelineAsync, so the driver compiles them in parallel. Drawing them one by
  // one inside render() compiled them serially and blocked frames (~10 to 30 s on a fast PC).
  // Frustum culling is lifted so rooms out of view are included; drawing pauses meanwhile (the
  // loading screen covers the canvas). WebGL is skipped: compileAsync fails there.
  if (precompileOn) {
    const lifted: { frustumCulled: boolean }[] = [];
    scene.traverse((o) => { if ((o as { isMesh?: boolean }).isMesh && o.frustumCulled) { o.frustumCulled = false; lifted.push(o); } });
    holdRender = true;
    compiling = true;
    try {
      await Promise.race([
        pipeline.precompile((d, t) => opts.onProgress?.('Preparing the rooms', 0.7 + 0.2 * (d / t))),
        new Promise((r) => setTimeout(r, 30000)), // never hang the loader on a driver problem
      ]);
    } catch (e) {
      console.warn('[villa] shader precompile failed, shaders will build on first draw', e);
    } finally {
      holdRender = false;
      compiling = false;
      lifted.forEach((o) => { o.frustumCulled = true; });
    }
    performance.mark('villa:precompiled');
  }

  // Warm-up (see above). Each step waits for two rendered frames, or 1.5 s if the tab is hidden
  // and isn't drawing, so loading can never hang.
  const frames = (n: number) => new Promise<void>((resolve) => {
    if (document.hidden) { resolve(); return; } // a background tab draws nothing; don't wait
    let left = n;
    const done = () => { clearTimeout(timer); frameWaiters.delete(step); resolve(); };
    const step = () => { if (--left <= 0) done(); };
    const timer = setTimeout(done, 1500);
    frameWaiters.add(step);
  });
  const stops = CHAPTERS.map((_, k) => k);
  for (let i = 0; i < stops.length; i++) {
    jumpTo(stops[i]);
    await frames(2);
    opts.onProgress?.('Preparing the rooms', 0.9 + 0.1 * ((i + 1) / stops.length));
  }
  jumpTo(-1);
  await frames(1);
  performance.mark('villa:warmed-up');
  opts.onProgress?.('Ready', 1);
  try { localStorage.removeItem('villa.loading'); } catch {}

  return {
    get progress() { return progress; },
    info: (): EngineInfo => ({ backend: isWebGPU ? 'WebGPU' : 'WebGL 2', tier: TIER_LABEL[profile.tier], fps: governor.fps, pixelRatio: +renderer.getPixelRatio().toFixed(2) }),
    /** Tour position in chapter units: -1 = intro camera, 0..N-1 = chapters. */
    setProgress(p: number) { progressTarget = MathUtils.clamp(p, -1, CHAPTERS.length - 1); },
    /** Cut straight to a tour position: camera, exposure and doors land at once, with no easing. */
    jumpProgress(p: number) { jumpTo(p); },
    /**
     * Get a scene ready before cutting to it: downloads the bundles around chapter k (reporting
     * real byte progress).
     */
    async prepareChapter(k: number, onProgress?: (f: number) => void) {
      const ids = new Set<BundleId>();
      for (let j = Math.max(0, k - 1); j <= Math.min(CHAPTERS.length - 1, k + 1); j++) CHAPTERS[j].bundles?.forEach((id) => ids.add(id));
      const list = [...ids];
      const fresh = list.filter((id) => !loaded.has(id));
      const bytes = new Map<BundleId, [number, number]>();
      const report = () => {
        let got = 0, all = 0;
        for (const id of fresh) { const [l, t] = bytes.get(id) ?? [0, 0]; const tot = t || BUNDLE_BYTES_GUESS; got += Math.min(l, tot); all += tot; }
        onProgress?.(all ? got / all : 1);
      };
      report();
      await Promise.all(list.map((id) => ensureBundle(id, (l, t) => { bytes.set(id, [l, t]); report(); })));
      onProgress?.(1);
    },
    setTimeOfDay(t: TimeOfDay) { todTarget = TOD_INDEX[t]; },
    setMode(m: 'tour' | 'explore') {
      if (m === mode) return;
      mode = m;
      controls.enabled = m === 'explore';
      if (m === 'explore') {
        controls.target.copy(lookAt);
      } else {
        returnFrom.pos.copy(camera.position);
        returnFrom.target.copy(controls.target);
        returnBlend = 0;
      }
    },
    audio(on: boolean) { if (on) { ambience.start(); applyTimeOfDay(); } else ambience.stop(); },
    /** ?debug only: live timings and switches for measuring what each feature costs. */
    debug: debug ? {
      stats(): DebugStats {
        // Median, not mean: one slow frame (a shader compiling after a switch) must not skew it.
        const avg = (a: number[]) => { if (!a.length) return 0; const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
        return { timer: dbg.timer, gpuMs: avg(dbg.gpu), cpuMs: avg(dbg.cpu), drawCalls: dbg.draws, triangles: dbg.tris, pixelRatio: renderer.getPixelRatio(), backend: isWebGPU ? 'WebGPU' : 'WebGL 2', tier: TIER_LABEL[profile.tier] };
      },
      /** Clears the rolling averages so a new measurement starts clean. */
      reset() { dbg.gpu.length = 0; dbg.cpu.length = 0; },
      samples: () => (dbg.timer ? dbg.gpu.length : dbg.cpu.length),
      holdGovernor(on: boolean) { dbg.holdGovernor = on; },
      features: () => (Object.keys(features) as DebugFeature[]).map((id) => ({ id, label: features[id].label, on: features[id].get() })),
      set(id: DebugFeature, on: boolean) { features[id].set(on); },
    } : null,
    preload(ids: BundleId[]) { ids.forEach((id) => ensureBundle(id)); },
    onFrame(cb: (f: FrameInfo) => void) { listeners.add(cb); return () => listeners.delete(cb); },
    dispose() {
      renderer.setAnimationLoop(null);
      ro.disconnect();
      window.removeEventListener('pointermove', onPointer);
      controls.dispose();
      ambience.dispose();
      envRT?.dispose();
      pmrem.dispose();
      pipeline.dispose();
      renderer.dispose();
    },
  };
}

export type VillaEngine = Awaited<ReturnType<typeof createEngine>>;
export type DebugFeature = 'resolution' | 'shadows' | 'ao' | 'ssr' | 'bloom' | 'pool' | 'backdrop';
export type DebugStats = { timer: boolean; gpuMs: number; cpuMs: number; drawCalls: number; triangles: number; pixelRatio: number; backend: string; tier: string };
