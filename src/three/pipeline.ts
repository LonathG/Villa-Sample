import { RenderPipeline, UnsignedByteType, type PerspectiveCamera, type Scene, type WebGPURenderer } from 'three/webgpu';
import {
  builtinAOContext, dot, float, interleavedGradientNoise, max, metalness, mix, mrt, normalView, output, packNormalToRGB, pass,
  renderOutput, roughness, sample, screenCoordinate, screenUV, smoothstep, uniform, unpackRGBToNormal, vec2, vec3, vec4, velocity,
} from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import type { QualityProfile } from './quality';

/**
 * Frame graph per quality profile.
 *
 *  ultra:       normal/velocity pre-pass -> GTAO into the ambient term -> beauty + SSR -> TRAA -> bloom -> grade
 *  balanced:    normal/velocity pre-pass -> half-res GTAO into the ambient term -> beauty -> TRAA -> bloom -> grade
 *  performance: beauty (MSAA) -> grade
 *
 * AO is fed through `builtinAOContext`, so it only darkens indirect (sky/IBL) light, never the sun:
 * that is what makes contact shadows read as real instead of a grey multiply over everything.
 * Grading happens after tone mapping (AgX) in display space: a gentle filmic S-curve, slight
 * desaturation of the brightest values, vignette and dither to stop banding on dark gradients.
 */
export function buildPipeline(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera, profile: QualityProfile) {
  const pipeline = new RenderPipeline(renderer);
  pipeline.outputColorTransform = false;
  const disposers: { dispose(): void }[] = [];

  const grade = {
    contrast: uniform(0.5),
    saturation: uniform(1.08),
    vignette: uniform(0.32),
    bloom: uniform(profile.bloom ? 0.06 : 0),
  };

  let hdr;
  if (profile.ao === 'none') {
    const beauty = pass(scene, camera, { samples: 4 });
    hdr = beauty.getTextureNode('output');
  } else {
    // Depth, normals, velocity (and gloss for SSR) without the transparent glass and water.
    const pre = pass(scene, camera);
    pre.transparent = false;
    // SSR reads a "reflectivity" channel: metals fully, glossy dielectrics (marble, lacquer,
    // polished stone) by how smooth they are, matte surfaces not at all.
    const reflectivity = max(metalness, float(1).sub(roughness).pow(4).mul(0.35));
    pre.setMRT(mrt({ output: packNormalToRGB(normalView), velocity, gloss: vec2(reflectivity, roughness) }));
    (pre.getTexture('output') as { type: number }).type = UnsignedByteType;
    (pre.getTexture('gloss') as { type: number }).type = UnsignedByteType;
    const preDepth = pre.getTextureNode('depth');
    const preNormal = sample((uv) => unpackRGBToNormal(pre.getTextureNode().sample(uv)));
    const preVelocity = pre.getTextureNode('velocity');

    const aoPass = ao(preDepth, preNormal, camera);
    aoPass.resolutionScale = profile.ao === 'gtao-full' ? 1 : 0.5;
    aoPass.radius.value = 0.45; // metres: picks up sofa/floor, chair/table, skirting contact
    aoPass.distanceExponent.value = 1.6;
    aoPass.scale.value = 0.8; // baked surfaces already carry their AO; this adds contact shading for decor
    aoPass.thickness.value = 0.6;
    disposers.push(aoPass);

    const beauty = pass(scene, camera);
    beauty.contextNode = builtinAOContext(aoPass.getTextureNode().sample(screenUV).r);
    let color = beauty.getTextureNode('output');

    if (profile.ssr) {
      const gloss = pre.getTextureNode('gloss');
      const refl = ssr(color, preDepth, preNormal, { metalnessNode: gloss.r, roughnessNode: gloss.g, reflectNonMetals: true, camera });
      refl.maxDistance.value = 6;
      refl.thickness.value = 0.05;
      refl.quality.value = 0.6;
      disposers.push(refl);
      color = color.add(refl.rgb) as typeof color;
    }

    const resolved = traa(color, preDepth, preVelocity, camera);
    resolved.useSubpixelCorrection = false;
    disposers.push(resolved);
    hdr = resolved;
  }

  // Bloom only catches what is genuinely brighter than white (lamp globes, sun glints, flame).
  const glow = bloom(hdr, 1, 0.25, 1.15);
  const lit = hdr.add(glow.mul(grade.bloom));

  // Tone map (renderer.toneMapping, AgX) + sRGB, then grade in display space.
  const ldr = renderOutput(lit);
  const l = dot(ldr.rgb, vec3(0.2126, 0.7152, 0.0722));
  const curved = mix(l, l.mul(l).mul(float(3).sub(l.mul(2))), grade.contrast);
  let c = ldr.rgb.mul(curved.div(max(l, 1e-4)));
  c = mix(vec3(curved), c, grade.saturation.mul(float(1).sub(smoothstep(0.75, 1.0, curved).mul(0.25))));
  const q = screenUV.sub(0.5);
  c = c.mul(float(1).sub(dot(q, q).mul(grade.vignette)));
  c = c.add(interleavedGradientNoise(screenCoordinate.xy).sub(0.5).div(255));
  pipeline.outputNode = vec4(c, 1);

  return {
    grade,
    render() { pipeline.render(); },
    setBloom(on: boolean) { grade.bloom.value = on && profile.bloom ? 0.06 : 0; },
    dispose() { disposers.forEach((d) => d.dispose()); glow.dispose(); pipeline.dispose(); },
  };
}
