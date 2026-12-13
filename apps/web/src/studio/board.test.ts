import { it, expect } from "vitest";
import {
  addPin,
  cast,
  collisions,
  comparable,
  createTrial,
  emptyBoard,
  noteText,
  shuffle,
  tally,
  type Frame,
  type Board,
} from "./board.ts";
const frame = (n: number): Frame => ({
  asset: "entry",
  name: "Plan",
  id: "v" + n,
  threadId: "owner",
  version: String(n),
  at: 100 + n,
  width: 320,
  height: 692,
  environment: "test",
  theme: "clair",
  state: "Accueil",
  png: new Blob(["v" + n]),
  source: "import",
  digest: "sum" + n,
});
it("retains twenty immutable zones, reports a changed layout, and only sends selected notes from the owning thread", () => {
  let board: Board = { ...emptyBoard(), frames: [frame(1), frame(2)] };
  for (let i = 0; i < 20; i++)
    board = addPin(board, {
      id: "a" + i,
      at: i,
      frame: "v1",
      note: "Note " + i + "!",
      area: { x: i * 3, y: i * 7, width: 50, height: 12 },
    });
  const first = structuredClone(board);
  for (const original of first.pins) {
    const next = {
      ...original,
      frame: "v2",
      id: "new-" + original.id,
      prior: original.id,
      area: { ...original.area, y: original.area.y + 44 },
    };
    expect(() => addPin(board, next)).toThrow(/Confirme/);
    board = addPin(board, next, true);
  }
  expect(board.frames[0]?.digest).toBe("sum1");
  expect(board.pins.slice(0, 20)).toEqual(first.pins);
  expect(board.pins.slice(20).every((p) => p.frame === "v2" && p.prior)).toBe(true);
  const ids = new Set(["a2", "a10", "new-a9"]);
  const text = noteText(board, ids, "owner");
  expect(text.match(/Note \d+!/g)).toEqual(["Note 2!", "Note 10!", "Note 9!"]);
  expect(noteText(board, ids, "unrelated")).toBe("");
});
it("compares visible line rectangles instead of the full text envelope", () => {
  for (const width of [320, 360, 375, 390, 430]) {
    for (const height of [16, 20]) {
      const lines = (offset: number) =>
        Array.from({ length: 3 }, (_, i) => ({
          label: String(i),
          lines: [{ x: 10, y: offset * i, width: width - 20, height }],
        }));
      expect(collisions(lines(height - 2))).toHaveLength(2);
      expect(collisions(lines(height))).toHaveLength(0);
    }
  }
  const a = frame(1);
  for (const patch of [
    { theme: "sombre" as const },
    { environment: "autre" },
    { state: "fermé" },
    { height: 801 },
    { width: 321 },
  ])
    expect(comparable(a, { ...a, ...patch })).toBe(false);
});
it("retains every permutation, abstention and disputed criterion after reloading", () => {
  const frames = [1, 2, 3, 4].map(frame);
  let trial = createTrial("vote", frames, ["Formulaire", "Lecture", "Confirmation"]);
  for (let i = 0; i < 5; i++) {
    const order = shuffle(trial.frames, () => i / 5);
    trial = cast(trial, {
      who: "P" + i,
      order,
      picks: [order[0]!, i === 3 ? null : "v3", "v1"],
      winner: i === 4 ? null : order[2]!,
      at: i,
    });
  }
  const fresh = JSON.parse(JSON.stringify(trial)) as typeof trial;
  expect(fresh).toEqual(trial);
  expect(new Set(trial.votes.map((v) => v.order.join())).size).toBeGreaterThan(1);
  const totals = tally(fresh);
  expect(totals.map((t) => t.disputed)).toEqual([true, false, false, true]);
  expect(totals.map((t) => t.abstentions)).toEqual([0, 1, 0, 1]);
  expect(() => cast(fresh, trial.votes[0]!)).toThrow();
  expect(() => createTrial("bad", frames.slice(1, 2), ["A"])).toThrow();
});
