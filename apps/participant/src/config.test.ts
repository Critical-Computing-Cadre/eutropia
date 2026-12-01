import { afterEach, expect, test, vi } from "vitest";
import { serverUrl } from "./config.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("on this machine, the API on port 3000", () => {
  vi.stubEnv("EXPO_PUBLIC_SERVER_URL", undefined);
  expect(serverUrl()).toBe("http://localhost:3000");
});

test("an address given at build time", () => {
  vi.stubEnv("EXPO_PUBLIC_SERVER_URL", "https://api.example.org");
  expect(serverUrl()).toBe("https://api.example.org");
});

test("same-origin: the address the page was served from, as behind CloudFront on staging", () => {
  vi.stubEnv("EXPO_PUBLIC_SERVER_URL", "same-origin");
  vi.stubGlobal("location", { origin: "https://d123.cloudfront.net" });
  expect(serverUrl()).toBe("https://d123.cloudfront.net");
});
