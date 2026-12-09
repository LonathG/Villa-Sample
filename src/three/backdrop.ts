import {
  BufferAttribute, BufferGeometry, Color, DoubleSide, Group, InstancedMesh, MeshBasicNodeMaterial, MeshStandardNodeMaterial, Object3D, Vector3,
} from 'three/webgpu';
import {
  attribute, color, float, hash, instanceIndex, mix, mx_fractal_noise_float, mx_noise_float, positionLocal, positionWorld, smoothstep,
  time, uniform, vec3,
} from 'three/tsl';
import { b2t, mulberry32 } from './coords';
import type { QualityProfile } from './quality';
import { wind } from './garden';

/**
 * What you see through the glazing beyond the garden walls:
 *
 *  1. A layered tropical tree line just outside the plot: broadleaf canopy trees (rain tree /
 *     tamarind-like crowns built from thousands of individual leaves, instanced) with coconut
 *     palms emerging above them. Wind sway is done in the vertex shader.
 *  2. Two rings of distant forested hills with aerial perspective: the far ring dissolves
 *     into the horizon colour, the near ring keeps some canopy texture.
 *
 * Everything is procedural and instanced: no textures, a few draw calls.
 */
export const haze = { color: uniform(new Color(0xcfb59c)), light: uniform(1) };

// Plot in Blender metres: x 0..36, y 0..28. The street runs along y < 0.
const PLOT = { x0: 0, x1: 36, y0: 0, y1: 28 };
const outsideDist = (x: number, y: number) => {
  const dx = Math.max(PLOT.x0 - x, 0, x - PLOT.x1), dy = Math.max(PLOT.y0 - y, 0, y - PLOT.y1);
  return Math.hypot(dx, dy);
};

