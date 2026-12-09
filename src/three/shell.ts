import {
  BoxGeometry, BufferGeometry, Group, Material, Mesh, MeshStandardNodeMaterial, PlaneGeometry, PointLight, Color,
} from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  color, float, mix, time, vec3, normalWorld, positionWorld, smoothstep, step, uniform, vec2,
} from 'three/tsl';
import { mx_fractal_noise_float, mx_noise_float } from './noise';
import config from '@/data/villa_config.json';
import { Rect, fbm } from './coords';
import { bronzeMaterial, coveMaterial, glassMaterial, libMaterial, poolFloorMaterial } from './materials';
import { waterMaterial } from './water';

type Opening = { range: [number, number]; sill: number; head: number; type: string };
type Wall = { id: string; rect: Rect; z0: number; top: number; kind: string; mat: string; mat_outer?: string; openings?: Opening[] };
type Room = { id: string; name: string; space: string; rect: Rect; floor_z: number; ceiling_h: number; floor_mat: string; ceiling_mat?: string };
type Roof = { id: string; rects: Rect[]; z: number; thickness: number; fascia: number; mat: string; soffit_mat: string };

const cfg = config as unknown as {
  walls: Wall[]; rooms: Room[]; roofs: Roof[];
  exterior: Record<string, any>;
};

/** Axis-aligned box in Blender space. */
function box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
  const g = new BoxGeometry(Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0));
  g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  return g;
}

class Batcher {
  private bins = new Map<Material, BufferGeometry[]>();
  add(mat: Material, g: BufferGeometry) {
    (this.bins.get(mat) ?? this.bins.set(mat, []).get(mat)!).push(g);
  }
  flush(parent: Group, opts: { cast?: boolean; receive?: boolean } = {}) {
    for (const [mat, list] of this.bins) {
      const geo = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      const mesh = new Mesh(geo, mat);
      mesh.castShadow = opts.cast ?? true;
      mesh.receiveShadow = opts.receive ?? true;
      mesh.name = `PROC_${mat.name}`;
      parent.add(mesh);
    }
    this.bins.clear();
  }
}

export const GROUND_Z = -0.15;

/** Holes in the terrain where the ground sits lower than the lawn (Blender rects). */
const TERRAIN_HOLES: Rect[] = [
  [7.5, 28, 0, 5], // arrival forecourt + spill
  [11.75, 23.75, 5, 9], // pool
  [21, 25.5, 9.75, 13.75], // sunken lounge
  [-6, 42, -9, -0.3], // street apron (s01 export)
];

/** Ground height in Blender space. The site is a walled garden, so the ground is flat lawn. */
export function terrainHeight(_x: number, _y: number) {
  return GROUND_Z;
}
export const SEA_Z = -24;

export interface VillaShell {
  root: Group;
  arch: Group;
  boundary: Group;
  /** Floor/ceiling meshes per space id, hidden when that space's detailed GLB is loaded. */
  roomSurfaces: Map<string, Mesh[]>;
  lights: PointLight[];
  /** 0 = day, 1 = night: drives cove strips, pool light and interior lamps. */
  night: { value: number };
  waterStrengths: { value: number }[];
}

