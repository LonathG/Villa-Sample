import { Vector3 } from 'three/webgpu';

/** Villa config uses Blender space: metres, Z-up, origin at the plot's SW corner, +X east, +Y north. */
export type BVec = readonly [number, number, number];
export type Rect = readonly [number, number, number, number]; // x0, x1, y0, y1

/** Blender (x, y, z) -> three.js (x, z, -y). Matches the glTF exporter's Y-up conversion. */
export const b2t = (x: number, y: number, z: number, out = new Vector3()) => out.set(x, z, -y);

export const rectCenter = (r: Rect) => [(r[0] + r[1]) / 2, (r[2] + r[3]) / 2] as const;
export const rectSize = (r: Rect) => [r[1] - r[0], r[3] - r[2]] as const;
export const inRect = (x: number, y: number, r: Rect, pad = 0) =>
  x > r[0] - pad && x < r[1] + pad && y > r[2] - pad && y < r[3] + pad;

/** Small deterministic PRNG so the garden is identical on every visit. */
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 2D value noise + fBm (CPU side, used for terrain heights and vegetation density). */
function hash2(x: number, y: number) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}
export function valueNoise(x: number, y: number) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
export function fbm(x: number, y: number, oct = 4) {
  let s = 0, a = 0.5, f = 1;
  for (let i = 0; i < oct; i++) { s += a * valueNoise(x * f, y * f); f *= 2.03; a *= 0.5; }
  return s;
}
