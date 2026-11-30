/**
 * The sound catalog: every sound the director can use, and how Jev should think about it.
 *
 * Sounds come from Moodist (https://github.com/remvze/moodist), fetched by `npm run sounds`.
 * Their licences are CC0 or the Pixabay Content License — fine for personal use.
 *
 * Three kinds of sound:
 *  - "group":  mutually exclusive alternatives (e.g. how hard it's raining). Asked as one Jev
 *              `choice` question; the probabilities become crossfade weights between members.
 *  - "layer":  independent ambience that's either present or not (birds, a campfire). Asked as a
 *              Jev `noul` question; the yes-probability becomes the layer's volume.
 *  - "accent": a momentary event (thunder clap, wolf howl, footsteps). Asked as one Jev `choice`
 *              about the latest lines only; played once for a few seconds, then faded out.
 *
 * The `describe` text is what Jev reads, so write it as "what would you hear" rather than as a
 * filename.
 */

export interface Sound {
  /** Stable id used in the protocol, e.g. "rain/heavy-rain". */
  readonly id: string;
  /** Path under ./sounds (and served at /sounds/...). */
  readonly file: string;
  /** How loud this sound sits in the mix at full presence, 0..1. Recordings vary a lot. */
  readonly volume: number;
}

export interface GroupMember extends Sound {
  readonly describe: string;
}

export interface Group {
  readonly kind: "group";
  readonly key: string;
  readonly question: string;
  /** What "none of these" means for this group. */
  readonly none: string;
  readonly members: Record<string, GroupMember>;
}

export interface Layer extends Sound {
  readonly kind: "layer";
  readonly key: string;
  readonly question: string;
  readonly yes: string;
  /**
   * "scene":  part of the place — stays while the story stays there (a fire, birdsong, traffic).
   * "moment": something happening — needs a mention in the latest lines, and expires on its own
   *           (`MOMENT_MAX_MS` in the director) unless the story mentions it again.
   */
  readonly lifetime: "scene" | "moment";
}

export interface Accent extends Sound {
  readonly describe: string;
  /**
   * Accents in the same family don't stack: only the most likely plays, then the family rests
   * briefly. "creature": a bear shouldn't also get a monster roar. "voice": people noises, which
   * are also asked strictly — a character must actually do it, not just be in a gasp-worthy moment.
   */
  readonly family?: "creature" | "voice";
  /** How long to let it play, in ms. */
  readonly durationMs: number;
}

/** A one-shot from ./sfx (CC0, committed to the repo — see sfx/LICENSE.md). Served at /sounds/cc0/. */
const fx = (name: string, volume = 0.8) => ({ id: `cc0/${name}`, file: `cc0/${name}.mp3`, volume });

/** Where a catalog file lives on disk: Moodist downloads in ./sounds, committed one-shots in ./sfx. */
export function soundPath(root: string, file: string): string {
  return file.startsWith("cc0/") ? `${root}/sfx/${file.slice(4)}` : `${root}/sounds/${file}`;
}

const s = (category: string, name: string, volume = 0.8) => ({
  id: `${category}/${name}`,
  file: `${category}/${name}.mp3`,
  volume,
});

// ---------------------------------------------------------------------------------------------
// Exclusive groups
// ---------------------------------------------------------------------------------------------

