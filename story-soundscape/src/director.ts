/**
 * The director: turns the story so far into a soundscape by asking Jev typed questions.
 *
 * One Jev call per chunk of narration. Every question in that call is built from the catalog:
 *
 *   place / rain / wind / water  -> `choice`  (probabilities become crossfade weights)
 *   layer_<name>                 -> `noul`    (yes-probability becomes volume)
 *   accent                       -> `choice`  (a one-off event in the latest lines)
 *   intensity                    -> `score`   (0 calm .. 4 chaotic, nudges the master level)
 *   sceneShift                   -> `noul`    (new place/time? then crossfade quickly)
 *
 * Because Jev returns probabilities instead of prose, there is nothing to parse and the mix
 * falls straight out of the answers: an uncertain "is it raining?" gives you quiet rain.
 */

import { choice, noul, score, type ChoiceQuestion, type NoulQuestion, type SystemOneRequest, type SystemOneResult } from "@typesafe-ai/sdk";
import { readFileSync } from "node:fs";
import { accents, fxLoudness, groups, layers, outdoorIds, type Accent, type AccentKey, type Group, type GroupKey, type Sound } from "./catalog.ts";

// ---------------------------------------------------------------------------------------------
// Questions
// ---------------------------------------------------------------------------------------------

type GroupLabels<G extends Group> = (keyof G["members"] & string) | "none";

function groupQuestion<G extends Group>(g: G): ChoiceQuestion<Record<GroupLabels<G>, string>> {
  const criteria: Record<string, string> = { none: g.none };
  for (const [label, member] of Object.entries(g.members)) criteria[label] = member.describe;
  return choice(g.question, criteria as Record<GroupLabels<G>, string>);
}

// One yes/no per accent (rather than one "which sound?" choice) so a bear AND a door can both
// sound in the same lines, and a creature simply turning up in the action counts.
//
// Two wordings, both tested against Jev. "Would a sound effect fit?" catches creatures and objects
// that are merely present ("met a bear": 58% → 96%) while similes and dreams stay under 10% — but
// it's too generous for people noises (meeting a bear "deserves" a gasp), so those are asked strictly.
const fitsQuestion = (what: string) =>
  noul(`Reading the LATEST LINES aloud, would a sound effect of this fit right now? ${what}`, {
    true: `Yes — ${what} This is in the action right now (being met, seen, arriving, attacking, or making its noise).`,
    false: "No — it isn't in the latest lines' action: only a comparison, a dream or memory, someone talking about it, or not there at all.",
  });
const strictQuestion = (what: string) =>
  noul(`In the LATEST LINES, does a character actually do this: ${what}`, {
    true: `Yes — the text says so: ${what}`,
    false: "No — nobody in the latest lines actually does it, even if the moment is surprising, scary or funny.",
  });
const accentQuestions = Object.fromEntries(
  (Object.entries(accents) as [AccentKey, Accent][]).map(([key, a]) => [
    `accent_${key}`,
    a.family === "voice" ? strictQuestion(a.describe) : fitsQuestion(a.describe),
  ]),
) as Record<`accent_${AccentKey}`, NoulQuestion>;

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
  ...accentQuestions,
  intensity: score("How intense is the moment at the END of the latest lines?", [
    "Calm, peaceful, still.",
    "Gentle, relaxed.",
    "Moderate, ordinary activity.",
    "Tense, suspenseful, urgent.",
    "Chaotic, violent, a storm or battle at its height.",
  ]),
  sceneShift: noul(
    "Does the LATEST LINES move the story to a different place or a different time compared to the story so far?",
  ),
  indoors: noul(
    "At the END of the latest lines, is the point-of-view character indoors — inside a building, room, cave, tent or vehicle cabin?",
  ),
};

export type Questions = typeof questions;
export type Answers = SystemOneResult<Questions>["answers"];

