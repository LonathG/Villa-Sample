// Web optimisation for the villa GLB bundles.
// Usage: node scripts/optimize-assets.mjs <input-dir> [output-dir]
// Writes two tiers per bundle: <name>.high.glb (desktop) and <name>.low.glb (mobile / low tier).
import { readdir, stat, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import {
  dedup, dequantize, instance, join, meshopt, prune, quantize, resample,
  simplify, textureCompress, weld,
} from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const [inDir = '../villa-01/exports/optimized', outDir = 'public/models'] = process.argv.slice(2);
// Bundles whose geometry is already light: only re-pack, never simplify (architecture must stay watertight).
const NO_SIMPLIFY = /^(villa_shell)/;
// Benchmark rooms with licensed (Poly Haven) furniture and 2k photo maps: keep texture detail.
const HERO = /^(s02_|s03_)/;

const TIERS = {
  // ratio: target fraction of triangles kept, per object-name prefix. error: max deviation (fraction of mesh radius).
  high: { tex: 1024, heroTex: 2048, lm: 2048, ph: 1, ratios: { VEG_: 0.2, FUR_: 0.6, LGT_: 0.6, DEC_: 0.6, FIX_: 0.7, default: 1 }, error: 0.0008 },
  low: { tex: 512, heroTex: 1024, lm: 1024, ph: 0.5, ratios: { VEG_: 0.06, FUR_: 0.3, LGT_: 0.3, DEC_: 0.35, FIX_: 0.4, default: 1 }, error: 0.003 },
};

function ratioFor(name, ratios) {
  for (const [prefix, r] of Object.entries(ratios)) if (prefix !== 'default' && name.startsWith(prefix)) return r;
  return ratios.default;
}

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

await mkdir(outDir, { recursive: true });
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const files = (await readdir(inDir)).filter((f) => f.endsWith('.glb') && (!only || only.test(f)));
const report = [];

for (const file of files) {
  const base = file.replace(/\.glb$/, '');
  const srcBytes = (await stat(path.join(inDir, file))).size;
  for (const [tier, cfg] of Object.entries(TIERS)) {
    const doc = await io.read(path.join(inDir, file));
    await doc.transform(dequantize(), dedup(), instance({ min: 2 }), weld());

    // Per-mesh simplification, keyed by the Blender object naming convention.
    let before = 0, after = 0;
    const root = doc.getRoot();
    for (const node of root.listNodes()) {
      const mesh = node.getMesh();
      if (!mesh) continue;
      // Poly Haven models (_PH_) are already production-clean: untouched on high, halved on low.
      // Lightmapped meshes keep their topology: simplification would smear the atlas UVs.
      const lightmapped = mesh.listPrimitives().some((p) => p.getMaterial()?.getExtras()?.villa_lightmap);
      const ratio = NO_SIMPLIFY.test(base) || lightmapped ? 1 : /_PH(_|$)/.test(node.getName()) ? cfg.ph : ratioFor(node.getName(), cfg.ratios);
      for (const prim of mesh.listPrimitives()) {
        const idx = prim.getIndices();
        before += idx ? idx.getCount() / 3 : 0;
      }
      if (ratio < 1) {
        // simplify() works on the whole doc; isolate by temporarily simplifying this mesh through a sub-transform.
        const { simplifyPrimitive } = await import('@gltf-transform/functions');
        for (const prim of mesh.listPrimitives()) {
          simplifyPrimitive(prim, { simplifier: MeshoptSimplifier, ratio, error: cfg.error, lockBorder: true });
        }
      }
      for (const prim of mesh.listPrimitives()) {
        const idx = prim.getIndices();
        after += idx ? idx.getCount() / 3 : 0;
      }
    }

    await doc.transform(
      // No flatten(): animated hierarchies (the front door pivot) must survive.
      join({ keepNamed: true }), resample(),
      // keepLeaves: the HLP_* planting anchors are empty nodes the web garden reads.
      prune({ keepLeaves: true, keepExtras: true }),
      // Baked lightmaps (occlusion slot) are smooth gradients: keep them larger and at higher quality.
      textureCompress({ encoder: sharp, targetFormat: 'webp', slots: /^occlusion/, resize: [cfg.lm, cfg.lm], quality: 90 }),
      textureCompress({ encoder: sharp, targetFormat: 'webp', slots: /^(?!occlusion)/, resize: HERO.test(base) ? [cfg.heroTex, cfg.heroTex] : [cfg.tex, cfg.tex], quality: 82 }),
      quantize(), meshopt({ encoder: MeshoptEncoder, level: 'high' }),
    );
    const out = path.join(outDir, `${base}.${tier}.glb`);
    await io.write(out, doc);
    const outBytes = (await stat(out)).size;
    report.push({ bundle: base, tier, srcMB: +(srcBytes / 1048576).toFixed(2), outMB: +(outBytes / 1048576).toFixed(2), trisBefore: Math.round(before), trisAfter: Math.round(after) });
  }
}
console.table(report);
