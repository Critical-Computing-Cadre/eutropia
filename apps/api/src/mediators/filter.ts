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
