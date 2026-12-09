/**
 * Ambient soundscape synthesised in Web Audio (no audio files to download):
 * wind (filtered brown noise with slow gusts), water (band-passed noise), and sparse bird calls.
 */
export class Ambience {
  private ctx?: AudioContext;
  private master?: GainNode;
  private windGain?: GainNode;
  private waterGain?: GainNode;
  private birdTimer?: number;
  birds = 1;
  enabled = false;

  private noise(ctx: AudioContext, brown: boolean) {
    const len = ctx.sampleRate * 4;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (brown) { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; } else d[i] = w;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf; src.loop = true; src.start();
    return src;
  }

  start() {
    if (this.ctx) { this.ctx.resume(); this.enabled = true; this.fade(0.9); return; }
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain(); this.master.gain.value = 0; this.master.connect(ctx.destination);
    // Wind
    this.windGain = ctx.createGain(); this.windGain.gain.value = 0.5;
    const wf = ctx.createBiquadFilter(); wf.type = 'lowpass'; wf.frequency.value = 500;
    this.noise(ctx, true).connect(wf).connect(this.windGain).connect(this.master);
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain(); lfoGain.gain.value = 260;
    lfo.connect(lfoGain).connect(wf.frequency); lfo.start();
    // Water
    this.waterGain = ctx.createGain(); this.waterGain.gain.value = 0.15;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1400; bp.Q.value = 0.6;
    this.noise(ctx, false).connect(bp).connect(this.waterGain).connect(this.master);
    this.enabled = true;
    this.fade(0.9);
    this.scheduleBird();
  }

  private scheduleBird() {
    const ctx = this.ctx!;
    this.birdTimer = window.setTimeout(() => {
      if (this.enabled && this.birds > 0.05) {
        const t = ctx.currentTime;
        const calls = 2 + Math.floor(Math.random() * 4);
        const base = 2200 + Math.random() * 1800;
        for (let i = 0; i < calls; i++) {
          const o = ctx.createOscillator(), g = ctx.createGain();
          const s = t + i * 0.13;
          o.frequency.setValueAtTime(base, s);
          o.frequency.exponentialRampToValueAtTime(base * (1.3 + Math.random() * 0.4), s + 0.07);
          g.gain.setValueAtTime(0, s);
          g.gain.linearRampToValueAtTime(0.05 * this.birds, s + 0.01);
          g.gain.exponentialRampToValueAtTime(0.0001, s + 0.1);
          o.connect(g).connect(this.master!); o.start(s); o.stop(s + 0.12);
        }
      }
      this.scheduleBird();
    }, 2500 + Math.random() * 6000);
  }

  private fade(v: number) {
    if (!this.ctx || !this.master) return;
    this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.6);
  }

  stop() { this.enabled = false; this.fade(0); }

  /** water 0..1: proximity to the pool; night 0..1 quietens the birds. */
  mix(water: number, night: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.waterGain!.gain.setTargetAtTime(0.06 + water * 0.4, t, 0.8);
    this.windGain!.gain.setTargetAtTime(0.5 - night * 0.2, t, 0.8);
    this.birds = 1 - night;
  }

  dispose() { clearTimeout(this.birdTimer); this.ctx?.close(); }
}
