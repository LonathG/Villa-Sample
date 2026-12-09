import {
  BufferAttribute, BufferGeometry, DoubleSide, Group, InstancedMesh, Matrix4,
  MeshStandardNodeMaterial, Quaternion, Vector3,
} from 'three/webgpu';
import {
  color, hash, instanceIndex, mix, mx_noise_float, positionLocal, sin, time, transformNormalToView, uniform, uv, vec3,
} from 'three/tsl';
import config from '@/data/villa_config.json';
import { Rect, b2t, inRect, mulberry32 } from './coords';
import { QualityProfile } from './quality';
import { terrainHeight } from './shell';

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

  // Procedural palms and shrubs were removed at the user's request (they read as low poly).
  // The only planting is now the scanned plants in the entrance planters (s01 GLB).

  const setDensity = (f: number) => {
    for (const g of grass) g.count = Math.floor(g.userData.full * f);
  };
  return { root, grass, setDensity };
}
