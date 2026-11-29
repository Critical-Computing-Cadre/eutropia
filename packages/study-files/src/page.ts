import type { PageBlock, Span } from "@eutropia/core";
import { marked, type Token } from "marked";

export type PageResult = { ok: true; blocks: PageBlock[] } | { ok: false; problems: string[] };

const ALLOWED = "Pages can use headings, paragraphs, lists, bold, italic and links.";

/** What a researcher would call each thing a page can't have. */
const REFUSED: Record<string, string> = {
  image: "an image",
  table: "a table",
  html: "HTML",
  code: "a code block",
  codespan: "a code block",
  blockquote: "a quote",
  hr: "a dividing line",
  del: "struck-out text",
};

type Marks = Omit<Span, "text">;

class Refused extends Error {}

/** Flattens the inside of a paragraph into runs of text, each with its marks. */
function spans(tokens: Token[] | undefined, marks: Marks = {}): Span[] {
  const found: Span[] = [];
  for (const token of tokens ?? []) {
    switch (token.type) {
      case "text":
      case "escape":
        if ("tokens" in token && token.tokens) found.push(...spans(token.tokens, marks));
        else found.push({ text: token.text as string, ...marks });
        break;
      case "br":
        found.push({ text: "\n", ...marks });
        break;
      case "strong":
        found.push(...spans(token.tokens, { ...marks, bold: true }));
        break;
      case "em":
        found.push(...spans(token.tokens, { ...marks, italic: true }));
        break;
      case "link": {
        const href = token.href as string;
        if (!/^https?:\/\//.test(href)) {
          throw new Refused("a link that doesn't start with http:// or https://");
        }
        found.push(...spans(token.tokens, { ...marks, href }));
        break;
      }
      default:
        throw new Refused(REFUSED[token.type] ?? `something it can't show (${token.type})`);
    }
  }
  return merged(found);
}

/** Joins neighbours with the same marks, so a paragraph isn't cut up by how it was parsed. */
function merged(found: Span[]): Span[] {
  const joined: Span[] = [];
  for (const span of found) {
    const before = joined.at(-1);
    const same =
      before &&
      before.bold === span.bold &&
      before.italic === span.italic &&
      before.href === span.href;
    if (same) before.text += span.text;
    else joined.push({ ...span });
  }
  return joined;
}

function listItem(tokens: Token[]): Span[] {
  const found: Span[] = [];
  for (const token of tokens) {
    if (token.type === "list") throw new Refused("a list inside a list");
    if (token.type === "space") continue;
    if (token.type !== "text" && token.type !== "paragraph") {
      throw new Refused(REFUSED[token.type] ?? `something it can't show (${token.type})`);
    }
    found.push(...spans("tokens" in token ? token.tokens : undefined));
  }
  return merged(found);
}

function block(token: Token): PageBlock | null {
  switch (token.type) {
    case "space":
      return null;
    case "heading": {
      const level = token.depth as number;
      if (level !== 1 && level !== 2 && level !== 3) {
        throw new Refused(`a level-${level} heading`);
      }
      return { kind: "heading", level, spans: spans(token.tokens) };
    }
    case "paragraph":
      return { kind: "paragraph", spans: spans(token.tokens) };
    case "list":
      return {
        kind: "list",
        ordered: Boolean(token.ordered),
        items: (token.items as { tokens: Token[] }[]).map((item) => listItem(item.tokens)),
      };
    default:
      throw new Refused(REFUSED[token.type] ?? `something it can't show (${token.type})`);
  }
}

/**
 * Turns a page's Markdown into blocks. Only the lexer is used, and nothing is ever rendered as
 * HTML: a page is a researcher's text shown to participants, and the app draws it itself.
 */
export function pageBlocks(markdown: string, name = "The page"): PageResult {
  const blocks: PageBlock[] = [];
  const problems: string[] = [];
  for (const token of marked.lexer(markdown)) {
    try {
      const made = block(token);
      if (made) blocks.push(made);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      problems.push(`${name} has ${error.message}. ${ALLOWED}`);
    }
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, blocks };
}
