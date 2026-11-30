/**
 * Keeps a participant's session in the browser, one for each study, so a reload or the trip back
 * from a survey puts them in the seat they had. Everyone comes in by the same link, so without
 * this a reload would make a new person.
 *
 * Only a browser has this storage. On a phone there's none, and a session lasts as long as the
 * app stays open. A browser can also refuse (a private window, storage turned off), and that's
 * treated the same way.
 */
interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const nameFor = (code: string) => `eutropia.session.${code}`;

function storage(): Storage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    // Some browsers throw on reading the property itself when storage is turned off.
    return null;
  }
}

/** The session kept for a study, or null. */
export function kept(code: string): string | null {
  try {
    return storage()?.getItem(nameFor(code)) ?? null;
  } catch {
    return null;
  }
}

export function keep(code: string, session: string): void {
  try {
    storage()?.setItem(nameFor(code), session);
  } catch {
    // Nothing kept. They can still take part; a reload will start them again.
  }
}

export function forget(code: string): void {
  try {
    storage()?.removeItem(nameFor(code));
  } catch {
    // There was nothing to remove.
  }
}
