import type { Template, Theme } from "@eutropia/core";
import { useEffect, useState } from "react";
import { Linking } from "react-native";
import { serverUrl } from "./config";
import { backFrom, linkIdFrom, prolificFrom, studyFrom } from "./flow";
import { forget, keep, kept } from "./keep";
import { DEFAULT_ACCENT } from "./theme";

/** Where a study takes its people from: Prolific, or a panel's link (ADR 40). */
export type Source = "prolific" | "link";

/** A panel's id from the address, as the server is sent it. */
function idFrom(address: string | null | undefined): { id: string } | undefined {
  const id = linkIdFrom(address);
  return id ? { id } : undefined;
}

export type Session =
  | { status: "loading" }
  | { status: "no-link" }
  | { status: "refused" }
  /** The study has stopped taking new people. */
  | { status: "closed" }
  /** The study takes its people from Prolific or a panel, and the address has no id from it. */
  | { status: "no-id"; source: Source }
  /** This person can't take part. The reason isn't given. */
  | { status: "not-eligible"; source: Source }
  | { status: "unreachable" }
  | {
      status: "in";
      session: string;
      title: string;
      /** The study's one colour. */
      accent: string;
      /** How the app looks (ADR 38). */
      template: Template;
      theme: Theme;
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
 * Gets a session for the address the app was opened with. A study's link (`?study=`) is the way
 * participants come in: everyone has the same one, so the session is kept in the browser and
 * sent back on a reload. A seat's own link (`?link=`) is for testing, and gives a new session
 * every time.
 */
export function useSession(): Session {
  const [state, setState] = useState<Session>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    async function enter() {
      const address = await Linking.getInitialURL();
      const study = studyFrom(address);
      const link = linkFrom(address);
      if (!study && !link) return setState({ status: "no-link" });
      const asked = study
        ? {
            study,
            session: kept(study) ?? undefined,
            prolific: prolificFrom(address) ?? undefined,
            link: idFrom(address),
          }
        : { link };
      try {
        const response = await fetch(`${serverUrl()}/enter`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(asked),
        });
        if (cancelled) return;
        if (response.status === 410) {
          // Whatever was kept is no use: the server would have taken it if it were good.
          if (study) forget(study);
          return setState({ status: "closed" });
        }
        if (!response.ok) {
          const refusal = (await response.json().catch(() => null)) as {
            error?: string;
            source?: Source;
          } | null;
          if (cancelled) return;
          const source = refusal?.source === "link" ? "link" : "prolific";
          if (refusal?.error === "no-id") return setState({ status: "no-id", source });
          if (refusal?.error === "not-eligible")
            return setState({ status: "not-eligible", source });
          return setState({ status: "refused" });
        }
        const body = (await response.json()) as {
          session: string;
          title: string;
          accent?: string;
          template?: Template;
          theme?: Theme;
        };
        if (study) keep(study, body.session);
        setState({
          status: "in",
          session: body.session,
          title: body.title,
          accent: body.accent ?? DEFAULT_ACCENT,
          template: body.template ?? "plain",
          theme: body.theme ?? "light",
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
