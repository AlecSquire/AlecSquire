/**
 * Local server.
 *
 *   phone browser ──(speech-to-text in browser, sends text)──┐
 *   ESP32 ──────────(raw PCM audio → whisper.cpp → text)─────┤
 *                                                            ▼
 *                                         Narration chunker → Director → Jev
 *                                                            │
 *   every connected client ◄──────── scene (target gains + accents) ◄─┘
 *
 * Any client can be the mic, the speaker, or both: e.g. read into your phone and play the sound
 * from a laptop, or (later) let the ESP32 do both.
 *
 * HTTP  :8080  — localhost and the ESP32 (plain ws://)
 * HTTPS :8443  — the phone on your LAN (browsers only allow the microphone over HTTPS)
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, createReadStream, statSync } from "node:fs";
import { createServer as createHttp, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttps } from "node:https";
import { networkInterfaces } from "node:os";
import { extname, join, normalize } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { generate } from "selfsigned";
import { Director, type Scene } from "./director.ts";
import { jevJudge, mockJudge } from "./judges.ts";
import { allSounds, soundPath } from "./catalog.ts";
import { loadEnv, ROOT } from "./env.ts";

loadEnv();
import { WhisperTranscriber } from "./transcriber.ts";

const HTTP_PORT = Number(process.env.PORT ?? 8080);
const HTTPS_PORT = Number(process.env.HTTPS_PORT ?? 8443);
const MOCK = process.argv.includes("--mock");

if (!MOCK && !process.env.TYPESAFE_API_KEY) {
  console.error("TYPESAFE_API_KEY is not set. Put it in .env (see .env.example), or run `npm run mock` to test without Jev.");
  process.exit(1);
}
{
  const missing = allSounds().filter((s) => !existsSync(soundPath(ROOT, s.file))).length;
  if (missing) console.warn(`⚠  ${missing} sound files are missing — run \`npm run sounds\`, then restart.`);
}

const director = new Director(MOCK ? mockJudge : jevJudge());
if (MOCK) console.warn("⚠  MOCK MODE: a keyword matcher is choosing sounds, not Jev.");

// ---------------------------------------------------------------------------------------------
// Narration chunking.
//
// Speed matters more than tidy sentences: browsers take a second or two to "finalise" speech, and
// Jev answers in ~100 ms, so waiting for whole sentences is what made it feel slow. We feed Jev the
// in-progress words every few words, and whatever's left when the sentence is finalised.
// ---------------------------------------------------------------------------------------------

const MIN_WORDS = 3; // send as soon as there's this much new narration…
const IDLE_FLUSH_MS = 600; // …or when the speaker pauses this long
const PARTIAL_STEP = 3; // in-progress speech: call Jev every this many new words
let pending = "";
let pendingSince = 0;
let idleTimer: NodeJS.Timeout | undefined;
let inFlight = false;
let lastScene: Scene | undefined;
let lastError: string | null = null;
let lastJevMs: number | null = null;

/** Words of each in-progress utterance already sent to Jev, so finals only add what's new. */
const sentWords = new Map<string, number>();
const words = (t: string) => t.trim().split(/\s+/).filter(Boolean);

function onPartial(id: string, text: string) {
  const w = words(text);
  const sent = sentWords.get(id) ?? 0;
  if (w.length - sent < PARTIAL_STEP) return;
  sentWords.set(id, w.length);
  queue(w.slice(sent).join(" "));
}

/** A finished piece of narration. `id` ties it to earlier partials (the phone); none for the ESP32. */
function addNarration(text: string, id?: string) {
  text = text.trim();
  if (!text) return;
  console.log(`heard: ${text}`);
  broadcast({ type: "heard", text });
  const w = words(text);
  const sent = id ? sentWords.get(id) ?? 0 : 0;
  if (id) sentWords.delete(id);
  if (w.length > sent) queue(w.slice(sent).join(" "));
}

function queue(text: string) {
  if (!pending) pendingSince = Date.now();
  pending = `${pending} ${text}`.trim();
  clearTimeout(idleTimer);
  if (words(pending).length >= MIN_WORDS) void flush();
  else idleTimer = setTimeout(() => void flush(), IDLE_FLUSH_MS);
}

async function flush() {
  if (inFlight || !pending) return; // the next flush picks up whatever accumulated meanwhile
  const passage = pending;
  const waitMs = Date.now() - pendingSince;
  pending = "";
  inFlight = true;
  try {
    lastScene = await director.update(passage);
    lastScene.insight.waitMs = waitMs;
    lastError = null;
    const { insight } = lastScene;
    lastJevMs = insight.latencyMs;
    console.log(`[jev ${insight.latencyMs}ms, waited ${waitMs}ms for words] "${passage}" → ${insight.picks.map((p) => `${p.question}=${p.answer}(${p.p.toFixed(2)})`).join(" ")}`);
    broadcast(lastScene);
  } catch (err) {
    console.error("director failed:", err);
    lastError = err instanceof Error ? err.message : String(err);
    broadcast({ type: "error", message: lastError });
  } finally {
    inFlight = false;
    if (pending) void flush();
  }
}

// While someone's connected, keep the Jev connection warm so pauses in reading don't cost a handshake.
setInterval(() => {
  if (clients.size && !inFlight) void director.warm();
}, 3000);

