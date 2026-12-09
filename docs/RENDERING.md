# Rendering: audit and upgrade (living/dining benchmark)

The benchmark is the living stop (`villa.jumpProgress(3)`) and the dining stop (`jumpProgress(4)`), at sunset, 1280×720, with reduced motion so the camera is identical between runs. Screenshots are in `villa-web-screens/fidelity/`.

## Audit of the previous renderer

| Area | Before | Problem |
|---|---|---|
| Tone mapping | Neutral, warm grading | Sunset went orange; light fittings blew out to white |
| Ambient occlusion | none | Furniture floated, no contact darkening |
| Sky light (IBL) | PMREM of the procedural sky | No real-world lighting detail; flat interiors |
| Sun shadows | one 52 m frustum, 2048² | ~2.5 cm texels, soft and leaky; low sun leaked under the roof |
| Anti-aliasing | MSAA only | Crawling on thin frames and leaves |
| Reflections | env map only | No local reflections on stone, metal or glossy floors |
| Materials | flat colours + world-space noise; a few procedural bakes | No real marble, timber, fabric response; the dining "travertine" looked rippled |
| Light fittings | emissive 3–6 day and night | Glowing white blobs in daylight |
| Furniture | procedural Blender primitives | Read as blocky |
| Exterior | walls and sky | Nothing behind the garden walls |

## Frame graph now (`src/three/pipeline.ts`)

| Profile (`?quality=`) | Pipeline |
|---|---|
| **Ultra** (`ultra` / `high`) | normal+velocity pre-pass → full-res GTAO into the ambient term → beauty → SSR (glossy dielectrics + metals) → TRAA → bloom (>1.15 only) → grade |
| **Balanced** (`balanced` / `medium`) | pre-pass → half-res GTAO into the ambient term → beauty → TRAA → bloom → grade |
| **Performance** (`performance` / `low`) | beauty with 4× MSAA → grade |

- AO goes through `builtinAOContext`, so it only darkens sky/IBL light, never the sun.
- Tone mapping is AgX. After it, the grade applies a gentle luminance S-curve, highlight desaturation, a vignette and dither.
- Sun shadows use a frustum that follows the camera (Ultra ±11 m at 4096², Balanced ±12 m at 2048², Performance ±14 m at 1024²). It is snapped to whole texels so edges don't crawl, and uses PCF with radius 3.
- IBL comes from two Poly Haven HDRIs (CC0): `spiaggia_di_mondello` for day and `umhlanga_sunrise` for sunset. They are cross-faded by time of day and rotated so each photo's sun matches the key light. The sun disc is clamped out of the IBL because the directional light already carries it. The visible sky is still the procedural SkyMesh.
- Light fittings run between a day level and a night level (`updateFixtures`).
- A load that crashes before "Ready" drops one profile on the next visit (`localStorage villa.loading`).

## Materials (`src/three/surfaces.ts`)

- 13 CC0 texture sets (Poly Haven and ambientCG) are converted by `scripts/build-textures.mjs` into WebP colour, normal and ORM maps. The four hero sets (marble, travertine, oak, walnut) get 2k maps on Ultra; everything else is 1k. Total size is 19 MB, loaded on demand.
- Most Blender meshes have no UVs, so the maps are sampled **triplanar in world space**. Normals use a whiteout/UDN blend. A macro noise breaks up visible repeats.
- `photo` sets (stone, oak, brass) keep the photographed hue, scaled to the library material's brightness. `tint` sets (fabrics, plaster, dark timbers) keep the approved library colour and take only luminance detail from the photo.
- Fabrics get a sheen lobe for velvet and bouclé, glazes and polished stone get a clearcoat, and timber gets a satin coat.
- Poly Haven furniture (`M_PH_*`) keeps its own UV-mapped 2k maps.

## Exterior seen through the glazing (`src/three/backdrop.ts`)

- An instanced tropical tree line runs 5–45 m outside the plot, built from individual leaves with wind in the vertex shader. Tree counts are 60, 100 and 150 by profile.
- Two rings of distant hills (420 m and 900 m) get aerial perspective towards the haze colour of the current time of day.

## Not measured yet

Every screenshot here comes from a software GPU (SwiftShader, WebGL 2). Frame rates from it mean nothing. Before any performance claim, measure on real hardware:

1. `npm run build && npm run start`, then open `/?quality=ultra&debug`, `/?quality=balanced&debug` and `/?quality=performance&debug`.
2. In the console, run `villa.info()`. The `fps` value is a 90-frame rolling average. Read it at the living stop (`villa.jumpProgress(3)`) and the dining stop (`jumpProgress(4)`) after 10 s.
3. Targets: 60 fps on desktop on Ultra or Balanced, and 30 fps or more on mobile on Performance. The governor lowers resolution first, then bloom, then grass.

Debug URL flags: `noshadowfit` (fixed 52 m shadow frustum), `noshadow`, `nobackdrop`.
