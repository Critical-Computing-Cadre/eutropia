import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";

type Request = { uri: string };
type Answer = Request | { statusCode: number; headers?: Record<string, { value: string }> };

// The file is run by CloudFront as it is, so it's loaded here as CloudFront would: as a script.
const source = readFileSync(path.join(import.meta.dirname, "router.js"), "utf8");
const handler = new Function(`${source}; return handler;`)() as (event: {
  request: Request;
}) => Answer;
const route = (uri: string) => handler({ request: { uri } });

test("any page of the participant app loads its index.html", () => {
  expect(route("/")).toEqual({ uri: "/index.html" });
  expect(route("/some/page")).toEqual({ uri: "/index.html" });
});

test("built files are served as they are", () => {
  expect(route("/_expo/static/js/web/index-abc.js")).toEqual({
    uri: "/_expo/static/js/web/index-abc.js",
  });
  expect(route("/favicon.ico")).toEqual({ uri: "/favicon.ico" });
  expect(route("/monitor/assets/index-abc.js")).toEqual({ uri: "/monitor/assets/index-abc.js" });
});

test("the monitor app loads its own index.html, at /monitor/", () => {
  expect(route("/monitor/")).toEqual({ uri: "/monitor/index.html" });
  expect(route("/monitor/anything")).toEqual({ uri: "/monitor/index.html" });
  expect(route("/monitor")).toMatchObject({
    statusCode: 301,
    headers: { location: { value: "/monitor/" } },
  });
});
