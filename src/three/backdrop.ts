import {
  BufferAttribute, BufferGeometry, Color, DoubleSide, Group, InstancedMesh, MeshBasicNodeMaterial,
} from 'three/webgpu';
import {
  attribute, color, float, mix, positionWorld, smoothstep, uniform,
} from 'three/tsl';
import { mx_fractal_noise_float, mx_noise_float } from './noise';
import { b2t, mulberry32 } from './coords';
import type { QualityProfile } from './quality';

/**
 * What you see through the glazing beyond the garden walls:
 *
 * two rings of distant forested hills with aerial perspective. The far ring dissolves
 * into the horizon colour, the near ring keeps some canopy texture.
 *
 * Everything is procedural and instanced: no textures, a few draw calls.
 */
export const haze = { color: uniform(new Color(0xcfb59c)), light: uniform(1) };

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

  // ---------- Hills ----------
  const far = new InstancedMesh(hillRing(900, 40, 140, 7), hillMaterial(0.78), 1);
  const near = new InstancedMesh(hillRing(420, 12, 55, 3), hillMaterial(0.5), 1);
  for (const m of [far, near]) { m.position.copy(b2t(18, 14, 0)); m.frustumCulled = false; m.renderOrder = -1; root.add(m); }

  void smoothstep;
  return { root };
}
