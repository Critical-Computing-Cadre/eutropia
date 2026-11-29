import { expect, test } from "vitest";
import { describeError } from "./report.ts";

test("a database error is described by its code, never by the query or its values", () => {
  const cause = Object.assign(new Error("invalid byte sequence"), { code: "22021" });
  const error = Object.assign(
    new Error("Failed query: insert into messages ... params: secret words"),
    {
      name: "DrizzleQueryError",
      cause,
      params: ["secret words"],
    },
  );
  const described = describeError(error);
  expect(described).toBe("DrizzleQueryError (22021)");
  expect(described).not.toContain("secret");
});

test("anything else is described by its name alone", () => {
  expect(describeError(new TypeError("secret words"))).toBe("TypeError");
  expect(describeError("secret words")).toBe("an error that wasn't an Error");
});
