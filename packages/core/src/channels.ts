import type { Cell } from "./design.ts";
import type { Stage, StudyDefinition } from "./study.ts";

/**
 * Channel states: what a channel is like in each round, which the world's cell decides, and what
 * people are told about it.
 */

interface WithStates {
  key: string;
  states: Record<string, { claims: string[]; mediators: string[] }>;
}

/** A line for each thing a state tells people runs that its mediators don't include. */
export function unbackedClaims(channels: WithStates[]): string[] {
  return channels.flatMap((channel) =>
    Object.entries(channel.states).flatMap(([name, state]) =>
      state.claims
        .filter((claim) => !state.mediators.includes(claim))
        .map(
          (claim) =>
            `channels.${channel.key}.states.${name} tells people "${claim}" runs, and it doesn't`,
        ),
    ),
  );
}

/** What a study tells people that isn't so. Each needs an IRB's approval. */
export function deceptionOf(study: StudyDefinition): string[] {
  const found = unbackedClaims(study.channels);
  if (study.tellings.partnerIsAgent === "hidden") {
    found.push(
      "tellings.partnerIsAgent is hidden: people won't be told their partner is an AI. That is deception, and needs your IRB's approval.",
    );
  }
  return found;
}

function channelOf(study: StudyDefinition, channelKey: string) {
  const channel = study.channels.find((candidate) => candidate.key === channelKey);
  if (!channel) throw new Error(`The study ${study.name} has no channel ${channelKey}.`);
  return channel;
}

const hasStates = (channel: { states: object }) => Object.keys(channel.states).length > 0;

/**
 * The state of a round's channel for a world in this cell. A level that gives the round a state
 * decides it; when several factors do, the later one wins, as with maps. Null when the channel
 * has no states.
 */
export function stateFor(study: StudyDefinition, cell: Cell, stage: Stage): string | null {
  if (!("channel" in stage)) throw new Error(`The stage ${stage.key} has no channel.`);
  if (!hasStates(channelOf(study, stage.channel))) return null;
  if (stage.step !== "activity" || !stage.round) {
    throw new Error(`The stage ${stage.key} isn't a round.`);
  }
  let state: string | undefined;
  for (const factor of study.design?.factors ?? []) {
    const level = factor.levels.find((candidate) => candidate.key === cell.levels[factor.key]);
    const given = level?.rounds[String(stage.round.number)]?.state;
    if (given !== undefined) state = given;
  }
  if (state === undefined) throw new Error(`The cell ${cell.key} has no state for ${stage.key}.`);
  return state;
}

/**
 * The state of the first round on a channel at or after a stage, by its key: what a telling or a
 * check there is about. Null when there's no such round, or the channel has no states.
 *
 * It takes the stage's key, not the stage, because two parses of one study have equal stages
 * that aren't the same objects, and a stage from one isn't found in the other's flow.
 */
export function stateAhead(
  study: StudyDefinition,
  cell: Cell,
  stageKey: string,
  channelKey: string,
): string | null {
  const at = study.flow.findIndex((stage) => stage.key === stageKey);
  if (at < 0) throw new Error(`The study ${study.name} has no stage ${stageKey}.`);
  const next = study.flow
    .slice(at)
    .find((stage) => stage.step === "activity" && stage.channel === channelKey);
  return next ? stateFor(study, cell, next) : null;
}

/** The label on messages in a channel: its state's, or else the channel's own. */
export function labelFor(
  study: StudyDefinition,
  channelKey: string,
  state: string | null,
): string | null {
  const channel = channelOf(study, channelKey);
  if (state === null) return channel.label;
  const found = channel.states[state];
  if (!found) throw new Error(`The channel ${channelKey} has no state ${state}.`);
  return found.label;
}

/**
 * Whether a mediator runs in a channel's state. On a channel without states every mediator runs.
 * On one with states, only those its state lists, by key.
 */
export function mediatorRuns(
  study: StudyDefinition,
  mediatorKey: string | undefined,
  channelKey: string,
  state: string | null,
): boolean {
  const channel = channelOf(study, channelKey);
  if (!hasStates(channel)) return true;
  if (mediatorKey === undefined || state === null) return false;
  return channel.states[state]?.mediators.includes(mediatorKey) ?? false;
}
