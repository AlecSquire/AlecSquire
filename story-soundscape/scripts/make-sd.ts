/**
 * Builds the SD-card folder for the ESP32 box: every catalog sound as a 22.05 kHz mono 16-bit
 * WAV (the format the firmware mixes without decoding). Needs ffmpeg and `npm run sounds` first.
 *
 *   npm run sounds:sd            -> ./sd-card/sounds/...   (copy the `sounds` folder to the card root)
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { allSounds, soundPath } from "../src/catalog.ts";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "sd-card", "sounds");
let made = 0, bytes = 0;
for (const s of allSounds()) {
  const src = soundPath(ROOT, s.file);
  const dst = join(OUT, s.file.replace(/\.[^.]+$/, ".wav"));
  if (!existsSync(src)) { console.warn(`  ! missing ${s.file} — run \`npm run sounds\``); continue; }
  if (!existsSync(dst)) {
    mkdirSync(dirname(dst), { recursive: true });
    // -map_metadata -1 + bitexact: plain RIFF/fmt/data, no LIST chunk surprises.
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", src, "-ac", "1", "-ar", "22050", "-sample_fmt", "s16",
      "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact", dst]);
    made++;
  }
  bytes += statSync(dst).size;
}
console.log(`${made} converted, ${(bytes / 1e6).toFixed(0)} MB total in ${OUT}`);
console.log("Copy the `sounds` folder to the root of a FAT32 SD card.");
