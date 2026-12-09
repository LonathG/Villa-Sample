import {
  BufferAttribute, BufferGeometry, Color, DoubleSide, Group, IcosahedronGeometry, InstancedMesh, Matrix4,
  MeshStandardNodeMaterial, Object3D, Quaternion, Vector3, CylinderGeometry,
} from 'three/webgpu';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import manifest from '@/data/web_manifest.json';
import {
  color, float, hash, instanceIndex, mix, mx_noise_float, positionLocal, sin, time, transformNormalToView, uniform, uv, vec3,
} from 'three/tsl';
import config from '@/data/villa_config.json';
import { Rect, b2t, fbm, inRect, mulberry32 } from './coords';
import { QualityProfile } from './quality';
import { terrainHeight } from './shell';
import { PLANT_ANCHORS } from './assets';

const ext = (config as any).exterior;
const roofs = (config as any).roofs as { rects: Rect[] }[];

/** Areas where no vegetation may grow (Blender rects): buildings, hardscape, pool. */
const BLOCKED: Rect[] = [
  ...roofs.flatMap((r) => r.rects).map((r) => [r[0] - 0.2, r[1] + 0.2, r[2] - 0.2, r[3] + 0.2] as Rect),
  [7.3, 28.2, -0.5, 14.4], // forecourt, pool, decks, court
  ext.covered_terrace.rect, ext.driveway.rect,
  [28.25, 34.4, -6, 0], // drive apron to the street
  [-60, 96, -9, -2], // street
];
const blocked = (x: number, y: number, pad = 0) => BLOCKED.some((r) => inRect(x, y, r, pad));

/** Keep tour camera positions clear so no trunk or shrub sits in front of a lens. */
const CAMERAS = (manifest.cameras as { blender: { position: number[] } }[]).map((c) => c.blender.position);
const nearCamera = (x: number, y: number, r: number) => CAMERAS.some(([cx, cy]) => Math.hypot(x - cx, y - cy) < r);

/** Shared wind uniform: strength 0..1, ramped by the engine (gentler at night). */
export const wind = uniform(1);

// Sway in world space: low-frequency gusts travelling across the site plus a faster flutter.
const gust = (scale: number, speed: number) =>
  mx_noise_float(vec3(positionLocal.x.mul(scale).add(time.mul(speed)), positionLocal.z.mul(scale), time.mul(speed * 0.3)));

function grassBlade() {
  // 3-segment tapered blade, 7 vertices; uv.y runs base (0) -> tip (1).
  const w = 0.035;
  const pts = [[-w, 0], [w, 0], [-w * 0.8, 0.35], [w * 0.8, 0.35], [-w * 0.5, 0.7], [w * 0.5, 0.7], [0, 1]];
  const pos = new Float32Array(pts.length * 3);
  const uvs = new Float32Array(pts.length * 2);
  pts.forEach(([x, y], i) => { pos.set([x, y, 0], i * 3); uvs.set([x / (2 * w) + 0.5, y], i * 2); });
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('uv', new BufferAttribute(uvs, 2));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(pts.length * 3).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4, 4, 5, 6]);
  return g;
}

function grassMaterial() {
  const m = new MeshStandardNodeMaterial({ side: DoubleSide, roughness: 0.85 });
  const h = uv().y;
  const r = hash(instanceIndex);
  const bend = gust(0.12, 0.9).mul(0.35).add(sin(time.mul(3.1).add(r.mul(30))).mul(0.04)).mul(wind);
  m.positionNode = positionLocal.add(vec3(bend, h.mul(h).mul(bend.abs()).mul(-0.3), bend.mul(0.6)).mul(h.mul(h)));
  // Normals face up so blades shade like the lawn they cover (no dark backfaces).
  m.normalNode = transformNormalToView(vec3(0, 1, 0));
  const base = mix(color(0x2e4a17), color(0x3f5e1e), r);
  const tip = mix(color(0x8aa64a), color(0xb5b865), r.mul(r));
  m.colorNode = mix(base, tip, h);
  return m;
}

