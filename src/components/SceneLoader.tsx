'use client';
import { useEffect, useRef, useState } from 'react';

/**
 * Scene-change curtain for menu navigation. Instead of flying the camera through every room in
 * between, the curtain closes, the next scene loads behind it (real download and shader progress),
 * the camera cuts, and the curtain opens on the new scene.
 */
export default function SceneLoader({ kicker, title, progress, open }: { kicker: string; title: string; progress: number; open: boolean }) {
  const [shown, setShown] = useState(0);
  const target = useRef(0);
  target.current = progress * 100;

  useEffect(() => {
    let raf = 0, last = performance.now(), v = 0;
    const tick = (t: number) => {
      const dt = Math.min(0.25, (t - last) / 1000);
      last = t;
      const goal = target.current;
      v = Math.min(goal, v + Math.max((goal - v) * (1 - Math.exp(-dt * 8)), dt * 60));
      setShown((s) => (Math.floor(v) !== s ? Math.floor(v) : s));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className={`scene-loader ${open ? 'open' : ''}`} role="status" aria-live="polite">
      <div className="sl-inner">
        <p className="kicker">{kicker}</p>
        <h2>{title}</h2>
        <div className="sl-meter">
          <div className="lp-bar"><div style={{ transform: `scaleX(${shown / 100})` }} /></div>
          <span className="sl-num">{String(shown).padStart(3, '0')}</span>
        </div>
      </div>
    </div>
  );
}
