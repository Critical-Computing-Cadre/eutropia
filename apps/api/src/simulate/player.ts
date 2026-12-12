import { randomUUID } from "node:crypto";
import { createRandom, type Ending, type FlowView, REACTIONS, TOLD_KEY } from "@eutropia/core";
import type { MapView, Point } from "@eutropia/tasks";
import type { TestClient } from "../test-client.ts";
import { answerFor } from "./answers.ts";

/** How a simulated player behaves. Everything it chooses comes from `seed`. */
export interface Plan {
  seed: number;
  /**
   * The right option at a check, as an attentive person knows it from the page before. Left out,
   * or with `missChecks`, the player tries the options in turn, from the first.
   */
  rightOption?: (stage: string) => Promise<string | null>;
  /** Tries the first option of a check every time, and so uses up its tries. */
  missChecks?: boolean;
  /** Says nothing when a scripted member asks a question, and so lets its window close. */
  silent?: boolean;
  /** Presses Withdraw on a withdraw page, instead of Keep. */
  withdraw?: boolean;
  /** How long the follower waits for directions before drawing anyway. */
  listenMs?: number;
  /** Stops the player, as running out of time does: on Ctrl-C, for one. */
  signal?: AbortSignal;
}

/** What a simulated player did, for the report. */
export interface Played {
  /** The stages it was on, in order, each once. */
  stages: string[];
  /** Rounds it ended with Finish. */
  finished: string[];
  sent: number;
  /** Quick replies it tapped. */
  tapped: number;
  strokes: number;
  withdrew: boolean;
  /** How its session ended, or null if it ran out of time first. */
  ending: Ending | null;
  /** Anything the server refused, in its words. */
  problems: string[];
}

const TICK_MS = 25;
/** How long a player waits for the server to accept a message before giving up on it. */
const SEND_WITHIN_MS = 10_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Waits for `work`, for at most `ms`. True if it settled in time. The timer is cleared either way,
 * so a run that's done isn't kept going until its time limit.
 */
