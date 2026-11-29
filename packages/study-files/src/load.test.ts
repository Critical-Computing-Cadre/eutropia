import path from "node:path";
import { expect, test } from "vitest";
import { loadStudy } from "./load.ts";

const examples = path.resolve(import.meta.dirname, "../../../studies/examples");

test("the example study loads, with order kept by default", async () => {
  const result = await loadStudy(path.join(examples, "pair-chat"));
  expect(result).toEqual({
    ok: true,
    study: {
      name: "pair-chat",
      title: "Two people in a chat",
      seats: [{ role: "a" }, { role: "b" }],
      channels: [{ key: "main" }],
      delay: { kind: "by-length", baseMs: 3000, perCharMs: 30, capMs: 6000 },
      keepOrder: true,
    },
  });
});

test("a broken study gets one plain problem per mistake, naming the field", async () => {
  const result = await loadStudy(path.join(examples, "broken"));
  if (result.ok) throw new Error("expected problems");
  expect(result.problems).toHaveLength(3);
  for (const field of ["seats", "delay", "name"]) {
    expect(result.problems.filter((problem) => problem.includes(field))).toHaveLength(1);
  }
});

test("a folder with no study.yaml says so", async () => {
  const result = await loadStudy(path.join(examples, "nowhere"));
  if (result.ok) throw new Error("expected problems");
  expect(result.problems).toHaveLength(1);
  expect(result.problems[0]).toContain("study.yaml");
});

test("two seats with the same role are a problem", async () => {
  const { parseStudy } = await import("./load.ts");
  const result = parseStudy({
    name: "twins",
    title: "Twins",
    seats: [{ role: "a" }, { role: "a" }],
    channels: [{ key: "main" }],
  });
  if (result.ok) throw new Error("expected problems");
  expect(result.problems.join(" ")).toContain("role");
});
