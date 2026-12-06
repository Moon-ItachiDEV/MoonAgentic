import type { Item } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { wholeThread } from "./whole-thread.ts";

const said = (n: number, text = `Message ${n}`) =>
  ({ id: `m${n}`, kind: "agent", text, at: n }) as Item;

describe("a long thread read whole, for an export", () => {
  it("pages backwards from the screen tail and stops when nothing earlier exists", async () => {
    // 2 500 messages numbered 1 to 2 500; the screen holds the last 120.
    const all = Array.from({ length: 2500 }, (_, i) => said(i + 1));
    const asked: number[] = [];
    const page = async (before: number) => {
      asked.push(before);
      const from = Math.max(1, before - 1000);
      return { items: all.slice(from - 1, before - 1), first: from, earlier: from - 1 };
    };
    const end = all.slice(2380).map((i) => (i.id === "m2500" ? said(2500, "En cours…") : i));
    const whole = await wholeThread(page, end, 2381, 2380);
    expect(asked).toEqual([2381, 1381, 381]);
    expect(whole.map((i) => i.id)).toEqual(all.map((i) => i.id));
    // What is being written comes from the screen.
    expect(whole.at(-1)).toMatchObject({ text: "En cours…" });
    const single = [said(5)];
    const empty = async () => ({ items: [], first: 5, earlier: 0 });
    expect(await wholeThread(empty, single, 5, 4)).toEqual(single);
  });
});