/** Anything that can answer a SystemOne request — the real Jev client, or the offline mock. */
export type Judge = ((request: SystemOneRequest<Questions>) => Promise<SystemOneResult<Questions>>) & {
  /** Optional: keep the connection open between calls so the next one isn't slowed by a new handshake. */
  warm?: () => Promise<unknown>;
};

// ---------------------------------------------------------------------------------------------
// Scene output (this is the wire protocol clients render — see docs/protocol.md)
// ---------------------------------------------------------------------------------------------

export interface LayerTarget {
  id: string;
  file: string;
  /** Target volume (already level-matched). Anything a client is playing that isn't listed should fade to 0. */
  gain: number;
  /** An outdoor sound heard from indoors: clients that can should low-pass it (sound through walls). */
  muffled?: boolean;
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
  indoors: number;
  /** Set by the server: how long the words waited before this Jev call. */
  waitMs?: number;
}

// ---------------------------------------------------------------------------------------------
// Director
// ---------------------------------------------------------------------------------------------

const STORY_CONTEXT_CHARS = 1500;
const LATEST_LINES_WORDS = 22;
const latestLines = (story: string, passage: string) => `${story} ${passage}`.trim().split(/\s+/).slice(-LATEST_LINES_WORDS).join(" ");
const ACCENT_MIN_CONFIDENCE = 0.7;
const ACCENT_COOLDOWN_MS = 15_000;
/** After a creature (or voice) accent plays, others in its family wait this long. */
const FAMILY_REST_MS = 10_000;
/** A "moment" layer (kettle, siren, cat purring) keeps going this long after its last mention, then stops. */
const MOMENT_HOLD_MS = 20_000;
/** More than this many loops turns to mush (and an ESP32 can only mix a handful). */
const MAX_LAYERS = 4;
/** If the layers' combined loudness would exceed this, all of them are scaled down together. */
const LOUDNESS_BUDGET = 1.3;
/** A group only switches to a different sound if the new one is this much more likely. */
const SWITCH_MARGIN = 0.15;
/** How loud outdoor sounds are when the characters are indoors. */
const INDOOR_OUTDOOR_LEVEL = 0.35;

// Level-matching: the recordings differ by ~30 dB, so bring each to a common loudness first and
// let the catalog's `volume` express the mix intent (bed vs detail) rather than fix the files.
const LOUDNESS_TARGET_LUFS = -26;
/** One-shots sit a few dB above the beds so a roar or a door actually lands. */
const ACCENT_TARGET_LUFS = -23;
const weatherIds = new Set([...Object.values(groups.rain.members), ...Object.values(groups.wind.members)].map((m) => m.id));
const lufs: Record<string, number> = { ...JSON.parse(readFileSync(new URL("./loudness.json", import.meta.url), "utf8")).lufs, ...fxLoudness };
function levelMatch(file: string, target = LOUDNESS_TARGET_LUFS): number {
  const measured = lufs[file];
  if (measured === undefined) return 1;
  return Math.min(5, Math.max(0.15, 10 ** ((target - measured) / 20)));
}

/** Map a probability onto a volume: ignore weak hunches, reach full volume well before certainty. */
const shape = (p: number, floor: number, full: number) => Math.min(1, Math.max(0, (p - floor) / (full - floor)));

export class Director {
  #story = "";
  #seq = 0;
  /** Smoothed gain per sound id (before per-sound volume). */
  #presence = new Map<string, number>();
  #lastAccentAt = new Map<string, number>();
  #lastFamilyAt = new Map<string, number>();
  /** The one sound currently chosen in each exclusive group ("none" for silence). */
  #groupPick = new Map<GroupKey, string>();
  /** When each moment layer was last mentioned, and how strongly. */
  #momentHeard = new Map<string, { at: number; p: number }>();
  #last?: { passage: string; result: SystemOneResult<Questions> };

  constructor(private readonly judge: Judge) {}

  /** Keep the connection to Jev warm (free; no tokens). */
  warm(): Promise<unknown> {
    return this.judge.warm?.() ?? Promise.resolve();
  }

