import type { EventType } from "@eutropia/core";

/** What each kind of event means, in the codebook's words. Every event type has one. */
export const EVENT_MEANINGS: Record<EventType, string> = {
  "activity.ended":
    "A chat ended for everyone in a world: its time ran out (timer), someone left and the study's rule ended it (dropout), someone pressed Finish (finish), or someone reported a problem and the study's rule ended it (report).",
  "activity.started": "A chat began for everyone in a world. endsAt is when it was due to end.",
  "agent.joined":
    "An AI took a seat: one the study gives to an AI (seat), or because nobody came (fallback).",
  "agent.replied": "An AI sent a message. callId is the model call that wrote it.",
  "answers.submitted":
    "Someone answered a page of questions. Which questions, not the answers; those are in answers.csv.",
  "check.skipped":
    "A check question was passed without being shown, because it doesn't ask about the channel's state at that point.",
  "check.tried":
    "Someone tried a check question: which try, the option they chose (a key the study wrote), and whether it was right.",
  "delivery.created":
    "A message was given a copy for a seat, with when the delay rule said it should arrive.",
  "delivery.released":
    "A copy of a message was released to its seat, with its number in that seat's sequence.",
  "entry.refused":
    "Someone was turned away at the link: their Prolific ID was blocked, or had taken part before.",
  "link.opened": "Someone was sent out to a survey.",
  "image.opened":
    "Someone opened an image in the chat full size. `messageId` is the message, in messages.csv.",
  "image.closed": "Someone closed an image they had opened full size.",
  "chat.opened":
    "Someone opened a round's group from the chat list. The round, its timer and its script start then.",
  "chat.tapped":
    "Someone tapped one of the study's made-up chats on the chat list (chat, its key in the study). It opens nothing.",
  "call.tapped":
    "Someone tapped a call button in a group's header (kind: voice or video). Calls aren't available, and they're told so.",
  "forward.opened": "The forward sheet opened for a message (messageId).",
  "forward.sent":
    "A message was forwarded to the study's made-up chats in chats. Nothing was sent anywhere; forwards.csv has each forward.",
  "forward.cancelled": "The forward sheet closed without sending.",
  "script.skipped":
    "A scripted member's line was skipped (line: its place in the script, from 0): a reaction to the person's answer, when they gave none.",
  "window.opened":
    "A scripted member's question arrived, and the person's window to answer it opened, until closesAt. The window is in windows.csv.",
  "window.answered":
    "The person answered a window: by tapping a quick reply (quick, with its key) or with a message they typed (typed). messageId is the answer, in messages.csv.",
  "window.closed":
    "A window's time ran out: answered if the person answered it in time, missed if not.",
  "lobby.entered": "Someone reached the lobby and began to wait for a partner.",
  "lobby.matched": "Someone was matched out of the lobby into a world, after waiting waitedMs.",
  "mediation.done":
    "A spell-check settled: its status (applied, unchanged, rejected, late, failed or over-budget) and how long it took. The words are in mediations.",
  "message.flagged":
    "A filter matched a message and flagged it, or withheld it from the other seats, with how many entries matched, not which.",
  "message.sent": "Someone sent a message. Its length, not its words.",
  "model.called":
    "A model was called, for a suggestion or an AI's reply. The call is in model_calls.csv.",
  "participant.away": "Someone's last connection went.",
  "participant.back": "Someone who was away connected again, after awayMs.",
  "problem.reported": "Someone reported a problem. The words are in reports.csv.",
  "round.scored":
    "A round was scored: whether the drawn path reached the end, and its deviation in percent.",
  "seat.connected": "A connection opened for someone.",
  "seat.disconnected": "A connection closed: by the browser (closed), or after silence (silent).",
  "seat.filled": "Someone was given a seat in a world.",
  "seat.moved":
    "A seat was sent on early, from one stage to another it can finish, because its partner left (partner-left) or someone reported (reported). skipped are the stages passed over.",
  "session.ended": "Someone's part in the study ended, and how. It happens once for each person.",
  "withdrawal.asked":
    "Someone asked for everything they wrote to be withdrawn: themselves (participant), or a researcher, by email.",
  "withdrawal.kept": "Someone offered withdrawal chose to keep what they wrote.",
  "withdrawal.done":
    "What someone wrote was overwritten, for good: how many rows of each table. Never the words.",
  "session.started":
    "Someone was given a session: on arriving, or on coming back from another browser.",
  "stage.entered": "Someone, or a seat, reached a stage of the study.",
  "stroke.saved":
    "A stroke was drawn and saved. Its kind, not its points; those are in strokes.csv.",
  "study.exported": "The study's data was exported, by whom.",
  "study.imported": "A version of the study was imported.",
  "study.launched":
    "The study was opened to participants, with the seed its cells are worked out from.",
  "study.stopped": "The study stopped taking new people.",
  "suggestion.used":
    "Someone sent a message that began as a suggested reply: which one, and whether they changed it.",
  "suggestions.offered":
    "A set of suggested replies was offered to a seat, from the model or the list.",
  "bonus.drawn": "A stage's money was drawn: which seat's split counts.",
  "bonus.owed": "A bonus is owed to someone, for a reason, in cents.",
  "payment.set-up": "Prolific was asked to set up one world's bonus: the amounts, in cents.",
  "payment.paid": "One world's bonus was paid on Prolific: the amounts, in cents.",
  "payment.refused":
    "A world's bonus was not sent to Prolific, with why: for example it would have passed the cap.",
  "payment.uncertain":
    "A world's bonus may or may not have been paid: it needs someone to check on Prolific and settle it.",
  "payment.failed": "Prolific turned a world's bonus down, with why. It can be tried again.",
  "payment.settled": "Someone settled an uncertain payment by hand, as paid or not paid, and who.",
  "payments.paused": "A launch's payments were paused, by whom.",
  "payments.resumed": "A launch's payments were resumed, by whom.",
  "held.made":
    "An answer was kept for the partner, to be shown later: which stage and question, and whether the word list flagged or withheld it. Never the words.",
  "typing.started": "Someone began typing in a chat.",
  "typing.stopped": "Someone stopped typing.",
  "world.created": "A world was made, at a position in its launch, in a cell.",
  "world.incomplete":
    "A world won't be finished by its pair, because someone dropped, left, declined or was moved on early.",
  "world.replaced":
    "An incomplete world's place was taken by a new world, which got the same cell.",
};