/** Curved, tapered palm trunk with ring scars in the shader. */
function palmTrunk() {
  const rings = 14, sides = 8, height = 8;
  const pos: number[] = [], uvs: number[] = [], idx: number[] = [];
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    const cx = Math.pow(t, 1.8) * 1.4, cy = t * height;
    const r = 0.2 * (1 - t * 0.45) + (i === 0 ? 0.08 : 0);
    for (let j = 0; j <= sides; j++) {
      const a = (j / sides) * Math.PI * 2;
      pos.push(cx + Math.cos(a) * r, cy, Math.sin(a) * r);
      uvs.push(j / sides, t);
    }
  }
  for (let i = 0; i < rings; i++) for (let j = 0; j < sides; j++) {
    const a = i * (sides + 1) + j, b = a + sides + 1;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** One arching frond: a spine with drooping leaflets. uv.x = distance along the frond (wind weight). */
function palmFrond() {
  const L = 3.4, N = 16;
  const pos: number[] = [], uvs: number[] = [], idx: number[] = [];
  const spine = (t: number) => [t * L, L * (0.32 * t - 0.62 * t * t), 0];
  for (let i = 0; i < N; i++) {
    const t = (i + 0.5) / N;
    const [x, y] = spine(t);
    const len = 0.9 * Math.sin(Math.PI * Math.min(1, t * 1.15)) + 0.12;
    for (const side of [-1, 1]) {
      const base = pos.length / 3;
      const tipX = x + len * 0.35, tipY = y - len * 0.55, tipZ = side * len;
      const w = 0.06;
      pos.push(x - w, y, 0, x + w, y, 0, tipX + w * 0.3, tipY, tipZ, tipX - w * 0.3, tipY, tipZ);
      uvs.push(t, 0, t, 0, t, 1, t, 1);
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function blob(detail: number, seed: number, squash = 0.8) {
  // Weld the icosahedron so normals are smooth (rounded foliage, not faceted gems).
  const ico = new IcosahedronGeometry(1, detail);
  ico.deleteAttribute('normal'); ico.deleteAttribute('uv');
  const g = mergeVertices(ico);
  const p = g.attributes.position;
  const v = new Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = fbm(v.x * 1.7 + seed, v.y * 1.7 + v.z * 1.3 + seed, 3);
    v.multiplyScalar(0.75 + n * 0.55);
    v.y *= squash;
    p.setXYZ(i, v.x, v.y + 0.35, v.z);
  }
  g.computeVertexNormals();
  return g;
}

/**
 * A shrub made of a few hundred individual leaves (not a blob): each leaf is a folded diamond,
 * scattered through an ellipsoid and facing outwards. Normals point away from the centre so the
 * mass shades softly, like real foliage. Vertex colours vary leaf to leaf.
 */
function leafyShrub(leaves: number, seed: number) {
  const r = mulberry32(seed * 1000);
  const pos: number[] = [], nor: number[] = [], col: number[] = [], idx: number[] = [];
  const c = new Vector3(), n = new Vector3(), t = new Vector3(), b = new Vector3(), up = new Vector3(0, 1, 0);
  for (let i = 0; i < leaves; i++) {
    // Point in an ellipsoid, biased to the surface.
    const u = r() * 2 - 1, th = r() * Math.PI * 2, rad = Math.pow(r(), 0.35);
    const s2 = Math.sqrt(1 - u * u);
    c.set(Math.cos(th) * s2 * rad, u * 0.8 * rad + 0.55, Math.sin(th) * s2 * rad);
    n.set(c.x, (c.y - 0.45) * 1.2, c.z).normalize();
    t.crossVectors(n, up).normalize();
    if (t.lengthSq() < 1e-3) t.set(1, 0, 0);
    t.applyAxisAngle(n, (r() - 0.5) * 2.2);
    b.crossVectors(t, n).normalize();
    const L = 0.13 + r() * 0.08, W = L * 0.42;
    const base = pos.length / 3;
    const pts = [c.clone().addScaledVector(b, -L * 0.5), c.clone().addScaledVector(t, -W * 0.5).addScaledVector(n, W * 0.18), c.clone().addScaledVector(b, L * 0.55), c.clone().addScaledVector(t, W * 0.5).addScaledVector(n, W * 0.18)];
    const g = 0.75 + r() * 0.5, y = 0.85 + r() * 0.3;
    for (const p of pts) { pos.push(p.x, p.y, p.z); nor.push(n.x, n.y, n.z); col.push(g * 0.85, g * y, g * 0.7); }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  geo.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
  geo.setIndex(idx);
  return geo;
}

function foliageMaterial(sway: number) {
  const m = new MeshStandardNodeMaterial({ roughness: 0.8, side: DoubleSide });
  const h = positionLocal.y.sub(positionLocal.y.floor());
  m.positionNode = positionLocal.add(vec3(gust(0.1, 0.7), 0, gust(0.1, 0.7).mul(0.5)).mul(float(sway).mul(wind)));
  void h;
  return m;
}

export interface Garden {
  root: Group;
  grass: InstancedMesh[];
  setDensity: (f: number) => void;
}

export function buildGarden(q: QualityProfile): Garden {
  const root = new Group();
  root.name = 'Garden';
  const rnd = mulberry32(20261208);
  const m4 = new Matrix4(), q4 = new Quaternion(), s = new Vector3(), p = new Vector3();
  const up = new Vector3(0, 1, 0);
  const dummy = new Object3D();

  // ---------- Lawn grass, chunked into 12 m tiles so each tile is frustum-culled ----------
  const blade = grassBlade();
  const gMat = grassMaterial();
  const area: Rect = [0.1, 35.9, 0.05, 27.95];
  const tile = 12;
  const tiles = new Map<string, number[]>();
  let placed = 0, tries = 0;
  while (placed < q.grass && tries < q.grass * 4) {
    tries++;
    const x = area[0] + rnd() * (area[1] - area[0]);
    const y = area[2] + rnd() * (area[3] - area[2]);
    if (blocked(x, y)) continue;
    const key = `${Math.floor(x / tile)},${Math.floor(y / tile)}`;
    (tiles.get(key) ?? tiles.set(key, []).get(key)!).push(x, y);
    placed++;
  }
  const grass: InstancedMesh[] = [];
  for (const pts of tiles.values()) {
    const count = pts.length / 2;
    const mesh = new InstancedMesh(blade, gMat, count);
    for (let i = 0; i < count; i++) {
      const x = pts[i * 2], y = pts[i * 2 + 1];
      b2t(x, y, terrainHeight(x, y), p);
      q4.setFromAxisAngle(up, rnd() * Math.PI * 2);
      const hgt = 0.22 + rnd() * 0.3;
      s.set(1, hgt, 1);
      mesh.setMatrixAt(i, m4.compose(p, q4, s));
    }
    mesh.computeBoundingSphere();
    mesh.receiveShadow = true;
    mesh.userData.full = count;
    grass.push(mesh);
    root.add(mesh);
  }

  // ---------- Palms ----------
  // [x, y, z, scale] in Blender space. Garden palms come from the Blender planting anchors.
  const palmSpots: [number, number, number, number][] = PLANT_ANCHORS.filter((a) => a.kind === 'palm')
    .filter((a) => !nearCamera(a.blender[0], a.blender[1], 3.0))
    .map((a) => [a.blender[0], a.blender[1], a.blender[2], a.height_m / 8]);
  // Palms along the inside of the garden walls, and a backdrop band beyond the low street wall.
  const perimeter: [number, number][] = [];
  for (let y = 3; y < 27; y += 5.5) perimeter.push([0.9, y + rnd()], [35.1, y + rnd()]);
  for (let x = 3; x < 34; x += 6) perimeter.push([x + rnd() * 2, 27.1]);
  for (const [x, y] of perimeter) if (!blocked(x, y, 0.6) && !nearCamera(x, y, 3)) palmSpots.push([x, y, terrainHeight(x, y), 0.8 + rnd() * 0.35]);
  const trunkMat = new MeshStandardNodeMaterial({ roughness: 0.9 });
  trunkMat.colorNode = mix(color(0x5a4a3a), color(0x8a7760), sin(uv().y.mul(140)).mul(0.5).add(0.5));
  trunkMat.positionNode = positionLocal.add(vec3(gust(0.05, 0.4), 0, 0).mul(uv().y.mul(uv().y).mul(0.25).mul(wind)));
  const trunks = new InstancedMesh(palmTrunk(), trunkMat, palmSpots.length);
  const frondsPer = q.tier === 'low' ? 9 : 13;
  const frondMat = new MeshStandardNodeMaterial({ side: DoubleSide, roughness: 0.7 });
  const t = uv().x;
  frondMat.positionNode = positionLocal.add(
    vec3(gust(0.08, 0.8), sin(time.mul(2.3).add(hash(instanceIndex).mul(20))).mul(0.4), gust(0.08, 0.8).mul(0.6)).mul(t.mul(t).mul(0.55).mul(wind)),
  );
  frondMat.colorNode = mix(color(0x2f5a1d), color(0x7a9a3a), t.mul(0.7).add(hash(instanceIndex).mul(0.3)));
  const fronds = new InstancedMesh(palmFrond(), frondMat, palmSpots.length * frondsPer);
  let fi = 0;
  palmSpots.forEach(([x, y, z, sc], i) => {
    const yaw = rnd() * Math.PI * 2;
    dummy.position.copy(b2t(x, y, z));
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.setScalar(sc);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);
    // Crown position = top of the curved trunk, transformed.
    const crown = new Vector3(1.4, 8, 0).multiplyScalar(sc).applyAxisAngle(up, yaw).add(dummy.position);
    for (let k = 0; k < frondsPer; k++) {
      dummy.position.copy(crown);
      dummy.rotation.set(0, (k / frondsPer) * Math.PI * 2 + rnd() * 0.4, (rnd() - 0.3) * 0.5, 'YXZ');
      dummy.scale.setScalar(sc * (0.85 + rnd() * 0.3));
      dummy.updateMatrix();
      fronds.setMatrixAt(fi++, dummy.matrix);
    }
  });
  for (const m of [trunks, fronds]) { m.castShadow = true; m.receiveShadow = true; m.computeBoundingSphere(); root.add(m); }

  // ---------- Shrubs and flowering accents ----------
  const shrubGeo = leafyShrub(q.tier === 'low' ? 140 : q.tier === 'medium' ? 240 : 360, 3.1);
  const shrubMat = foliageMaterial(0.05);
  shrubMat.vertexColors = true;
  const shrubs = new InstancedMesh(shrubGeo, shrubMat, q.shrubs);
  const palette = [0x2f4f1f, 0x3b5d24, 0x4b6b2a, 0x29452a, 0x56702f].map((c) => new Color(c));
  const flowers = [0xb8506f, 0xe9e0d2, 0xc98a98].map((c) => new Color(c));
  let si = 0;
  const putShrub = (x: number, y: number, size: number, zAt?: number) => {
    if (si >= q.shrubs || nearCamera(x, y, 2.5)) return;
    const z = zAt ?? terrainHeight(x, y);
    dummy.position.copy(b2t(x, y, z - 0.1));
    dummy.rotation.set(0, rnd() * 6.28, 0);
    dummy.scale.set(size * (0.8 + rnd() * 0.4), size * (0.7 + rnd() * 0.6), size * (0.8 + rnd() * 0.4));
    dummy.updateMatrix();
    shrubs.setMatrixAt(si, dummy.matrix);
    const flowering = rnd() < 0.06;
    shrubs.setColorAt(si, (flowering ? flowers[Math.floor(rnd() * flowers.length)] : palette[Math.floor(rnd() * palette.length)]).clone().multiplyScalar(0.85 + rnd() * 0.3));
    si++;
  };
  // Planting masses and hedges from the Blender anchors.
  for (const a of PLANT_ANCHORS) {
    if (a.kind === 'palm' || (a.kind as string) === 'tropical_feature') continue; // entrance planters hold real plants in the GLB
    const n = a.kind === 'hedge' ? 9 : 6;
    for (let k = 0; k < n; k++) {
      const ang = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * a.radius_m * (a.kind === 'hedge' ? 3 : 1);
      const x = a.blender[0] + Math.cos(ang) * r, y = a.blender[1] + (a.kind === 'hedge' ? (rnd() - 0.5) * 0.3 : Math.sin(ang) * r);
      putShrub(x, y, a.height_m * (0.35 + rnd() * 0.2), a.blender[2]);
    }
  }
  // Foundation planting hugging the building edges.
  for (const r of roofs.flatMap((rf) => rf.rects)) {
    for (let i = 0; i < 40; i++) {
      const side = Math.floor(rnd() * 4);
      const u = rnd();
      const x = side < 2 ? r[0] + u * (r[1] - r[0]) : side === 2 ? r[0] - 0.7 : r[1] + 0.7;
      const y = side >= 2 ? r[2] + u * (r[3] - r[2]) : side === 0 ? r[2] - 0.7 : r[3] + 0.7;
      if (!blocked(x, y, 0.1)) putShrub(x, y, 0.45 + rnd() * 0.4);
    }
  }
  // Planters at the arrival and the street wall.
  for (const [x0, x1] of [[7.5, 8.5], [27.5, 28]]) for (let i = 0; i < 6; i++) putShrub(x0 + rnd() * (x1 - x0), 3.9 + rnd() * 1, 0.4);
  // Hedges along the inside of the garden walls soften the boundary.
  const hedgeLine = (x0: number, y0: number, x1: number, y1: number) => {
    const L = Math.hypot(x1 - x0, y1 - y0), n = Math.floor(L / 0.8);
    for (let k = 0; k <= n; k++) {
      const x = x0 + ((x1 - x0) * k) / n + (rnd() - 0.5) * 0.3, y = y0 + ((y1 - y0) * k) / n + (rnd() - 0.5) * 0.3;
      if (!blocked(x, y, 0.2)) putShrub(x, y, 0.7 + rnd() * 0.5);
    }
  };
  hedgeLine(0.5, 0.6, 0.5, 27.5); hedgeLine(35.5, 0.6, 35.5, 27.5); hedgeLine(0.6, 27.5, 35.4, 27.5);
  hedgeLine(0.6, 0.5, 7.0, 0.5); hedgeLine(34.8, 0.5, 35.4, 0.5);
  shrubs.count = si;
  shrubs.castShadow = shrubs.receiveShadow = true;
  shrubs.computeBoundingSphere();
  root.add(shrubs);

  const setDensity = (f: number) => {
    for (const g of grass) g.count = Math.floor(g.userData.full * f);
  };
  return { root, grass, setDensity };
}
