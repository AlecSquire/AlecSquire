// Web Audio mixer. Renders `scene` messages: looping layers glide to their target gains, layers
// that disappear fade out and are stopped, accents play once and fade away.
//
// The ESP32 firmware will implement this same behaviour (see docs/esp32.md), so keep it simple.

export class Mixer {
  constructor() {
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.8;
    // Gentle limiter so stacked layers + a thunder clap don't clip.
    const limiter = this.ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.knee.value = 6;
    limiter.ratio.value = 8;
    this.master.connect(limiter).connect(this.ctx.destination);
    this.userVolume = 0.8;
    this.sceneMaster = 0.8;
    this.buffers = new Map(); // file -> Promise<AudioBuffer>
    this.voices = new Map(); // id -> { gain, source, target, stopTimer }
    this.enabled = true;
  }

  resume() { return this.ctx.resume(); }

  setVolume(v) {
    this.userVolume = v;
    this.master.gain.setTargetAtTime(v * this.sceneMaster, this.ctx.currentTime, 0.1);
  }

  setEnabled(on) {
    this.enabled = on;
    if (!on) this.apply({ fadeMs: 800, master: this.sceneMaster, layers: [], accents: [] });
  }

  buffer(file) {
    if (!this.buffers.has(file)) {
      const p = fetch(`/sounds/${file}`)
        .then((r) => { if (!r.ok) throw new Error(`${file}: ${r.status}`); return r.arrayBuffer(); })
        .then((b) => this.ctx.decodeAudioData(b));
      p.catch(() => this.buffers.delete(file)); // allow a retry next scene
      this.buffers.set(file, p);
    }
    return this.buffers.get(file);
  }

  apply(scene) {
    if (!this.enabled && scene.layers.length) return;
    const now = this.ctx.currentTime;
    const tau = Math.max(0.05, scene.fadeMs / 1000 / 4); // setTargetAtTime reaches ~98% after 4τ
    this.sceneMaster = scene.master ?? this.sceneMaster;
    this.master.gain.setTargetAtTime(this.userVolume * this.sceneMaster, now, 1.5);

    const wanted = new Set();
    for (const layer of scene.layers) {
      wanted.add(layer.id);
      const voice = this.voices.get(layer.id) ?? this.#startLoop(layer);
      clearTimeout(voice.stopTimer);
      voice.stopTimer = undefined;
      voice.target = layer.gain;
      voice.tau = tau;
      if (voice.source) this.#glide(voice);
    }
    for (const [id, voice] of this.voices) {
      if (wanted.has(id)) continue;
      voice.target = 0;
      voice.tau = tau;
      if (voice.source) this.#glide(voice);
      voice.stopTimer ??= setTimeout(() => this.#stop(id), scene.fadeMs * 1.5 + 200);
    }
    for (const accent of scene.accents ?? []) this.#accent(accent);
  }

  /** Ids currently audible, with their target gains — for the UI. */
  active() {
    return [...this.voices].filter(([, v]) => v.target > 0).map(([id, v]) => ({ id, gain: v.target, loading: !v.source }));
  }

  #glide(voice) {
    const g = voice.gain.gain;
    const now = this.ctx.currentTime;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.setTargetAtTime(voice.target, now, voice.tau);
  }

  #startLoop(layer) {
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    gain.connect(this.master);
    const voice = { gain, source: null, target: layer.gain, tau: 1, stopTimer: undefined };
    this.voices.set(layer.id, voice);
    this.buffer(layer.file).then((buf) => {
      if (this.voices.get(layer.id) !== voice) return; // stopped before it loaded
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.connect(gain);
      src.start(0, Math.random() * buf.duration); // random offset so repeats don't sound identical
      voice.source = src;
      this.#glide(voice);
    }, (err) => console.warn("could not load", layer.file, err));
    return voice;
  }

  #stop(id) {
    const voice = this.voices.get(id);
    if (!voice || voice.target > 0) return;
    try { voice.source?.stop(); } catch {}
    voice.gain.disconnect();
    this.voices.delete(id);
  }

  async #accent({ file, gain, durationMs }) {
    if (!this.enabled) return;
    let buf;
    try { buf = await this.buffer(file); } catch { return; }
    const dur = Math.min(durationMs / 1000, buf.duration);
    const offset = Math.random() * Math.max(0, buf.duration - dur);
    const g = this.ctx.createGain();
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(g).connect(this.master);
    const t = this.ctx.currentTime;
    const fadeOut = Math.min(1.5, dur / 3);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.25);
    g.gain.setValueAtTime(gain, t + dur - fadeOut);
    g.gain.linearRampToValueAtTime(0, t + dur);
    src.start(t, offset, dur);
    src.onended = () => g.disconnect();
  }
}
