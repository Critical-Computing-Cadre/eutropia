import { type FilterMediator, mediatorRuns, type StudyDefinition } from "@eutropia/core";
import { matchList } from "@eutropia/mediators";

/** What one filter found in a message. */
export interface FilterHit {
  mediator: string;
  action: FilterMediator["messages"];
  matched: string[];
}

/**
 * The filters of a channel that run in a round's state and find something in what was typed.
 * Each gives the entries it matched, in its list's order. A filter that finds nothing isn't here.
 */
export function filterHits(
  study: StudyDefinition,
  channelKey: string,
  state: string | null,
  text: string,
): FilterHit[] {
  const hits: FilterHit[] = [];
  for (const mediator of study.mediators) {
    if (mediator.kind !== "filter" || mediator.channel !== channelKey) continue;
    if (!mediatorRuns(study, mediator.key, channelKey, state)) continue;
    const matched = matchList(text, mediator.list);
    if (matched.length > 0)
      hits.push({ mediator: mediator.key, action: mediator.messages, matched });
  }
  return hits;
}

/** How the word lists judged a note: shown and listed, or kept back. */
export interface NoteScreen {
  screen: "flagged" | "withheld";
  /** The entries that matched, each once, in the order of the filters and their lists. */
  matched: string[];
}

/**
 * What the study's filters make of a note someone wrote for their partner. Every filter that
 * says what to do with notes is used, whatever its channel: a note is written outside any chat.
 * If any filter that withholds finds something, the note is withheld; otherwise, if one that
 * flags does, it's flagged. Null when nothing is found.
 */
export function noteScreen(
  study: Pick<StudyDefinition, "mediators">,
  text: string,
): NoteScreen | null {
  const matched: string[] = [];
  let withheld = false;
  for (const mediator of study.mediators) {
    if (mediator.kind !== "filter" || mediator.notes === undefined) continue;
    const found = matchList(text, mediator.list);
    if (found.length === 0) continue;
    if (mediator.notes === "withhold") withheld = true;
    for (const entry of found) if (!matched.includes(entry)) matched.push(entry);
  }
  if (matched.length === 0) return null;
  return { screen: withheld ? "withheld" : "flagged", matched };
}
