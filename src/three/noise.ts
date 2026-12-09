import { Data3DTexture, DataUtils, HalfFloatType, LinearFilter, RedFormat, RepeatWrapping } from 'three/webgpu';
import { float, texture3D } from 'three/tsl';

/**
 * Drop-in, texture-based replacements for TSL's mx_noise_float / mx_fractal_noise_float.
 *
 * The MaterialX noise functions inline a full Perlin implementation (hashes, gradients, quintic
 * fades) into every shader that uses them, and the upgraded materials use them in every family.
 * On Windows that made each material shader slow for the driver to compile: on a fast PC the
 * loading screen spent 10 to 15 s just compiling. Here the same kind of smooth gradient noise is
 * computed once on the CPU into a small tileable 3D texture, and a shader reads it with one
 * filtered texture fetch per octave.
 *
 * Range and scale match the MaterialX versions closely (about -1..1, one feature per unit), so
 * the existing multipliers in the material graphs keep their look.
 */

const CELLS = 16; // lattice period, in noise units
const RES = 64; // voxels per side (4 per lattice cell)

let tex: Data3DTexture | null = null;

function buildTexture() {
  // Tileable 3D gradient (Perlin) noise with period CELLS.
  const grads = new Float32Array(CELLS * CELLS * CELLS * 3);
  let seed = 1337;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < CELLS * CELLS * CELLS; i++) {
    // uniform direction on the sphere
    const z = rnd() * 2 - 1, a = rnd() * Math.PI * 2, r = Math.sqrt(1 - z * z);
    grads[i * 3] = r * Math.cos(a); grads[i * 3 + 1] = r * Math.sin(a); grads[i * 3 + 2] = z;
  }
  const g = (x: number, y: number, z: number, dx: number, dy: number, dz: number) => {
    const i = (((z % CELLS) * CELLS + (y % CELLS)) * CELLS + (x % CELLS)) * 3;
    return grads[i] * dx + grads[i + 1] * dy + grads[i + 2] * dz;
  };
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const data = new Uint16Array(RES * RES * RES);
  const step = CELLS / RES;
  // MaterialX scales 3D Perlin by 0.982; raw 3D gradient noise peaks near +-1/sqrt(3)*... so
  // normalise to the measured range instead, which is what the material amplitudes were tuned on.
  const raw = new Float32Array(RES * RES * RES);
  let maxAbs = 0;
  for (let k = 0; k < RES; k++) for (let j = 0; j < RES; j++) for (let i = 0; i < RES; i++) {
    const x = i * step, y = j * step, z = k * step;
    const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z);
    const fx = x - x0, fy = y - y0, fz = z - z0;
    const u = fade(fx), v = fade(fy), w = fade(fz);
    const n = lerp(
      lerp(lerp(g(x0, y0, z0, fx, fy, fz), g(x0 + 1, y0, z0, fx - 1, fy, fz), u),
        lerp(g(x0, y0 + 1, z0, fx, fy - 1, fz), g(x0 + 1, y0 + 1, z0, fx - 1, fy - 1, fz), u), v),
      lerp(lerp(g(x0, y0, z0 + 1, fx, fy, fz - 1), g(x0 + 1, y0, z0 + 1, fx - 1, fy, fz - 1), u),
        lerp(g(x0, y0 + 1, z0 + 1, fx, fy - 1, fz - 1), g(x0 + 1, y0 + 1, z0 + 1, fx - 1, fy - 1, fz - 1), u), v),
      w);
    const idx = (k * RES + j) * RES + i;
    raw[idx] = n;
    maxAbs = Math.max(maxAbs, Math.abs(n));
  }
  const s = maxAbs > 0 ? 0.95 / maxAbs : 1;
  for (let i = 0; i < raw.length; i++) data[i] = DataUtils.toHalfFloat(raw[i] * s);
  const t = new Data3DTexture(data, RES, RES, RES);
  t.format = RedFormat;
  t.type = HalfFloatType;
  t.minFilter = t.magFilter = LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = RepeatWrapping;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

function noiseTexture() {
  if (!tex) tex = buildTexture();
  return tex;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** Smooth gradient noise, about -1..1, one feature per unit (like mx_noise_float). */
export function mx_noise_float(p: N): N {
  return texture3D(noiseTexture(), p.mul(1 / CELLS)).r;
}

/** Sum of octaves (like mx_fractal_noise_float): amplitude *= diminish, frequency *= lacunarity. */
export function mx_fractal_noise_float(p: N, octaves = 3, lacunarity = 2, diminish = 0.5): N {
  let sum: N = float(0);
  let amp = 1, freq = 1;
  // Offset each octave so the octaves don't line up at the origin of the tile.
  for (let i = 0; i < octaves; i++) {
    sum = sum.add(mx_noise_float(p.mul(freq).add(i * 5.37)).mul(amp));
    amp *= diminish; freq *= lacunarity;
  }
  return sum;
}
