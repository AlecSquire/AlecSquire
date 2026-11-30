/**
 * Feed a story to the director from the terminal and see what Jev picks — no phone needed.
 *
 *   npm run try                       # built-in sample story
 *   npm run try -- story.txt          # your own text, one passage per paragraph/sentence group
 *   npm run try -- --mock             # without an API key (keyword matcher, not Jev)
 */
import { readFileSync } from "node:fs";
import { Director } from "../src/director.ts";
import { jevJudge, mockJudge } from "../src/judges.ts";

try { process.loadEnvFile(new URL("../.env", import.meta.url)); } catch {}
const mock = process.argv.includes("--mock");
const file = process.argv.slice(2).find((a) => !a.startsWith("--"));

const SAMPLE = `The fishing boat rocked gently as Mara hauled in the last of the nets, gulls wheeling overhead.
By evening the sky had turned the colour of a bruise, and the first fat drops of rain hit the deck.
Thunder split the sky. The rain came down in sheets and the wind screamed through the rigging.
Hours later she staggered into the harbour tavern, soaked, and the noise and warmth of the crowd swallowed her.
She took a seat by the hearth, where the fire popped and crackled, and finally let herself breathe.
Outside, a dog barked somewhere down the lane.`;

const text = file ? readFileSync(file, "utf8") : SAMPLE;
const passages = text.split(/\n+/).map((s) => s.trim()).filter(Boolean);
const director = new Director(mock ? mockJudge : jevJudge());

for (const passage of passages) {
  const scene = await director.update(passage);
  console.log(`\n> ${passage}`);
  console.log(`  ${scene.insight.model} · ${scene.insight.latencyMs}ms · intensity ${scene.insight.intensity} · sceneShift ${scene.insight.sceneShift} · fade ${scene.fadeMs}ms`);
  console.log(`  picks:   ${scene.insight.picks.map((p) => `${p.question}=${p.answer}(${p.p.toFixed(2)})`).join("  ")}`);
  console.log(`  layers:  ${scene.layers.sort((a, b) => b.gain - a.gain).map((l) => `${l.id}@${l.gain}`).join("  ") || "(silence)"}`);
  if (scene.accents.length) console.log(`  accents: ${scene.accents.map((a) => a.id).join(", ")}`);
}
