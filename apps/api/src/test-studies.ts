import type { StudyDefinition } from "@eutropia/core";

/**
 * A study with no delay on messages, for tests of other things that don't want to wait. A
 * spell-check needs the delay's time, so it goes too: from the mediators, and from every state
 * that runs it. What the states tell people is left as it is.
 */
export function withNoDelay(study: StudyDefinition): StudyDefinition {
  const spellChecks = study.mediators.flatMap((mediator) =>
    mediator.kind === "spell-check" ? [mediator.key] : [],
  );
  return {
    ...study,
    delay: { kind: "none" },
    mediators: study.mediators.filter((mediator) => mediator.kind !== "spell-check"),
    channels: study.channels.map((channel) => ({
      ...channel,
      states: Object.fromEntries(
        Object.entries(channel.states).map(([name, state]) => [
          name,
          { ...state, mediators: state.mediators.filter((key) => !spellChecks.includes(key)) },
        ]),
      ),
    })),
  };
}
