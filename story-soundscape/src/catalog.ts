import { readFileSync } from "node:fs";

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
  /** Alternative files for the same moment; one is picked at random so repeats differ. */
  readonly variants?: readonly string[];
  /**
   * Accents in the same family don't stack: only the most likely plays, then the family rests
   * briefly. "creature": a bear shouldn't also get a monster roar. "voice": people noises, which
   * are also asked strictly — a character must actually do it, not just be in a gasp-worthy moment.
   */
  readonly family?: "creature" | "voice";
  /** How long to let it play, in ms. */
  readonly durationMs: number;
}

// Story one-shots and extra beds live in ./sfx (committed; credits in sfx/LICENSE.md), served at
// /sounds/fx/. sfx/manifest.json lists each concept's variant files and their measured loudness.
const fxManifest: Record<string, { file: string; lufs: number }[]> = JSON.parse(
  readFileSync(new URL("../sfx/manifest.json", import.meta.url), "utf8"),
);
/** A one-shot concept with its variant files; one variant is picked at random each time it plays. */
const fx = (concept: string, volume = 0.8) => {
  const variants = (fxManifest[concept] ?? []).map((v) => v.file);
  // Never crash startup over one missing sound: warn, and the director skips it (file "").
  if (!variants.length) console.warn(`⚠  sfx/manifest.json has no files for "${concept}" — skipping it`);
  return { id: `fx/${concept}`, file: variants[0] ?? "", variants, volume };
};
/** An extra looping bed from ./sfx/beds. */
const bed = (name: string, volume = 0.6) => ({ id: `fx/beds/${name}`, file: `fx/beds/${name}.mp3`, volume });

/** Measured loudness (LUFS) of every ./sfx file, for level-matching. */
export const fxLoudness: Record<string, number> = Object.fromEntries(
  Object.values(fxManifest).flat().map((v) => [v.file, v.lufs]),
);

