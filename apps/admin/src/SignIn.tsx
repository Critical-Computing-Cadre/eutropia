import { type FormEvent, useState } from "react";
import { signIn } from "./api.ts";

export function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      const result = await signIn(email, password);
      if (result === true) onSignedIn();
      else if (result === "slow-down") setProblem("Too many tries. Wait a minute, then try again.");
      else setProblem("That email and password don't match an account.");
    } catch {
      setProblem("The server couldn't be reached. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="narrow">
      <h1>Sign in</h1>
      <form onSubmit={submit}>
        <label>
          Email
          <input
            data-testid="email-input"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
        </label>
        <label>
          Password
          <input
            data-testid="password-input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
          />
        </label>
        {problem && (
          <p className="problem" role="alert" data-testid="sign-in-error">
            {problem}
          </p>
        )}
        <button type="submit" data-testid="sign-in-button" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </main>
  );
}
