import type { Template, Theme } from "@eutropia/core";

/**
 * Every colour the screens use, for each template in light and dark (ADR 38). Changing the look
 * is a change to this file. The accent is the study's own and arrives with the session.
 */
interface Palette {
  ground: string;
  surface: string;
  ink: string;
  muted: string;
  line: string;
  field: string;
  theirs: string;
  /** Your own bubbles. Plain uses the accent instead. */
  mine: string;
  tint: string;
  online: string;
  warnInk: string;
  warnGround: string;
  dangerInk: string;
  /** A wrong answer's line, in a light red box. */
  wrongGround: string;
  wrongInk: string;
  /** The right answer's line sits on `tint`, in this ink. */
  answerInk: string;
  /** An option that has been chosen. */
  chosen: string;
  onAccent: string;
}

const PLAIN_LIGHT: Palette = {
  ground: "#F3F5F8",
  surface: "#FFFFFF",
  ink: "#18212B",
  muted: "#4A5665",
  line: "#DCE1E8",
  field: "#8A95A2",
  theirs: "#ECEFF3",
  mine: "#DBEAFE",
  tint: "#EEF3FB",
  online: "#1E8A4C",
  warnInk: "#8A4B00",
  warnGround: "#FFF1D6",
  dangerInk: "#A3261B",
  wrongGround: "#FDF2F2",
  wrongInk: "#8A1F1F",
  answerInk: "#173F7A",
  chosen: "#F3F7FD",
  onAccent: "#FFFFFF",
};

const PLAIN_DARK: Palette = {
  ground: "#0F141A",
  surface: "#1A2129",
  ink: "#E5E7EB",
  muted: "#A3ACB8",
  line: "#2C3540",
  field: "#6B7480",
  theirs: "#232B35",
  mine: "#1E3A8A",
  tint: "#1C2838",
  online: "#34D399",
  warnInk: "#FBBF24",
  warnGround: "#3A2A0A",
  dangerInk: "#F87171",
  wrongGround: "#3B1515",
  wrongInk: "#FCA5A5",
  answerInk: "#93C5FD",
  chosen: "#1C2838",
  onAccent: "#FFFFFF",
};

/** From the Messenger template's mockups: white bubbles on a faint grey, pale blue for yours. */
const PALETTES: Record<Template, Record<"light" | "dark", Palette>> = {
  plain: { light: PLAIN_LIGHT, dark: PLAIN_DARK },
  messenger: {
    light: {
      ...PLAIN_LIGHT,
      ground: "#EEF1F4",
      ink: "#111827",
      muted: "#6B7280",
      line: "#E5E7EB",
      theirs: "#FFFFFF",
      mine: "#DBEAFE",
    },
    dark: {
      ...PLAIN_DARK,
      ground: "#0F141A",
      surface: "#151B22",
      line: "#232B35",
      theirs: "#1F2730",
      mine: "#1E3A8A",
      muted: "#9CA3AF",
    },
  },
};

const COLOURS = Object.keys(PLAIN_LIGHT) as (keyof Palette)[];

/**
 * The screens' colours, as CSS variables the page sets from the template and theme, so a dark
 * phone can switch with no screen knowing. The app runs only in a browser.
 */
export const theme = {
  ...(Object.fromEntries(COLOURS.map((key) => [key, `var(--${key})`])) as Record<
    keyof Palette,
    string
  >),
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

/** The CSS that sets the colours: a palette, or with `device`, light switching to dark. */
export function lookCss(template: Template, mode: Theme): string {
  const block = (palette: Palette, scheme: "light" | "dark") =>
    `:root { color-scheme: ${scheme}; ${COLOURS.map((key) => `--${key}: ${palette[key]};`).join(" ")} }`;
  const { light, dark } = PALETTES[template];
  if (mode === "light") return block(light, "light");
  if (mode === "dark") return block(dark, "dark");
  return `${block(light, "light")}\n@media (prefers-color-scheme: dark) { ${block(dark, "dark")} }`;
}

/** Only the letters Devanagari needs, so the font is downloaded only when they're on screen. */
const DEVANAGARI =
  "U+0900-097F,U+1CD0-1CF4,U+1CF7-1CF9,U+200C-200D,U+20A8,U+20B9,U+20F0,U+25CC,U+A830-A839,U+A8E0-A8FF,U+11B00-11B0A";

/**
 * Noto Sans Devanagari, carried by the app (public/fonts, under the OFL), first in every page's
 * fonts. Its range is only Devanagari, so other letters fall through to the phone's own font,
 * and a page with no Devanagari never downloads it. Hindi then looks the same on every phone.
 */
export const FONT_CSS = [400, 600]
  .map(
    (weight) =>
      `@font-face { font-family: "Noto Sans Devanagari"; font-style: normal; font-weight: ${weight}; font-display: swap; src: url(/fonts/noto-sans-devanagari-devanagari-${weight}-normal.woff2) format("woff2"); unicode-range: ${DEVANAGARI}; }`,
  )
  .concat(
    `body *:not(text) { font-family: "Noto Sans Devanagari", -apple-system, system-ui, "Segoe UI", Roboto, Helvetica, Arial, sans-serif !important; }`,
  )
  .join("\n");

/** Puts the look on the page, replacing any before it. */
export function applyLook(template: Template, mode: Theme): void {
  if (typeof document === "undefined") return;
  let style = document.getElementById("look");
  if (!style) {
    style = document.createElement("style");
    style.id = "look";
    document.head.appendChild(style);
  }
  style.textContent = `${FONT_CSS}\n${lookCss(template, mode)}`;
  document.documentElement.dataset.template = template;
}

// Plain and light until the study says otherwise.
applyLook("plain", "light");
