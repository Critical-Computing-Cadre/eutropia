import { useEffect, useState } from "react";
import { Linking } from "react-native";
import { serverUrl } from "./config";

export type Session =
  | { status: "loading" }
  | { status: "no-link" }
  | { status: "refused" }
  | { status: "unreachable" }
  | { status: "in"; session: string; role: string; title: string };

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
      const link = linkFrom(await Linking.getInitialURL());
      if (!link) return setState({ status: "no-link" });
      try {
        const response = await fetch(`${serverUrl()}/enter`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ link }),
        });
        if (cancelled) return;
        if (!response.ok) return setState({ status: "refused" });
        const body = (await response.json()) as { session: string; role: string; title: string };
        setState({ status: "in", ...body });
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
