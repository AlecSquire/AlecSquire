import { Mixer } from "./mixer.js";

const $ = (s) => document.querySelector(s);
const ui = {
  gate: $("#gate"), start: $("#start"), status: $("#status"), heard: $("#heard"), interim: $("#interim"),
  layers: $("#layers"), insight: $("#insight"), volume: $("#volume"), speaker: $("#speaker"),
  form: $("#type"), text: $("#text"), reset: $("#reset"), error: $("#error"), test: $("#test"),
  health: $("#health"),
};

let mixer;
let ws;
let listening = false;
let recognition;
let wakeLock;
let lastScene;
let recognitionRuns = 0;
window.debug = { get mixer() { return mixer; } }; // for poking at it from the browser console

// --- Sound gate -------------------------------------------------------------------------------
// Browsers keep a page silent until you tap it. Rather than hope the first tap lands on the right
// button, the page starts behind a full-screen "tap to turn on sound" gate.

function ensureMixer() {
  if (!mixer) {
    mixer = new Mixer();
    mixer.onError = showError;
    mixer.setVolume(Number(ui.volume.value));
    mixer.setEnabled(ui.speaker.checked);
  }
  return mixer;
}

ui.gate.onclick = async () => {
  ensureMixer();
  await mixer.resume();
  mixer.chime(); // you should hear two notes right now
  ui.gate.hidden = true;
  if (lastScene) mixer.apply(lastScene); // catch up with whatever is already playing
};

// --- WebSocket --------------------------------------------------------------------------------

function connect() {
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws.onopen = () => setStatus(listening ? "Listening…" : "Connected");
  ws.onclose = () => { setStatus("Disconnected — retrying…"); setTimeout(connect, 1500); };
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === "scene") {
      lastScene = msg;
      mixer?.apply(msg);
      renderInsight(msg.insight);
      renderLayers();
    } else if (msg.type === "heard") {
      addHeard(msg.text);
    } else if (msg.type === "error") {
      showError(`Server: ${msg.message}`);
      checkHealth();
    }
  };
}

const send = (msg) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));

// --- Health: ask the server what's set up, and say plainly what's missing ----------------------

async function checkHealth() {
  const problems = [];
  try {
    const h = await (await fetch("/api/status", { cache: "no-store" })).json();
    if (h.sounds.present === 0) problems.push(`No sound files on the computer. Run "npm run sounds", then restart npm start.`);
    else if (h.sounds.present < h.sounds.expected) problems.push(`Only ${h.sounds.present} of ${h.sounds.expected} sounds downloaded. Run "npm run sounds" again.`);
    if (h.mock) problems.push("Mock mode: a keyword matcher is choosing sounds, not Jev.");
    if (h.lastError) problems.push(`Last Jev call failed: ${h.lastError}`);
    const ok = document.createElement("div");
    ok.textContent = `${h.sounds.present}/${h.sounds.expected} sounds · ${h.mock ? "mock" : "Jev"}${h.lastJevMs != null ? ` · last call ${h.lastJevMs} ms` : ""} · ${h.clients} device(s) connected`;
    ui.health.replaceChildren(ok, ...problems.map((p) => {
      const d = document.createElement("div");
      d.className = "problem";
      d.textContent = `⚠ ${p}`;
      return d;
    }));
  } catch {
    ui.health.innerHTML = `<div class="problem">⚠ Can't reach the server. Is npm start still running?</div>`;
  }
}

// --- Speech recognition (done by the browser) --------------------------------------------------

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

function startRecognition() {
  if (!SR) { showError("This browser has no speech recognition — use Chrome on a laptop/Android or Safari on iPhone. You can still type below."); return false; }
  recognition = new SR();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = navigator.language || "en-GB";
  // Each recognition run numbers its results from 0, so tag them with the run to keep ids unique.
  const run = ++recognitionRuns;
  recognition.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      const id = `${run}-${i}`;
      // Send in-progress words too: the server calls Jev every few words instead of waiting
      // a second or two for the browser to finalise the sentence.
      if (r.isFinal) send({ type: "text", id, text: r[0].transcript });
      else { send({ type: "partial", id, text: r[0].transcript }); interim += r[0].transcript; }
    }
    ui.interim.textContent = interim;
  };
  recognition.onerror = (e) => {
    if (e.error === "not-allowed") showError("Microphone blocked. Allow the mic for this site in the browser settings, then reload.");
    else if (e.error !== "no-speech" && e.error !== "aborted") showError(`Speech: ${e.error}`);
  };
  // Browsers stop recognition after a pause; keep it going while we're meant to be listening.
  recognition.onend = () => { if (listening) setTimeout(() => { if (listening) startRecognition(); }, 250); };
  recognition.start();
  return true;
}

