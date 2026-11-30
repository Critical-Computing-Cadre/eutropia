import {
  type ClientMessage,
  type FeatureKey,
  PING_EVERY_MS,
  SILENT_AFTER_MS,
  serverMessageSchema,
} from "@eutropia/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { serverUrl } from "./config";
import type { Values } from "./flow";
import { steadyNow, type ToldFlow } from "./Shell";
import { addItem, addMine, emptyTimeline, markFailed, type Timeline, unsent } from "./timeline";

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
  /** What this seat can see. Null until the server has said. */
  features: Record<FeatureKey, boolean> | null;
  /** The questions the server refused in the last answers sent, by key. */
  refused: string[];
  /** True after the server said it couldn't do what was asked, until the next thing happens. */
  failed: boolean;
  /** Leaves the page or link the app is showing. */
  continueFrom(stage: string): void;
  /** The second button on a page that has one: ends the session as declined. */
  decline(stage: string): void;
  submitAnswers(stage: string, values: Values): void;
  /** Leaves the study for good. The app asks before calling this. */
  leave(): void;
  /** Sends a problem in the person's own words. `reported` turns true once the server has it. */
  report(text: string): void;
  reported: boolean;
  /** Clears `reported`, for the next time the report box is opened. */
  clearReported(): void;
  /** Tells the server someone has been sent out to a link. */
  noteOpened(stage: string): void;
  /** Sends a message. `suggestion` is the suggested reply it began as, if it began as one. */
  send(text: string, suggestion?: { id: string; index: number }): void;
  /** The newest suggested replies for this seat, or null. */
  suggested: Offered | null;
  /** Call on every change to the message box. */
  noteTyping(hasText: boolean): void;
}

let counter = 0;
/** An id for one message, so sending it again after a lost connection isn't recorded twice. */
function newClientId(): string {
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
  const [features, setFeatures] = useState<Chat["features"]>(null);
  const [refused, setRefused] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  // The channel of the activity on screen, for code that runs outside React's render.
  const channel = useRef<string | null>(null);

  const [reported, setReported] = useState(false);
  const [suggested, setSuggested] = useState<Offered | null>(null);

  const told = useCallback((next: Omit<ToldFlow, "receivedAt">, whole = false) => {
    channel.current = next.view.kind === "activity" ? next.view.channel : null;
    if (!channel.current) {
      // Out of the chat: nobody here is typing any more, and nor is anyone else.
      typing.current = false;
      clearTimeout(typingIdle.current);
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
            told(message.flow, true);
            // Anything typed while cut off, or never confirmed, goes again with the same id.
            for (const waiting of unsent(latest.current)) {
              // If the chat ended meanwhile, the server says so and each is marked "Not sent".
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
          case "reported":
            setReported(true);
            break;
          case "error": {
            // The server refused one message. Say so on that message, and don't send it again.
            const refused = message.clientId;
            if (refused) update((current) => markFailed(current, refused));
            if (message.code === "bad-answers") setRefused(message.questions ?? []);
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
  }, [session, say, update, told]);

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
    (text: string, suggestion?: { id: string; index: number }) => {
      const clientId = newClientId();
      // Shown at once. If the connection is down it waits, and goes out when it's back.
      update((current) => addMine(current, clientId, text));
      setTyping(false);
      say({
        type: "send",
        channel: channel.current ?? "main",
        clientId,
        text,
        ...(suggestion ? { suggestion } : {}),
      });
    },
    [say, setTyping, update],
  );

  const continueFrom = useCallback(
    (stage: string) => {
      setFailed(false);
      say({ type: "continue", stage });
    },
    [say],
  );
  const decline = useCallback(
    (stage: string) => {
      setFailed(false);
      say({ type: "decline", stage });
    },
    [say],
  );
  const submitAnswers = useCallback(
    (stage: string, values: Values) => {
      setFailed(false);
      setRefused([]);
      say({ type: "answers", stage, values });
    },
    [say],
  );
  const noteOpened = useCallback((stage: string) => say({ type: "opened", stage }), [say]);
  const leave = useCallback(() => {
    setFailed(false);
    say({ type: "leave" });
  }, [say]);
  const report = useCallback(
    (text: string) => {
      setFailed(false);
      say({ type: "report", clientId: newClientId(), text });
    },
    [say],
  );
  const clearReported = useCallback(() => setReported(false), []);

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
    submitAnswers,
    noteOpened,
    leave,
    report,
    reported,
    clearReported,
    send,
    suggested,
    noteTyping: setTyping,
  };
}
