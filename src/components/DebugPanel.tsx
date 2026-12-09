'use client';
import { useEffect, useState } from 'react';
import type { DebugFeature, DebugStats, VillaEngine } from '@/three/engine';

type Row = { id: DebugFeature; label: string; on: number; off: number };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * ?debug timing panel. Shows live GPU time per frame (WebGPU timestamp queries), frame time,
 * draw calls and triangles, with switches for each costly feature. "Measure" switches each
 * feature off in turn and records the GPU time saved, so the cost of every part is measured on
 * the visitor's own hardware rather than estimated.
 */
export default function DebugPanel({ engine }: { engine: VillaEngine }) {
  const dbg = engine.debug!;
  const [stats, setStats] = useState<DebugStats>(dbg.stats());
  const [feats, setFeats] = useState(dbg.features());
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [base, setBase] = useState(0);

  useEffect(() => {
    const id = setInterval(() => { setStats(dbg.stats()); setFeats(dbg.features()); }, 400);
    return () => clearInterval(id);
  }, [dbg]);

  const metric = () => { const s = dbg.stats(); return s.timer ? s.gpuMs : s.cpuMs; };
  // Wait for the frame to settle after a switch (shader compiles, render targets reallocated),
  // then take the median of 60 frames, three times, and keep the middle reading.
  const settle = async (ms = 1500) => {
    await wait(ms);
    const reads: number[] = [];
    for (let i = 0; i < 3; i++) {
      dbg.reset();
      const t0 = performance.now();
      while (dbg.samples() < 60 && performance.now() - t0 < 3000) await wait(50);
      reads.push(metric());
    }
    return reads.sort((a, b) => a - b)[1];
  };

  const measure = async () => {
    setRows(null);
    dbg.holdGovernor(true);
    const out: Row[] = [];
    try {
      setBusy('Measuring the full frame…');
      const b = await settle(800);
      setBase(b);
      for (const f of dbg.features()) {
        if (!f.on) continue;
        setBusy(`Measuring ${f.label.toLowerCase()}…`);
        const on = await settle(1500);
        dbg.set(f.id, false);
        const off = await settle();
        dbg.set(f.id, true);
        out.push({ id: f.id, label: f.label, on, off });
        setRows([...out]);
      }
      await wait(600);
    } finally {
      dbg.holdGovernor(false);
      setBusy('');
    }
  };

  const copy = () => {
    if (!rows) return;
    const s = dbg.stats();
    const lines = [`Villa timing — ${s.backend}, ${s.tier}, pixel ratio ${s.pixelRatio.toFixed(2)}, ${innerWidth}×${innerHeight}, ${s.timer ? 'GPU ms' : 'frame ms (no GPU timer)'}`,
      `Full frame: ${base.toFixed(2)} ms`, ...rows.map((r) => `${r.label}: ${(r.on - r.off).toFixed(2)} ms`)];
    navigator.clipboard?.writeText(lines.join('\n'));
  };

  const fmt = (n: number) => n.toFixed(2);
  return (
    <div className={`debug-panel ${open ? '' : 'closed'}`}>
      <button className="dp-head" onClick={() => setOpen(!open)}>
        <span>{stats.timer ? 'GPU' : 'Frame'} {fmt(stats.timer ? stats.gpuMs : stats.cpuMs)} ms</span>
        <span className="dp-dim">{open ? '–' : '+'}</span>
      </button>
      {open && (
        <>
          <dl className="dp-stats">
            <dt>GPU / frame</dt><dd>{stats.timer ? `${fmt(stats.gpuMs)} ms` : 'no GPU timer'}</dd>
            <dt>Frame interval</dt><dd>{fmt(stats.cpuMs)} ms · {stats.cpuMs ? Math.round(1000 / stats.cpuMs) : 0} fps</dd>
            <dt>Draw calls</dt><dd>{stats.drawCalls}</dd>
            <dt>Triangles</dt><dd>{(stats.triangles / 1000).toFixed(0)}k</dd>
            <dt>Renderer</dt><dd>{stats.backend} · {stats.tier} · ×{stats.pixelRatio.toFixed(2)}</dd>
          </dl>
          <div className="dp-feats">
            {feats.map((f) => (
              <label key={f.id}>
                <input type="checkbox" checked={f.on} disabled={!!busy} onChange={(e) => { dbg.set(f.id, e.target.checked); setFeats(dbg.features()); }} />
                {f.label}
              </label>
            ))}
          </div>
          <div className="dp-actions">
            <button onClick={measure} disabled={!!busy}>{busy ? 'Measuring…' : 'Measure costs'}</button>
            {rows && !busy && <button onClick={copy}>Copy</button>}
          </div>
          {busy && <p className="dp-note">{busy} Keep the camera still.</p>}
          {rows && (
            <table className="dp-table">
              <tbody>
                <tr><td>Full frame</td><td>{fmt(base)} ms</td><td /></tr>
                {[...rows].sort((a, b) => (b.on - b.off) - (a.on - a.off)).map((r) => {
                  const c = Math.max(0, r.on - r.off);
                  return <tr key={r.id}><td>{r.label}</td><td>{fmt(c)} ms</td><td>{base ? Math.round((c / base) * 100) : 0}%</td></tr>;
                })}
              </tbody>
            </table>
          )}
          {!stats.timer && <p className="dp-note">This browser gives no GPU timer, so frame time is shown, and it is capped by the screen refresh rate. Use Chrome or Edge with WebGPU for real GPU numbers.</p>}
        </>
      )}
    </div>
  );
}
