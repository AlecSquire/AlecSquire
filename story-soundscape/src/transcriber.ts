/**
 * Speech-to-text for devices that stream raw audio (the ESP32). The phone doesn't use this — its
 * browser does speech recognition itself and sends text.
 *
 * Uses a local whisper.cpp server (https://github.com/ggml-org/whisper.cpp, `whisper-server`),
 * so nothing leaves your machine except the text sent to Jev:
 *
 *   whisper-server -m models/ggml-base.en.bin --port 8178
 *   WHISPER_URL=http://127.0.0.1:8178/inference npm start
 *
 * Audio arrives as 16 kHz mono signed 16-bit little-endian PCM. We cut it into utterances on
 * short silences (simple energy gate), wrap each as a WAV and post it to whisper.
 */

const SAMPLE_RATE = 16_000;
const FRAME = 320; // 20 ms
// The box hears its own speaker, so the gate may need raising: SILENCE_RMS=1200 npm start
const SILENCE_RMS = Number(process.env.SILENCE_RMS ?? 500);
const END_SILENCE_MS = 600;
const MAX_UTTERANCE_MS = 12_000;
const MIN_UTTERANCE_MS = 500;

export class WhisperTranscriber {
  #frames: Int16Array[] = [];
  #carry = Buffer.alloc(0);
  #silentMs = 0;
  #voiced = false;
  #queue = Promise.resolve();

  constructor(private readonly url: string, private readonly onText: (text: string) => void) {}

  push(chunk: Buffer) {
    let buf = Buffer.concat([this.#carry, chunk]);
    const bytes = FRAME * 2;
    while (buf.length >= bytes) {
      const frame = new Int16Array(FRAME);
      for (let i = 0; i < FRAME; i++) frame[i] = buf.readInt16LE(i * 2);
      buf = buf.subarray(bytes);
      this.#frame(frame);
    }
    this.#carry = Buffer.from(buf);
  }

  #frame(frame: Int16Array) {
    let sum = 0;
    for (const s of frame) sum += s * s;
    const loud = Math.sqrt(sum / frame.length) > SILENCE_RMS;
    if (loud) this.#voiced = true;
    if (!this.#voiced) return; // skip leading silence
    this.#frames.push(frame);
    this.#silentMs = loud ? 0 : this.#silentMs + 20;
    const ms = this.#frames.length * 20;
    if (this.#silentMs >= END_SILENCE_MS || ms >= MAX_UTTERANCE_MS) this.#cut();
  }

  #cut() {
    const frames = this.#frames;
    this.#frames = [];
    this.#voiced = false;
    this.#silentMs = 0;
    if (frames.length * 20 < MIN_UTTERANCE_MS) return;
    const wav = toWav(frames);
    // Keep utterances in order even if whisper is slow.
    this.#queue = this.#queue.then(() => this.#transcribe(wav)).catch((err) => console.error("whisper failed:", err));
  }

  async #transcribe(wav: Buffer<ArrayBuffer>) {
    const form = new FormData();
    form.set("file", new Blob([wav], { type: "audio/wav" }), "utterance.wav");
    form.set("response_format", "json");
    const res = await fetch(this.url, { method: "POST", body: form });
    if (!res.ok) throw new Error(`whisper ${res.status}: ${await res.text()}`);
    const { text } = (await res.json()) as { text?: string };
    const clean = (text ?? "").replace(/\[[^\]]*\]|\([^)]*\)/g, "").trim(); // drop [BLANK_AUDIO] etc.
    if (clean) this.onText(clean);
  }

  async close() {
    if (this.#frames.length) this.#cut();
    await this.#queue;
  }
}

function toWav(frames: Int16Array[]): Buffer<ArrayBuffer> {
  const samples = frames.length * FRAME;
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + samples * 2, 4); buf.write("WAVE", 8);
  buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24); buf.writeUInt32LE(SAMPLE_RATE * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(samples * 2, 40);
  let o = 44;
  for (const f of frames) for (const s of f) { buf.writeInt16LE(s, o); o += 2; }
  return buf;
}
