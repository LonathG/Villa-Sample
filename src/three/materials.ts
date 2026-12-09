import { Color, DoubleSide, MeshStandardNodeMaterial, MeshPhysicalNodeMaterial } from 'three/webgpu';
import {
  color, float, mix, positionWorld, time, vec3,
} from 'three/tsl';
import { mx_fractal_noise_float, mx_noise_float } from './noise';
import library from '@/data/material_library.json';

type LibEntry = { name: string; base: string; rough: number; tile_m?: number; variation?: number; metal?: number };
const LIB = new Map<string, LibEntry>((library.materials as LibEntry[]).map((m) => [m.name, m]));
const cache = new Map<string, MeshStandardNodeMaterial>();

/**
 * Material from the shared library (config/material_library.json), with a cheap procedural
 * tonal variation in world space so large surfaces don't read as flat colour. The tile size
 * drives the noise scale, matching the Blender look-dev intent until baked texture sets arrive.
 */
export function libMaterial(name: string): MeshStandardNodeMaterial {
  const hit = cache.get(name);
  if (hit) return hit;
  const e = LIB.get(name) ?? { name, base: '#cccccc', rough: 0.6 };
  const m = new MeshStandardNodeMaterial({ name, roughness: e.rough, metalness: e.metal ?? 0 });
  const base = color(new Color(e.base));
  const tile = float(1 / (e.tile_m ?? 1));
  const v = float(e.variation ?? 0.08);
  const p = positionWorld.mul(tile);
  let n;
  if (name.includes('_WD_')) {
    // Wood: long grain streaks along the dominant board axis plus plank-to-plank shifts.
    const grain = mx_noise_float(vec3(p.x.mul(0.6), p.y.mul(0.6), p.z.mul(14)));
    const plank = mx_noise_float(vec3(p.x.mul(4).floor(), 0, p.z.mul(0.5).floor()));
    n = grain.mul(0.6).add(plank.mul(0.8));
  } else {
    n = mx_fractal_noise_float(p.mul(3), 3, 2.0, 0.5);
  }
  m.colorNode = base.mul(float(1).add(n.mul(v)));
  m.roughnessNode = float(e.rough).add(n.mul(0.08));
  cache.set(name, m);
  return m;
}

export const glassMaterial = new MeshPhysicalNodeMaterial({
  name: 'Glass',
  color: 0xa9c4c2,
  metalness: 0,
  roughness: 0.04,
  transparent: true,
  opacity: 0.16,
  side: DoubleSide,
  depthWrite: false,
  envMapIntensity: 1.6,
});

export const bronzeMaterial = new MeshStandardNodeMaterial({ name: 'Bronze', color: 0x3a2d22, metalness: 0.85, roughness: 0.35 });

/** Warm interior "lamp" glow used at night for lit windows and cove strips. */
export const coveMaterial = new MeshStandardNodeMaterial({ name: 'Cove', color: 0x000000, emissive: new Color(0xffc988), emissiveIntensity: 0 });

/** Pool floor with animated caustics, computed procedurally (no texture). */
export function poolFloorMaterial() {
  const m = new MeshStandardNodeMaterial({ name: 'PoolTile', roughness: 0.35 });
  const p = positionWorld.xz.mul(1.6);
  // Two layers of drifting noise; the bright thin ridges where they cross read as caustics.
  const a = mx_noise_float(vec3(p.x, p.y, time.mul(0.35))).abs();
  const b = mx_noise_float(vec3(p.x.mul(1.7).add(3.1), p.y.mul(1.7), time.mul(0.5))).abs();
  const caustic = float(1).sub(a.add(b).mul(2.2)).clamp(0, 1).pow(3);
  m.colorNode = mix(color(0x7fb7b5), color(0xd9f3ee), caustic.mul(0.6));
  m.emissiveNode = color(0x9fe8e0).mul(caustic.mul(0.35));
  return m;
}

