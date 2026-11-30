/**
 * `npm run doctor` — checks everything the app needs on this computer and says how to fix
 * whatever is wrong. Run it whenever something doesn't work.
 */
import { existsSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { noul, TypeSafeClient } from "@typesafe-ai/sdk";
import { allSounds, soundPath } from "../src/catalog.ts";
import { ENV_FILE, loadEnv, ROOT } from "../src/env.ts";

let failures = 0;
const ok = (msg: string) => console.log(`  ✓ ${msg}`);
const bad = (msg: string, fix: string) => { failures++; console.log(`  ✗ ${msg}\n      → ${fix}`); };

console.log("\nStory Soundscape — checking this computer\n");

// Node
const [major, minor] = process.versions.node.split(".").map(Number) as [number, number];
if (major > 22 || (major === 22 && minor >= 15)) ok(`Node ${process.versions.node}`);
else bad(`Node ${process.versions.node} is too old`, "Install the current LTS from https://nodejs.org, then reopen the terminal.");

// Dependencies
if (existsSync(join(ROOT, "node_modules", "@typesafe-ai", "sdk"))) ok("dependencies installed");
else bad("dependencies not installed", "Run: npm install");

// Sounds
const sounds = allSounds();
const missing = sounds.filter((s) => !existsSync(soundPath(ROOT, s.file)));
if (!missing.length) ok(`all ${sounds.length} sound files present`);
else bad(`${missing.length} of ${sounds.length} sound files missing (e.g. sounds/${missing[0]!.file})`, "Run: npm run sounds");

// API key
if (!existsSync(ENV_FILE)) {
  bad("no .env file", `Create ${ENV_FILE} containing: TYPESAFE_API_KEY=your-key`);
} else {
  const raw = readFileSync(ENV_FILE, "utf8");
  if (raw.startsWith("﻿")) console.log("  · .env starts with a BOM (Windows editors do this) — handled, but worth knowing");
  loadEnv();
  const key = process.env.TYPESAFE_API_KEY;
  if (!key) bad(".env has no TYPESAFE_API_KEY", "Put this line in .env: TYPESAFE_API_KEY=your-key");
  else {
    ok(`API key found (${key.slice(0, 7)}…${key.slice(-4)})`);
    // Real Jev call
    try {
      const started = performance.now();
      const client = new TypeSafeClient({ timeout: 10000, retry: { maxRetries: 0 } });
      const res = await client.systemOne({
        state: "Rain hammered on the roof.",
        questions: { raining: noul("Is it raining?") },
      });
      ok(`Jev answered in ${Math.round(performance.now() - started)} ms (${res.model}, raining: ${Math.round(res.answers.raining.noul * 100)}%)`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = (err as { status?: number }).status;
      if (status === 401 || status === 403) bad(`Jev rejected the key (${status})`, "The key is wrong, revoked or out of credit — make a new one at typesafe.ai and update .env.");
      else bad(`couldn't reach Jev: ${msg}`, "Check the internet connection; a VPN or company firewall may block api.typesafe.ai.");
    }
  }
}

// Network addresses for the phone
const ips = Object.entries(networkInterfaces())
  .flatMap(([name, list]) => (list ?? []).filter((i) => i.family === "IPv4" && !i.internal).map((i) => ({ name, ip: i.address })));
const likelyWifi = ips.filter(({ name, ip }) => /wi-?fi|wlan|wireless|en0/i.test(name) || ip.startsWith("192.168."));
console.log("\n  Phone address (same Wi-Fi):");
for (const { name, ip } of likelyWifi.length ? likelyWifi : ips) console.log(`    https://${ip}:8443    (${name})`);
if (process.platform === "win32")
  console.log("    If the phone can't load it: set the Wi-Fi to a Private network and allow Node through Windows Firewall.");

console.log(failures ? `\n${failures} problem(s) — fix the ✗ lines above, then run npm run doctor again.\n` : "\nAll good. Run: npm start  →  open http://localhost:8080 and tap the screen.\n");
process.exit(failures ? 1 : 0);
