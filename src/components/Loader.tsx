'use client';
import { useEffect, useRef, useState } from 'react';
import { SITE } from '@/data/site';

/**
 * Full-screen loading page. The counter follows the engine's real progress (downloaded bytes of
 * the villa, then shader compilation): it eases towards the reported value and never runs ahead
 * of it, so 100 means the residence is actually ready. Each digit rolls on its own drum.
 * When loading ends the page lifts away like a curtain, revealing the title and Enter buttons.
 */
export default function Loader({ progress, label, done, onGone }: { progress: number; label: string; done: boolean; onGone: () => void }) {
  const [shown, setShown] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const target = useRef(0);
  target.current = done ? 100 : Math.min(99, progress * 100);

  // Ease the shown value towards the target. Never overtakes the real progress.
  useEffect(() => {
    let raf = 0, last = performance.now(), v = 0;
    const tick = (t: number) => {
      // dt is capped so a frame where the page was busy (parsing models) can't leap ahead.
      const dt = Math.min(1 / 30, (t - last) / 1000);
      last = t;
      const goal = target.current;
      // Ease towards the real progress, between 10 and 40 points a second: small steps still
      // visibly count, and a fast local load still takes ~2.5 s to count 0 to 100.
      const step = Math.min(dt * 40, Math.max((goal - v) * (1 - Math.exp(-dt * 3)), dt * 10));
      v = Math.min(goal, v + step);
      setShown((s) => (Math.floor(v) !== s ? Math.floor(v) : s));
      if (v < 100) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    if (shown < 100 || leaving) return;
    const a = setTimeout(() => setLeaving(true), 450);
    return () => clearTimeout(a);
  }, [shown, leaving]);

  useEffect(() => {
    if (!leaving) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const b = setTimeout(onGone, reduced ? 0 : 1300);
    return () => clearTimeout(b);
  }, [leaving, onGone]);

  const digits = String(shown).padStart(3, '0').split('').map(Number);
  const lead = shown < 10 ? 2 : shown < 100 ? 1 : 0; // leading zeros are drawn faint

  return (
    <div className={`loading-page ${leaving ? 'leaving' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={shown} aria-label="Loading the villa">
      <div className="lp-top">
        <span className="lp-brand"><span className="mark">✦</span>{SITE.name}</span>
        <span className="lp-studio">{SITE.studio}</span>
      </div>

      <div className="lp-centre">
        <div className="lp-count" aria-hidden>
          {digits.map((d, i) => (
            <span key={i} className={`drum ${i < lead ? 'faint' : ''}`}>
              <span className="reel" style={{ transform: `translateY(${-d * 10}%)` }}>
                {Array.from({ length: 10 }, (_, n) => <span key={n}>{n}</span>)}
              </span>
            </span>
          ))}
          <span className="lp-pct">%</span>
        </div>
        <div className="lp-bar"><div style={{ transform: `scaleX(${shown / 100})` }} /></div>
        <p className="lp-label">{done ? 'Welcome' : label}</p>
      </div>

      <p className="lp-foot">{SITE.tagline}</p>
    </div>
  );
}
