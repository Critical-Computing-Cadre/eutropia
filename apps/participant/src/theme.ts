/**
 * The Plain template's look. Every colour and size the screens use is here, so changing the look
 * is a change to one file. The accent is the study's own and arrives with the session.
 */
export const theme = {
  ground: "#F3F5F8",
  surface: "#FFFFFF",
  ink: "#18212B",
  muted: "#4A5665",
  line: "#DCE1E8",
  field: "#8A95A2",
  theirs: "#ECEFF3",
  tint: "#EEF3FB",
  online: "#1E8A4C",
  warnInk: "#8A4B00",
  warnGround: "#FFF1D6",
  dangerInk: "#A3261B",
  /** A wrong answer's line, in a light red box. */
  wrongGround: "#FDF2F2",
  wrongInk: "#8A1F1F",
  /** The right answer's line sits on `tint`, in this ink. */
  answerInk: "#173F7A",
  /** An option that has been chosen. */
  chosen: "#F3F7FD",
  onAccent: "#FFFFFF",
  radius: 14,
  /** The widest a column of reading or chat gets on a big screen. */
  column: 720,
  /** Below this width the top bar keeps only what's needed. */
  narrow: 600,
  /** At this width and wider, a round's map sits left of the chat; below it, above. */
  sideBySide: 860,
  /** The chat's width beside a round's map. */
  chatSide: 380,
} as const;

export const DEFAULT_ACCENT = "#1F5FBF";
