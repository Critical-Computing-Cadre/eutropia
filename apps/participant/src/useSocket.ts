import {
  type ClientMessage,
  PING_EVERY_MS,
  SILENT_AFTER_MS,
  serverMessageSchema,
} from "@eutropia/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { serverUrl } from "./config";
import { addItem, addMine, emptyTimeline, markFailed, type Timeline, unsent } from "./timeline";

const CHANNEL = "main";
/** How long to wait before trying again, growing each time, in milliseconds. */
const RETRY_MS = [1000, 2000, 4000, 8000, 10_000];
/** Typing counts as stopped this long after the last key. */
const TYPING_IDLE_MS = 3000;

export interface Partner {
  role: string;
  online: boolean;
  typing: boolean;
}

export interface Chat {
  timeline: Timeline;
  connected: boolean;
  partners: Partner[];
  send(text: string): void;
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
export function useSocket(session: string, role: string): Chat {
  const [timeline, setTimeline] = useState<Timeline>(emptyTimeline);
  const [connected, setConnected] = useState(false);
  const [partners, setPartners] = useState<Partner[]>([]);
  // The newest timeline, for code that runs outside React's render.
  const latest = useRef(timeline);
  const socket = useRef<WebSocket | null>(null);
  const typing = useRef(false);
  const typingIdle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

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
            setConnected(true);
            setPartners(
              message.others.map((other) => ({
                role: other.role,
                online: other.online ?? false,
                typing: false,
              })),
            );
            // Anything typed while cut off, or never confirmed, goes again with the same id.
            for (const waiting of unsent(latest.current)) {
              say({ type: "send", channel: CHANNEL, ...waiting });
            }
            break;
          case "item": {
            const { type: _type, ...item } = message;
            update((current) => addItem(current, item, role));
            break;
          }
          case "presence":
            setPartners((current) =>
              current.map((partner) =>
                partner.role === message.role
                  ? { ...partner, online: message.online, typing: message.online && partner.typing }
                  : partner,
              ),
            );
            break;
          case "typing":
            setPartners((current) =>
              current.map((partner) =>
                partner.role === message.role ? { ...partner, typing: message.on } : partner,
              ),
            );
            break;
          case "error": {
            // The server refused one message. Say so on that message, and don't send it again.
            const refused = message.clientId;
            if (refused) update((current) => markFailed(current, refused));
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
  }, [session, role, say, update]);

  const setTyping = useCallback(
    (on: boolean) => {
      clearTimeout(typingIdle.current);
      if (on) typingIdle.current = setTimeout(() => setTyping(false), TYPING_IDLE_MS);
      if (typing.current === on) return;
      typing.current = on;
      say({ type: "typing", channel: CHANNEL, on });
    },
    [say],
  );

  const send = useCallback(
    (text: string) => {
      const clientId = newClientId();
      // Shown at once. If the connection is down it waits, and goes out when it's back.
      update((current) => addMine(current, clientId, text));
      setTyping(false);
      say({ type: "send", channel: CHANNEL, clientId, text });
    },
    [say, setTyping, update],
  );

  return { timeline, connected, partners, send, noteTyping: setTyping };
}
