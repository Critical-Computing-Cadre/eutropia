/**
 * Says what kind of error something was, for the server's log, without its message. A database
 * error's message holds the query and its values, and those can be what a participant typed.
 * The words of a conversation live in one table and nowhere else.
 */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return "an error that wasn't an Error";
  const cause = error.cause;
  const code =
    typeof cause === "object" && cause !== null && "code" in cause && typeof cause.code === "string"
      ? cause.code
      : "code" in error && typeof error.code === "string"
        ? error.code
        : null;
  return code ? `${error.name} (${code})` : error.name;
}
