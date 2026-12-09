'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Lenis from 'lenis';
import { CHAPTERS, CHAPTER_OFFSETS, SCROLL_LENGTH, progressFromScroll } from '@/data/chapters';
import { SITE } from '@/data/site';
import type { EngineInfo, VillaEngine } from '@/three/engine';
import Booking from './Booking';
import Loader from './Loader';
import DebugPanel from './DebugPanel';
import { prefetchFirst } from '@/three/prefetch';
import SceneLoader from './SceneLoader';

type Status = { phase: 'loading' | 'ready' | 'entered' | 'fallback'; label: string; progress: number };

export default function Experience() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fadeRef = useRef<HTMLDivElement>(null);
  const hotspotRefs = useRef(new Map<string, HTMLButtonElement>());
  const engineRef = useRef<VillaEngine | null>(null);
  const lenisRef = useRef<Lenis | null>(null);
  const [status, setStatus] = useState<Status>({ phase: 'loading', label: 'Preparing', progress: 0 });
  const [chapter, setChapter] = useState(0);
  const [sound, setSound] = useState(false);
  const [explore, setExplore] = useState(false);
  const [openHotspot, setOpenHotspot] = useState<string | null>(null);
  const [info, setInfo] = useState<EngineInfo | null>(null);
  const [loaderGone, setLoaderGone] = useState(false);
  const [debugEngine, setDebugEngine] = useState<VillaEngine | null>(null);
  const hideLoader = useCallback(() => { performance.mark('villa:loader-gone'); setLoaderGone(true); }, []);
  const [cut, setCut] = useState<{ k: number; progress: number; open: boolean } | null>(null);
  const cutting = useRef(false);
  const sectionPx = () => window.innerHeight * 1.2;

  // ---- Engine lifecycle ----------------------------------------------------------------------
  useEffect(() => {
    let disposed = false;
    // Start downloading the models now, while the 3D engine code is still loading. The counter
    // shows whichever is further along: these downloads (0 to 0.7) or the engine's own stages.
    let engineF = 0, bytesF = 0, label = 'Loading the residence';
    const show = () => !disposed && setStatus((s) => (s.phase === 'loading' ? { ...s, label, progress: Math.min(0.99, Math.max(engineF, bytesF * 0.7)) } : s));
    const stopPrefetch = prefetchFirst((f) => { bytesF = f; show(); });
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Start on the next tick: in development React mounts, unmounts and remounts once (Strict
    // Mode), and starting at once would build two full engines on one canvas and stall the tab.
    const start = setTimeout(async () => {
      try {
        performance.mark('villa:engine-import-start');
        const { createEngine } = await import('@/three/engine');
        performance.mark('villa:engine-imported');
        const engine = await createEngine(canvasRef.current!, {
          reducedMotion,
          onProgress: (l, f) => { if (f >= 0.3) label = l; engineF = f; show(); },
        });
        if (disposed) { engine.dispose(); return; }
        engineRef.current = engine;
        if (location.search.includes('debug')) (window as unknown as { villa: VillaEngine }).villa = engine;
        engine.onFrame((f) => {
          if (fadeRef.current) fadeRef.current.style.opacity = String(f.fade);
          for (const h of f.hotspots) {
            const el = hotspotRefs.current.get(h.id);
            if (!el) continue;
            el.style.transform = `translate3d(${h.x}px, ${h.y}px, 0)`;
            el.dataset.visible = String(h.visible);
          }
        });
        if (engine.debug) setDebugEngine(engine);
        setInfo(engine.info());
        performance.mark('villa:ready');
        setStatus({ phase: 'ready', label: 'Ready', progress: 1 });
      } catch (err) {
        console.warn('[villa] 3D unavailable, showing the image tour', err);
        if (!disposed) setStatus({ phase: 'fallback', label: '', progress: 1 });
      }
    }, 0);
    return () => { disposed = true; stopPrefetch(); clearTimeout(start); engineRef.current?.dispose(); engineRef.current = null; };
  }, []);

  useEffect(() => {
    const id = setInterval(() => engineRef.current && setInfo(engineRef.current.info()), 1000);
    return () => clearInterval(id);
  }, []);

  // ---- Scroll drives the tour -----------------------------------------------------------------
  useEffect(() => {
    if (status.phase !== 'entered' && status.phase !== 'fallback') return;
    // One continuous Lenis scroll drives the camera. Wheel and touch glide (syncTouch gives the
    // same inertia on phones), and when the visitor stops between two scenes the scroll eases on
    // to the nearer scene, so every move lands on a composed frame instead of halfway down a corridor.
    const lenis = new Lenis({ lerp: 0.07, wheelMultiplier: 0.8, touchMultiplier: 1.4, syncTouch: true, syncTouchLerp: 0.06 });
    lenisRef.current = lenis;
    // Scene snapping. lenis/snap measures distance from the last wheel delta and can't reach
    // scenes more than half a screen apart, so this is a small settle-to-scene instead: once the
    // scroll has been idle for a moment, glide on to the scene the visitor was heading for
    // (the next one once they're 25% of the way there), or back to the one they left.
    const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    let idle = 0, lastDir = 1, snapping = false;
    const settle = () => {
      if (snapping || !lenisRef.current || lenis.isStopped) return;
      const s = lenis.scroll / sectionPx();
      let i = CHAPTER_OFFSETS.findIndex((o, k) => k === CHAPTER_OFFSETS.length - 1 || CHAPTER_OFFSETS[k + 1] > s);
      if (i < 0) i = CHAPTER_OFFSETS.length - 1;
      const a = CHAPTER_OFFSETS[i], b = CHAPTER_OFFSETS[i + 1] ?? a;
      const f = b > a ? (s - a) / (b - a) : 0;
      if (f < 0.002 || f > 0.998) return;
      const k = lastDir > 0 ? (f > 0.25 ? i + 1 : i) : (f < 0.75 ? i : i + 1);
      snapping = true;
      lenis.scrollTo(CHAPTER_OFFSETS[k] * sectionPx(), { duration: 1.2 + Math.abs(CHAPTER_OFFSETS[k] - s) * 1.1, easing: ease, onComplete: () => { snapping = false; } });
    };
    lenis.on('virtual-scroll', (e: { deltaY: number }) => { if (e.deltaY) lastDir = Math.sign(e.deltaY); snapping = false; });
    lenis.on('scroll', () => { clearTimeout(idle); idle = window.setTimeout(settle, 450); });
    const onResize = () => settle();
    window.addEventListener('resize', onResize);
    const onScroll = ({ scroll }: { scroll: number }) => {
      const p = progressFromScroll(scroll / sectionPx());
      engineRef.current?.setProgress(p);
      setChapter(Math.min(CHAPTERS.length - 1, Math.round(p)));
    };
    lenis.on('scroll', onScroll);
    let raf = 0;
    const loop = (t: number) => { lenis.raf(t); raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', onResize); clearTimeout(idle); lenis.destroy(); lenisRef.current = null; };
  }, [status.phase]);

  const goTo = useCallback((i: number) => {
    const k = Math.max(0, Math.min(CHAPTERS.length - 1, i));
    // Same easing as the snap, so clicking a scene and scrolling to it feel identical.
    lenisRef.current?.scrollTo(CHAPTER_OFFSETS[k] * sectionPx(), {
      duration: 2.2 + Math.min(4, Math.abs(k - chapter)) * 0.7,
      easing: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    });
  }, [chapter]);

  // Menu navigation: close a curtain, load the next scene behind it, cut the camera, then open
  // the curtain on the new scene. No fast flight through every room in between.
  const cutTo = useCallback(async (i: number) => {
    const k = Math.max(0, Math.min(CHAPTERS.length - 1, i));
    const engine = engineRef.current, lenis = lenisRef.current;
    if (k === chapter || cutting.current) return;
    if (!engine || !lenis) { goTo(k); return; }
    cutting.current = true;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const frames = (n: number) => new Promise<void>((r) => { const f = () => (--n <= 0 ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); });
    lenis.stop();
    setCut({ k, progress: 0, open: false });
    await frames(2);
    setCut({ k, progress: 0, open: true });
    await Promise.all([
      engine.prepareChapter(k, (f) => setCut((c) => (c ? { ...c, progress: Math.max(c.progress, f) } : c))),
      wait(750), // let the curtain close fully, and keep it up long enough to read
    ]);
    setCut((c) => (c ? { ...c, progress: 1 } : c));
    lenis.scrollTo(CHAPTER_OFFSETS[k] * sectionPx(), { immediate: true, force: true });
    engine.jumpProgress(k);
    setChapter(k);
    await frames(4);
    await wait(350);
    setCut((c) => (c ? { ...c, open: false } : c));
    lenis.start();
    await wait(900);
    setCut(null);
    cutting.current = false;
  }, [chapter, goTo]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select')) return;
      if (e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); goTo(chapter + 1); }
      if (e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); goTo(chapter - 1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chapter, goTo]);

  const enter = (withSound: boolean) => {
    setStatus((s) => ({ ...s, phase: 'entered' }));
    engineRef.current?.setProgress(0);
    if (withSound) { setSound(true); engineRef.current?.audio(true); }
  };

  const toggleSound = () => { const v = !sound; setSound(v); engineRef.current?.audio(v); };
  const toggleExplore = () => {
    const v = !explore;
    setExplore(v);
    engineRef.current?.setMode(v ? 'explore' : 'tour');
    if (v) lenisRef.current?.stop(); else lenisRef.current?.start();
  };

  const ch = CHAPTERS[chapter];
  const entered = status.phase === 'entered' || status.phase === 'fallback';
  const fallback = status.phase === 'fallback';

  return (
    <main className={`exp ${entered ? 'is-entered' : ''} ${explore ? 'is-explore' : ''}`}>
      <canvas ref={canvasRef} className="stage" aria-label="Interactive 3D view of the villa" />
      {fallback && (
        <div className="fallback-stage" aria-hidden>
          {CHAPTERS.map((c, i) => c.preview && <img key={c.id} src={c.preview} alt="" className={i === chapter ? 'on' : ''} />)}
        </div>
      )}
      <div ref={fadeRef} className="fade" aria-hidden />
      <div className="vignette" aria-hidden />

      {/* Hotspots */}
      <div className="hotspots">
        {CHAPTERS.flatMap((c) => c.hotspots ?? []).map((h) => (
          <button key={h.id} ref={(el) => { if (el) hotspotRefs.current.set(h.id, el); else hotspotRefs.current.delete(h.id); }}
            className={`hotspot ${openHotspot === h.id ? 'open' : ''}`} data-visible="false"
            onClick={() => setOpenHotspot(openHotspot === h.id ? null : h.id)} aria-label={h.title}>
            <span className="dot" />
            <span className="card"><strong>{h.title}</strong><span>{h.text}</span></span>
          </button>
        ))}
      </div>

      {/* Header and villa hub navigation */}
      <header className="topbar">
        <div className="brand"><span className="mark">✦</span><span>{SITE.name}</span></div>
        <nav className="hub" aria-label="Villa spaces">
          {CHAPTERS.map((c, i) => c.nav && (
            <button key={c.id} className={chapter === i ? 'active' : ''} onClick={() => cutTo(i)}>{c.nav}</button>
          ))}
        </nav>
        <div className="controls">
          <button className={`chip ${sound ? 'active' : ''}`} onClick={toggleSound} disabled={fallback} aria-pressed={sound}>{sound ? 'Sound on' : 'Sound off'}</button>
          <button className={`chip ${explore ? 'active' : ''}`} onClick={toggleExplore} disabled={fallback} aria-pressed={explore}>{explore ? 'Back to tour' : 'Free roam'}</button>
        </div>
      </header>

      {/* Chapter copy */}
      {entered && !explore && (
        <section className={`panel ${ch.id === 'booking' ? 'panel-book' : ''}`} key={ch.id} aria-live="polite">
          <p className="kicker">{ch.kicker}</p>
          <h2>{ch.title}</h2>
          <p className="body">{ch.body}</p>
          {ch.id === 'booking' && <Booking />}
          {ch.id !== 'book' && <button className="next" onClick={() => goTo(chapter + 1)}>Continue ↓</button>}
        </section>
      )}
      {explore && <p className="explore-hint">Drag to look around · scroll to zoom · right-drag to move</p>}

      {/* Progress rail */}
      {entered && (
        <ol className="rail" aria-label="Tour progress">
          {CHAPTERS.map((c, i) => (
            <li key={c.id}><button className={i === chapter ? 'active' : ''} onClick={() => cutTo(i)} aria-label={c.title} /></li>
          ))}
        </ol>
      )}

      {/* Intro */}
      {!entered && (
        <div className={`intro ${status.phase === 'ready' ? 'ready' : ''}`}>
          <p className="studio">{SITE.studio} presents</p>
          <h1>{SITE.name}</h1>
          <p className="tagline">{SITE.tagline}</p>
          {loaderGone && (
            <div className="enter">
              <button className="primary" onClick={() => enter(true)}>Enter with sound</button>
              <button className="ghost" onClick={() => enter(false)}>Enter silently</button>
            </div>
          )}
        </div>
      )}

      {cut && <SceneLoader kicker={CHAPTERS[cut.k].kicker} title={CHAPTERS[cut.k].title} progress={cut.progress} open={cut.open} />}
      {!loaderGone && <Loader progress={status.progress} label={status.label} done={status.phase !== 'loading'} onGone={hideLoader} />}

      {debugEngine && entered && <DebugPanel engine={debugEngine} />}
      {info && entered && <div className="badge">{info.backend} · {info.tier} · {info.fps} fps</div>}

      {/* Scroll spacer: one section per chapter */}
      {entered && <div className="scroller" style={{ height: `calc(${SCROLL_LENGTH * 120}vh + 100vh)` }} aria-hidden />}
    </main>
  );
}
