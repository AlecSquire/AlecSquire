/**
 * Loads ./.env into process.env. Hand-rolled rather than process.loadEnvFile so Windows quirks
 * (a UTF-8 BOM from PowerShell/Notepad, CRLF line endings, quotes, `export `) don't silently
 * lose the key.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..");
export const ENV_FILE = join(ROOT, ".env");

export function loadEnv(): void {
  if (!existsSync(ENV_FILE)) return;
  const text = readFileSync(ENV_FILE, "utf8").replace(/^﻿/, "");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim().replace(/^(["'])(.*)\1$/, "$2");
    if (value && !process.env[key]) process.env[key] = value;
  }
}
