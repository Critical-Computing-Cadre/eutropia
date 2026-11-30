import { useCallback, useEffect, useState } from "react";
import { type Me, me, SignedOut, signOut } from "./api.ts";
import { MonitorPage } from "./Monitor.tsx";
import { SignIn } from "./SignIn.tsx";

export function App() {
  const [who, setWho] = useState<Me | null | "unknown">("unknown");
  const [problem, setProblem] = useState<string | null>(null);

  const check = useCallback(() => {
    me()
      .then(setWho)
      .catch((error: unknown) => {
        if (error instanceof SignedOut) setWho(null);
      });
  }, []);
  useEffect(check, [check]);

  if (who === "unknown") return <main className="narrow">Loading…</main>;
  if (who === null) return <SignIn onSignedIn={check} />;
  return (
    <>
      <header>
        <strong>Eutropia</strong>
        <span>
          {who.name}
          <button
            type="button"
            className="quiet"
            data-testid="sign-out-button"
            onClick={() =>
              signOut().then(
                () => setWho(null),
                () => setProblem("Signing out didn't work. Try again in a moment."),
              )
            }
          >
            Sign out
          </button>
        </span>
      </header>
      {problem && (
        <p className="problem" role="status">
          {problem}
        </p>
      )}
      <MonitorPage onSignedOut={() => setWho(null)} />
    </>
  );
}
