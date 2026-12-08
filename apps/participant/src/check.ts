import { type FlowView, fill, type Texts } from "@eutropia/core";

type CheckView = Extract<FlowView, { kind: "check" }>;

/**
 * What a check screen shows: the question to answer, a wrong try and how many are left, or, once
 * none are, the right answer. The server decides each; this only reads its view.
 */
export type CheckStatus =
  | { kind: "asking" }
  | { kind: "wrong"; triesLeft: number }
  | { kind: "answer"; text: string };

export function checkStatus(view: CheckView): CheckStatus {
  if (view.triesLeft === 0) {
    const right = view.options.find((option) => option.key === view.answer);
    return { kind: "answer", text: right?.text ?? "" };
  }
  if (view.last && !view.last.correct) return { kind: "wrong", triesLeft: view.triesLeft };
  return { kind: "asking" };
}

/** The number of the try the screen is asking for, which the server checks against its own. */
export function nextTry(view: CheckView): number {
  return view.tries - view.triesLeft + 1;
}

/** "That's not right. You have 1 more try." */
export function wrongText(triesLeft: number, texts: Texts): string {
  return fill(triesLeft === 1 ? texts.checkWrongOne : texts.checkWrongMany, { count: triesLeft });
}
