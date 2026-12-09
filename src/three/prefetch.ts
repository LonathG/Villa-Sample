/**
 * Starts downloading the first models the moment the page mounts, before three.js and the engine
 * have loaded, so the loading counter moves straight away and the download overlaps engine start-up.
 * The engine then parses these buffers instead of fetching the files again.
 * Deliberately free of three.js imports: it must be tiny and load instantly.
 */
import { detectTier, PROFILES } from './quality';

/** Bundles needed before the visitor can enter: the architecture plus the first room. */
export const FIRST_BUNDLES = ['villa_shell', 's01_exterior_entrance', 's08_pool_lounge', 's02_living'] as const;
/** Every bundle. All are fetched behind the loading screen so no room loads (or compiles) mid-tour. */
export const ALL_BUNDLES = [...FIRST_BUNDLES, 's03_dining_kitchen', 's04_master_suite', 's06_bedrooms', 's07_media_study'] as const;

type Entry = { buffer: Promise<ArrayBuffer>; loaded: number; total: number; listeners: Set<(l: number, t: number) => void> };
const entries = new Map<string, Entry>();

export const modelUrl = (id: string, tier: 'high' | 'low') => `/models/${id}.${tier}.glb`;

/** Best guess of the engine's model tier before the renderer exists ('gpu' in navigator ~ WebGPU). */
export function guessModelTier(): 'high' | 'low' {
  return PROFILES[detectTier(typeof navigator !== 'undefined' && 'gpu' in navigator)].modelTier;
}

function start(url: string): Entry {
  const e: Entry = { loaded: 0, total: 0, listeners: new Set(), buffer: Promise.resolve(new ArrayBuffer(0)) };
  e.buffer = (async () => {
    const res = await fetch(url);
    if (!res.ok || !res.body) throw new Error(`${url}: ${res.status}`);
    e.total = Number(res.headers.get('content-length')) || 0;
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      e.loaded += value.byteLength;
      e.listeners.forEach((l) => l(e.loaded, e.total));
    }
    if (!e.total) e.total = e.loaded;
    const out = new Uint8Array(e.loaded);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.byteLength; }
    e.listeners.forEach((l) => l(e.loaded, e.total));
    return out.buffer;
  })();
  e.buffer.catch(() => entries.delete(url)); // let the engine fall back to a normal load
  entries.set(url, e);
  return e;
}

/** Begin downloading every bundle (first rooms first). Safe to call more than once. */
export function prefetchFirst(onProgress?: (fraction: number) => void) {
  const tier = guessModelTier();
  const list = ALL_BUNDLES.map((id) => entries.get(modelUrl(id, tier)) ?? start(modelUrl(id, tier)));
  const report = () => {
    let got = 0, all = 0;
    for (const e of list) { const t = e.total || 2e6; got += Math.min(e.loaded, t); all += t; }
    onProgress?.(all ? got / all : 0);
  };
  list.forEach((e) => e.listeners.add(report));
  report();
  return () => list.forEach((e) => e.listeners.delete(report));
}

/** A prefetched (or in-flight) download for this URL, with byte progress, if one was started. */
export function takePrefetched(url: string, onBytes?: (l: number, t: number) => void): Promise<ArrayBuffer> | undefined {
  const e = entries.get(url);
  if (!e) return undefined;
  if (onBytes) { e.listeners.add(onBytes); onBytes(e.loaded, e.total); }
  return e.buffer;
}
