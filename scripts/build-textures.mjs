// Converts the CC0 source texture sets (Poly Haven / ambientCG, see villa-01/assets_src) into web maps:
//   <role>/color_<res>.webp (sRGB), <role>/normal_<res>.webp (OpenGL), <role>/orm_<res>.webp (R=AO, G=rough, B=metal)
// at 1k (Performance / Balanced) and 2k (Ultra hero sets), plus textures.json with tile size and mean colour.
// Usage: node scripts/build-textures.mjs <assets_src dir> <public/textures dir>
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const [src, out] = process.argv.slice(2);
const sets = JSON.parse(fs.readFileSync(path.join(src, 'texture_sets.json'), 'utf8')).textures;
const HERO = new Set(['marble_white_calacatta', 'travertine_honed', 'oak_planks_light', 'oak_planks_warm', 'walnut_dark']);
const pick = (files, re) => files.find((f) => re.test(f));
const manifest = {};
for (const [role, s] of Object.entries(sets)) {
  const dir = path.join(src, 'textures', s.id);
  const files = fs.readdirSync(dir);
  const color = pick(files, /(_diff_|_Color\.)/), normal = pick(files, /(_nor_gl_|_NormalGL\.)/);
  const rough = pick(files, /(_rough_|_Roughness\.)/), aoF = pick(files, /(_ao_|_AmbientOcclusion\.)/), metal = pick(files, /_Metalness\./);
  fs.mkdirSync(path.join(out, role), { recursive: true });
  const sizes = HERO.has(role) ? [1024, 2048] : [1024];
  const raw = async (f, size) => f ? sharp(path.join(dir, f)).resize(size, size).greyscale().raw().toBuffer() : null;
  for (const size of sizes) {
    const tag = size === 1024 ? '1k' : '2k';
    await sharp(path.join(dir, color)).resize(size, size).webp({ quality: 88 }).toFile(path.join(out, role, `color_${tag}.webp`));
    await sharp(path.join(dir, normal)).resize(size, size).webp({ quality: 92 }).toFile(path.join(out, role, `normal_${tag}.webp`));
    const [r, g, b] = await Promise.all([raw(aoF, size), raw(rough, size), raw(metal, size)]);
    const orm = Buffer.alloc(size * size * 3);
    for (let i = 0; i < size * size; i++) { orm[i * 3] = r ? r[i] : 255; orm[i * 3 + 1] = g ? g[i] : 128; orm[i * 3 + 2] = b ? b[i] : 0; }
    await sharp(orm, { raw: { width: size, height: size, channels: 3 } }).webp({ quality: 92 }).toFile(path.join(out, role, `orm_${tag}.webp`));
  }
  const st = await sharp(path.join(dir, color)).stats();
  const mean = st.channels.slice(0, 3).map((c) => +(c.mean / 255).toFixed(4));
  const roughMean = rough ? +((await sharp(path.join(dir, rough)).greyscale().stats()).channels[0].mean / 255).toFixed(3) : 0.5;
  manifest[role] = { id: s.id, source: s.source, tile_m: s.real_size_m ? +(s.real_size_m[0] / 1000).toFixed(3) : 1, hero: HERO.has(role), mean_srgb: mean, rough_mean: roughMean, licence: 'CC0' };
  console.log(role, s.id, manifest[role].tile_m, mean, roughMean);
}
fs.writeFileSync(path.join(process.cwd(), 'src/data/textures.json'), JSON.stringify(manifest, null, 2));
