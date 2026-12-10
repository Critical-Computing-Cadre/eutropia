import {
  type ClientMessage,
  type FeatureKey,
  interfaceTexts,
  type ParticipantTexts,
  PING_EVERY_MS,
  type Reaction,
  SILENT_AFTER_MS,
  serverMessageSchema,
} from "@eutropia/core";
import type { Stroke } from "@eutropia/tasks";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { featuresIn } from "./chat";
import { serverUrl } from "./config";
import type { Values } from "./flow";
import { steadyNow, type ToldFlow } from "./Shell";
import {
  addItem,
  addMine,
  emptyTimeline,
  markFailed,
  type Quote,
  type Timeline,
  unsent,
} from "./timeline";

/** How long to wait before trying again, growing each time, in milliseconds. */
const RETRY_MS = [1000, 2000, 4000, 8000, 10_000];
/** Typing counts as stopped this long after the last key. */
const TYPING_IDLE_MS = 3000;

export interface Partner {
  seat: string;
  /** What the study says to call them, or null for "Your partner". */
  name: string | null;
  online: boolean;
  typing: boolean;
  /** An AI, as far as the study lets this seat know. */
  agent: boolean;
}

/** A set of suggested replies offered to this seat. */
export interface Offered {
  id: string;
  items: string[];
}

export interface Chat {
  timeline: Timeline;
  connected: boolean;
  partners: Partner[];
  /** Where the seat is in the study. Null until the server has said. */
  flow: ToldFlow | null;
  /**
   * What this seat can see now: the round's, in an activity, and `ready`'s anywhere else. Null
   * until the server has said.
   */
  features: Record<FeatureKey, boolean> | null;
  /** The questions the server refused in the last answers sent, by key. */
  refused: string[];
  /** True after the server said it couldn't do what was asked, until the next thing happens. */
  failed: boolean;
  /** Leaves the page or link the app is showing. */
  continueFrom(stage: string): void;
  /** The second button on a page that has one: ends the session as declined. */
  decline(stage: string): void;
  /** The withdraw button on a withdraw page: everything this person wrote is to be overwritten. */
  withdraw(stage: string): void;
  submitAnswers(stage: string, values: Values): void;
  /** Tries an option of a check, by its key. `tryNumber` is the try the screen asks for. */
  tryCheck(stage: string, option: string, tryNumber: number): void;
  /** Leaves the study for good. The app asks before calling this. */
  leave(): void;
  /** True when a report from a chat ends it, as `ready` said. */
  reportEndsChat: boolean;
  /** The study's own words for notices and the report box, or the defaults. */
  texts: ParticipantTexts;
  /** Sends a problem in the person's own words. `reported` turns true once the server has it. */
  report(text: string): void;
  reported: boolean;
  /** Clears `reported`, for the next time the report box is opened. */
  clearReported(): void;
  /** Tells the server someone has been sent out to a link. */
  noteOpened(stage: string): void;
  /** Tells the server an image message was opened full size, or closed again. */
  noteImage(messageId: string, open: boolean): void;
  /** Opens a round's group from the chat list, which starts the round. */
  openChat(stage: string): void;
  /** One of the study's made-up chats was tapped on the chat list. It opens nothing. */
  tapChat(stage: string, chat: string): void;
  /** A call button was tapped. Calls aren't available; the server only records it. */
  call(stage: string, video: boolean): void;
  /** Taps a quick reply. Only its key goes: the server posts its words. */
  quick(stage: string, key: string): void;
  /**
   * Sends a message. `suggestion` is the suggested reply it began as, if it began as one, and
   * `replyTo` the message it quotes.
   */
  send(text: string, suggestion?: { id: string; index: number }, replyTo?: Quote): void;
  /** Each message's reactions now, by seat, as the server last said. */
  reactions: Record<string, { seat: string; emoji: string }[]>;
  /** Reacts to a message, or takes this seat's reaction back with null. */
  react(stage: string, messageId: string, emoji: Reaction | null): void;
  /** The forward sheet opened, or closed without sending. */
  noteForwardSheet(stage: string, messageId: string, open: boolean): void;
  /**
   * Forwards a message to some of the study's made-up chats. `clientId` is made once for the
   * sheet, so a double tap on Send is one forward.
   */
  forward(stage: string, messageId: string, clientId: string, chats: string[]): void;
  /** The last forward the server kept, counted so each shows its notice once. */
  forwarded: { messageId: string; count: number } | null;
  /** A card's article page opened, or closed, with how far down it was read from 0 to 1. */
  noteArticle(stage: string, messageId: string, closed: { furthest: number } | null): void;
  /** The newest suggested replies for this seat, or null. */
  suggested: Offered | null;
  /** Call on every change to the message box. */
  noteTyping(hasText: boolean): void;
  /** What this seat has drawn in a round, in order, or null if it hasn't been told of any. */
  strokes: { stage: string; items: Stroke[] } | null;
  /** Draws on the map: shown at once, and kept by the server unless it refuses. */
  sendStroke(stage: string, stroke: Stroke): void;
  /** Ends a round early. The app asks first. */
  finish(stage: string): void;
}

