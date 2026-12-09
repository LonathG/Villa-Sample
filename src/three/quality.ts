/** Performance / Balanced / Ultra (URL aliases: ?quality=low|medium|high). */
export type Tier = 'low' | 'medium' | 'high';
export const TIER_LABEL: Record<Tier, string> = { low: 'Performance', medium: 'Balanced', high: 'Ultra' };

export interface QualityProfile {
  tier: Tier;
  /** Ambient occlusion: none, half-resolution GTAO, or full-resolution GTAO (all temporally resolved). */
  ao: 'none' | 'gtao-half' | 'gtao-full';
  /** Screen-space reflections on glossy floors, stone and metal. */
  ssr: boolean;
  /** Half-size of the camera-following sun shadow frustum, metres. Smaller = crisper contact shadows. */
  shadowExtent: number;
  maxPixelRatio: number;
  shadowMapSize: number;
  grass: number;
  shrubs: number;
  forestTrees: number;
  bloom: boolean;
  modelTier: 'high' | 'low';
}

export const PROFILES: Record<Tier, QualityProfile> = {
  low: { tier: 'low', ao: 'none', ssr: false, shadowExtent: 14, maxPixelRatio: 1, shadowMapSize: 1024, grass: 18000, shrubs: 300, forestTrees: 900, bloom: false, modelTier: 'low' },
  medium: { tier: 'medium', ao: 'gtao-half', ssr: false, shadowExtent: 12, maxPixelRatio: 1.25, shadowMapSize: 2048, grass: 60000, shrubs: 600, forestTrees: 2200, bloom: true, modelTier: 'low' },
  high: { tier: 'high', ao: 'gtao-full', ssr: true, shadowExtent: 11, maxPixelRatio: 1.75, shadowMapSize: 4096, grass: 140000, shrubs: 900, forestTrees: 4000, bloom: true, modelTier: 'high' },
};

/** First guess from device signals; the runtime governor corrects it from measured frame times. */
export function detectTier(isWebGPU: boolean): Tier {
  if (typeof navigator === 'undefined') return 'medium';
  const q = new URLSearchParams(location.search).get('quality');
  const alias: Record<string, Tier> = { low: 'low', performance: 'low', medium: 'medium', balanced: 'medium', high: 'high', ultra: 'high' };
  if (q && alias[q]) return alias[q];
  try { const saved = localStorage.getItem('villa.quality'); if (saved && alias[saved]) return alias[saved]; } catch {}
  // A previous load that never reached "Ready" (tab crash / GPU reset) drops one tier.
  let crashed = false;
  try { crashed = localStorage.getItem('villa.loading') === '1'; } catch {}
  const auto = autoTier(isWebGPU);
  return crashed ? (auto === 'high' ? 'medium' : 'low') : auto;
}

function autoTier(isWebGPU: boolean): Tier {
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || matchMedia('(pointer: coarse)').matches;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  const cores = navigator.hardwareConcurrency ?? 4;
  if (mobile) return mem >= 6 && isWebGPU ? 'medium' : 'low';
  if (isWebGPU && cores >= 8 && mem >= 8) return 'high';
  return cores >= 4 ? 'medium' : 'low';
}

/**
 * Adaptive quality governor. Watches a rolling frame-time average and trades resolution first
 * (invisible on high-DPI screens), then effects, then vegetation density.
 */
export class QualityGovernor {
  private samples: number[] = [];
  private lastChange = 0;
  scale = 1; // 0.5..1 multiplier on max pixel ratio
  level = 0; // 0 = full, 1 = no bloom, 2 = reduced vegetation
  fps = 60;

  constructor(private onChange: (scale: number, level: number) => void) {}

  sample(dtMs: number, now: number) {
    if (dtMs > 250) return; // tab was hidden
    this.samples.push(dtMs);
    if (this.samples.length < 90) return;
    const avg = this.samples.reduce((a, b) => a + b, 0) / this.samples.length;
    this.samples.length = 0;
    this.fps = Math.round(1000 / avg);
    if (now - this.lastChange < 2500) return;
    if (avg > 24) {
      if (this.scale > 0.6) this.scale = Math.max(0.6, this.scale - 0.15);
      else if (this.level < 2) this.level++;
      else return;
    } else if (avg < 13 && (this.scale < 1)) {
      this.scale = Math.min(1, this.scale + 0.1);
    } else return;
    this.lastChange = now;
    this.onChange(this.scale, this.level);
  }
}
