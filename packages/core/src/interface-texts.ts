/**
 * Every word the participant app writes itself, by key, in English (ADR 32). A study can give its
 * own words for any key, in each language it uses. A component never types a word: it reads this
 * table, as the server resolved it for the seat.
 *
 * A text with a number or a name in it is a template with named slots, `{step}`, filled with
 * `fill`, since word order changes between languages. Keys are grouped by the screen that shows
 * them; a key used on more than one screen sits with the first.
 */
export const interfaceTexts = {
  // Notices after a seat is moved on early. A study can set these in its settings too.
  /** After a partner's dropout moved this seat on. */
  partnerLeft:
    "Your partner left the study, so the rounds have ended. You'll still be paid in full.",
  /** After a report moved this seat on. The same for both seats. */
  chatEnded: "The chat has ended.",
  /** The body of the "Report your partner?" box. */
  reportConfirm:
    "This ends the chat for both of you, and you'll go on to the last questions. You'll still be paid in full.",

  // Before there's a study to show: one plain sentence in place of the page. These are always the
  // English defaults, since the server hasn't said which language the seat sees yet.
  /** While the app is getting its session, and before the first stage arrives. */
  loading: "Loading…",
  /** The address has no study in it. */
  noLink: "This page needs a link from the study.",
  /** The server didn't know the link. */
  linkRefused: "This link doesn't work. Check it and try again.",
  studyClosed: "This study isn't taking new people right now.",
  /** A study that needs a Prolific id was opened without one. */
  noProlificId: "Please open this study from Prolific.",
  /** A study that takes its people from a panel's link (ADR 40) was opened without the panel's id. */
  noLinkId: "Please open this study from the link you were sent.",
  notEligible: "You can't take part in this study. Please return your submission on Prolific.",
  /** Someone a panel's study turns away. Nothing to return. */
  notEligibleLink: "You can't take part in this study.",
  unreachable: "Can't reach the study right now. Check your connection and reload.",

  // The bar at the top of every screen, and the strips under it.
  /** Which stage of how many, beside the study's title. */
  stepOf: "Step {step} of {of}",
  /** The timer, with the time as "3:42". */
  timeLeft: "{time} left",
  /** The report link anywhere but a chat a report ends. Also the report box's title. */
  reportProblem: "Report a problem",
  /** The report link in a chat that a report ends. */
  reportPartner: "Report your partner",
  /** The leave link, and the button that confirms leaving. */
  leaveStudy: "Leave the study",
  /** What a screen reader says for the "•••" button that holds report and leave on a narrow screen. */
  moreMenu: "More",
  reconnecting: "Reconnecting…",
  /** The server couldn't do the last thing asked. */
  failed: "That didn't go through. Please try again.",
  partnerGone: "Your partner has left the study. You can carry on.",
  /** A partner who lost their connection, with the time left to wait as "0:42". */
  partnerAway: "Your partner has lost their connection. Waiting {time} for them to come back.",
  /** The browser tab's title, when a partner is found while the person is in another tab. */
  partnerFoundTitle: "Partner found",
  /** The round in the top bar. */
  practiceRound: "Practice round",
  /** The round in the top bar, when how many there are isn't known. */
  roundNumber: "Round {number}",
  roundOf: "Round {number} of {of}",
  /** The round in the top bar, then what this person does in it: one of the two below. */
  roundWithRole: "{round} · {role}",
  roleDrawing: "You're drawing the route",
  roleGiving: "You're giving directions",

  // The boxes that ask before something that can't be undone.
  leaveTitle: "Leave the study?",
  leaveText:
    "You won't be able to come back. If you have a partner, the study may end for them too.",
  leaveNote: "If something isn't working, you can report a problem and stay.",
  /** The button that closes the leave box. */
  stay: "Stay",
  finishTitle: "Finish this round?",
  finishText: "Your drawing will be scored as it is now. The round ends for both of you.",
  /** The button that closes the finish box. */
  keepDrawing: "Keep drawing",
  /** The title of the box before declining to take part, or withdrawing. */
  areYouSure: "Are you sure?",
  declineText: "This ends the study for you, and you won't be able to take part in it later.",
  /** The button that closes the decline and withdraw boxes. */
  goBack: "Go back",
  /** In the report box, once the server has the report. */
  reportSent: "Sent. Thank you.",
  close: "Close",
  reportPrompt:
    "What went wrong? The researchers will read this. It doesn't end the study, and nobody else taking part will see it.",
  cancel: "Cancel",
  /** The report box's button, and the chat's. */
  send: "Send",
  reportPartnerTitle: "Report your partner?",
  reportPartnerPrompt:
    "Tell the researchers what happened (optional). Your partner won't see this.",
  reportAndEnd: "Report and end the chat",

  // Waiting to be matched with a partner.
  lobbyTitle: "Finding you a partner",
  /** Shown when the study's lobby has no words of its own. */
  lobbyText: "Keep this page open. The study carries on by itself as soon as someone is ready.",
  lobbyWaited: "You've been waiting",
  /** The wait's limit, said once, as one of the three below. */
  lobbyLimit: "If nobody is found within {limit}, the study ends here.",
  limitSeconds: "{count} seconds",
  limitOneMinute: "1 minute",
  limitMinutes: "{count} minutes",

  // Waiting for the others in a world to arrive at the activity.
  waitingTitle: "Waiting for your partner",
  waitingText:
    "You'll both start at the same moment. Keep this page open. The chat begins by itself.",

  // Before a chat with an AI.
  toldTitle: "Your partner will be an AI",
  /** When nobody else was ready in time, so the partner is an AI after all. */
  toldFallback:
    "Nobody else was ready in time, so you'll do the task with an AI program instead of another person. It will chat with you the way a partner would. Everything else about the study is the same.",
  /** When the study always pairs this seat with an AI. */
  toldAlways:
    "In this study you'll do the task with an AI program, not another person. It will chat with you the way a partner would.",
  toldNote: "If you'd rather not, you can leave the study now.",
  startChat: "Start the chat",

  // The chat.
  /** The name over the chat for one other person, unless the study gave them one. */
  yourPartner: "Your partner",
  /** The name over the chat for more than one other person. */
  yourGroup: "Your group",
  /** The badge beside a partner who is an AI. */
  aiBadge: "AI",
  /** Above the chat list, where a scripted round's group waits to be opened. */
  chatsTitle: "Chats",
  typing: "Typing…",
  online: "Online",
  offline: "Offline",
  /** Under a message the server refused. */
  notSent: "Not sent",
  /** The message box, while the chat is open. */
  messagePlaceholder: "Write a message",
  /** The message box, once the chat is over. */
  messageClosed: "The chat has ended",
  /** What a screen reader calls the message box. */
  messageLabel: "Message",
  suggestedReplies: "Suggested replies",
  /** Above a message a member forwarded. */
  forwarded: "Forwarded",
  forwardedMany: "Forwarded many times",
  /** What a screen reader says for an image in the chat, which opens it full size. */
  openImage: "Open the image",

  // The Messenger template's chat list and group chat (step 7b).
  /** The chat list's search box, which only looks like one. */
  search: "Search",
  /** In a group's header, while a member types. */
  typingNamed: "{name} is typing…",
  /** Last in the header's list of the group's members. */
  you: "You",
  /** What a screen reader calls the header's buttons. */
  videoCall: "Video call",
  voiceCall: "Voice call",
  /** Shown for two seconds after a call button is tapped. */
  callUnavailable: "Calling isn't available right now",
  /** Above the first message that arrived while the person had scrolled up. */
  unreadOne: "1 unread message",
  unreadMany: "{count} unread messages",
  /** What a screen reader calls the button that jumps to the newest message. */
  jumpToNewest: "Go to the newest message",
  /** What a screen reader says for the ticks on the person's own message. */
  ticksSent: "Sent",
  ticksDelivered: "Delivered",
  ticksRead: "Read",
  /** The action menu that holding a message opens (ADR 39). */
  messageActions: "Message options",
  reply: "Reply",
  /** What a screen reader says for a reaction in the menu, and for the person's own. */
  reactWith: "React with {emoji}",
  takeBackReaction: "Remove your {emoji}",
  /** A quoted picture with no words. */
  photo: "Photo",
  /** The button that drops the quote from the message box. */
  cancelReply: "Cancel reply",
  /** The menu's Forward, and the arrow beside a picture or a card. */
  forward: "Forward",
  /** The forward sheet's title, and its list's heading. */
  forwardTo: "Forward to…",
  recentChats: "Recent chats",
  /** What a screen reader calls the sheet's send button, and its close button. */
  forwardSend: "Send",
  closeForward: "Close",
  /** Shown for two seconds after forwarding, with the chats' names. */
  forwardedTo: "Forwarded to {chats}",
  /** Shown for two seconds after a card is tapped, in a study whose links don't open. */
  linksDontOpen: "Links don't open in this study",
  /** What a screen reader calls the article page's back arrow. */
  closeArticle: "Back to the chat",

  // The map beside the chat in a round.
  /** What a screen reader calls the map, for someone who draws on it. */
  mapLabelDrawing: "Your map. Draw the route here.",
  /** What a screen reader calls the map, for someone who only looks at it. */
  mapLabel: "Your map",
  /** On the map, at the start. */
  mapStart: "start",
  /** On the map, at the finish. */
  mapFinish: "finish",
  /** Under the map, for the one who draws. */
  mapHintDrawing: "Draw the route your partner describes.",
  /** Under the map, for the one who gives directions. */
  mapHintGiving: "Describe the route to your partner. They can't see it.",
  undo: "Undo",
  clear: "Clear",
  /** The button under the map that ends the round, and the button that confirms it. */
  finish: "Finish",

  // How a round went.
  scoreTitle: "How your team did in round {round}",
  reachedFinish: "Reached the finish",
  yes: "Yes",
  no: "No",
  deviationLabel: "How far the drawing was from the route, on average",
  /** How far the drawing strayed, as a whole percent. */
  deviationValue: "{percent}% of the map's width",

  // Questions.
  /** Before each question's own words: its number on the page. */
  questionNumber: "{number}.",
  /** After a question's words, when it needn't be answered. */
  optional: "Optional",
  /** The main button on a page of questions, a check, a score and the partner's notes. */
  continue: "Continue",
  needsAnswerOne: "Question {number} still needs an answer.",
  /** `{numbers}` is all but the last, joined by `listComma`. */
  needsAnswerMany: "Questions {numbers} and {last} still need an answer.",
  /** What goes between numbers in a list of them, as in "Questions 1, 2 and 4". */
  listComma: ", ",
  /** A split question whose rows don't add up. */
  needsTotal: "Question {number} needs to add up to {total}.",
  /** Under a text answer with a most it can be: how much is written. */
  countOf: "{count} of {max}",
  /** Under a split: what its rows add up to so far, of the total, then maybe one of the three below. */
  splitSum: "{sum} of {total}",
  splitLeft: "{sum} — {amount} left",
  splitOver: "{sum} — {amount} over",
  splitSteps: "{sum} — use steps of {step}",
  /** What a screen reader says for the running total under a split. */
  splitTotalLabel: "Total: {total}",
  /** What a screen reader says for a split row's − button. */
  splitLess: "Less for {row}",
  /** What a screen reader says for a split row's + button. */
  splitMore: "More for {row}",
  /** What a screen reader says for a number slider's − button. */
  sliderLess: "One less",
  /** What a screen reader says for a number slider's + button. */
  sliderMore: "One more",

  // A check: a question about the channel, with a few tries.
  checkWrongOne: "That's not right. You have {count} more try.",
  checkWrongMany: "That's not right. You have {count} more tries.",
  /** Once no tries are left. */
  checkAnswer: "The answer is: {answer}.",
  submit: "Submit",

  // What a partner left for this person.
  /** A note's words, quoted. */
  heldQuote: "“{text}”",

  // The last screen.
  completionCode: "Your completion code",
  returnToProlific: "Return to Prolific",
  /** The button that sends someone back to a panel's return link. */
  continueToPanel: "Continue",
  returnSubmission: "Please return your submission on Prolific.",
} as const;

export type TextKey = keyof typeof interfaceTexts;

/** The table as the app is sent it: every key, in the seat's language. */
export type Texts = Record<TextKey, string>;
