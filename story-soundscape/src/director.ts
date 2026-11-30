/**
 * The director: turns the story so far into a soundscape by asking Jev typed questions.
 *
 * One Jev call per chunk of narration. Every question in that call is built from the catalog:
 *
 *   place / rain / wind / water  -> `choice`  (probabilities become crossfade weights)
 *   layer_<name>                 -> `noul`    (yes-probability becomes volume)
 *   accent                       -> `choice`  (a one-off event in the newest passage)
 *   intensity                    -> `score`   (0 calm .. 4 chaotic, nudges the master level)
 *   sceneShift                   -> `noul`    (new place/time? then crossfade quickly)
 *
 * Because Jev returns probabilities instead of prose, there is nothing to parse and the mix
 * falls straight out of the answers: an uncertain "is it raining?" gives you quiet rain.
 */

import { choice, noul, score, type ChoiceQuestion, type NoulQuestion, type SystemOneRequest, type SystemOneResult } from "@typesafe-ai/sdk";
import { accents, groups, layers, type AccentKey, type Group, type GroupKey, type Sound } from "./catalog.ts";

// ---------------------------------------------------------------------------------------------
// Questions
// ---------------------------------------------------------------------------------------------

type GroupLabels<G extends Group> = (keyof G["members"] & string) | "none";

function groupQuestion<G extends Group>(g: G): ChoiceQuestion<Record<GroupLabels<G>, string>> {
  const criteria: Record<string, string> = { none: g.none };
  for (const [label, member] of Object.entries(g.members)) criteria[label] = member.describe;
  return choice(g.question, criteria as Record<GroupLabels<G>, string>);
}

function accentQuestion() {
  const criteria: Record<string, string> = {
    none: "Nothing in the newest passage makes a distinct, momentary sound — or it's only mentioned in dialogue, memory or metaphor.",
  };
  for (const [label, a] of Object.entries(accents)) criteria[label] = a.describe;
  return choice(
    "Which ONE momentary sound actually happens in the NEWEST passage (not earlier in the story)?",
    criteria as Record<AccentKey | "none", string>,
  );
}

const layerQuestions = Object.fromEntries(
  layers.map((l) => [
    `layer_${l.key}`,
    noul(l.question, {
      true: `Yes — ${l.yes}`,
      false: "No — absent, only mentioned in dialogue or memory, or the scene has moved somewhere it wouldn't be heard.",
    }),
  ]),
) as Record<`layer_${(typeof layers)[number]["key"]}`, NoulQuestion>;

export const questions = {
  place: groupQuestion(groups.place),
  rain: groupQuestion(groups.rain),
  wind: groupQuestion(groups.wind),
  water: groupQuestion(groups.water),
  ...layerQuestions,
  accent: accentQuestion(),
  intensity: score("How intense is the moment at the END of the newest passage?", [
    "Calm, peaceful, still.",
    "Gentle, relaxed.",
    "Moderate, ordinary activity.",
    "Tense, suspenseful, urgent.",
    "Chaotic, violent, a storm or battle at its height.",
  ]),
  sceneShift: noul(
    "Does the NEWEST passage move the story to a different place or a different time compared to the story so far?",
  ),
};

export type Questions = typeof questions;
export type Answers = SystemOneResult<Questions>["answers"];

/** Anything that can answer a SystemOne request — the real Jev client, or the offline mock. */
export type Judge = (request: SystemOneRequest<Questions>) => Promise<SystemOneResult<Questions>>;

// ---------------------------------------------------------------------------------------------
// Scene output (this is the wire protocol clients render — see docs/protocol.md)
// ---------------------------------------------------------------------------------------------

export interface LayerTarget {
  id: string;
  file: string;
  /** Target volume 0..1. Anything a client is playing that isn't listed should fade to 0. */
  gain: number;
}

export interface AccentCue {
  id: string;
  file: string;
  gain: number;
  durationMs: number;
}

export interface Scene {
  type: "scene";
  seq: number;
  /** How long clients should take to reach the new gains. */
  fadeMs: number;
  /** 0..1 master multiplier derived from the intensity score. */
  master: number;
  layers: LayerTarget[];
  accents: AccentCue[];
  /** For the UI: what Jev thought, so you can see why the mix changed. */
  insight: Insight;
}

export interface Insight {
  passage: string;
  latencyMs: number;
  model: string;
  picks: { question: string; answer: string; p: number }[];
  intensity: number;
  sceneShift: number;
}

// ---------------------------------------------------------------------------------------------
// Director
// ---------------------------------------------------------------------------------------------

