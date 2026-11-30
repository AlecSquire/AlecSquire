/**
 * Downloads the sounds this app uses from Moodist (https://github.com/remvze/moodist) into
 * ./sounds. Only the files referenced by src/catalog.ts are kept (~100 MB).
 *
 * Sound licences: CC0 or the Pixabay Content License (see sounds/LICENSES.md after running).
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { allSounds } from "../src/catalog.ts";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "sounds");
const sounds = allSounds().filter((s) => !s.file.startsWith("fx/")); // story one-shots ship in ./sfx
const missing = sounds.filter((s) => !existsSync(join(OUT, s.file)));
if (!missing.length) {
  console.log(`All ${sounds.length} sounds already in ./sounds`);
  process.exit(0);
}

const tmp = mkdtempSync(join(tmpdir(), "moodist-"));
try {
  console.log(`Fetching ${missing.length} sounds from Moodist…`);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: tmp, stdio: "inherit" });
  git("clone", "--depth", "1", "--filter=blob:none", "--sparse", "https://github.com/remvze/moodist.git", ".");
  git("sparse-checkout", "set", "--no-cone", ...missing.map((s) => `/public/sounds/${s.file}`));
  for (const s of missing) {
    const from = join(tmp, "public/sounds", s.file);
    if (!existsSync(from)) { console.warn(`  ! not in Moodist any more: ${s.file}`); continue; }
    mkdirSync(dirname(join(OUT, s.file)), { recursive: true });
    copyFileSync(from, join(OUT, s.file));
  }
  writeFileSync(join(OUT, "LICENSES.md"), [
    "# Sound licences",
    "",
    "These files come from Moodist (https://github.com/remvze/moodist, MIT-licensed code).",
    "Per Moodist's README, its sounds are licensed under either:",
    "",
    "- CC0 — https://creativecommons.org/publicdomain/zero/1.0/",
    "- Pixabay Content License — https://pixabay.com/service/license-summary/",
    "",
  ].join("\n"));
  console.log(`Done — ${sounds.length} sounds in ./sounds`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
