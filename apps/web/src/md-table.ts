/**
 * What a table of an answer needs to be read on a phone, set once the answer is cleaned: the
 * name of its column on each cell, which columns hold figures, and how many columns it has.
 * Its styles do the rest: a figure keeps its unit beside it, aligned on the right; on a narrow
 * screen, a table of three columns or more becomes a list, a row a block.
 */

/** A figure, with what it measures: « 0,3 ms », « 220× », « -18 % », « ~1 800 ms », « 12 ». */
const FIGURE =
  /^[~≈<>≤≥±+\-−]?\s?(?:\d[\d\s  .,]*|[.,]\d+)\s?(?:%|×|x|[a-zA-Zµ]{1,3}(?:\/[a-zA-Z]{1,3})?)?$/u;

/** Whether a cell holds one figure and nothing else. */
export function isFigure(text: string): boolean {
  const t = text.trim();
  return t.length > 0 && t.length <= 20 && FIGURE.test(t);
}

/** Whether a cell says nothing: empty, or a dash in place of a value. */
const blank = (text: string) => /^[\s—–\-·]*$/u.test(text);

/** Gives each cell of the table its column's name, and marks the columns of figures. */
export function shapeTable(table: HTMLTableElement): void {
  const rows = [...table.rows];
  const head = table.tHead?.rows[0] ?? (rows[0]?.querySelector("th") ? rows[0] : undefined);
  const body = rows.filter((row) => row !== head);
  const cols = Math.max(0, ...rows.map((row) => row.cells.length));
  const names = head ? [...head.cells].map((cell) => cell.textContent?.trim() ?? "") : [];
  table.dataset.cols = String(Math.min(cols, 6));
  for (let col = 0; col < cols; col += 1) {
    const cells = body.map((row) => row.cells[col]).filter((cell) => cell !== undefined);
    const said = cells.map((cell) => cell.textContent ?? "").filter((text) => !blank(text));
    // The first column names the row: it is never one of figures.
    const figures = col > 0 && said.length > 0 && said.every(isFigure);
    for (const cell of cells) {
      if (names[col]) cell.dataset.label = names[col];
      if (figures) {
        cell.dataset.num = "";
        // Keep long figures intact when a phone lays the row out as a grid.
        if ((cell.textContent?.trim().length ?? 0) > 9) cell.dataset.wideFigure = "";
      }
    }
    const top = head?.cells[col];
    if (top && figures) top.dataset.num = "";
  }
}