  reset(): void {
    this.#story = "";
    this.#presence.clear();
    this.#lastAccentAt.clear();
    this.#lastFamilyAt.clear();
    this.#groupPick.clear();
    this.#momentHeard.clear();
  }

  async update(passage: string): Promise<Scene> {
    const started = performance.now();
    const result = await this.judge({
      state: {
        story_so_far: this.#story.slice(-STORY_CONTEXT_CHARS) || "(this is the start of the story)",
        // Narration arrives a few words at a time, so give Jev the last line or two, not a fragment.
        latest_lines: latestLines(this.#story, passage),
        just_heard: passage,
        // Deliberately NOT telling Jev what's playing: it reads that as evidence and keeps saying
        // yes (Sir Bumble fell in the moat once; the story stayed "underwater" for good). Stickiness
        // comes from SWITCH_MARGIN instead.
        reading_notes:
          "This is a story being read aloud. Judge the scene the characters are physically in at the end of the latest lines. " +
          "Settings and weather carry on from earlier until the story says they change.",
      },
      questions,
    });
    const latencyMs = Math.round(performance.now() - started);
    this.#story = `${this.#story} ${passage}`.trim();
    this.#last = { passage, result };
    return this.#toScene(passage, result, latencyMs, false);
  }

  /**
   * Call every few seconds. If a moment sound has run out (and nobody's read anything since),
   * returns an updated scene without asking Jev again; otherwise null.
   */
  tick(): Scene | null {
    if (!this.#last) return null;
    const now = Date.now();
    const expired = [...this.#momentHeard].filter(([, h]) => now - h.at >= MOMENT_HOLD_MS).map(([id]) => id);
    if (!expired.length) return null;
    for (const id of expired) {
      this.#momentHeard.delete(id);
      this.#presence.set(id, 0); // gone from the scene; clients fade it out over fadeMs
    }
    return this.#toScene(this.#last.passage, this.#last.result, 0, true);
  }

  /** `replay`: re-mix the last answers (for expiry) — don't renew moments or replay accents. */
  #toScene(passage: string, { answers, model }: SystemOneResult<Questions>, latencyMs: number, replay: boolean): Scene {
    const sceneShift = replay ? 0 : answers.sceneShift.noul;
    // On a scene change, jump to the new picture; otherwise drift towards it so one odd
    // sentence doesn't yank the whole mix around.
    const alpha = sceneShift > 0.6 ? 1 : 0.55;
    const targets = new Map<Sound, number>();
    const picks: Insight["picks"] = [];

    // Exclusive groups: one sound each. Stick with the current pick unless another option is
    // clearly ahead (or the scene changed), so the mix doesn't flip-flop between close calls.
    for (const key of Object.keys(groups) as GroupKey[]) {
      const g: Group = groups[key];
      const a = answers[key];
      const probs = a.probabilities as Record<string, number>;
      const current = this.#groupPick.get(key) ?? "none";
      const best = a.choice;
      const pick = best !== current && (sceneShift > 0.6 || (probs[best] ?? 0) - (probs[current] ?? 0) > SWITCH_MARGIN) ? best : current;
      this.#groupPick.set(key, pick);
      picks.push({ question: key, answer: pick, p: probs[pick] ?? 0 });
      for (const [label, member] of Object.entries(g.members)) targets.set(member, label === pick ? shape(probs[pick] ?? 0, 0.2, 0.6) : 0);
    }

    const now = Date.now();
    for (const l of layers) {
      const p = answers[`layer_${l.key}`].noul;
      if (p > 0.5) picks.push({ question: l.key, answer: l.lifetime === "moment" ? "now" : "yes", p });
      if (l.lifetime === "scene") {
        targets.set(l, shape(p, 0.4, 0.85));
        continue;
      }
      // Moment: switch on when the latest lines mentions it, hold for a while, then expire.
      if (p > 0.6 && !replay) this.#momentHeard.set(l.id, { at: now, p });
      const heard = this.#momentHeard.get(l.id);
      const live = heard && now - heard.at < MOMENT_HOLD_MS;
      if (heard && !live) this.#momentHeard.delete(l.id);
      targets.set(l, live ? shape(heard.p, 0.4, 0.85) : 0);
    }

    const indoors = answers.indoors.noul;
    if (indoors > 0.5) picks.push({ question: "indoors", answer: "yes", p: indoors });
    const outdoorLevel = 1 - (1 - INDOOR_OUTDOOR_LEVEL) * shape(indoors, 0.4, 0.8);

    // Smooth towards the targets, then weight by mix intent and indoor/outdoor.
    const candidates: { sound: Sound; level: number; muffled: boolean }[] = [];
    for (const [sound, target] of targets) {
      const prev = this.#presence.get(sound.id) ?? 0;
      // Weather turns suddenly in stories ("the heavens opened"), so let it move faster.
      // Fast in, slow out: a new sound should arrive with the words; old ones can drift away.
      const rising = target > prev;
      const a = rising ? Math.max(alpha, weatherIds.has(sound.id) ? 0.9 : 0.8) : alpha;
      let next = prev + a * (target - prev);
      if (next < 0.04) next = 0;
      this.#presence.set(sound.id, next);
      if (next === 0) continue;
      const outdoor = outdoorIds.has(sound.id);
      candidates.push({ sound, level: next * sound.volume * (outdoor ? outdoorLevel : 1), muffled: outdoor && indoors > 0.6 });
    }

    // Keep the strongest few, and share a loudness budget so more layers means quieter layers.
    candidates.sort((a, b) => b.level - a.level).splice(MAX_LAYERS);
    const total = candidates.reduce((sum, c) => sum + c.level, 0);
    const scale = total > LOUDNESS_BUDGET ? LOUDNESS_BUDGET / total : 1;
    const layersOut: LayerTarget[] = candidates.map(({ sound, level, muffled }) => ({
      id: sound.id,
      file: sound.file,
      gain: round(level * scale * levelMatch(sound.file)),
      ...(muffled ? { muffled: true } : {}),
    }));

    // Accents: anything Jev is confident about, loudest two, each with a cooldown — the latest
    // lines overlap from call to call, so the same wolves would otherwise howl every few words.
    const accentsOut: AccentCue[] = [];
    if (!replay) {
      const now = Date.now();
      const fired = (Object.keys(accents) as AccentKey[])
        .map((key) => ({ key, p: answers[`accent_${key}`].noul }))
        .filter(({ p }) => p >= ACCENT_MIN_CONFIDENCE)
        .sort((a, b) => b.p - a.p);
      // A family gets one turn, decided by its most likely member: if that one is cooling down
      // (the bear growled 5 s ago and is still "the bear"), a lesser cousin mustn't fill in.
      const familiesUsed = new Set<string>();
      for (const { key, p } of fired) {
        picks.push({ question: "accent", answer: key, p });
        const cue: Accent = accents[key];
        if (!cue.file) continue; // a sound with no files on disk
        if (cue.family) {
          if (familiesUsed.has(cue.family)) continue;
          familiesUsed.add(cue.family);
          if (now - (this.#lastFamilyAt.get(cue.family) ?? 0) < FAMILY_REST_MS) continue;
        }
        if (accentsOut.length >= 2 || now - (this.#lastAccentAt.get(cue.id) ?? 0) < ACCENT_COOLDOWN_MS) continue;
        this.#lastAccentAt.set(cue.id, now);
        if (cue.family) this.#lastFamilyAt.set(cue.family, now);
        const file = cue.variants?.length ? cue.variants[Math.floor(Math.random() * cue.variants.length)]! : cue.file;
        accentsOut.push({ id: cue.id, file, gain: round(cue.volume * levelMatch(file, ACCENT_TARGET_LUFS)), durationMs: cue.durationMs });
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
      insight: { passage, latencyMs, model, picks, intensity: round(intensity), sceneShift: round(sceneShift), indoors: round(indoors) },
    };
  }
}

const round = (n: number) => Math.round(n * 1000) / 1000;
