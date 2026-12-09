import type { BundleId } from '@/three/assets';
import manifest from './web_manifest.json';

export type V3 = [number, number, number];
export type Hotspot = { id: string; at: V3; title: string; text: string };

/**
 * One continuous walk through the villa, in Blender coordinates (metres, Z-up, plot SW corner).
 * Waypoints follow the floor plan through real doorways; `stop` marks where a chapter holds.
 * Eye height is 1.6 m above the floor (forecourt at -0.45, interiors and decks at 0).
 */
export type Waypoint = { pos: V3; look: V3; stop?: string; lens?: number };

/**
 * The path comes from the Blender export (web_manifest.json -> camera_path): 53 waypoints
 * ray-cast against every wall and piece of furniture at three heights, with 0.25 m clearance.
 */
type ManifestWaypoint = { pos: V3; look: V3; chapter: string | null };
const LENS: Record<string, number> = { arrival: 24, front_door: 20, foyer: 22, living: 22, dining: 22, kitchen: 22, master: 22, bedrooms: 22, amenities: 22, terrace: 24, pool: 26, booking: 28 };
export const PATH: Waypoint[] = (manifest.camera_path as unknown as ManifestWaypoint[]).map((w) => ({
  pos: w.pos, look: w.look, stop: w.chapter ?? undefined, lens: w.chapter ? LENS[w.chapter] : undefined,
}));

export type Chapter = {
  id: string;
  nav?: string;
  kicker: string;
  title: string;
  body: string;
  /** Relative scroll length of the walk *into* this chapter (1 = 120vh). */
  scroll: number;
  bundles?: BundleId[];
  preview?: string;
  hotspots?: Hotspot[];
};

export const CHAPTERS: Chapter[] = [
  {
    id: 'arrival', nav: 'Arrival', kicker: '01 — Arrival', title: 'A private arrival',
    body: 'A stone forecourt, water falling from the infinity edge, and a teak pivot door under a deep cantilevered canopy.',
    scroll: 1, bundles: ['villa_shell', 's01_exterior_entrance', 's08_pool_lounge', 's02_living'], preview: '/previews/s01-arrival.webp',
    hotspots: [
      { id: 'spill', at: [17.75, 4.4, -0.2], title: 'Infinity spill', text: 'The pool edge faces the arrival, so guests are met by moving water.' },
    ],
  },
  {
    id: 'front_door', kicker: '01 — Arrival', title: 'The pivot door',
    body: 'Solid teak, two metres wide, turning on a single pivot. It opens as you step up to it.',
    scroll: 1.2, bundles: ['s02_living', 's03_dining_kitchen'],
    hotspots: [{ id: 'door', at: [17.75, 11.1, 2.2], title: 'Teak pivot door', text: 'A 2 m wide pivot door under a 4.6 m canopy.' }],
  },
  {
    id: 'foyer', kicker: '02 — Foyer', title: 'Into the light',
    body: 'A 4.2 m foyer opens straight into the great room, with garden views right through the house.',
    scroll: 1.8, bundles: ['s02_living', 's03_dining_kitchen'],
  },
  {
    id: 'living', nav: 'Living', kicker: '03 — Living', title: 'The great room',
    body: 'A limestone feature wall with a linear fireplace, and glass on both sides: garden to the north, pool to the south.',
    scroll: 1.2, bundles: ['s02_living', 's03_dining_kitchen'], preview: '/previews/s02-living.webp',
    hotspots: [
      { id: 'fire', at: [7.8, 17.5, 0.9], title: 'Linear fireplace', text: 'Set into hand-split limestone slabs with gold kintsugi veins.' },
      { id: 'chandelier', at: [11.2, 17.5, 3.4], title: 'Ring chandelier', text: 'Two tiers of opal globes, on its own dimmer scene.' },
    ],
  },
  {
    id: 'dining', nav: 'Dining & Kitchen', kicker: '04 — Dining', title: 'Eight at the travertine table',
    body: 'A travertine dining table under a linear chandelier, open to the terrace.',
    scroll: 0.8, bundles: ['s03_dining_kitchen', 's04_master_suite'], preview: '/previews/s03-dining.webp',
  },
  {
    id: 'kitchen', kicker: '05 — Kitchen', title: 'Calacatta and oak',
    body: 'A Calacatta marble island with brass fittings, and full-height oak joinery behind.',
    scroll: 1, bundles: ['s03_dining_kitchen', 's04_master_suite'],
    hotspots: [{ id: 'island', at: [22.7, 17.0, 1.0], title: 'Calacatta island', text: 'Book-matched marble with brass fittings.' }],
  },
  {
    id: 'master', nav: 'Bedrooms', kicker: '06 — Master suite', title: 'The private wing',
    body: 'The master suite opens to the rear garden, with a walk-in wardrobe and a stone bathroom.',
    scroll: 2.4, bundles: ['s04_master_suite', 's06_bedrooms', 's07_media_study'], preview: '/previews/s04-master.webp',
  },
  {
    id: 'bedrooms', kicker: '07 — Bedrooms', title: 'Three more suites',
    body: 'Two bedrooms and a guest suite, each with its own bath, plus a media room and a study.',
    scroll: 2.8, bundles: ['s06_bedrooms', 's07_media_study'],
  },
  {
    id: 'amenities', kicker: '07 — Media room', title: 'Cinema nights',
    body: 'A media room at the end of the east wing, with a study and powder room close by.',
    scroll: 1.2, bundles: ['s07_media_study'],
  },
  {
    id: 'terrace', nav: 'Terrace & Pool', kicker: '08 — Terrace', title: 'Long lunches under teak',
    body: 'A 48 m² covered terrace on the garden side, out of the afternoon sun.',
    scroll: 2.2,
  },
  {
    id: 'pool', kicker: '09 — Pool', title: 'Twelve metres of water',
    body: 'A Sukabumi-stone infinity pool, with a sunken lounge for evenings by the water.',
    scroll: 2, preview: '/previews/s08-pool.webp',
    hotspots: [{ id: 'lounge', at: [23.25, 11.75, 0], title: 'Sunken lounge', text: 'Built-in seating 45 cm below the deck, at eye level with the water.' }],
  },
  {
    id: 'booking', nav: 'Book', kicker: '10 — Stay', title: 'Check availability',
    body: 'Tell us your dates and we will reply within a day with availability and a quote.',
    scroll: 1.4,
  },
];

/** Scroll offsets: chapter i is reached at CHAPTER_OFFSETS[i] (in units of one section). */
export const CHAPTER_OFFSETS = CHAPTERS.reduce<number[]>((acc, c, i) => { acc.push(i === 0 ? 0 : acc[i - 1] + c.scroll); return acc; }, []);
export const SCROLL_LENGTH = CHAPTER_OFFSETS[CHAPTER_OFFSETS.length - 1];

/** Scroll position (section units) -> tour progress in chapter units (0..N-1). */
export function progressFromScroll(s: number) {
  for (let i = 0; i < CHAPTERS.length - 1; i++) {
    const a = CHAPTER_OFFSETS[i], b = CHAPTER_OFFSETS[i + 1];
    if (s <= b) return i + Math.max(0, (s - a) / (b - a));
  }
  return CHAPTERS.length - 1;
}

export const STOP_INDEX = CHAPTERS.map((c) => {
  const k = PATH.findIndex((w) => w.stop === c.id);
  if (k < 0) throw new Error(`No path stop for chapter ${c.id}`);
  return k;
});
