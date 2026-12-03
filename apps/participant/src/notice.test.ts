import type { ParticipantTexts } from "@eutropia/core";
import { expect, test } from "vitest";
import { noticeText, reportLabel } from "./notice.ts";

const texts: ParticipantTexts = {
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
  expect(reportLabel(ends, { kind: "activity" })).toBe("Report your partner");
  expect(reportLabel(only, { kind: "activity" })).toBe("Report a problem");
  expect(reportLabel(ends, { kind: "questions" })).toBe("Report a problem");
  expect(reportLabel(ends, { kind: "lobby" })).toBe("Report a problem");
  expect(reportLabel(ends, undefined)).toBe("Report a problem");
});