/** One stroke on the map, with the id it was sent with, or null if the server sent it. */
interface Drawn {
  clientId: string | null;
  stroke: Stroke;
}

/** The drawing in one round, as this app has it. */
type Drawing = { stage: string; items: Drawn[] } | null;

let counter = 0;
/** An id for one message, so sending it again after a lost connection isn't recorded twice. */
export function newClientId(): string {
  counter += 1;
  return `${Date.now().toString(36)}-${counter}-${Math.random().toString(36).slice(2, 10)}`;
}

/** The connection to the server: what has arrived, who's there, and a way to send. */
export function useSocket(session: string): Chat {
  // The seat this person holds, as the server last said. Null until they've been matched.
  const seat = useRef<string | null>(null);
  const [timeline, setTimeline] = useState<Timeline>(emptyTimeline);
  const [connected, setConnected] = useState(false);
  const [partners, setPartners] = useState<Partner[]>([]);
  const typing = useRef(false);
  const typingIdle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [flow, setFlow] = useState<ToldFlow | null>(null);
  // What `ready` said this seat can see. An activity can say otherwise for its round.
  const [readyFeatures, setFeatures] = useState<Chat["features"]>(null);
  const [refused, setRefused] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  // The channel of the activity on screen, for code that runs outside React's render.
  const channel = useRef<string | null>(null);
  // And its stage, which each message sent there is marked with.
  const stage = useRef<string | null>(null);
  // The drawing in the round on screen. The server's `strokes` replaces it whole.
  const [drawn, setDrawn] = useState<Drawing>(null);
  const latestDrawn = useRef(drawn);
  // Set when Finish is pressed. If the round had already ended, the server says it couldn't, and
  // nobody needs telling: the round is over either way.
  const finishing = useRef(false);

  const [reported, setReported] = useState(false);
  const [reportEndsChat, setReportEndsChat] = useState(false);
  const [texts, setTexts] = useState<ParticipantTexts>(() => ({ ...interfaceTexts }));
  const [suggested, setSuggested] = useState<Offered | null>(null);
  const [reactions, setReactions] = useState<Record<string, { seat: string; emoji: string }[]>>({});
  const [forwarded, setForwarded] = useState<{ messageId: string; count: number } | null>(null);

  const told = useCallback((next: Omit<ToldFlow, "receivedAt">, whole = false) => {
    channel.current = next.view.kind === "activity" ? next.view.channel : null;
    stage.current = next.view.kind === "activity" ? next.view.key : null;
    if (!channel.current) {
      // Out of the chat: nobody here is typing any more.
      typing.current = false;
      clearTimeout(typingIdle.current);
    }
    if (next.view.kind !== "activity" || !next.view.features.typingIndicator) {
      // Nor is anyone else, as far as this seat is shown. No word that they've stopped may come.
      setPartners((current) => current.map((partner) => ({ ...partner, typing: false })));
    }
    setRefused([]);
    setFailed(false);
    setFlow((current) =>
      // An older place never replaces a newer one, whatever order they arrive in. But `ready`
      // is the whole truth: when someone is matched, their place is their seat's, and its
      // count starts again.
      !whole && current && current.version > next.version
        ? current
        : { ...next, receivedAt: steadyNow() },
    );
  }, []);
  // The newest timeline, for code that runs outside React's render.
  const latest = useRef(timeline);
  const socket = useRef<WebSocket | null>(null);

  const update = useCallback((change: (timeline: Timeline) => Timeline) => {
    latest.current = change(latest.current);
    setTimeline(latest.current);
  }, []);

  const draw = useCallback((change: (current: Drawing) => Drawing) => {
    latestDrawn.current = change(latestDrawn.current);
    setDrawn(latestDrawn.current);
  }, []);

  const say = useCallback((message: ClientMessage) => {
    if (socket.current?.readyState === WebSocket.OPEN) {
      socket.current.send(JSON.stringify(message));
    }
  }, []);

  useEffect(() => {
    let stopped = false;
    let attempt = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let pings: ReturnType<typeof setInterval> | undefined;
    let heard = Date.now();

    function open() {
      const ws = new WebSocket(`${serverUrl().replace(/^http/, "ws")}/ws`);
      socket.current = ws;

      ws.onopen = () => {
        heard = Date.now();
        // Picks up from the last numbered item this app has.
        say({ type: "hello", session, after: latest.current.lastSeq });
        pings = setInterval(() => {
          // A connection can die without closing. Silence for too long means start again.
          if (Date.now() - heard > SILENT_AFTER_MS) ws.close();
          else say({ type: "ping" });
        }, PING_EVERY_MS);
      };

      ws.onmessage = (event) => {
        heard = Date.now();
        const parsed = serverMessageSchema.safeParse(JSON.parse(String(event.data)));
        if (!parsed.success) return;
        const message = parsed.data;
        switch (message.type) {
          case "ready":
            attempt = 0;
            seat.current = message.seat;
            setConnected(true);
            setPartners(
              message.others.map((other) => ({
                seat: other.seat,
                name: other.name,
                online: other.online ?? false,
                typing: false,
                agent: other.agent,
              })),
            );
            setFeatures(message.features);
            setReportEndsChat(message.reportEndsChat);
            setTexts(message.texts);
            // The page says which language it's in, so the browser picks fonts and breaks lines
            // right, and which way the text runs. A phone app has no page.
            if (typeof document !== "undefined") {
              document.documentElement.lang = message.language;
              document.documentElement.dir = message.dir;
            }
            told(message.flow, true);
            // Anything typed while cut off, or never confirmed, goes again with the same id.
            for (const waiting of unsent(latest.current)) {
              // Each keeps the stage it was typed in. If that has ended meanwhile, the server says
              // so and it's marked "Not sent".
              say({ type: "send", channel: channel.current ?? "main", ...waiting });
            }
            break;
          case "flow": {
            const { type: _type, ...next } = message;
            told(next);
            break;
          }
          case "item": {
            const { type: _type, ...item } = message;
            update((current) => addItem(current, item, seat.current ?? ""));
            break;
          }
          case "presence":
            setPartners((current) =>
              current.map((partner) =>
                partner.seat === message.seat
                  ? { ...partner, online: message.online, typing: message.online && partner.typing }
                  : partner,
              ),
            );
            break;
          case "typing":
            setPartners((current) =>
              current.map((partner) =>
                partner.seat === message.seat ? { ...partner, typing: message.on } : partner,
              ),
            );
            break;
          case "suggestions":
            setSuggested({ id: message.id, items: message.items });
            break;
          case "reactions":
            setReactions((current) => ({ ...current, [message.messageId]: message.by }));
            break;
          case "forwarded":
            setForwarded((last) => ({
              messageId: message.messageId,
              count: (last?.count ?? 0) + 1,
            }));
            break;
          case "reported":
            setReported(true);
            break;
          case "strokes":
            // The whole drawing, as the server keeps it. Anything shown but not kept goes.
            draw(() => ({
              stage: message.stage,
              items: message.items.map((stroke) => ({ clientId: null, stroke })),
            }));
            break;
          case "error": {
            // The server refused one message. Say so on that message, and don't send it again.
            const refused = message.clientId;
            if (refused) update((current) => markFailed(current, refused));
            if (message.code === "bad-answers") setRefused(message.questions ?? []);
            // A refused stroke comes off the map, so it shows what the server kept. It's only
            // worth a word while that round is still on screen.
            const drawing = latestDrawn.current;
            const stroke = refused && drawing?.items.some((item) => item.clientId === refused);
            if (stroke && drawing) {
              draw(() => ({
                ...drawing,
                items: drawing.items.filter((item) => item.clientId !== refused),
              }));
              if (message.code === "failed" && drawing.stage === stage.current) setFailed(true);
              break;
            }
            if (message.code === "failed" && !refused && finishing.current) {
              finishing.current = false;
              break;
            }
            if (message.code === "failed") setFailed(true);
            break;
          }
          default:
            break;
        }
      };

      ws.onclose = () => {
        clearInterval(pings);
        setConnected(false);
        typing.current = false;
        if (stopped) return;
        const wait = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)] ?? 10_000;
        attempt += 1;
        retry = setTimeout(open, wait);
      };
    }

    open();
    return () => {
      stopped = true;
      clearTimeout(retry);
      clearInterval(pings);
      socket.current?.close();
    };
  }, [session, say, update, told, draw]);

  const setTyping = useCallback(
    (on: boolean) => {
      clearTimeout(typingIdle.current);
      if (on) typingIdle.current = setTimeout(() => setTyping(false), TYPING_IDLE_MS);
      if (typing.current === on) return;
      typing.current = on;
      if (channel.current) say({ type: "typing", channel: channel.current, on });
    },
    [say],
  );

  const send = useCallback(
    (text: string, suggestion?: { id: string; index: number }, replyTo?: Quote) => {
      const clientId = newClientId();
      // Shown at once. If the connection is down it waits, and goes out when it's back.
      const typedIn = stage.current;
      update((current) => addMine(current, clientId, text, typedIn, replyTo ?? null));
      setTyping(false);
      say({
        type: "send",
        channel: channel.current ?? "main",
        clientId,
        text,
        ...(suggestion ? { suggestion } : {}),
        ...(replyTo ? { replyTo: replyTo.messageId } : {}),
        // The stage it was typed in. If that round is over by the time it arrives, it's refused
        // as closed, and marked "Not sent".
        ...(typedIn ? { stage: typedIn } : {}),
      });
    },
    [say, setTyping, update],
  );

  // Something else asked of the server: a failure from here on is about that, not Finish.
  const asking = useCallback(() => {
    finishing.current = false;
    setFailed(false);
  }, []);
  const continueFrom = useCallback(
    (stage: string) => {
      asking();
      say({ type: "continue", stage });
    },
    [say, asking],
  );
  const decline = useCallback(
    (stage: string) => {
      asking();
      say({ type: "decline", stage });
    },
    [say, asking],
  );
  const withdraw = useCallback(
    (stage: string) => {
      asking();
      say({ type: "withdraw", stage });
    },
    [say, asking],
  );
  const submitAnswers = useCallback(
    (stage: string, values: Values) => {
      asking();
      setRefused([]);
      say({ type: "answers", stage, values });
    },
    [say, asking],
  );
  const tryCheck = useCallback(
    (stage: string, option: string, tryNumber: number) => {
      asking();
      say({ type: "check", stage, option, try: tryNumber });
    },
    [say, asking],
  );
  const sendStroke = useCallback(
    (stage: string, stroke: Stroke) => {
      setFailed(false);
      const clientId = newClientId();
      draw((current) =>
        current?.stage === stage
          ? { stage, items: [...current.items, { clientId, stroke }] }
          : { stage, items: [{ clientId, stroke }] },
      );
      say({ type: "stroke", stage, clientId, stroke });
    },
    [say, draw],
  );
  const finish = useCallback(
    (stage: string) => {
      setFailed(false);
      finishing.current = true;
      say({ type: "finish", stage });
    },
    [say],
  );
  const strokes = useMemo(
    () => (drawn ? { stage: drawn.stage, items: drawn.items.map((item) => item.stroke) } : null),
    [drawn],
  );
  const noteOpened = useCallback((stage: string) => say({ type: "opened", stage }), [say]);
  const noteImage = useCallback(
    (messageId: string, open: boolean) => say({ type: "image", messageId, open }),
    [say],
  );
  const openChat = useCallback((stage: string) => say({ type: "open-chat", stage }), [say]);
  const react = useCallback(
    (stage: string, messageId: string, emoji: Reaction | null) =>
      say({ type: "react", stage, messageId, emoji }),
    [say],
  );
  const noteForwardSheet = useCallback(
    (stage: string, messageId: string, open: boolean) =>
      say({ type: open ? "forward-opened" : "forward-cancelled", stage, messageId }),
    [say],
  );
  const forward = useCallback(
    (stage: string, messageId: string, clientId: string, chats: string[]) =>
      say({ type: "forward", stage, messageId, clientId, chats }),
    [say],
  );
  const noteArticle = useCallback(
    (stage: string, messageId: string, closed: { furthest: number } | null) =>
      say(
        closed
          ? { type: "article-closed", stage, messageId, furthest: closed.furthest }
          : { type: "article-opened", stage, messageId },
      ),
    [say],
  );
  const tapChat = useCallback(
    (stage: string, chat: string) => say({ type: "chat-tapped", stage, chat }),
    [say],
  );
  const call = useCallback(
    (stage: string, video: boolean) => say({ type: "call", stage, video }),
    [say],
  );
  const quick = useCallback(
    (stage: string, key: string) => say({ type: "quick", stage, key }),
    [say],
  );
  const leave = useCallback(() => {
    asking();
    say({ type: "leave" });
  }, [say, asking]);
  const report = useCallback(
    (text: string) => {
      asking();
      say({ type: "report", clientId: newClientId(), text });
    },
    [say, asking],
  );
  const clearReported = useCallback(() => setReported(false), []);
  const features = useMemo(() => featuresIn(flow?.view, readyFeatures), [flow, readyFeatures]);

  return {
    timeline,
    connected,
    partners,
    flow,
    features,
    refused,
    failed,
    continueFrom,
    decline,
    withdraw,
    submitAnswers,
    tryCheck,
    noteOpened,
    noteImage,
    openChat,
    reactions,
    react,
    noteForwardSheet,
    forward,
    forwarded,
    noteArticle,
    tapChat,
    call,
    quick,
    leave,
    report,
    reportEndsChat,
    texts,
    reported,
    clearReported,
    send,
    suggested,
    noteTyping: setTyping,
    strokes,
    sendStroke,
    finish,
  };
}
