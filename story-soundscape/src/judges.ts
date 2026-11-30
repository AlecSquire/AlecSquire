/**
 * Judges answer the director's questions. `jevJudge` is the real thing; `mockJudge` is a crude
 * keyword matcher so you can test the audio/UI without an API key or network. The mock is
 * deliberately dumb — it's there to exercise the plumbing, not to pick good sounds.
 */

import { TypeSafeClient, type Question, type SystemOneRequest, type SystemOneResult } from "@typesafe-ai/sdk";
import type { Judge, Questions } from "./director.ts";

export function jevJudge(): Judge {
  // Reads TYPESAFE_API_KEY (and optional TYPESAFE_DEFAULT_MODEL) from the environment.
  const client = new TypeSafeClient({ timeout: 8000, retry: { maxRetries: 1 } });
  const judge: Judge = (request) => client.systemOne(request);
  // Listing models costs nothing, and keeps the HTTPS connection alive: after a few idle seconds
  // the next call would otherwise pay for a fresh TLS handshake (~300 ms) on top of Jev's ~100 ms.
  judge.warm = () => client.models.list({ retry: { maxRetries: 0 } }).catch(() => {});
  return judge;
}

// ---------------------------------------------------------------------------------------------

const STOP = new Set(["about", "there", "their", "would", "right", "where", "which", "heard", "while", "someone", "being", "through", "close", "night", "outdoors", "indoors"]);

function words(text: unknown): string[] {
  return String(text ?? "")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length > 3 && !STOP.has(w));
}

function overlap(description: unknown, haystack: Set<string>): number {
  // Prefix match so "raining" hits "rain", "waves" hits "wave".
  let hits = 0;
  for (const w of words(description)) {
    const stem = w.slice(0, 5);
    for (const h of haystack) if (h.startsWith(stem)) { hits++; break; }
  }
  return hits;
}

export const mockJudge: Judge = async (request: SystemOneRequest<Questions>) => {
  const state = request.state as { story_so_far: string; latest_lines: string };
  const recent = new Set(words(state.latest_lines));
  const context = new Set([...recent, ...words(state.story_so_far.slice(-400))]);
  const answers: Record<string, unknown> = {};

  for (const [name, q] of Object.entries(request.questions) as [string, Question][]) {
    const hay = name.startsWith("accent_") ? recent : context;
    if (q.type === "choice") {
      const labels = Object.keys(q.criteria);
      const raw = labels.map((l) => (l === "none" ? 0.6 : overlap(q.criteria[l], hay) * 1.5));
      const total = raw.reduce((a, b) => a + b, 0);
      const probabilities = Object.fromEntries(labels.map((l, i) => [l, raw[i]! / total]));
      const best = labels.reduce((a, b) => (probabilities[b]! > probabilities[a]! ? b : a));
      answers[name] = { type: "choice", choice: best, confidence: probabilities[best], probabilities };
    } else if (q.type === "noul") {
      const hits = overlap(q.criteria?.true ?? q.instructions, hay);
      const p = name === "sceneShift" ? (/\b(later|meanwhile|next morning|arrived)\b/i.test(state.latest_lines) ? 0.8 : 0.1) : Math.min(0.95, 0.1 + hits * 0.35);
      answers[name] = { type: "noul", noul: p };
    } else if (q.type === "score") {
      const tense = /\b(scream|run|ran|fight|storm|crash|blood|fear|chase)/i.test(state.latest_lines);
      answers[name] = { type: "score", score: tense ? 3 : 1, confidence: 0.5, legend: {}, probabilities: {} };
    }
  }
  return { model: "mock (keyword matcher — not Jev)", answers, usage: { input_tokens: null, output_tokens: null } } as unknown as SystemOneResult<Questions>;
};