export const groups = {
  place: {
    kind: "group",
    key: "place",
    question:
      "Where is the point-of-view character at the END of the latest lines? Pick the setting whose background sound fits best.",
    none: "Open outdoors in nature, or the setting is unclear, or it is a quiet indoor room with no distinctive background sound.",
    members: {
      cafe: { ...s("places", "cafe", 0.55), describe: "A cafe or coffee shop with quiet chatter and cups." },
      tavern: { ...s("places", "crowded-bar", 0.55), describe: "A busy tavern, inn, pub or bar full of people." },
      restaurant: { ...s("places", "restaurant", 0.5), describe: "A restaurant or dining hall during a meal." },
      church: { ...s("places", "church", 0.6), describe: "Inside a church, cathedral or chapel." },
      temple: { ...s("places", "temple", 0.6), describe: "Inside a temple, monastery or shrine." },
      library: { ...s("places", "library", 0.6), describe: "A library, study or archive — hushed indoor quiet." },
      office: { ...s("places", "office", 0.5), describe: "A modern office or workplace." },
      laboratory: { ...s("places", "laboratory", 0.5), describe: "A laboratory, workshop full of machines, or sci-fi facility." },
      street: { ...s("urban", "busy-street", 0.55), describe: "A busy town or city street with people and traffic." },
      highway: { ...s("urban", "highway", 0.5), describe: "Beside a road or highway, or driving along one." },
      crowd: { ...s("urban", "crowd", 0.5), describe: "Out among a large crowd — a market, fair, festival or square." },
      station: { ...s("places", "subway-station", 0.5), describe: "A train or subway station, or a busy platform." },
      airport: { ...s("places", "airport", 0.5), describe: "An airport terminal." },
      village: { ...s("places", "night-village", 0.6), describe: "A quiet village or farmstead at night." },
      train: { ...s("transport", "inside-a-train", 0.6), describe: "Riding inside a train or carriage on rails." },
      airplane: { ...s("transport", "airplane", 0.55), describe: "Flying inside an airplane." },
      sailboat: { ...s("transport", "sailboat", 0.5), describe: "Aboard a sailing ship or boat at sea." },
      rowboat: { ...s("transport", "rowing-boat", 0.5), describe: "In a small rowing boat on water." },
      submarine: { ...s("transport", "submarine", 0.6), describe: "Inside a submarine or deep underwater vessel." },
      underwater: { ...s("places", "underwater", 0.6), describe: "Swimming or sinking underwater." },
      jungle: { ...s("nature", "jungle", 0.6), describe: "A jungle or tropical rainforest." },
    },
  },
  rain: {
    kind: "group",
    key: "rain",
    question: "What is the rain like where the character is at the END of the latest lines?",
    none: "It is not raining there (or the character is somewhere rain can't be heard).",
    members: {
      light: { ...s("rain", "light-rain", 0.7), describe: "Light rain, drizzle or a gentle shower outdoors." },
      heavy: { ...s("rain", "heavy-rain", 0.9), describe: "Heavy, pouring, lashing rain outdoors." },
      window: { ...s("rain", "rain-on-window", 0.7), describe: "Rain heard from indoors, against windows or a roof." },
      leaves: { ...s("rain", "rain-on-leaves", 0.7), describe: "Rain falling on trees and leaves in a forest." },
      tent: { ...s("rain", "rain-on-tent", 0.7), describe: "Rain drumming on a tent or canvas shelter." },
      umbrella: { ...s("rain", "rain-on-umbrella", 0.7), describe: "Rain on an umbrella or hood while walking in it." },
      car: { ...s("rain", "rain-on-car-roof", 0.7), describe: "Rain on the roof of a car or carriage." },
    },
  },
  wind: {
    kind: "group",
    key: "wind",
    question: "How windy is it where the character is at the END of the latest lines?",
    none: "Still air, no noticeable wind, or the character is indoors.",
    members: {
      breeze: { ...s("nature", "wind", 0.55), describe: "A steady breeze or moderate wind in open country." },
      trees: { ...s("nature", "wind-in-trees", 0.6), describe: "Wind rustling through trees and branches." },
      howling: { ...s("nature", "howling-wind", 0.75), describe: "A howling gale, blizzard, storm wind or mountain wind." },
    },
  },
  water: {
    kind: "group",
    key: "water",
    question: "Which body of water can the character hear at the END of the latest lines?",
    none: "No water nearby.",
    members: {
      waves: { ...s("nature", "waves", 0.75), describe: "Sea waves on a beach, shore or cliffs." },
      river: { ...s("nature", "river", 0.65), describe: "A river, stream or brook flowing." },
      waterfall: { ...s("nature", "waterfall", 0.6), describe: "A waterfall or rushing torrent." },
      droplets: { ...s("nature", "droplets", 0.6), describe: "Water dripping in a cave, cellar, dungeon or tunnel." },
    },
  },
} as const satisfies Record<string, Group>;

// ---------------------------------------------------------------------------------------------
// Independent layers
// ---------------------------------------------------------------------------------------------

const layer = <K extends string>(key: K, sound: Sound, yes: string, lifetime: Layer["lifetime"] = "scene"): Layer & { readonly key: K } => ({
  kind: "layer",
  key,
  ...sound,
  question:
    lifetime === "scene"
      ? `At the END of the latest lines, is this part of the place the character is in, so they'd hear it right now: ${yes}`
      : `Does the LATEST LINES itself describe this sound happening now (not just earlier in the story): ${yes}`,
  yes,
  lifetime,
});

