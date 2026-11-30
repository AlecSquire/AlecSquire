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
    /** Called with a message when something stops sound from playing (e.g. a file won't load). */
    this.onError = () => {};
  }

  /** A short two-note chime made in code — proves the speaker works without any sound files. */
  chime() {
    const t = this.ctx.currentTime;
    [660, 880].forEach((freq, i) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.frequency.value = freq;
      g.gain.setValueAtTime(0, t + i * 0.18);
      g.gain.linearRampToValueAtTime(0.3, t + i * 0.18 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.18 + 0.5);
      osc.connect(g).connect(this.ctx.destination);
      osc.start(t + i * 0.18);
      osc.stop(t + i * 0.18 + 0.55);
    });
  }

  /**
   * Call from a tap/click. Besides resuming the AudioContext this works around two iOS habits:
   *  - Web Audio obeys the ring/silent switch. A looping silent <audio> element moves Safari into
   *    the "playback" audio session, which ignores the switch, like a video would.
   *  - Starting the mic can suspend or "interrupt" the context; resume it whenever that happens.
   */
  resume() {
    if (!this.keepAlive) {
      this.keepAlive = new Audio(silentWav());
      this.keepAlive.loop = true;
      this.keepAlive.setAttribute("playsinline", "");
      this.keepAlive.play().catch(() => {});
      this.ctx.onstatechange = () => { if (this.ctx.state !== "running") this.ctx.resume().catch(() => {}); };
    }
    return this.ctx.resume();
  }

  /** Chime (speaker check), then a few seconds of waves (sound-file check). Resolves to an error message or null. */
  async testTone() {
    await this.resume();
    this.chime();
    try {
      await this.buffer("nature/waves.mp3");
    } catch (err) {
      return `Speaker OK, but sound files won't load (${err.message}). Run "npm run sounds" on the computer, then restart npm start.`;
    }
    setTimeout(() => this.#accent({ file: "nature/waves.mp3", gain: 0.8, durationMs: 3000 }), 700);
    return null;
  }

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
      p.catch((err) => {
        this.buffers.delete(file); // allow a retry next scene
        this.onError(`Couldn't load sound ${file} (${err.message}). Run "npm run sounds" on the computer.`);
      });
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
      // Fast in, slow out: arriving sounds should land with the words (~1.5 s), leaving ones drift.
      voice.tau = layer.gain > voice.target ? Math.min(tau, 0.35) : tau;
      voice.target = layer.gain;
      if (voice.source) this.#glide(voice);
      // Outdoor sound heard from indoors: roll off the highs, like hearing it through a wall.
      voice.filter.frequency.setTargetAtTime(layer.muffled ? 700 : 20000, now, tau);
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
    const filter = this.ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = layer.muffled ? 700 : 20000;
    filter.connect(gain).connect(this.master);
    // target starts at 0 so apply() sees it rising and uses the fast attack.
    const voice = { gain, filter, source: null, target: 0, tau: 0.35, stopTimer: undefined };
    this.voices.set(layer.id, voice);
    this.buffer(layer.file).then((buf) => {
      if (this.voices.get(layer.id) !== voice) return; // stopped before it loaded
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.connect(filter);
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
    voice.filter.disconnect();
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
    // A one-shot shorter than its slot plays to its natural end; a slice of a long recording fades.
    const fadeOut = dur >= buf.duration - 0.01 ? 0.03 : Math.min(1.5, dur / 3);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.25);
    g.gain.setValueAtTime(gain, t + dur - fadeOut);
    g.gain.linearRampToValueAtTime(0, t + dur);
    src.start(t, offset, dur);
    src.onended = () => g.disconnect();
  }
}

/** A one-second silent WAV as a data URI. */
function silentWav() {
  const rate = 8000, n = rate, buf = new DataView(new ArrayBuffer(44 + n));
  const str = (o, t) => [...t].forEach((c, i) => buf.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); buf.setUint32(4, 36 + n, true); str(8, "WAVEfmt "); buf.setUint32(16, 16, true);
  buf.setUint16(20, 1, true); buf.setUint16(22, 1, true); buf.setUint32(24, rate, true); buf.setUint32(28, rate, true);
  buf.setUint16(32, 1, true); buf.setUint16(34, 8, true); str(36, "data"); buf.setUint32(40, n, true);
  for (let i = 0; i < n; i++) buf.setUint8(44 + i, 128); // 8-bit silence is 128
  let bin = ""; new Uint8Array(buf.buffer).forEach((b) => (bin += String.fromCharCode(b)));
  return `data:audio/wav;base64,${btoa(bin)}`;
}