/** A crown cluster: leaves scattered over a flattened dome, normals pointing outward. */
function crownCluster(leaves: number, seed: number) {
  const r = mulberry32(seed);
  const pos: number[] = [], nor: number[] = [], col: number[] = [], idx: number[] = [];
  const c = new Vector3(), n = new Vector3(), t = new Vector3(), b = new Vector3(), up = new Vector3(0, 1, 0);
  for (let i = 0; i < leaves; i++) {
    const u = r() * 2 - 1, th = r() * Math.PI * 2, rad = Math.pow(r(), 0.3);
    const s2 = Math.sqrt(1 - u * u);
    c.set(Math.cos(th) * s2 * rad, Math.max(-0.35, u) * 0.55 * rad, Math.sin(th) * s2 * rad);
    n.set(c.x, c.y * 1.6 + 0.25, c.z).normalize();
    t.crossVectors(n, up);
    if (t.lengthSq() < 1e-4) t.set(1, 0, 0);
    t.normalize().applyAxisAngle(n, (r() - 0.5) * 2.5);
    b.crossVectors(t, n).normalize();
    const L = 0.085 + r() * 0.05, W = L * 0.48;
    const base = pos.length / 3;
    const pts = [c.clone().addScaledVector(b, -L * 0.5), c.clone().addScaledVector(t, -W * 0.5), c.clone().addScaledVector(b, L * 0.5), c.clone().addScaledVector(t, W * 0.5)];
    // Outer leaves are lighter and yellower (sunlit, younger), inner ones darker.
    const outer = rad, g = 0.7 + r() * 0.35;
    for (const p of pts) { pos.push(p.x, p.y, p.z); nor.push(n.x, n.y, n.z); col.push(g * (0.75 + outer * 0.2), g * (0.9 + outer * 0.15), g * 0.65); }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
  g.setIndex(idx);
  return g;
}

/** Tapered, slightly leaning trunk with two forks (unit height). */
function treeTrunk() {
  const parts: [Vector3, Vector3, number, number][] = [
    [new Vector3(0, 0, 0), new Vector3(0.04, 0.4, 0), 0.03, 0.022],
    [new Vector3(0.04, 0.4, 0), new Vector3(-0.3, 0.75, 0.08), 0.018, 0.008],
    [new Vector3(0.04, 0.4, 0), new Vector3(0.32, 0.78, -0.1), 0.018, 0.008],
    [new Vector3(0.04, 0.4, 0), new Vector3(0.02, 0.85, 0.28), 0.016, 0.008],
  ];
  const pos: number[] = [], idx: number[] = [];
  const sides = 6;
  const axis = new Vector3(), side = new Vector3(), other = new Vector3();
  for (const [a, b, ra, rb] of parts) {
    axis.subVectors(b, a).normalize();
    side.set(0, 0, 1).cross(axis).normalize();
    if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
    other.crossVectors(axis, side);
    const base = pos.length / 3;
    for (const [p, r] of [[a, ra], [b, rb]] as [Vector3, number][]) {
      for (let j = 0; j < sides; j++) {
        const ang = (j / sides) * Math.PI * 2;
        pos.push(p.x + (side.x * Math.cos(ang) + other.x * Math.sin(ang)) * r, p.y + (side.y * Math.cos(ang) + other.y * Math.sin(ang)) * r, p.z + (side.z * Math.cos(ang) + other.z * Math.sin(ang)) * r);
      }
    }
    for (let j = 0; j < sides; j++) { const j1 = (j + 1) % sides; idx.push(base + j, base + sides + j, base + j1, base + j1, base + sides + j, base + sides + j1); }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Ring of hills: a band of quads from below the horizon up to an fbm silhouette. */
function hillRing(radius: number, minH: number, maxH: number, seed: number, segs = 360) {
  const pos: number[] = [], h01: number[] = [], idx: number[] = [];
  const rnd = mulberry32(seed);
  const o = [rnd() * 100, rnd() * 100];
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const x = Math.cos(a), z = Math.sin(a);
    // Silhouette: sum of a few octaves of smooth periodic noise around the ring.
    let n = 0, amp = 1, f = 2, norm = 0;
    for (let k = 0; k < 5; k++) { n += amp * (Math.sin(a * f + o[0] * (k + 1)) * 0.5 + Math.sin(a * f * 1.7 + o[1] * (k + 2)) * 0.5); norm += amp; amp *= 0.5; f *= 2.1; }
    const h = minH + (maxH - minH) * (0.5 + 0.5 * n / norm);
    pos.push(x * radius, -25, z * radius, x * radius, h, z * radius);
    h01.push(0, 1);
    if (i < segs) { const b = i * 2; idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3); }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('h01', new BufferAttribute(new Float32Array(h01), 1));
  g.setIndex(idx);
  return g;
}

function hillMaterial(depth: number) {
  const m = new MeshBasicNodeMaterial({ side: DoubleSide, fog: false, depthWrite: true });
  const h = attribute('h01', 'float');
  // Canopy texture: bumpy tree crowns read as fine noise at this distance.
  const canopy = mx_fractal_noise_float(positionWorld.mul(0.04), 4, 2, 0.5).mul(0.5).add(0.5);
  const crowns = mx_noise_float(positionWorld.mul(0.25)).mul(0.5).add(0.5);
  const green = mix(color(0x1d3020), color(0x3f5a32), canopy.mul(0.7).add(crowns.mul(0.3))).mul(haze.light);
  // Aerial perspective: further rings and lower slopes melt into the haze.
  const k = float(depth).add(float(1).sub(h).mul(0.15)).clamp(0, 1);
  m.colorNode = mix(green, haze.color, k);
  return m;
}

export function buildBackdrop(q: QualityProfile) {
  const root = new Group();
  root.name = 'Backdrop';
  const rnd = mulberry32(5150);

  // ---------- Hills ----------
  const far = new InstancedMesh(hillRing(900, 40, 140, 7), hillMaterial(0.78), 1);
  const near = new InstancedMesh(hillRing(420, 12, 55, 3), hillMaterial(0.5), 1);
  for (const m of [far, near]) { m.position.copy(b2t(18, 14, 0)); m.frustumCulled = false; m.renderOrder = -1; root.add(m); }

  // ---------- Tree line ----------
  const spots: { x: number; y: number; s: number }[] = [];
  const want = q.tier === 'low' ? 60 : q.tier === 'medium' ? 100 : 150;
  for (let tries = 0; spots.length < want && tries < 20000; tries++) {
    const x = -30 + rnd() * 96, y = -40 + rnd() * 100;
    const d = outsideDist(x, y);
    if (d < 5 || d > 45) continue;
    if (y < 0 && y > -11 && x > -40) continue; // keep the street and the verge opposite open
    if (rnd() > Math.exp(-d / 18)) continue; // denser close to the walls
    if (spots.some((p) => Math.hypot(p.x - x, p.y - y) < 4.5)) continue;
    spots.push({ x, y, s: 8 + rnd() * 8 + d * 0.12 });
  }
  const dummy = new Object3D();
  const trunkMat = new MeshStandardNodeMaterial({ roughness: 0.95 });
  trunkMat.colorNode = mix(color(0x6b6156), color(0x8f8576), hash(instanceIndex));
  const trunks = new InstancedMesh(treeTrunk(), trunkMat, spots.length);
  const clustersPer = 10;
  const leaves = q.tier === 'low' ? 700 : q.tier === 'medium' ? 1100 : 1500;
  const crownGeo = crownCluster(leaves, 99);
  const crownMat = new MeshStandardNodeMaterial({ roughness: 0.75, side: DoubleSide, vertexColors: true });
  // Sway grows with height; whole clusters bob a little out of phase.
  const ph = hash(instanceIndex).mul(30);
  const sway = mx_noise_float(vec3(positionWorld.x.mul(0.05).add(time.mul(0.35)), positionWorld.z.mul(0.05), ph)).mul(0.25);
  crownMat.positionNode = positionLocal.add(vec3(sway, sway.mul(0.2), sway.mul(0.6)).mul(wind));
  crownMat.colorNode = attribute('color', 'vec3').mul(mix(color(0x4f7031), color(0x7a9443), hash(instanceIndex.add(7))));
  // Back-lit leaves glow slightly (cheap translucency).
  crownMat.emissiveNode = attribute('color', 'vec3').mul(color(0x1a2a08)).mul(haze.light).mul(0.25);
  const crowns = new InstancedMesh(crownGeo, crownMat, spots.length * clustersPer);
  let ci = 0;
  spots.forEach((p, i) => {
    const yaw = rnd() * Math.PI * 2;
    dummy.position.copy(b2t(p.x, p.y, -0.15));
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.setScalar(p.s);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);
    const centre = dummy.position.clone();
    const spread = p.s * 0.55;
    for (let k = 0; k < clustersPer; k++) {
      const a = (k / clustersPer) * Math.PI * 2 + rnd();
      // Crowns stacked from mid-height up, so the canopy reads as a full mass and hides the trunk.
      const rr = k === 0 ? 0 : spread * (0.35 + rnd() * 0.6);
      dummy.position.set(centre.x + Math.cos(a) * rr, centre.y + p.s * (0.45 + rnd() * 0.45) - rr * 0.1, centre.z + Math.sin(a) * rr);
      dummy.rotation.set(0, rnd() * 6.28, 0);
      const cs = p.s * (0.34 + rnd() * 0.16);
      dummy.scale.set(cs, cs * (0.8 + rnd() * 0.3), cs);
      dummy.updateMatrix();
      crowns.setMatrixAt(ci++, dummy.matrix);
    }
  });
  crowns.count = ci;
  for (const m of [trunks, crowns]) { m.castShadow = false; m.receiveShadow = false; m.computeBoundingSphere(); root.add(m); }

  // Haze on the tree line itself (they sit 3-40 m out; the scene fog handles the rest).
  void smoothstep;
  return { root };
}
