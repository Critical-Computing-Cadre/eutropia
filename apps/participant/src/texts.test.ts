import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { interfaceTexts } from "@eutropia/core";
import ts from "typescript";
import { expect, test } from "vitest";

/**
 * ADR 32: every word the app writes itself comes from `interfaceTexts`, so a study can give it in
 * the participant's language. These tests read the app's source and fail on English typed into it.
 */

const here = import.meta.dirname;
const app = join(here, "..");

/** Every file in src and its folders, such as messenger/, by path. */
const files = (readdirSync(here, { recursive: true }) as string[]).map((name) => join(here, name));

/** The app's components: every .tsx file in src, and App.tsx. */
const components = [...files.filter((name) => name.endsWith(".tsx")), join(app, "App.tsx")];

/** All of the app's own code, components and helpers, but not its tests. */
const sources = [
  ...components,
  ...files.filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts")),
];

/**
 * Props that never reach the screen as words: ids for tests and labels, roles, styles, and the
 * names of things like keyboards. A string with letters given to any other prop is shown, or
 * read out, so it has to come from the table. This also catches a component's own text props,
 * such as a dialog's `title` or a button's `label`.
 */
const NOT_SHOWN = new Set([
  "testID",
  "nativeID",
  "key",
  "accessibilityRole",
  "accessibilityLabelledBy",
  "accessibilityLiveRegion",
  "kind",
  "anchor",
  "style",
  "fill",
  "stroke",
  "strokeDasharray",
  "strokeLinecap",
  "strokeLinejoin",
  "pointerEvents",
  "keyboardType",
  "resizeMode",
  "animationType",
  "inputMode",
  "returnKeyType",
  "submitBehavior",
  "textAnchor",
  "fontFamily",
  "viewBox",
  "d",
  "points",
]);

const hasLetters = (text: string) => /\p{L}/u.test(text);

/**
 * The strings an expression can end up as, as it's shown: the string itself, either side of a
 * `? :`, or what comes after `&&`. A string only compared or passed to a function isn't shown.
 */
function shownStrings(node: ts.Expression): ts.Node[] {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node];
  if (ts.isTemplateExpression(node)) return [node];
  if (ts.isParenthesizedExpression(node)) return shownStrings(node.expression);
  if (ts.isConditionalExpression(node)) {
    return [...shownStrings(node.whenTrue), ...shownStrings(node.whenFalse)];
  }
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind;
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken) return shownStrings(node.right);
    if (
      operator === ts.SyntaxKind.BarBarToken ||
      operator === ts.SyntaxKind.QuestionQuestionToken
    ) {
      return [...shownStrings(node.left), ...shownStrings(node.right)];
    }
  }
  return [];
}

/** The words of a string or template, without the code in a template's `${}`. */
function wordsOf(node: ts.Node): string {
  if (ts.isTemplateExpression(node)) {
    return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(" ");
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return node.getText();
}

/** Every bit of English typed into a component, as "File.tsx:line: the words". */
function typedEnglish(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const found: string[] = [];
  const note = (node: ts.Node, words: string) => {
    if (!hasLetters(words)) return;
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    const name = file.slice(app.length + 1);
    found.push(`${name}:${line + 1}: ${words.replace(/\s+/g, " ").trim()}`);
  };

  function visit(node: ts.Node) {
    // Words between tags: <Text>Send</Text>.
    if (ts.isJsxText(node)) note(node, node.text);
    // Words in braces between tags: <Text>{open ? "Online" : "Offline"}</Text>.
    if (ts.isJsxExpression(node) && node.expression && !ts.isJsxAttribute(node.parent)) {
      for (const shown of shownStrings(node.expression)) note(shown, wordsOf(shown));
    }
    // Words given to a prop: placeholder="Write a message", label={wide ? "Finish" : "Done"}.
    if (ts.isJsxAttribute(node) && !NOT_SHOWN.has(node.name.getText()) && node.initializer) {
      const value = ts.isJsxExpression(node.initializer)
        ? node.initializer.expression
        : node.initializer;
      for (const shown of value ? shownStrings(value) : []) note(shown, wordsOf(shown));
    }
    // Words a component's own function hands back to be shown: return "Your partner".
    if (ts.isReturnStatement(node) && node.expression) {
      for (const shown of shownStrings(node.expression)) note(shown, wordsOf(shown));
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return found;
}

test("no component has English typed into it: its words come from the table", () => {
  expect(components.flatMap(typedEnglish)).toEqual([]);
});

/** The keys the app reads, wherever it reads the table as `texts`. */
function keysUsed(): string[] {
  const keys = sources.flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(/\btexts\.([A-Za-z]+)\b/g)].map((match) => match[1]),
  );
  return [...new Set(keys)].filter((key) => key !== undefined);
}

test("every key the app reads is in the table", () => {
  const used = keysUsed();
  expect(used.length).toBeGreaterThan(0);
  expect(used.filter((key) => !(key in interfaceTexts))).toEqual([]);
});

test("every key in the table is read somewhere in the app", () => {
  const used = new Set(keysUsed());
  expect(Object.keys(interfaceTexts).filter((key) => !used.has(key))).toEqual([]);
});
