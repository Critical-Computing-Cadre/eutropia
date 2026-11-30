import { useEffect, useState } from "react";
import { Linking } from "react-native";
import { serverUrl } from "./config";
import { backFrom } from "./flow";
import { DEFAULT_ACCENT } from "./theme";

export type Session =
  | { status: "loading" }
  | { status: "no-link" }
  | { status: "refused" }
  | { status: "unreachable" }
  | {
      status: "in";
      session: string;
      seat: string;
      title: string;
      /** The study's one colour. */
      accent: string;
      /** The address the app was opened with, for making the way back from a survey. */
      address: string | null;
      /** The stage a survey sent someone back from, if the app was opened that way. */
      back: string | null;
    };

/** Pulls `link` out of the address the app was opened with. */
export function linkFrom(url: string | null | undefined): string | null {
  const found = url?.match(/[?&]link=([^&#]+)/);
  return found?.[1] ? decodeURIComponent(found[1]) : null;
}

/**
 * Swaps the link the app was opened with for a session. The session is kept in memory only, so
 * closing the page ends it, and the link is the way back in.
 */
export function useSession(): Session {
  const [state, setState] = useState<Session>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    async function enter() {
      const address = await Linking.getInitialURL();
      const link = linkFrom(address);
      if (!link) return setState({ status: "no-link" });
      try {
        const response = await fetch(`${serverUrl()}/enter`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ link }),
        });
        if (cancelled) return;
        if (!response.ok) return setState({ status: "refused" });
        const body = (await response.json()) as {
          session: string;
          seat: string;
          title: string;
          accent?: string;
        };
        setState({
          status: "in",
          session: body.session,
          seat: body.seat,
          title: body.title,
          accent: body.accent ?? DEFAULT_ACCENT,
          address: address ?? null,
          back: backFrom(address),
        });
      } catch {
        if (!cancelled) setState({ status: "unreachable" });
      }
    }
    void enter();
    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}
