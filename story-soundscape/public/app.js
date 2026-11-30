import { Mixer } from "./mixer.js";

const $ = (s) => document.querySelector(s);
const ui = {
  start: $("#start"), status: $("#status"), heard: $("#heard"), interim: $("#interim"),
  layers: $("#layers"), insight: $("#insight"), volume: $("#volume"), speaker: $("#speaker"),
  form: $("#type"), test: $("#test"), text: $("#text"), reset: $("#reset"), error: $("#error"),
};

let mixer;
let ws;
let listening = false;
let recognition;
let wakeLock;

// --- WebSocket --------------------------------------------------------------------------------

function connect() {
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws.onopen = () => setStatus(listening ? "Listening…" : "Connected");
  ws.onclose = () => { setStatus("Disconnected — retrying…"); setTimeout(connect, 1500); };
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === "scene") {
      mixer?.apply(msg);
      renderInsight(msg.insight);
      renderLayers();
    } else if (msg.type === "heard") {
      addHeard(msg.text);
    } else if (msg.type === "error") {
      showError(msg.message);
    }
  };
}

const send = (msg) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));

// --- Speech recognition (done by the phone's browser) ------------------------------------------

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

function startRecognition() {
  if (!SR) { showError("This browser has no speech recognition — use Chrome on Android or Safari on iOS. You can still type below."); return; }
  recognition = new SR();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = navigator.language || "en-GB";
  recognition.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) send({ type: "text", text: r[0].transcript });
      else interim += r[0].transcript;
    }
    ui.interim.textContent = interim;
  };
  recognition.onerror = (e) => { if (e.error !== "no-speech" && e.error !== "aborted") showError(`Speech: ${e.error}`); };
  // Browsers stop recognition after a pause; keep it going while we're meant to be listening.
  recognition.onend = () => { if (listening) setTimeout(() => { try { recognition.start(); } catch {} }, 250); };
  recognition.start();
}

ui.start.onclick = async () => {
  mixer ??= new Mixer();
  mixer.setVolume(Number(ui.volume.value));
  mixer.setEnabled(ui.speaker.checked);
  await mixer.resume();
  listening = !listening;
  if (listening) {
    startRecognition();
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

ui.test.onclick = () => { mixer ??= new Mixer(); mixer.setVolume(Number(ui.volume.value)); mixer.testTone(); };
ui.volume.oninput = () => mixer?.setVolume(Number(ui.volume.value));
ui.speaker.onchange = () => mixer?.setEnabled(ui.speaker.checked);
ui.reset.onclick = () => { send({ type: "reset" }); ui.heard.replaceChildren(); ui.insight.replaceChildren(); };
ui.form.onsubmit = async (e) => {
  e.preventDefault();
  mixer ??= new Mixer();
  await mixer.resume();
  if (ui.text.value.trim()) send({ type: "text", text: ui.text.value.trim() });
  ui.text.value = "";
};

// --- Rendering --------------------------------------------------------------------------------

function setStatus(s) { ui.status.textContent = s; }
function showError(m) { ui.error.textContent = m; ui.error.hidden = false; setTimeout(() => (ui.error.hidden = true), 6000); }

function addHeard(text) {
  const p = document.createElement("p");
  p.textContent = text;
  ui.heard.append(p);
  while (ui.heard.children.length > 6) ui.heard.firstChild.remove();
  ui.interim.textContent = "";
}

const pretty = (id) => id.split("/").pop().replace(/-/g, " ");

function renderLayers() {
  const rows = (mixer?.active() ?? []).sort((a, b) => b.gain - a.gain);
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
  head.textContent = `${insight.model} · ${insight.latencyMs} ms · intensity ${insight.intensity.toFixed(1)}/4${insight.sceneShift > 0.6 ? " · scene change" : ""}`;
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