export function buildShell(tier: 'low' | 'medium' | 'high'): VillaShell {
  const root = new Group();
  root.name = 'VillaProcedural';
  root.rotation.x = -Math.PI / 2; // Blender Z-up -> three Y-up
  // Architecture stand-in, hidden once the Blender GLBs (shell, s01, s08) arrive. Site, water and lights stay.
  const arch = new Group();
  arch.name = 'ProceduralArchitecture';
  root.add(arch);
  const batch = new Batcher();
  const glassBatch = new Batcher();
  const roomSurfaces = new Map<string, Mesh[]>();
  const nightU = uniform(0);
  const night = nightU as unknown as { value: number };
  const waterStrengths: { value: number }[] = [];

  // ---- Walls with openings -------------------------------------------------------------
  for (const w of cfg.walls) {
    const [x0, x1, y0, y1] = w.rect;
    const alongX = x1 - x0 >= y1 - y0;
    const [a0, a1] = alongX ? [x0, x1] : [y0, y1];
    const mat = libMaterial(w.kind === 'exterior' ? w.mat_outer ?? w.mat : w.mat);
    const seg = (s0: number, s1: number, z0: number, z1: number) => {
      if (s1 - s0 < 1e-3 || z1 - z0 < 1e-3) return;
      batch.add(mat, alongX ? box(s0, s1, y0, y1, z0, z1) : box(x0, x1, s0, s1, z0, z1));
    };
    const ops = [...(w.openings ?? [])].sort((a, b) => a.range[0] - b.range[0]);
    let cursor = a0;
    for (const o of ops) {
      seg(cursor, o.range[0], w.z0, w.top);
      seg(o.range[0], o.range[1], w.z0, o.sill);
      seg(o.range[0], o.range[1], o.head, w.top);
      cursor = o.range[1];
      addOpeningFill(o, alongX, w.rect);
    }
    seg(cursor, a1, w.z0, w.top);
  }

  function addOpeningFill(o: Opening, alongX: boolean, r: Rect) {
    const mid = alongX ? (r[2] + r[3]) / 2 : (r[0] + r[1]) / 2;
    const [s0, s1] = o.range;
    const place = (a0: number, a1: number, b0: number, b1: number, z0: number, z1: number) =>
      alongX ? box(a0, a1, b0, b1, z0, z1) : box(b0, b1, a0, a1, z0, z1);
    const glazed = o.type === 'glazing' || o.type === 'window' || o.type === 'door_glass';
    if (glazed) {
      glassBatch.add(glassMaterial, place(s0, s1, mid - 0.01, mid + 0.01, o.sill, o.head));
      const f = 0.06, d = 0.07;
      batch.add(bronzeMaterial, place(s0, s1, mid - d, mid + d, o.head - f, o.head));
      batch.add(bronzeMaterial, place(s0, s1, mid - d, mid + d, o.sill, o.sill + f));
      batch.add(bronzeMaterial, place(s0, s0 + f, mid - d, mid + d, o.sill, o.head));
      batch.add(bronzeMaterial, place(s1 - f, s1, mid - d, mid + d, o.sill, o.head));
      const panels = Math.max(1, Math.round((s1 - s0) / 1.6));
      for (let i = 1; i < panels; i++) {
        const s = s0 + ((s1 - s0) * i) / panels;
        batch.add(bronzeMaterial, place(s - 0.025, s + 0.025, mid - d, mid + d, o.sill, o.head));
      }
    } else if (o.type === 'door_entrance') {
      // Oversized teak pivot door, left ajar.
      batch.add(libMaterial('M_WD_Teak_Oiled'), place(s0 + 0.1, s0 + (s1 - s0) * 0.55, mid - 0.04, mid + 0.04, o.sill, o.head - 0.02));
    } else if (o.type === 'garage_door') {
      batch.add(libMaterial('M_WD_Teak_Weathered'), place(s0, s1, mid - 0.03, mid + 0.03, o.sill, o.head));
    }
  }

  // ---- Floors and ceilings (kept per room so a detailed GLB can replace them) ---------
  for (const r of cfg.rooms) {
    const [x0, x1, y0, y1] = r.rect;
    const floor = new Mesh(box(x0, x1, y0, y1, -0.6, r.floor_z), libMaterial(r.floor_mat));
    const ceil = new Mesh(box(x0, x1, y0, y1, r.ceiling_h, r.ceiling_h + 0.06), libMaterial(r.ceiling_mat ?? 'M_PLS_Lime_Warm'));
    for (const m of [floor, ceil]) {
      m.receiveShadow = true;
      m.castShadow = m === ceil;
      m.name = `PROC_${r.id}_${m === floor ? 'Floor' : 'Ceiling'}`;
      arch.add(m);
    }
    (roomSurfaces.get(r.space) ?? roomSurfaces.set(r.space, []).get(r.space)!).push(floor, ceil);
  }

  // ---- Roofs: render-sand slab with teak soffit -------------------------------------------
  const roofMat = libMaterial('M_PLS_Render_Sand');
  const soffit = libMaterial('M_WD_Teak_Oiled');
  for (const rf of cfg.roofs) {
    for (const [x0, x1, y0, y1] of rf.rects) {
      const h = Math.max(rf.thickness, rf.fascia);
      const m = new Mesh(box(x0, x1, y0, y1, rf.z + rf.thickness - h, rf.z + rf.thickness), [roofMat, roofMat, roofMat, roofMat, roofMat, soffit]);
      m.castShadow = m.receiveShadow = true;
      m.name = `PROC_${rf.id}`;
      arch.add(m);
      // LED reveal under the fascia, lit at night.
      const inset = 0.25, z = rf.z + rf.thickness - h - 0.02;
      for (const g of [box(x0 + inset, x1 - inset, y0 + inset, y0 + inset + 0.04, z, z + 0.02), box(x0 + inset, x1 - inset, y1 - inset - 0.04, y1 - inset, z, z + 0.02)]) {
        batch.add(coveMaterial, g);
      }
    }
  }
  coveMaterial.emissiveNode = color(0xffc988).mul(nightU.mul(6));

  // ---- Hardscape -------------------------------------------------------------------------
  const ext = cfg.exterior;
  const travertine = libMaterial('M_STN_Travertine_Honed');
  const andesite = libMaterial('M_STN_Andesite_Rough');
  const limestone = libMaterial('M_STN_Limestone_Coping');
  const slab = (r: Rect, top: number, m: Material, bottom = -0.9) => batch.add(m, box(r[0], r[1], r[2], r[3], bottom, top));

  slab(ext.forecourt.rect, -0.45, andesite);
  slab(ext.driveway.rect, -0.13, andesite);
  for (const s of ext.steps_to_court as { rect: Rect }[]) {
    const [x0, x1, y0, y1] = s.rect;
    const n = 3, d = (y1 - y0) / n;
    for (let i = 0; i < n; i++) slab([x0, x1, y0 + i * d, y1], -0.45 + (i + 1) * 0.15, limestone);
  }
  // Planters filling the gaps between steps and spill, and a low street wall with a gate.
  const planter = libMaterial('M_PLS_Render_Sand');
  for (const r of [[7.5, 8.5, 3.8, 5], [11, 11.45, 3.8, 5], [24.05, 24.5, 3.8, 5], [27.5, 28, 3.8, 5]] as Rect[]) slab(r, 0.05, planter);
  slab([7.5, 16.6, -0.35, 0], 0.35, planter);
  slab([19.4, 28, -0.35, 0], 0.35, planter);
  slab([16.6, 19.4, -0.35, 0], -0.3, limestone);
  // Infinity spill: wall face + catch channel.
  slab([11.45, 24.05, 4.7, 5], -0.06, limestone);
  slab([11.45, 24.05, 3.8, 4.7], -0.85, limestone);

  // Pool deck (around the pool), pool court with the sunken lounge cut out, terrace.
  slab([7.5, 11.75, 5, 9], 0, travertine);
  slab([23.75, 28, 5, 9], 0, travertine);
  slab([7.5, 21, 9, 14.25], 0, travertine);
  slab([25.5, 28, 9, 14.25], 0, travertine);
  slab([21, 25.5, 9, 9.75], 0, travertine);
  slab([21, 25.5, 13.75, 14.25], 0, travertine);
  slab(ext.sunken_lounge.rect, -0.45, limestone);
  // Built-in lounge seating along three sides.
  const [lx0, lx1, ly0, ly1] = ext.sunken_lounge.rect as Rect;
  const cushion = libMaterial('M_FAB_Linen_Natural');
  for (const r of [[lx0, lx0 + 0.7, ly0, ly1], [lx0 + 0.7, lx1, ly1 - 0.7, ly1], [lx0 + 0.7, lx1, ly0, ly0 + 0.7]] as Rect[]) {
    slab(r, -0.05, limestone, -0.45);
    slab([r[0] + 0.04, r[1] - 0.04, r[2] + 0.04, r[3] - 0.04], 0.07, cushion, -0.05);
  }
  slab([lx0 + 1.6, lx0 + 2.8, ly0 + 1.4, ly1 - 1.4], -0.1, libMaterial('M_WD_Teak_Oiled'), -0.45);

  slab(ext.covered_terrace.rect, 0, travertine);
  const teak = libMaterial(ext.covered_terrace.column_mat);
  for (const [cx, cy] of ext.covered_terrace.columns as [number, number][]) {
    const c = ext.covered_terrace.column_size / 2;
    batch.add(teak, box(cx - c, cx + c, cy - c, cy + c, 0, 3.6));
  }

  // ---- Pool basin, water, spill ----------------------------------------------------------
  const pool = ext.pool;
  const [px0, px1, py0, py1] = pool.rect as Rect;
  const poolFloor = new Mesh(box(px0, px1, py0, py1, -pool.depth - 0.3, -pool.depth), poolFloorMaterial());
  poolFloor.receiveShadow = true;
  arch.add(poolFloor);
  const tile = libMaterial('M_STN_Limestone_Coping');
  batch.add(tile, box(px0, px1, py1 - 0.02, py1, -pool.depth, 0)); // north wall
  batch.add(tile, box(px0, px0 + 0.02, py0, py1, -pool.depth, 0));
  batch.add(tile, box(px1 - 0.02, px1, py0, py1, -pool.depth, 0));
  batch.add(tile, box(px0, px1, py0, py0 + 0.3, -pool.depth, -0.07)); // infinity edge weir
  const [sx0, sx1, sy0, sy1] = pool.entry_steps.rect as Rect;
  const n = pool.entry_steps.steps as number;
  for (let i = 0; i < n; i++) {
    const d = (sy1 - sy0) / n;
    batch.add(tile, box(sx0, sx1, sy1 - (i + 1) * d, sy1, -pool.depth, -0.35 * (i + 1) + 0.05));
  }

  const poolWater = waterMaterial({ scale: 1.3, speed: 0.3, strength: 0.22, deep: 0x0d5c63, shallow: 0x7cc7c4, opacity: 0.78, refract: true });
  waterStrengths.push(poolWater.strength);
  const water = new Mesh(new PlaneGeometry(px1 - px0, py1 - py0 + 0.3), poolWater.material);
  water.position.set((px0 + px1) / 2, (py0 + py1) / 2 - 0.15, pool.water_z);
  water.name = 'WTR_S08_PoolWater';
  water.receiveShadow = true;
  root.add(water);

  const spillWater = waterMaterial({ scale: 3, speed: 2.2, strength: 0.6, deep: 0x0f5a5e, shallow: 0x9fd8d2, opacity: 0.9 });
  // Falling sheet: streaks that scroll downwards instead of the ripple normal used on flat water.
  const spillMat = new MeshStandardNodeMaterial({ name: 'Spill', roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.85 });
  const streak = mx_noise_float(vec3(positionWorld.x.mul(9), positionWorld.y.mul(1.5).add(time.mul(2.6)), 0)).mul(0.5).add(0.5);
  spillMat.colorNode = mix(color(0x2f7f80), color(0xcfeee9), streak.pow(2));
  const sheet = new Mesh(new PlaneGeometry(24.05 - 11.45, 0.42), spillMat);
  sheet.rotation.x = Math.PI / 2;
  sheet.position.set((11.45 + 24.05) / 2, 4.69, -0.26);
  root.add(sheet);
  const channel = new Mesh(new PlaneGeometry(24.05 - 11.45, 0.9), spillWater.material);
  channel.position.set((11.45 + 24.05) / 2, 4.25, -0.5);
  root.add(channel);

  // ---- Terrain with procedural holes for sunken areas -----------------------------------
  const size = 110, segs = 4;
  const tg = new PlaneGeometry(size, size, segs, segs);
  tg.translate(18, 14, 0);
  const pos = tg.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setZ(i, terrainHeight(pos.getX(i), pos.getY(i)));
  tg.computeVertexNormals();
  const terrainMat = new MeshStandardNodeMaterial({ name: 'Terrain', roughness: 0.95 });
  const bx = positionWorld.x, by = positionWorld.z.negate();
  let keep: any = float(1);
  for (const [x0, x1, y0, y1] of TERRAIN_HOLES) {
    const inside = step(x0, bx).mul(step(bx, x1)).mul(step(y0, by)).mul(step(by, y1));
    keep = keep.mul(float(1).sub(inside));
  }
  terrainMat.opacityNode = keep;
  terrainMat.alphaTest = 0.5;
  const n1 = mx_fractal_noise_float(positionWorld.mul(0.15), 3, 2, 0.5);
  const lawn = mix(color(0x4f6b2a), color(0x6f8a37), n1.add(0.5));
  const jungle = mix(color(0x23361a), color(0x3a5224), n1.add(0.5));
  const rock = color(0x6b6256);
  const far = smoothstep(20, 40, positionWorld.xz.sub(vec2(18, -14)).length());
  const steep = smoothstep(0.75, 0.55, normalWorld.y);
  const sand = smoothstep(-18, -22, positionWorld.y);
  terrainMat.colorNode = mix(mix(mix(lawn, jungle, far), rock, steep), color(0xcdbb94), sand);
  const terrain = new Mesh(tg, terrainMat);
  terrain.receiveShadow = true;
  terrain.name = 'PROC_Terrain';
  root.add(terrain);

  batch.flush(arch);
  glassBatch.flush(arch, { cast: false, receive: false });

  // ---- Boundary: privacy walls that close the garden (hidden if Blender exports its own) ----
  const boundary = new Group();
  boundary.name = 'ProceduralBoundary';
  root.add(boundary);
  const bb = new Batcher();
  const render = libMaterial('M_PLS_Render_Sand'), coping = libMaterial('M_STN_Limestone_Coping'), teakB = libMaterial('M_WD_Teak_Oiled');
  const wall = (x0: number, x1: number, y0: number, y1: number, top: number) => {
    bb.add(render, box(x0, x1, y0, y1, GROUND_Z - 0.6, top));
    bb.add(coping, box(x0 - 0.03, x1 + 0.03, y0 - 0.03, y1 + 0.03, top, top + 0.05));
  };
  const H = 2.6;
  wall(-0.3, 36.3, 28.0, 28.3, H);
  wall(-0.3, 0, 0, 28.0, H);
  wall(36.0, 36.3, 0, 28.0, H);
  wall(-0.3, 7.5, -0.3, 0, H);
  wall(34.4, 36.3, -0.3, 0, H);
  // Driveway gate: teak slats.
  for (let x = 28.3; x < 34.35; x += 0.16) bb.add(teakB, box(x, x + 0.09, -0.24, -0.06, -0.15, 2.2));
  bb.add(teakB, box(28.25, 34.4, -0.26, -0.04, 2.2, 2.28));
  // Forecourt: a lower street wall so the infinity edge still looks out, with a slatted pedestrian gate.
  wall(7.5, 16.6, -0.3, 0, 0.95);
  wall(19.4, 28.25, -0.3, 0, 0.95);
  for (let x = 16.65; x < 19.35; x += 0.14) bb.add(teakB, box(x, x + 0.08, -0.22, -0.08, -0.45, 0.9));
  // Teak screen battens on the garden face of the north wall, behind the terrace.
  for (let x = 8.0; x < 23.0; x += 0.18) bb.add(teakB, box(x, x + 0.07, 27.9, 27.98, 0.1, H - 0.15));
  bb.flush(boundary);

  // ---- Interior and landscape lights (night) ----------------------------------------------
  const lightSpots: [number, number, number, number][] = [
    [11.25, 17.5, 3.6, 1], [17.5, 17.5, 3.6, 1], [22.7, 17.5, 3.6, 1], [17.75, 12.75, 3.8, 1],
    [4.5, 23.75, 2.8, 0.8], [15.5, 22.75, 3.2, 0.9], [23.25, 11.75, 1.2, 0.6],
    [32.1, 18.1, 2.8, 0.7], [32.1, 24.2, 2.8, 0.7], [32.1, 11.5, 2.8, 0.6], [3.8, 12.7, 2.8, 0.6], [4.5, 8.7, 2.8, 0.6],
  ];
  const lights: PointLight[] = [];
  const maxLights = tier === 'low' ? 5 : lightSpots.length;
  for (const [x, y, z, w] of lightSpots.slice(0, maxLights)) {
    const l = new PointLight(new Color(0xffb46b), 0, 14, 2);
    l.position.set(x, y, z);
    l.userData.weight = w;
    root.add(l);
    lights.push(l);
  }
  return { root, arch, boundary: root.getObjectByName('ProceduralBoundary') as Group, roomSurfaces, lights, night, waterStrengths };
}
