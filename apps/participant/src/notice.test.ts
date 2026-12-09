import { interfaceTexts, type Texts } from "@eutropia/core";
import { expect, test } from "vitest";
import { noticeText, reportLabel, reportsPartner } from "./notice.ts";

const texts: Texts = {
  ...interfaceTexts,
  partnerLeft: "Your partner left.",
  chatEnded: "The chat has ended.",
  reportConfirm: "This ends the chat.",
};

test("a notice is the study's line for it, and nothing when there is none", () => {
  expect(noticeText("partner-left", texts)).toBe("Your partner left.");
  expect(noticeText("chat-ended", texts)).toBe("The chat has ended.");
  expect(noticeText(null, texts)).toBeNull();
});

test("the report link names the partner only in a chat whose report ends it", () => {
  const ends = { reportEndsChat: true };
  const only = { reportEndsChat: false };
  expect(reportLabel(ends, { kind: "activity" }, texts)).toBe("Report your partner");
  expect(reportLabel(only, { kind: "activity" }, texts)).toBe("Report a problem");
  expect(reportLabel(ends, { kind: "questions" }, texts)).toBe("Report a problem");
  expect(reportLabel(ends, { kind: "lobby" }, texts)).toBe("Report a problem");
  expect(reportLabel(ends, undefined, texts)).toBe("Report a problem");
  expect(reportsPartner(ends, { kind: "activity" })).toBe(true);
  expect(reportsPartner(ends, { kind: "lobby" })).toBe(false);
});

test("the report link is in the seat's language", () => {
  const hindi = { ...texts, reportPartner: "अपने साथी की शिकायत करें" };
  expect(reportLabel({ reportEndsChat: true }, { kind: "activity" }, hindi)).toBe(
    "अपने साथी की शिकायत करें",
  );
});
