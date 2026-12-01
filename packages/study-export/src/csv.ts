/** Characters that make a spreadsheet treat a cell as a formula. */
const FORMULA = /^[=+\-@\t\r]/;

function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text: string;
  if (value instanceof Date) text = value.toISOString();
  else if (typeof value === "object") text = JSON.stringify(value);
  else text = String(value);
  // Someone's own words can start with "=". Opened in a spreadsheet, they mustn't run.
  if (typeof value === "string" && FORMULA.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * Rows as CSV, by RFC 4180: a header line, then one line per row, in the columns' order, with
 * CRLF line ends. Times are UTC in ISO 8601, objects are JSON, and nothing is a blank cell.
 */
export function toCsv(columns: string[], rows: Record<string, unknown>[]): string {
  return csvHeader(columns) + csvRows(columns, rows);
}

/** The header line of a CSV file, with its line end. */
export function csvHeader(columns: string[]): string {
  return `${columns.map(cell).join(",")}\r\n`;
}

/** Rows of a CSV file, each with its line end, to follow `csvHeader`. */
export function csvRows(columns: string[], rows: Record<string, unknown>[]): string {
  let text = "";
  for (const row of rows) text += `${columns.map((column) => cell(row[column])).join(",")}\r\n`;
  return text;
}

/** Reads CSV as `toCsv` writes it, and as a spreadsheet would: the first row is the header. */
export function readCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\r" && text[i + 1] === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
    } else field += c;
  }
  const [header = [], ...body] = rows;
  return body.map((values) =>
    Object.fromEntries(header.map((name, at) => [name, values[at] ?? ""])),
  );
}