export const layers = [
  layer("campfire", s("nature", "campfire", 0.7), "a crackling fire — campfire, hearth or fireplace."),
  layer("birds", s("animals", "birds", 0.5), "birdsong — daytime woods, garden or countryside."),
  layer("crickets", s("animals", "crickets", 0.45), "crickets or insects on a warm night outdoors."),
  layer("frogs", s("animals", "frog", 0.45), "frogs croaking by a pond, swamp or marsh."),
  layer("owl", s("animals", "owl", 0.4), "an owl hooting in night-time woods.", "moment"),
  layer("seagulls", s("animals", "seagulls", 0.45), "seagulls by the coast, a harbour or a port."),
  layer("crows", s("animals", "crows", 0.45), "crows or ravens cawing — bleak fields, graveyards, ominous woods.", "moment"),
  layer("farm", s("animals", "chickens", 0.4), "farmyard animals — hens, a farm or a homestead."),
  layer("cows", s("animals", "cows", 0.4), "cattle lowing in fields or a barn."),
  layer("sheep", s("animals", "sheep", 0.4), "sheep bleating on hills or pasture."),
  layer("bees", s("animals", "beehive", 0.4), "bees humming — a meadow, garden or hives in summer."),
  layer("cat", s("animals", "cat-purring", 0.5), "a cat purring close by.", "moment"),
  layer("clock", s("things", "clock", 0.4), "a ticking clock in a quiet room, or tense waiting."),
  layer("boiling", s("things", "boiling-water", 0.45), "a pot or kettle bubbling — cooking, a cauldron or potion.", "moment"),
  layer("typewriter", s("things", "typewriter", 0.45), "someone typing on a typewriter.", "moment"),
  layer("chimes", s("things", "wind-chimes", 0.4), "wind chimes on a porch or in a garden.", "moment"),
  layer("traffic", s("urban", "traffic", 0.45), "car traffic passing nearby."),
  layer("siren", s("urban", "ambulance-siren", 0.4), "a siren from a police car, ambulance or fire engine.", "moment"),
  layer("construction", s("places", "construction-site", 0.45), "construction, hammering, or heavy machinery at work."),
] as const;

// ---------------------------------------------------------------------------------------------
// Accents — momentary events in the latest lines
// ---------------------------------------------------------------------------------------------