/** Where a catalog file lives on disk: Moodist downloads in ./sounds, story one-shots in ./sfx. */
export function soundPath(root: string, file: string): string {
  return file.startsWith("fx/") ? `${root}/sfx/${file.slice(3)}` : `${root}/sounds/${file}`;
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
      cave: { ...bed("cave", 0.6), describe: "Inside a cave, cavern, tunnel, mine or dungeon deep underground." },
      deck: { ...bed("deck", 0.6), describe: "On the creaking deck of a wooden ship, a pirate ship or galleon." },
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
      seaStorm: { ...bed("seaStorm", 0.75), describe: "A wild storm at sea: crashing waves, howling wind and pouring rain together." },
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
  // Story one-shots from ./sfx (credits in sfx/LICENSE.md). durationMs is a cap; these play to their end.
  bear: { ...fx("bear", 0.9), durationMs: 10000, describe: "A bear appears, growls, roars or charges.", family: "creature" },
  monster: { ...fx("monster", 0.9), durationMs: 10000, describe: "A monster, yeti or fearsome beast appears, roars or snarls.", family: "creature" },
  giant: { ...fx("giant", 0.85), durationMs: 10000, describe: "A troll, ogre, giant or big lumbering creature grunts, grumbles or stomps about.", family: "creature" },
  dragon: { ...fx("dragon", 0.9), durationMs: 10000, describe: "A dragon appears, growls, roars or breathes fire.", family: "creature" },
  dinosaur: { ...fx("dinosaur", 0.85), durationMs: 10000, describe: "A dinosaur appears, roars or calls.", family: "creature" },
  goblin: { ...fx("goblin", 0.75), durationMs: 10000, describe: "A goblin, imp, gremlin, pixie or mischievous little creature cackles, chatters or squeaks.", family: "creature" },
  ghost: { ...fx("ghost", 0.75), durationMs: 10000, describe: "A ghost, spirit or phantom appears, moans or wails.", family: "creature" },
  zombie: { ...fx("zombie", 0.75), durationMs: 10000, describe: "A zombie or mummy shuffles, groans or moans.", family: "creature" },
  werewolf: { ...fx("werewolf", 0.85), durationMs: 10000, describe: "A werewolf or wolfman appears, snarls or howls.", family: "creature" },
  slime: { ...fx("slime", 0.7), durationMs: 10000, describe: "Something slimy squelches, oozes, splats or goes gloop." },
  catMeow: { ...fx("catMeow", 0.7), durationMs: 10000, describe: "A cat or kitten appears or meows.", family: "creature" },
  dogGrowl: { ...fx("dogGrowl", 0.75), durationMs: 10000, describe: "A dog growls, snarls or grumbles menacingly.", family: "creature" },
  puppy: { ...fx("puppy", 0.7), durationMs: 10000, describe: "A puppy yaps or a small dog barks playfully.", family: "creature" },
  sheepBaa: { ...fx("sheepBaa", 0.7), durationMs: 10000, describe: "A sheep or lamb appears or baas.", family: "creature" },
  cowMoo: { ...fx("cowMoo", 0.75), durationMs: 10000, describe: "A cow appears or moos.", family: "creature" },
  pigOink: { ...fx("pigOink", 0.7), durationMs: 10000, describe: "A pig appears, oinks, snorts or squeals.", family: "creature" },
  duckQuack: { ...fx("duckQuack", 0.7), durationMs: 10000, describe: "A duck appears or quacks.", family: "creature" },
  chicken: { ...fx("chicken", 0.7), durationMs: 10000, describe: "A chicken, hen, rooster or chick appears, clucks or cheeps.", family: "creature" },
  horseNeigh: { ...fx("horseNeigh", 0.7), durationMs: 10000, describe: "A horse or pony neighs, whinnies or snorts.", family: "creature" },
  horseTrot: { ...fx("horseTrot", 0.75), durationMs: 10000, describe: "A horse trots or clip-clops along, or a cart is pulled by a horse." },
  owlScreech: { ...fx("owlScreech", 0.6), durationMs: 10000, describe: "An owl hoots or screeches.", family: "creature" },
  crowCaw: { ...fx("crowCaw", 0.6), durationMs: 10000, describe: "A crow, raven or magpie appears or caws.", family: "creature" },
  mosquito: { ...fx("mosquito", 0.6), durationMs: 10000, describe: "A mosquito, fly or insect buzzes annoyingly." },
  laugh: { ...fx("laugh", 0.7), durationMs: 10000, describe: "Someone laughs, giggles or chuckles happily.", family: "voice" },
  evilLaugh: { ...fx("evilLaugh", 0.75), durationMs: 10000, describe: "A villain, witch, wizard or baddie laughs wickedly or cackles.", family: "voice" },
  cheer: { ...fx("cheer", 0.7), durationMs: 10000, describe: "A crowd cheers, celebrates or roars with joy." },
  applause: { ...fx("applause", 0.7), durationMs: 10000, describe: "People clap or applaud." },
  crowdShout: { ...fx("crowdShout", 0.65), durationMs: 10000, describe: "A crowd shouts, argues, jeers or riots." },
  battleCry: { ...fx("battleCry", 0.75), durationMs: 10000, describe: "Someone shouts a battle cry, yells 'charge!' or roars into a fight.", family: "voice" },
  scream: { ...fx("scream", 0.7), durationMs: 10000, describe: "Someone screams or shrieks in fright.", family: "voice" },
  gasp: { ...fx("gasp", 0.7), durationMs: 10000, describe: "Someone gasps in surprise or shock.", family: "voice" },
  sneeze: { ...fx("sneeze", 0.75), durationMs: 10000, describe: "Someone sneezes.", family: "voice" },
  baby: { ...fx("baby", 0.65), durationMs: 10000, describe: "A baby cries, wails or babbles.", family: "voice" },
  snore: { ...fx("snore", 0.7), durationMs: 10000, describe: "Someone falls asleep or snores.", family: "voice" },
  burp: { ...fx("burp", 0.8), durationMs: 10000, describe: "Someone burps.", family: "voice" },
  breathing: { ...fx("breathing", 0.6), durationMs: 10000, describe: "Something breathes heavily or wheezes in the dark." },
  door: { ...fx("door", 0.7), durationMs: 10000, describe: "A door opens or closes." },
  doorSlam: { ...fx("doorSlam", 0.75), durationMs: 10000, describe: "A door slams or bangs shut." },
  knock: { ...fx("knock", 0.75), durationMs: 10000, describe: "Someone knocks on a door." },
  creak: { ...fx("creak", 0.7), durationMs: 10000, describe: "Something creaks \u2014 floorboards, a gate, a rope, a ship's timbers or a rickety bridge." },
  stairs: { ...fx("stairs", 0.7), durationMs: 10000, describe: "Someone climbs, creeps or clatters up or down stairs." },
  thud: { ...fx("thud", 0.8), durationMs: 10000, describe: "Something heavy falls, drops or lands with a thud." },
  stepsWood: { ...fx("stepsWood", 0.7), durationMs: 10000, describe: "Someone walks across wooden floorboards, a deck or a bridge." },
  stepsStone: { ...fx("stepsStone", 0.7), durationMs: 10000, describe: "Someone walks on stone \u2014 a castle, a cobbled street, a dungeon or a cave." },
  stepsSand: { ...fx("stepsSand", 0.7), durationMs: 10000, describe: "Someone walks on sand or a beach." },
  stepsWater: { ...fx("stepsWater", 0.7), durationMs: 10000, describe: "Someone splashes or wades through water, puddles or a stream." },
  stepsMud: { ...fx("stepsMud", 0.7), durationMs: 10000, describe: "Someone squelches through mud or a bog." },
  punch: { ...fx("punch", 0.8), durationMs: 10000, describe: "Someone is hit, punched, bonked or knocked over, or something thrown lands with a thump." },
  swords: { ...fx("swords", 0.8), durationMs: 10000, describe: "Swords clash \u2014 a fight, duel or battle." },
  swordDraw: { ...fx("swordDraw", 0.75), durationMs: 10000, describe: "Someone draws a sword or blade from its sheath." },
  swish: { ...fx("swish", 0.7), durationMs: 10000, describe: "Something swishes or swings through the air \u2014 a sword, a stick, a whip or a tail." },
  arrow: { ...fx("arrow", 0.75), durationMs: 10000, describe: "An arrow is shot from a bow, or thuds into a target." },
  cannon: { ...fx("cannon", 0.85), durationMs: 10000, describe: "A cannon fires or booms." },
  explosion: { ...fx("explosion", 0.85), durationMs: 10000, describe: "Something explodes, bursts or blows up." },
  pistol: { ...fx("pistol", 0.75), durationMs: 10000, describe: "A pistol, musket or gun fires." },
  trap: { ...fx("trap", 0.75), durationMs: 10000, describe: "A trap snaps shut, springs or is triggered." },
  glassSmash: { ...fx("glassSmash", 0.75), durationMs: 10000, describe: "Glass, a window, a bottle or a plate smashes or breaks." },
  glassClink: { ...fx("glassClink", 0.7), durationMs: 10000, describe: "Glasses clink \u2014 a toast, a drink poured, or cups knocked together." },
  cork: { ...fx("cork", 0.7), durationMs: 10000, describe: "A cork or bottle pops open." },
  chest: { ...fx("chest", 0.75), durationMs: 10000, describe: "A treasure chest, trunk or box is opened or shut." },
  coins: { ...fx("coins", 0.8), durationMs: 10000, describe: "Coins jingle \u2014 treasure, gold, money or a reward." },
  chains: { ...fx("chains", 0.8), durationMs: 10000, describe: "Chains rattle \u2014 a prisoner, a dungeon, shackles, armour or a ghost." },
  bubbles: { ...fx("bubbles", 0.7), durationMs: 10000, describe: "Bubbles blub \u2014 a potion, a cauldron, something underwater or sinking." },
  rope: { ...fx("rope", 0.7), durationMs: 10000, describe: "A rope is hauled, pulled tight or creaks \u2014 sails, a bucket from a well, climbing." },
  splash: { ...fx("splash", 0.8), durationMs: 10000, describe: "Something or someone splashes or falls into water." },
  churchBell: { ...fx("churchBell", 0.7), durationMs: 10000, describe: "A church bell, castle bell or big bell rings or tolls." },
  spell: { ...fx("spell", 0.8), durationMs: 10000, describe: "Magic happens \u2014 a spell is cast, a wand is waved, a fairy sparkles." },
  teleport: { ...fx("teleport", 0.8), durationMs: 10000, describe: "Someone or something vanishes, teleports, appears out of thin air or shrinks or grows by magic." },
  curse: { ...fx("curse", 0.8), durationMs: 10000, describe: "A curse, hex or dark spell is cast by a witch, sorcerer or evil wizard." },
  heal: { ...fx("heal", 0.8), durationMs: 10000, describe: "Someone is healed, blessed, or saved by good magic." },
  freeze: { ...fx("freeze", 0.8), durationMs: 10000, describe: "Something freezes, turns to ice or is frozen by magic." },
  zap: { ...fx("zap", 0.7), durationMs: 10000, describe: "Lightning, electricity or a magic bolt zaps someone." },
  win: { ...fx("win", 0.7), durationMs: 10000, describe: "The heroes win, succeed, find the treasure or the story reaches a happy ending." },
  fail: { ...fx("fail", 0.7), durationMs: 10000, describe: "A plan fails, someone loses, or something goes sadly wrong." },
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
  for (const a of Object.values(accents) as Accent[]) {
    out.set(a.id, a);
    for (const f of a.variants ?? []) out.set(f, { id: f, file: f, volume: a.volume });
  }
  return [...out.values()];
}