// Let moment sounds (kettle, siren…) expire even when nobody is reading.
setInterval(() => {
  if (inFlight) return;
  const scene = director.tick();
  if (scene) {
    lastScene = scene;
    console.log(`[expire] now playing: ${scene.layers.map((l) => l.id).join(", ") || "silence"}`);
    broadcast(scene);
  }
}, 3000);

// ---------------------------------------------------------------------------------------------
// WebSocket protocol (docs/protocol.md)
// ---------------------------------------------------------------------------------------------

const clients = new Set<WebSocket>();
function broadcast(msg: object) {
  const data = JSON.stringify(msg);
  for (const c of clients) if (c.readyState === c.OPEN) c.send(data);
}

const whisperUrl = process.env.WHISPER_URL;

function onConnection(ws: WebSocket, req: IncomingMessage) {
  clients.add(ws);
  const who = req.socket.remoteAddress;
  console.log(`+ client ${who} (${clients.size} connected)`);
  if (lastScene) ws.send(JSON.stringify(lastScene));

  // Binary frames = 16 kHz mono 16-bit PCM from a device without its own speech-to-text.
  let transcriber: WhisperTranscriber | undefined;
  let warnedNoWhisper = false;

  ws.on("message", (data, isBinary) => {
    if (isBinary) {
      if (!whisperUrl) {
        if (!warnedNoWhisper) ws.send(JSON.stringify({ type: "error", message: "Server has no WHISPER_URL for audio input — set it, or set MIC_ENABLED 0 on the box." }));
        warnedNoWhisper = true;
        return;
      }
      transcriber ??= new WhisperTranscriber(whisperUrl, addNarration);
      transcriber.push(data as Buffer);
      return;
    }
    let msg: { type?: string; text?: string; id?: string };
    try { msg = JSON.parse(String(data)); } catch { return; }
    if (msg.type === "text" && typeof msg.text === "string") addNarration(msg.text, msg.id);
    else if (msg.type === "partial" && typeof msg.text === "string" && typeof msg.id === "string") onPartial(msg.id, msg.text);
    else if (msg.type === "reset") {
      director.reset();
      pending = "";
      sentWords.clear();
      lastScene = undefined;
      broadcast({ type: "scene", seq: 0, fadeMs: 2000, master: 0.8, layers: [], accents: [], insight: null });
    }
  });
  ws.on("close", () => {
    clients.delete(ws);
    void transcriber?.close();
    console.log(`- client ${who} (${clients.size} connected)`);
  });
}

// ---------------------------------------------------------------------------------------------
// Static files
// ---------------------------------------------------------------------------------------------

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".json": "application/json", ".svg": "image/svg+xml",
};

const expectedSounds = allSounds();
function status() {
  const present = expectedSounds.filter((s) => existsSync(soundPath(ROOT, s.file))).length;
  return { mock: MOCK, sounds: { expected: expectedSounds.length, present }, clients: clients.size, lastError, lastJevMs };
}

function serveStatic(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname === "/api/status") {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(status()));
    return;
  }
  let path = decodeURIComponent(url.pathname);
  if (path === "/") path = "/index.html";
  const isCc0 = path.startsWith("/sounds/cc0/");
  const base = isCc0 ? join(ROOT, "sfx") : path.startsWith("/sounds/") ? ROOT : join(ROOT, "public");
  const file = normalize(join(base, isCc0 ? path.slice("/sounds/cc0/".length) : path));
  if (!file.startsWith(base) || !existsSync(file) || !statSync(file).isFile()) {
    if (path.startsWith("/sounds/")) console.warn(`missing sound file: ${path} — run \`npm run sounds\``);
    res.writeHead(404).end("not found");
    return;
  }
  res.writeHead(200, {
    "content-type": TYPES[extname(file)] ?? "application/octet-stream",
    "cache-control": path.startsWith("/sounds/") ? "max-age=86400" : "no-cache",
  });
  createReadStream(file).pipe(res);
}

async function certs() {
  const dir = join(ROOT, ".certs");
  const key = join(dir, "key.pem"), cert = join(dir, "cert.pem");
  if (!existsSync(cert)) {
    mkdirSync(dir, { recursive: true });
    const pems = await generate([{ name: "commonName", value: "story-soundscape.local" }], { keySize: 2048, algorithm: "sha256" });
    writeFileSync(key, pems.private);
    writeFileSync(cert, pems.cert);
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

const http = createHttp(serveStatic);
const https = createHttps(await certs(), serveStatic);
for (const server of [http, https]) {
  const wss = new WebSocketServer({ server, path: "/ws" });
  wss.on("connection", onConnection);
}
http.listen(HTTP_PORT);
https.listen(HTTPS_PORT);

const lan = Object.values(networkInterfaces()).flat().filter((i) => i && i.family === "IPv4" && !i.internal).map((i) => i!.address);
console.log(`\nStory Soundscape ${MOCK ? "(mock)" : "(Jev)"}`);
console.log(`  this computer:  http://localhost:${HTTP_PORT}`);
for (const ip of lan) console.log(`  your phone:     https://${ip}:${HTTPS_PORT}   (accept the certificate warning once)`);
for (const ip of lan) console.log(`  ESP32:          ws://${ip}:${HTTP_PORT}/ws`);
console.log("");