const STORY_CONTEXT_CHARS = 1500;
const ACCENT_MIN_CONFIDENCE = 0.55;
const ACCENT_COOLDOWN_MS = 12_000;
/** More than this many loops turns to mush (and an ESP32 can only mix a handful). */
const MAX_LAYERS = 6;

/** Map a probability onto a volume: ignore weak hunches, reach full volume well before certainty. */
const shape = (p: number, floor: number, full: number) => Math.min(1, Math.max(0, (p - floor) / (full - floor)));

export class Director {
  #story = "";
  #seq = 0;
  /** Smoothed gain per sound id (before per-sound volume). */
  #presence = new Map<string, number>();
  #lastAccentAt = new Map<string, number>();

  constructor(private readonly judge: Judge) {}

  reset(): void {
    this.#story = "";
    this.#presence.clear();
    this.#lastAccentAt.clear();
  }

  async update(passage: string): Promise<Scene> {
    const started = performance.now();
    const result = await this.judge({
      state: {
        story_so_far: this.#story.slice(-STORY_CONTEXT_CHARS) || "(this is the start of the story)",
        newest_passage: passage,
        sounds_playing_now: this.#playingDescriptions(),
        reading_notes:
          "This is a story being read aloud. Judge the scene the characters are physically in at the end of the newest passage. " +
          "Settings and weather carry on from earlier until the story says they change.",
      },
      questions,
    });
    const latencyMs = Math.round(performance.now() - started);
    this.#story = `${this.#story} ${passage}`.trim();
    return this.#toScene(passage, result, latencyMs);
  }

  #playingDescriptions(): string[] {
    const out: string[] = [];
    for (const g of Object.values(groups) as Group[])
      for (const m of Object.values(g.members)) if ((this.#presence.get(m.id) ?? 0) > 0.2) out.push(m.describe);
    for (const l of layers) if ((this.#presence.get(l.id) ?? 0) > 0.2) out.push(l.yes);
    return out;
  }

  #toScene(passage: string, { answers, model }: SystemOneResult<Questions>, latencyMs: number): Scene {
    const sceneShift = answers.sceneShift.noul;
    // On a scene change, jump to the new picture; otherwise drift towards it so one odd
    // sentence doesn't yank the whole mix around.
    const alpha = sceneShift > 0.6 ? 1 : 0.55;
    const targets = new Map<Sound, number>();
    const picks: Insight["picks"] = [];

    for (const key of Object.keys(groups) as GroupKey[]) {
      const g: Group = groups[key];
      const a = answers[key];
      picks.push({ question: key, answer: a.choice, p: a.confidence });
      for (const [label, member] of Object.entries(g.members)) {
        const p = (a.probabilities as Record<string, number>)[label] ?? 0;
        targets.set(member, shape(p, 0.15, 0.7));
      }
    }

    for (const l of layers) {
      const p = answers[`layer_${l.key}`].noul;
      targets.set(l, shape(p, 0.35, 0.85));
      if (p > 0.5) picks.push({ question: l.key, answer: "yes", p });
    }

    const layersOut: LayerTarget[] = [];
    for (const [sound, target] of targets) {
      const prev = this.#presence.get(sound.id) ?? 0;
      let next = prev + alpha * (target - prev);
      if (next < 0.04) next = 0;
      this.#presence.set(sound.id, next);
      if (next > 0) layersOut.push({ id: sound.id, file: sound.file, gain: round(next * sound.volume) });
    }
    layersOut.sort((a, b) => b.gain - a.gain).splice(MAX_LAYERS);

    const accentsOut: AccentCue[] = [];
    const accent = answers.accent;
    if (accent.choice !== "none") {
      picks.push({ question: "accent", answer: accent.choice, p: accent.confidence });
      const cue = accents[accent.choice];
      const now = Date.now();
      const last = this.#lastAccentAt.get(cue.id) ?? 0;
      if (accent.confidence >= ACCENT_MIN_CONFIDENCE && now - last > ACCENT_COOLDOWN_MS) {
        this.#lastAccentAt.set(cue.id, now);
        accentsOut.push({ id: cue.id, file: cue.file, gain: cue.volume, durationMs: cue.durationMs });
      }
    }

    const intensity = answers.intensity.score; // 0..4, may be fractional
    return {
      type: "scene",
      seq: ++this.#seq,
      fadeMs: sceneShift > 0.6 ? 2500 : 6000,
      master: round(0.7 + 0.075 * intensity),
      layers: layersOut,
      accents: accentsOut,
      insight: { passage, latencyMs, model, picks, intensity: round(intensity), sceneShift: round(sceneShift) },
    };
  }
}

const round = (n: number) => Math.round(n * 1000) / 1000;
