/**
 * A word-list filter: which of a study's words and phrases a message holds. It runs on what was
 * typed, before any spell-check.
 */

const asWritten = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The entries of a list that occur in a text, each once, in the list's order and as the list
 * writes them. Case is ignored. An entry matches only as whole words: "idiot" is in "You IDIOT."
 * but not in "idiotic". A phrase matches as a run of words, with any whitespace between them.
 */
export function matchList(text: string, list: string[]): string[] {
  const found: string[] = [];
  for (const entry of list) {
    const words = entry.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    // A word's edge is where a letter or digit stops.
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}])${words.map(asWritten).join("\\s+")}(?![\\p{L}\\p{N}])`,
      "iu",
    );
    if (pattern.test(text) && !found.includes(entry)) found.push(entry);
  }
  return found;
}