export async function settledWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([work.then(() => true), limit]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The landmarks a giver names, in the order the route passes them: for each point of the route,
 * the nearest landmark, each named once.
 */
export function landmarksAlong(map: MapView): string[] {
  const named: string[] = [];
  for (const point of map.route ?? []) {
    let nearest: { name: string; distance: number } | null = null;
    for (const landmark of map.landmarks) {
      const distance = Math.hypot(landmark.at[0] - point[0], landmark.at[1] - point[1]);
      if (!nearest || distance < nearest.distance) nearest = { name: landmark.name, distance };
    }
    if (nearest && !named.includes(nearest.name)) named.push(nearest.name);
  }
  return named;
}

/**
 * Where the finish is, as the giver says it: how far it is from a landmark, in a form only
 * another simulated player reads, like "Stop 0.031,-0.020 from the lighthouse."
 */
export function finishHint(map: MapView, last: string): string | null {
  const landmark = map.landmarks.find((candidate) => candidate.name === last);
  if (!landmark || !map.finish) return null;
  const dx = (map.finish[0] - landmark.at[0]).toFixed(3);
  const dy = (map.finish[1] - landmark.at[1]).toFixed(3);
  return `Stop ${dx},${dy} from ${last}.`;
}

/** The finish, if the follower was told where it is from a landmark it can see. */
function finishFrom(map: MapView, heard: string): Point | null {
  const hint = /Stop (-?[\d.]+),(-?[\d.]+) from (.+?)\./.exec(heard);
  if (!hint) return null;
  const landmark = map.landmarks.find((candidate) => candidate.name === hint[3]);
  if (!landmark) return null;
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  return [clamp(landmark.at[0] + Number(hint[1])), clamp(landmark.at[1] + Number(hint[2]))];
}

/**
 * The follower's path: from the start, through each landmark it was told of that it can see, and
 * on to the finish if it was told where that is from a landmark it can see.
 */
export function pathThrough(map: MapView, heard: string): Point[] {
  const finish = finishFrom(map, heard);
  const directions = heard.replace(/Stop -?[\d.]+,-?[\d.]+ from .+?\./g, "").toLowerCase();
  const told = map.landmarks
    .map((landmark) => ({ landmark, at: directions.indexOf(landmark.name.toLowerCase()) }))
    .filter(({ at }) => at >= 0)
    .sort((a, b) => a.at - b.at)
    .map(({ landmark }) => landmark.at);
  // Told of nothing it can see: a short line from the start, so there's something to score.
  const ahead: Point = [Math.min(1, map.start[0] + 0.1), Math.min(1, map.start[1] + 0.1)];
  if (finish) return [map.start, ...told, finish];
  return [map.start, ...(told.length > 0 ? told : [ahead])];
}

/**
 * Takes one person through a session as the server shows it to them, through the same socket
 * protocol as the app, until it ends or `withinMs` runs out. It does each stage once:
 * Continue on pages, scores and held pages; an answer to every question; each option of a check in
 * turn; Keep (or Withdraw) on a withdraw page; and in a round of the map task, the giver names the
 * landmarks along its route, and the follower draws through those it can see and presses Finish.
 * In a scripted round it opens the group from the chat list, and when a member asks it something,
 * taps a quick reply or types an answer, chosen by its seed, or with `silent`, says nothing. In
 * the Messenger look it may also react to a member's line, forward one, open a card's article,
 * and quote the question in its typed answer, each by its seed and only where the round allows.
 */
export async function playSession(
  client: TestClient,
  plan: Plan,
  withinMs: number,
): Promise<Played> {
  const random = createRandom(plan.seed);
  const played: Played = {
    stages: [],
    finished: [],
    sent: 0,
    tapped: 0,
    strokes: 0,
    withdrew: false,
    ending: null,
    problems: [],
  };
  const done = new Set<string>();
  const rounds = new Map<string, Promise<void>>();
  const seenErrors = new Set<unknown>();
  const until = Date.now() + withinMs;
  const going = () => Date.now() < until && !plan.signal?.aborted;

  while (going()) {
    for (const message of client.others) {
      if (message.type !== "error" || seenErrors.has(message)) continue;
      seenErrors.add(message);
      played.problems.push(
        `${message.code} on ${client.flow.view.key}${"questions" in message ? `: ${String(message.questions)}` : ""}`,
      );
    }
    const view = client.flow.view;
    if (view.kind === "end") {
      played.ending = view.ending;
      if (!played.stages.includes(view.key)) played.stages.push(view.key);
      break;
    }
    if (!played.stages.includes(view.key) && view.kind !== "told") played.stages.push(view.key);
    act(view);
    await sleep(TICK_MS);
  }
  // A round still playing when time ran out is left: waiting on it could hold up the whole run.
  await settledWithin(
    Promise.all(rounds.values()),
    Math.max(0, until - Date.now()) + SEND_WITHIN_MS,
  );
  return played;

  /** Does what a stage asks, once for each thing it asks. */
  function act(view: FlowView): void {
    // A check is tried again after each wrong try, so its marker includes the tries left.
    const marker =
      view.kind === "check"
        ? `${view.key}:${view.triesLeft}:${view.answer ?? ""}`
        : `${view.kind}:${view.key}`;
    if (done.has(marker)) return;
    switch (view.kind) {
      case "page":
      case "score":
      case "held":
        done.add(marker);
        client.continueFrom(view.key);
        return;
      case "told":
        done.add(marker);
        client.continueFrom(TOLD_KEY);
        return;
      case "link":
        done.add(marker);
        client.sendRaw({ type: "opened", stage: view.key });
        client.continueFrom(view.key);
        return;
      case "questions": {
        done.add(marker);
        const values = Object.fromEntries(
          view.questions.map((question) => [question.key, answerFor(question, random)]),
        );
        client.answer(view.key, values);
        return;
      }
      case "check": {
        done.add(marker);
        if (view.last?.correct) return;
        if (view.triesLeft === 0) {
          client.continueFrom(view.key);
          return;
        }
        const tried = view.tries - view.triesLeft;
        const inTurn = plan.missChecks
          ? view.options[0]?.key
          : view.options[tried % view.options.length]?.key;
        const knows = plan.missChecks ? undefined : plan.rightOption;
        void (async () => {
          const option = (knows ? await knows(view.key) : null) ?? inTurn;
          if (option) client.check(view.key, option, tried + 1);
        })();
        return;
      }
      case "withdraw":
        done.add(marker);
        if (plan.withdraw) {
          played.withdrew = true;
          client.sendRaw({ type: "withdraw", stage: view.key });
        } else {
          client.continueFrom(view.key);
        }
        return;
      case "chats":
        done.add(marker);
        client.sendRaw({ type: "open-chat", stage: view.key });
        return;
      case "activity":
        done.add(marker);
        rounds.set(view.key, view.group ? playScripted(view) : playActivity(view));
        return;
      default:
        // The lobby, waiting for the others: nothing to press.
        return;
    }
  }

  /**
   * A round with scripted members: wait for a member's question, and answer it by plan. The
   * members only ever post their script's lines, so there's nothing else to say.
   */
  async function playScripted(view: Extract<FlowView, { kind: "activity" }>): Promise<void> {
    const stage = view.key;
    const still = () => client.flow.view.key === stage && going();
    const asked = () => {
      const now = client.flow.view;
      return now.kind === "activity" && now.key === stage ? now.quick : [];
    };
    while (still() && asked().length === 0) await sleep(TICK_MS * 4);
    // By the question, the rumor and its verdict are there, however the script is timed.
    const along = playAlong(view, still);
    const quick = asked();
    if (!still() || quick.length === 0 || plan.silent) return await along;
    // A moment to read the question, as a person would take.
    await sleep(500 + random() * 1000);
    if (!still()) return;
    if (random() < 0.5) {
      const reply = quick[Math.floor(random() * quick.length)];
      if (!reply) return;
      client.sendRaw({ type: "quick", stage, key: reply.key });
      played.tapped++;
      return await along;
    }
    // Typed, it sometimes quotes the question, as swiping it to reply would.
    const question = view.features.replies && random() < 0.5 ? membersLines(stage).at(-1) : null;
    try {
      await client.send("Hmm, I'd check it first.", undefined, stage, question?.messageId);
      played.sent++;
    } catch (error) {
      played.problems.push(`sending in ${stage}: ${String(error)}`);
    }
    await along;
  }

  /** The members' lines delivered so far in a round, oldest first. */
  function membersLines(stage: string) {
    return client.items
      .map((item) => item.delivery)
      .filter((delivery) => delivery.stage === stage && delivery.clientId === null);
  }

  /**
   * Once a member has asked their question: after a moment to read, by its seed, react to a member's line,
   * open a card's article and read some of it, and open the forward sheet, then send or cancel.
   * Each only where the round has it on.
   */
  async function playAlong(
    view: Extract<FlowView, { kind: "activity" }>,
    still: () => boolean,
  ): Promise<void> {
    const stage = view.key;
    const { features } = view;
    await sleep(300 + random() * 700);
    if (!still()) return;
    const lines = membersLines(stage);
    const pick = <T>(from: T[]) => from[Math.floor(random() * from.length)];
    const reactTo = features.reactions && random() < 0.6 ? pick(lines) : undefined;
    if (reactTo) {
      const emoji = pick([...REACTIONS]) ?? "👍";
      client.sendRaw({ type: "react", stage, messageId: reactTo.messageId, emoji });
    }
    const card =
      view.links === "article" && random() < 0.6
        ? lines.find((line) => line.content?.card?.article)
        : undefined;
    if (card) {
      client.sendRaw({ type: "article-opened", stage, messageId: card.messageId });
      await sleep(300 + random() * 1200);
      client.sendRaw({
        type: "article-closed",
        stage,
        messageId: card.messageId,
        furthest: Math.round(random() * 100) / 100,
      });
    }
    const forward =
      features.forward && view.chats.length > 0 && random() < 0.5 ? pick(lines) : undefined;
    if (forward && still()) {
      const about = { stage, messageId: forward.messageId };
      client.sendRaw({ type: "forward-opened", ...about });
      await sleep(200 + random() * 600);
      if (random() < 0.7) {
        const chats = view.chats.filter(() => random() < 0.4).map((chat) => chat.key);
        const first = pick(view.chats)?.key;
        client.sendRaw({
          type: "forward",
          ...about,
          clientId: randomUUID(),
          chats: chats.length > 0 ? chats.slice(0, 5) : first ? [first] : [],
        });
      } else {
        client.sendRaw({ type: "forward-cancelled", ...about });
      }
    }
  }

  /** A chat, or a round of the map task, from this seat's side. */
  async function playActivity(view: Extract<FlowView, { kind: "activity" }>): Promise<void> {
    const stage = view.key;
    const still = () => client.flow.view.key === stage && going();
    const say = async (text: string) => {
      if (!still()) return;
      // The server answers an accepted message, but a round can end before it does, and then it
      // never will. So a player waits a while and moves on.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<"late">((resolve) => {
        timer = setTimeout(() => resolve("late"), SEND_WITHIN_MS);
      });
      try {
        const sent = await Promise.race([client.send(text, undefined, stage), late]);
        if (sent === "late") {
          if (still()) played.problems.push(`a message in ${stage} was never accepted`);
        } else {
          played.sent++;
        }
      } catch (error) {
        played.problems.push(`sending in ${stage}: ${String(error)}`);
      } finally {
        clearTimeout(timer);
      }
    };
    const task = view.task;
    if (!task) {
      await say("Hello from a simulated player.");
      return;
    }
    if (!task.canDraw) {
      // The giver: name the landmarks along the route, a few at a time.
      const names = landmarksAlong(task.map);
      if (names.length === 0) await say("Start where you are and head across.");
      for (let at = 0; at < names.length; at += 2) {
        await say(`Go past ${names.slice(at, at + 2).join(" and then ")}.`);
      }
      const hint = finishHint(task.map, names.at(-1) ?? "");
      if (hint) await say(hint);
      return;
    }
    // The follower: listen for directions, then draw through what it was told and finish.
    await say("Ready when you are.");
    const listenUntil = Date.now() + (plan.listenMs ?? 8000);
    const heard = () =>
      client.items
        .filter((item) => item.delivery.stage === stage && item.delivery.fromSeat !== client.seat)
        .map((item) => item.delivery.text)
        .join(" ");
    while (still() && Date.now() < listenUntil && !/Stop -?[\d.]+,/.test(heard())) {
      await sleep(TICK_MS * 4);
    }
    // A little longer, for the rest of the directions to arrive.
    const settle = Date.now() + 1500;
    while (still() && Date.now() < settle) await sleep(TICK_MS * 4);
    if (!still()) return;
    const path = pathThrough(task.map, heard());
    // Jittered a little, so two runs with different seeds don't draw the same line.
    const drawn = path.map(
      ([x, y]): Point => [
        Math.min(1, Math.max(0, x + (random() - 0.5) * 0.02)),
        Math.min(1, Math.max(0, y + (random() - 0.5) * 0.02)),
      ],
    );
    client.stroke(stage, { kind: "line", points: drawn });
    played.strokes++;
    if (task.canFinish && still()) {
      client.finish(stage);
      played.finished.push(stage);
    }
  }
}
