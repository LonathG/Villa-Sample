# Villa 01 — interactive website

Next.js 16 + TypeScript + Three.js r187. Renders with **WebGPU** where the browser supports it and falls back to **WebGL 2** automatically (`three/webgpu`); if neither is available the site shows an image tour of the Blender renders.

## Run it

```powershell
npm install
npm run dev        # http://localhost:3000
npm run build; npm start   # production
```

Useful URL flags: `?quality=low|medium|high` forces a quality tier, `?debug` exposes the engine as `window.villa` (e.g. `villa.jumpProgress(4)` jumps to the kitchen).

## What's where

| Path | What it does |
|---|---|
| `src/components/Experience.tsx` | Page: intro, scroll-driven tour (Lenis), villa hub navigation, hotspots, day/sunset/night, sound, free roam, progress rail, image fallback |
| `src/components/Booking.tsx`, `src/app/api/enquiry/route.ts` | Enquiry form and its API route (validates; connect email/booking where the TODO is) |
| `src/data/chapters.ts` | The walkthrough: `PATH` is one continuous eye-level camera path through real doorways (Blender coordinates); waypoints with `stop` are where each chapter holds. `CHAPTERS` holds the copy, scroll length, bundles to preload and hotspots |
| `src/data/site.ts` | Villa name and brand copy (placeholders) |
| `src/data/web_manifest.json`, `villa_config.json`, `material_library.json` | Copied from the Blender project (`villa-01/exports`, `villa-01/config`). Re-copy after each export |
| `src/three/engine.ts` | Renderer, sky + image-based lighting, time of day, path camera (arc-length paced, eased at stops), front door and sliding glass that open as the camera approaches, bloom, bundle streaming, free roam clamped to the plot |
| `src/three/garden.ts` | GPU-instanced lawn (chunked for culling), palms, and shrubs built from individual leaves; wind is a shader. Palms and planting masses come from the Blender planting anchors, hedges line the walls |
| `src/three/shell.ts` | Flat garden ground, privacy walls with teak screens, animated pool / spill water, night lights, and a procedural stand-in of the villa (shown only if the GLBs fail to load) |
| `src/three/water.ts`, `materials.ts`, `assets.ts` | Water shader, procedural materials, GLB loader (Meshopt) with flame shader and glass swap |
| `src/three/quality.ts` | Device tiering and the adaptive quality governor (resolution → bloom → grass density) |
| `src/three/audio.ts` | Wind, water and birdsong synthesised in Web Audio (no audio files) |
| `scripts/optimize-assets.mjs` | Web optimisation of the Blender GLBs → `public/models/<bundle>.high.glb` / `.low.glb` |

## Updating the 3D assets

After the Blender side exports new bundles:

```powershell
node scripts/optimize-assets.mjs ..\villa-01\exports\optimized public\models
copy ..\villa-01\exports\web_manifest.json src\data\
```

The script welds, simplifies per object prefix (VEG/FUR/DEC/LGT/FIX; architecture is never simplified), re-encodes textures to WebP (1024 px desktop, 512 px mobile) and applies Meshopt. It keeps the `HLP_*` planting anchors.

Current sizes: 11.7 MB from Blender → 6.6 MB desktop tier, 3.3 MB mobile tier.

## Coordinates

Blender: metres, Z-up, origin at the plot's SW corner, +X east, +Y north. three.js: `(x, z, -y)`. Cameras and hotspots in `chapters.ts` use Blender coordinates.
