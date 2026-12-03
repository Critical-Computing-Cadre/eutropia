/**
 * Made-up map-task messages, with typos, for measuring the spell-check. Nothing here came from a
 * participant: every message is built from the templates below, so the same seed always gives the
 * same messages.
 */

export interface MadeUp {
  role: "giver" | "follower";
  /** The map set it was written for, whose landmarks the checks protect. */
  set: string;
  text: string;
  /** What was done to it: no typo, a typo in an ordinary word, or one in a landmark's name. */
  typo: "none" | "word" | "landmark";
}

/** A small random number generator with a seed (mulberry32), so a run can be repeated. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// {L} and {M} are landmarks on the writer's map; {D} and {E} are directions.
const GIVER = [
  "Start at the bottom left and go up towards the {L}.",
  "Go {D} around the {L} and keep going until you reach the {M}.",
  "Now head {D}, past the {L}, and stop just before the {M}.",
  "Keep the {L} on your {D} and walk straight on.",
  "From the {L} go diagonally up to the top right corner.",
  "Turn {D} when you get to the {L}, then follow the path.",
  "You should be between the {L} and the {M} now.",
  "Go a little further {D}, then curve back towards the {L}.",
  "The finish is above the {L}, near the edge of the map.",
  "Draw a line from the start straight to the {L}.",
];
const FOLLOWER = [
  "Do you mean the {L}? I can see it near the middle.",
  "Should I go {D} or {E} at the {L}?",
  "I don't have the {L} on my map. Where is it?",
  "Okay, I'm at the {L}. What next?",
  "How far past the {M} should I go?",
  "Is the finish close to the {L} or further {D}?",
  "Got it, going {D} now.",
  "Wait, which side of the {L} do I pass on?",
  "I think my {L} is in a different place from yours.",
  "Done. Shall I press finish?",
];
const DIRECTIONS = ["left", "right", "up", "down", "north", "south", "east", "west"];

/** One typo in a word: two letters swapped, one dropped, one doubled, or one changed. */
function misspell(word: string, random: () => number): string {
  // Swapping two letters that are the same, or changing one to itself, changes nothing.
  for (let tries = 0; tries < 10; tries++) {
    const typed = misspellOnce(word, random);
    if (typed !== word) return typed;
  }
  return `${word}${word.at(-1) ?? ""}`;
}

function misspellOnce(word: string, random: () => number): string {
  const letters = [...word];
  if (letters.length < 3) return `${word}${word.at(-1) ?? ""}`;
  // Not the first letter, which people rarely get wrong.
  const at = 1 + Math.floor(random() * (letters.length - 2));
  const kind = Math.floor(random() * 4);
  if (kind === 0) {
    [letters[at], letters[at + 1]] = [letters[at + 1] ?? "", letters[at] ?? ""];
  } else if (kind === 1) {
    letters.splice(at, 1);
  } else if (kind === 2) {
    letters.splice(at, 0, letters[at] ?? "");
  } else {
    const nearby = "abcdefghijklmnopqrstuvwxyz";
    letters[at] = nearby[Math.floor(random() * nearby.length)] ?? "e";
  }
  return letters.join("");
}

const pick = <T>(list: T[], random: () => number): T =>
  list[Math.floor(random() * list.length)] as T;

/** Words long enough to misspell, and not part of a landmark's name. */
function plainWords(text: string, names: string[]): number[] {
  const inNames = new Set(names.flatMap((name) => name.toLowerCase().split(" ")));
  return text
    .split(" ")
    .flatMap((word, at) =>
      /^[a-z]{4,}[.,?]?$/i.test(word) && !inNames.has(word.replace(/[.,?]$/, "").toLowerCase())
        ? [at]
        : [],
    );
}

/**
 * `count` messages, half from givers and half from followers, each written for one of the map
 * sets given (its landmarks are on the writer's own map). About a fifth have no typo, a sixth have
 * one inside a landmark's name, and the rest have one or two in ordinary words.
 */
export function madeUpMessages(
  count: number,
  sets: Record<string, { giver: string[]; follower: string[] }>,
  seed = 1,
): MadeUp[] {
  const random = seeded(seed);
  const setKeys = Object.keys(sets);
  const messages: MadeUp[] = [];
  for (let i = 0; i < count; i++) {
    const role = i % 2 === 0 ? "giver" : "follower";
    const set = pick(setKeys, random);
    const names = sets[set]?.[role] ?? [];
    const first = pick(names, random);
    const second = pick(
      names.filter((name) => name !== first),
      random,
    );
    let text = pick(role === "giver" ? GIVER : FOLLOWER, random)
      .replace("{L}", first)
      .replace("{M}", second ?? first)
      .replace("{D}", pick(DIRECTIONS, random))
      .replace("{E}", pick(DIRECTIONS, random));

    const roll = random();
    let typo: MadeUp["typo"] = "none";
    if (roll < 0.2) {
      typo = "none";
    } else if (roll < 0.37 && text.includes(first)) {
      typo = "landmark";
      const words = first.split(" ");
      const at = Math.floor(random() * words.length);
      words[at] = misspell(words[at] ?? "", random);
      text = text.replace(first, words.join(" "));
    } else {
      const candidates = plainWords(text, names);
      if (candidates.length > 0) {
        typo = "word";
        const words = text.split(" ");
        const howMany = random() < 0.7 ? 1 : 2;
        for (let n = 0; n < howMany; n++) {
          const at = pick(candidates, random);
          const word = words[at] ?? "";
          // Punctuation stays where it was, after the word.
          const [, core = "", tail = ""] = /^([a-z]+)(.*)$/i.exec(word) ?? [];
          words[at] = `${misspell(core, random)}${tail}`;
        }
        text = words.join(" ");
      }
    }
    messages.push({ role, set, text, typo });
  }
  return messages;
}
