import { afterEach, expect, test, vi } from "vitest";
import { forget, keep, kept } from "./keep";

/** A browser's storage, small enough to hold in a test. */
function fakeStorage() {
  const held = new Map<string, string>();
  return {
    held,
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("what's kept for a study comes back, and is gone once forgotten", () => {
  vi.stubGlobal("localStorage", fakeStorage());
  expect(kept("abc123")).toBeNull();
  keep("abc123", "a-session");
  expect(kept("abc123")).toBe("a-session");
  forget("abc123");
  expect(kept("abc123")).toBeNull();
});

test("each study's session is kept apart", () => {
  const storage = fakeStorage();
  vi.stubGlobal("localStorage", storage);
  keep("one", "first");
  keep("two", "second");
  expect(kept("one")).toBe("first");
  expect(kept("two")).toBe("second");
  expect([...storage.held.keys()].toSorted()).toEqual([
    "eutropia.session.one",
    "eutropia.session.two",
  ]);
});

test("where there's no storage, as on a phone, nothing is kept and nothing breaks", () => {
  vi.stubGlobal("localStorage", undefined);
  expect(() => keep("abc123", "a-session")).not.toThrow();
  expect(kept("abc123")).toBeNull();
  expect(() => forget("abc123")).not.toThrow();
});

test("a storage that refuses, as in a private window, is treated as none", () => {
  const refuse = () => {
    throw new Error("denied");
  };
  vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse, removeItem: refuse });
  expect(() => keep("abc123", "a-session")).not.toThrow();
  expect(kept("abc123")).toBeNull();
  expect(() => forget("abc123")).not.toThrow();
});
