import { Color, MeshPhysicalNodeMaterial } from 'three/webgpu';
import {
  cameraFar, cameraNear, color, dot, exp, float, linearDepth, mix, mx_noise_float, normalize, positionWorld, pow, screenUV, time, transformNormalToView,
  uniform, vec3, viewportLinearDepth, viewportSafeUV, viewportSharedTexture, cameraPosition,
} from 'three/tsl';

/**
 * Animated water as a pure shader: the surface normal comes from the analytic gradient of
 * two scrolling noise fields, so the mesh itself is a single flat quad. Used for the pool,
 * the catch channel and the distant sea with different scales.
 */
export function waterMaterial(opts: { scale: number; speed: number; strength: number; deep: number; shallow: number; opacity: number; refract?: boolean }) {
  const m = new MeshPhysicalNodeMaterial({
    name: 'Water',
    roughness: 0.03,
    metalness: 0,
    transparent: opts.opacity < 1,
    opacity: opts.opacity,
    ior: 1.333,
    envMapIntensity: 1.2,
  });
  const scale = float(opts.scale);
  const speed = float(opts.speed);
  const strength = uniform(opts.strength);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const height = (p: any) => {
    const t = time.mul(speed);
    const a = mx_noise_float(vec3(p.x.mul(scale).add(t), p.z.mul(scale), t.mul(0.6)));
    const b = mx_noise_float(vec3(p.x.mul(scale.mul(2.3)), p.z.mul(scale.mul(2.3)).sub(t.mul(1.3)), t));
    return a.add(b.mul(0.45));
  };

  const e = 0.05;
  const p = positionWorld;
  const h0 = height(p);
  const hx = height(p.add(vec3(e, 0, 0)));
  const hz = height(p.add(vec3(0, 0, e)));
  const nWorld = normalize(vec3(h0.sub(hx).mul(strength), float(e), h0.sub(hz).mul(strength)));
  m.normalNode = transformNormalToView(nWorld);

  // Fresnel-weighted tint: deep colour looking down, shallow/sky looking across.
  const view = normalize(cameraPosition.sub(positionWorld));
  const fres = pow(float(1).sub(dot(view, vec3(0, 1, 0)).clamp(0, 1)), 3);
  m.colorNode = mix(color(new Color(opts.deep)), color(new Color(opts.shallow)), fres);

  if (opts.refract) {
    // Real see-through water: the pool floor (with its caustics) is read back from the frame
    // behind the surface, bent by the wave normal and absorbed with depth (Beer-Lambert), so
    // the shallow step reads pale aqua and the deep end turns teal. The sky and garden are
    // reflected on top by the physical material's Fresnel specular.
    const metres = viewportLinearDepth.sub(linearDepth()).mul(cameraFar.sub(cameraNear)).max(0);
    const bend = nWorld.xz.mul(metres.clamp(0, 1.5).mul(0.035));
    const behind = viewportSharedTexture(viewportSafeUV(screenUV.add(bend))).rgb;
    const sigma = vec3(0.42, 0.11, 0.09); // red goes first, as in real pool water
    const trans = exp(sigma.negate().mul(metres.mul(1.6)));
    const scatter = color(new Color(opts.deep)).mul(0.35);
    m.backdropNode = behind.mul(trans).add(scatter.mul(float(1).sub(trans)));
    m.backdropAlphaNode = float(1).sub(fres.mul(0.65));
    m.colorNode = color(0x000000);
    m.transparent = false;
    m.opacity = 1;
  }
  return { material: m, strength };
}