export const accents = {
  thunder: { ...s("rain", "thunder", 0.9), durationMs: 9000, describe: "Thunder cracks or rumbles, or lightning strikes." },
  wolf: { ...s("animals", "wolf", 0.7), durationMs: 8000, describe: "A wolf or pack of wolves appears, prowls, howls or attacks.", family: "creature" },
  dog: { ...s("animals", "dog-barking", 0.6), durationMs: 5000, describe: "A dog appears, barks, growls or yaps.", family: "creature" },
  horse: { ...s("animals", "horse-gallop", 0.7), durationMs: 7000, describe: "Horses appear, gallop or ride, or hoofbeats approach.", family: "creature" },
  whale: { ...s("animals", "whale", 0.6), durationMs: 10000, describe: "A whale appears, sings or calls.", family: "creature" },
  woodpecker: { ...s("animals", "woodpecker", 0.5), durationMs: 5000, describe: "A woodpecker knocks on a tree." },
  stepsGravel: { ...s("nature", "walk-on-gravel", 0.7), durationMs: 6000, describe: "Someone walks or runs on gravel, a path, stones or a road." },
  stepsLeaves: { ...s("nature", "walk-on-leaves", 0.7), durationMs: 6000, describe: "Someone walks through leaves, undergrowth or a forest floor." },
  stepsSnow: { ...s("nature", "walk-in-snow", 0.7), durationMs: 6000, describe: "Someone trudges or walks through snow." },
  fireworks: { ...s("urban", "fireworks", 0.6), durationMs: 8000, describe: "Fireworks go off, or explosions in the sky for celebration." },
  bell: { ...s("things", "singing-bowl", 0.6), durationMs: 7000, describe: "A bell chimes or tolls, or a gong or singing bowl rings." },
  paper: { ...s("things", "paper", 0.6), durationMs: 4000, describe: "Someone turns pages, unfolds a letter or rustles paper." },
  radio: { ...s("things", "tuning-radio", 0.5), durationMs: 5000, describe: "A radio is switched on or tuned, crackling static." },
  morse: { ...s("things", "morse-code", 0.5), durationMs: 5000, describe: "A telegraph or morse code signal taps out." },
  siren: { ...s("urban", "ambulance-siren", 0.5), durationMs: 7000, describe: "A siren wails as an emergency vehicle passes." },
  // Story one-shots (CC0). durationMs is a cap; these play to their natural end.
  bear: { ...fx("bear", 0.9), durationMs: 10000, describe: "A bear appears, growls, roars or charges.", family: "creature" },
  monster: { ...fx("monster", 0.9), durationMs: 10000, describe: "A monster, dragon, yeti or fearsome beast appears, roars or snarls.", family: "creature" },
  giant: { ...fx("giant", 0.85), durationMs: 10000, describe: "A troll, ogre, giant or big lumbering creature grunts, grumbles or stomps about.", family: "creature" },
  swords: { ...fx("swords", 0.8), durationMs: 10000, describe: "Swords clash or a blade is drawn — a fight, duel or battle." },
  punch: { ...fx("punch", 0.8), durationMs: 10000, describe: "Someone is hit, punched, bonked or knocked over, or something thrown lands with a thud." },
  door: { ...fx("door", 0.7), durationMs: 10000, describe: "A door opens, closes or slams." },
  creak: { ...fx("creak", 0.7), durationMs: 10000, describe: "Something creaks — floorboards, a gate, a rope, a ship's timbers or a rickety bridge." },
  splash: { ...fx("splash", 0.8), durationMs: 10000, describe: "Something or someone splashes or falls into water." },
  snore: { ...fx("snore", 0.7), durationMs: 10000, describe: "Someone falls asleep or snores.", family: "voice" },
  burp: { ...fx("burp", 0.8), durationMs: 10000, describe: "Someone burps.", family: "voice" },
  scream: { ...fx("scream", 0.7), durationMs: 10000, describe: "Someone screams or shrieks in fright.", family: "voice" },
  gasp: { ...fx("gasp", 0.7), durationMs: 10000, describe: "Someone gasps in surprise or shock.", family: "voice" },
  laugh: { ...fx("laugh", 0.7), durationMs: 10000, describe: "Someone laughs, giggles or cackles.", family: "voice" },
  spell: { ...fx("spell", 0.8), durationMs: 10000, describe: "Magic happens — a spell, a wand, a wizard, a fairy, or something appears or vanishes by magic." },
  coins: { ...fx("coins", 0.8), durationMs: 10000, describe: "Coins jingle — treasure, gold, money or a reward." },
  chains: { ...fx("chains", 0.8), durationMs: 10000, describe: "Chains rattle — a prisoner, a dungeon, shackles or a ghost." },
} as const satisfies Record<string, Accent>;

/**
 * Sounds you'd only hear outside. When Jev thinks the characters are indoors these are turned
 * down and muffled, as if heard through walls. (Rain on a window/tent/roof is already indoors.)
 */
export const outdoorIds = new Set([
  "nature/waves", "nature/river", "nature/waterfall", "nature/wind", "nature/wind-in-trees", "nature/howling-wind",
  "nature/jungle", "rain/light-rain", "rain/heavy-rain", "rain/rain-on-leaves", "rain/rain-on-umbrella",
  "animals/birds", "animals/crickets", "animals/frog", "animals/owl", "animals/seagulls", "animals/crows",
  "animals/chickens", "animals/cows", "animals/sheep", "animals/beehive", "things/wind-chimes",
  "urban/traffic", "urban/ambulance-siren", "urban/busy-street", "urban/highway", "urban/crowd",
  "places/construction-site", "places/night-village",
]);

export type GroupKey = keyof typeof groups;
export type AccentKey = keyof typeof accents;

/** Every sound file the app may request, for the fetch script and the server. */
export function allSounds(): Sound[] {
  const out = new Map<string, Sound>();
  for (const g of Object.values(groups)) for (const m of Object.values(g.members)) out.set(m.id, m);
  for (const l of layers) out.set(l.id, l);
  for (const a of Object.values(accents)) out.set(a.id, a);
  return [...out.values()];
}
