import { readingText } from "../i18n/messages/reading.ts";
import { count, tr } from "../i18n/text.ts";
import { marked, type Token } from "marked";

function tokensOf(body: string): Token[] {
  try {
    return marked.lexer(body, { gfm: true, breaks: true });
  } catch {
    return [];
  }
}
function plain(tokens: Token[]): string {
  return tokens
    .map((t) => {
      if (t.type === "html") return "";
      if (t.type === "br") return " ";
      if ("tokens" in t && t.tokens?.length) return plain(t.tokens);
      return "text" in t ? t.text : "";
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}
export interface Section {
  depth: number;
  index: number;
  label: string;
  ordinal: number;
}
/** Only top-level Markdown headings. Never count fenced examples, quotations
 * or arbitrary HTML markup. Ordinals hold as a streaming reply grows. */
export function sections(body: string): Section[] {
  if (body.length < 1500 || !/^ {0,3}(?:#{1,6}\s|[=-]{2,}\s*$)/m.test(body)) return [];
  const seen = new Map<string, number>(),
    out: Section[] = [];
  for (const token of tokensOf(body)) {
    if (token.type !== "heading") continue;
    const label = plain(token.tokens ?? []) || token.text || readingText("section");
    const ordinal = (seen.get(label) ?? 0) + 1;
    seen.set(label, ordinal);
    out.push({ depth: token.depth, label, ordinal, index: out.length });
  }
  return out;
}

export function paragraphs(body: string, includeTechnical = false): string[] {
  const result: string[] = [];
  const add = (line: string) => {
    // Keep each utterance within native TTS limits, even for one run-on sentence.
    const text = line.trim();
    if (!text) return;
    if (text.length < 600) {
      result.push(text);
      return;
    }
    const points = [...text];
    for (let i = 0; i < points.length;) {
      let end = Math.min(i + 480, points.length);
      if (end < points.length) {
        const space = points.slice(i + 250, end).lastIndexOf(" ");
        if (space > 0) end = i + 250 + space;
      }
      const part = points.slice(i, end).join("").trim();
      if (part) result.push(part);
      i = end;
    }
  };
  const visit = (tokens: Token[]) => {
    for (const t of tokens) {
      switch (t.type) {
        case "heading":
        case "paragraph":
        case "text":
          add(t.tokens ? plain(t.tokens) : t.text);
          break;
        case "list":
          for (const item of t.items) {
            const start = result.length;
            visit(item.tokens);
            if (item.task && start < result.length)
              result[start] = tr(item.checked ? "done" : "todo") + ". " + result[start];
          }
          break;
        case "blockquote":
          visit(t.tokens ?? []);
          break;
        case "code":
          if (includeTechnical) add(t.text);
          break;
        case "table":
          add(tr("tableSummary", count("columns", t.header.length), count("rows", t.rows.length)));
          if (includeTechnical)
            for (const row of [t.header, ...t.rows])
              add(row.map((cell: { tokens: Token[] }) => plain(cell.tokens)).join(", "));
          break;
      }
    }
  };
  try {
    visit(tokensOf(body));
  } catch {
    return [];
  }
  return result;
}

export type ReadStatus = "idle" | "playing" | "paused" | "failed" | "done";
export interface AudioBackend {
  speak: (text: string, end: () => void, error: () => void) => void;
  cancel: () => void;
}
/** Pausing restarts the current paragraph on resume, including on mobile
 * implementations where pause() continues playing in the background. */
export class Reader {
  private generation = 0;
  private status: ReadStatus = "idle";
  private index = 0;
  private readonly lines: string[];
  private readonly output: AudioBackend;
  private readonly update: (index: number, status: ReadStatus) => void;
  constructor(
    lines: string[],
    output: AudioBackend,
    update: (index: number, status: ReadStatus) => void,
  ) {
    this.lines = lines;
    this.output = output;
    this.update = update;
  }
  private publish(status: ReadStatus) {
    this.status = status;
    this.update(this.index, status);
  }
  private cancel() {
    this.generation++;
    if (this.status === "playing") this.output.cancel();
  }
  play() {
    this.cancel();
    if (this.status === "done") this.index = 0;
    if (!this.lines.length) return;
    const run = this.generation;
    this.publish("playing");
    const fail = () => {
      if (run !== this.generation) return;
      // Some engines report both error and end. Only the first outcome
      // belongs to this paragraph. A retry must be explicit.
      this.generation++;
      this.publish("failed");
    };
    try {
      this.output.speak(
        this.lines[this.index]!,
        () => {
          if (run !== this.generation) return;
          if (this.index + 1 >= this.lines.length) {
            this.generation++;
            this.publish("done");
            return;
          }
          this.index++;
          this.status = "idle";
          this.play();
        },
        fail,
      );
    } catch {
      fail();
    }
  }
  move(step: number) {
    const keep = this.status === "playing";
    this.cancel();
    this.index = Math.max(0, Math.min(this.lines.length - 1, this.index + step));
    this.publish("paused");
    if (keep) this.play();
  }
  pause() {
    if (this.status !== "playing") return;
    this.cancel();
    this.publish("paused");
  }
  stop() {
    this.cancel();
    this.index = 0;
    this.publish("idle");
  }
  dispose() {
    this.cancel();
    this.status = "idle";
  }
}