ui.start.onclick = async () => {
  ensureMixer();
  await mixer.resume();
  listening = !listening;
  if (listening) {
    if (!startRecognition()) { listening = false; return; }
    try { wakeLock = await navigator.wakeLock?.request("screen"); } catch {}
    ui.start.textContent = "Stop listening";
    ui.start.classList.add("on");
    setStatus("Listening…");
  } else {
    recognition?.stop();
    wakeLock?.release();
    ui.start.textContent = "Start listening";
    ui.start.classList.remove("on");
    setStatus("Paused");
  }
};

// --- Controls ---------------------------------------------------------------------------------

ui.test.onclick = async () => {
  ensureMixer();
  const problem = await mixer.testTone();
  if (problem) showError(problem);
};
ui.volume.oninput = () => mixer?.setVolume(Number(ui.volume.value));
ui.speaker.onchange = () => mixer?.setEnabled(ui.speaker.checked);
ui.reset.onclick = () => { send({ type: "reset" }); ui.heard.replaceChildren(); ui.insight.replaceChildren(); };
ui.form.onsubmit = async (e) => {
  e.preventDefault();
  ensureMixer();
  await mixer.resume();
  if (ui.text.value.trim()) send({ type: "text", text: ui.text.value.trim() });
  ui.text.value = "";
};

// --- Rendering --------------------------------------------------------------------------------

function setStatus(s) { ui.status.textContent = s; }
let errorTimer;
function showError(m) {
  ui.error.textContent = m;
  ui.error.hidden = false;
  clearTimeout(errorTimer);
  errorTimer = setTimeout(() => (ui.error.hidden = true), 10000);
}

function addHeard(text) {
  const p = document.createElement("p");
  p.textContent = text;
  ui.heard.append(p);
  while (ui.heard.children.length > 6) ui.heard.firstChild.remove();
  ui.interim.textContent = "";
}

const pretty = (id) => id.split("/").pop().replace(/-/g, " ");

function renderLayers() {
  const rows = (mixer ? mixer.active() : (lastScene?.layers ?? []).map((l) => ({ ...l, loading: false }))).sort((a, b) => b.gain - a.gain);
  ui.layers.replaceChildren(...rows.map(({ id, gain, loading }) => {
    const li = document.createElement("li");
    li.innerHTML = `<span></span><meter min="0" max="1"></meter>`;
    li.firstChild.textContent = pretty(id) + (loading ? " …" : "");
    li.lastChild.value = gain;
    return li;
  }));
  if (!rows.length) ui.layers.innerHTML = `<li class="empty">Silence — start reading</li>`;
}

function renderInsight(insight) {
  if (!insight) { ui.insight.replaceChildren(); return; }
  const head = document.createElement("div");
  head.className = "meta";
  const waited = insight.waitMs != null ? `words waited ${insight.waitMs} ms · ` : "";
  head.textContent = `${waited}Jev ${insight.latencyMs} ms · ${insight.model} · intensity ${insight.intensity.toFixed(1)}/4${insight.sceneShift > 0.6 ? " · scene change" : ""}`;
  const chips = insight.picks
    .filter((p) => p.answer !== "none")
    .map((p) => {
      const c = document.createElement("span");
      c.className = "chip";
      c.textContent = `${p.question}: ${p.answer} ${Math.round(p.p * 100)}%`;
      return c;
    });
  ui.insight.replaceChildren(head, ...chips);
}

renderLayers();
setInterval(renderLayers, 1000); // picks up layers that finished loading
connect();
checkHealth();
setInterval(checkHealth, 5000);
