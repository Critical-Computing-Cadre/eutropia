/**
 * The conversation, over one WebSocket to throwaway build 2's server.
 *
 * The message shapes are copied from spikes/held-delivery/src/protocol.ts. Nothing is imported
 * across the two projects.
 */
import { useCallback, useEffect, useRef, useState } from "react";

interface Accepted {
  type: "accepted";
  clientId: string;
  messageId: string;
}
interface Delivery {
  type: "delivery";
  messageId: string;
  fromSeat: string;
  text: string;
  sentAt: string;
  deliverAt: string;
}
type ServerMessage = Accepted | Delivery | { type: "ready"; now: string };

export interface ChatMessage {
  id: string;
  mine: boolean;
  text: string;
  at: string;
}

export function useChat(serverUrl: string, world: string, seat: string) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [connected, setConnected] = useState(false);
  const socket = useRef<WebSocket | null>(null);
  /** Sent but not yet acknowledged. Sent again after a reconnect, with the same id. */
  const unconfirmed = useRef(new Map<string, string>());
  /**
   * Where to pick up after a reconnect: the arrival time of the newest delivery, or before any
   * has come, the server's time when it first said we could start. Always the server's clock,
   * never this device's, which may be wrong.
   */
  const lastSeen = useRef<string | null>(null);
  const seen = useRef(new Set<string>());

  useEffect(() => {
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;

    function open() {
      const after = lastSeen.current ? `&after=${encodeURIComponent(lastSeen.current)}` : "";
      const query = `world=${encodeURIComponent(world)}&seat=${encodeURIComponent(seat)}${after}`;
      const ws = new WebSocket(`${serverUrl}/ws?${query}`);
      socket.current = ws;

      ws.onmessage = (event) => {
        const message = JSON.parse(String(event.data)) as ServerMessage;
        if (message.type === "ready") {
          lastSeen.current ??= message.now;
          setConnected(true);
          for (const [clientId, text] of unconfirmed.current) {
            ws.send(JSON.stringify({ type: "send", clientId, text }));
          }
        } else if (message.type === "accepted") {
          unconfirmed.current.delete(message.clientId);
        } else if (message.type === "delivery") {
          if (seen.current.has(message.messageId)) return;
          seen.current.add(message.messageId);
          if (!lastSeen.current || message.deliverAt > lastSeen.current) {
            lastSeen.current = message.deliverAt;
          }
          setMessages((list) => [
            ...list,
            { id: message.messageId, mine: false, text: message.text, at: message.deliverAt },
          ]);
        }
      };
      ws.onclose = () => {
        setConnected(false);
        if (!stopped) retry = setTimeout(open, 1000);
      };
      // A failed connection also closes, which is where the retry happens.
      ws.onerror = () => {};
    }

    open();
    return () => {
      stopped = true;
      clearTimeout(retry);
      socket.current?.close();
    };
  }, [serverUrl, world, seat]);

  const send = useCallback((text: string) => {
    const clientId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    unconfirmed.current.set(clientId, text);
    // People see their own message at once.
    setMessages((list) => [
      ...list,
      { id: clientId, mine: true, text, at: new Date().toISOString() },
    ]);
    if (socket.current?.readyState === WebSocket.OPEN) {
      socket.current.send(JSON.stringify({ type: "send", clientId, text }));
    }
  }, []);

  return { messages, send, connected };
}
