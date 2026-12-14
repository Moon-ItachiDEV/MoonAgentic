import type { Item, PermissionOption } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import * as D from "./decision.ts";
import { makeUserItem } from "./test-helpers.ts";

const user = makeUserItem("u", "Salut", 1);
const ask = (over: Partial<Extract<Item, { kind: "tool" }>> = {}): Item => ({
  id: "t",
  kind: "tool",
  title: "ask_question",
  toolKind: "other",
  status: "pending",
  content: [],
  questions: [{ question: "Quoi ?", options: ["A", "B"] }],
  at: 2,
  ...over,
});
const idle = { id: "here", status: "idle", archived: false } as const;
const options: PermissionOption[] = [
  { optionId: "no", name: "Refuser", kind: "reject_once" },
  { optionId: "always", name: "Toujours", kind: "allow_always" },
  { optionId: "yes", name: "Autoriser", kind: "allow_once" },
];

describe("decision helpers", () => {
  it("tracks open questions, orders waits, formats choices/answers, and maps keys", () => {
    expect(D.openQuestion([user, ask()], idle)?.id).toBe("t");
    expect(D.openQuestion([user, ask(), makeUserItem("u2", "Salut", 1)], idle)).toBeUndefined();
    expect(D.openQuestion([user, ask()], { ...idle, status: "running" })).toBeUndefined();
    expect(D.openQuestion([user, ask()], { ...idle, archived: true })).toBeUndefined();
    expect(D.openQuestion([user, ask({ form: "answered" })], idle)).toBeUndefined();

    const reqOther = { threadId: "other", itemId: "p1", title: "Écrire", options, at: 1 };
    const list = D.waits({
      thread: idle,
      items: [user, ask()],
      requests: [reqOther, { threadId: "here", itemId: "p2", title: "Lancer", options, at: 9 }],
      questions: [{ threadId: "other", itemId: "q1", questions: [], at: 0 }],
    });
    expect(list.map((w) => `${w.id}:${w.kind}`)).toEqual([
      "t:question",
      "p2:permission",
      "q1:question",
      "p1:permission",
    ]);
    expect(list.filter((w) => w.kind === "question").map((w) => w.via)).toEqual([
      "message",
      "form",
    ]);
    expect(D.waits({ thread: idle, items: [], requests: [], questions: [], own: true })).toEqual(
      [],
    );
    expect(
      D.waits({ thread: idle, items: [], requests: [reqOther], questions: [], own: true }),
    ).toEqual([]);

    // An active helper's permission request surfaces with its parent thread, ahead of other threads.
    const helped = { ...idle, helper: "h1" };
    expect(D.openQuestion([user, ask()], helped)).toBeUndefined();
    const helperReq = { threadId: "h1", itemId: "p3", title: "Lancer vitest", options, at: 5 };
    expect(
      D.waits({
        thread: helped,
        items: [user, ask()],
        requests: [reqOther, helperReq],
        questions: [],
      }).map((w) => w.id),
    ).toEqual(["p3", "p1"]);
    expect(
      D.waits({
        thread: helped,
        items: [],
        requests: [reqOther, helperReq],
        questions: [],
        own: true,
      }).map((w) => w.id),
    ).toEqual(["p3"]);

    const labels: [string, string, boolean][] = [
      ["(Recommandé) Bleu", "Bleu", true],
      ["Kafka (Recommended)", "Kafka", true],
      ["Vert", "Vert", false],
      ["(Recommandé)", "(Recommandé)", false],
    ];
    for (const [raw, label, recommended] of labels)
      expect(D.optionLabel(raw)).toEqual({ label, recommended });

    const q = {
      question: "Quoi ?",
      options: ["Kafka (Recommandé)", "SQS"],
      descriptions: ["Durable", ""],
      previews: ["", "send()"],
    };
    expect(D.questionChoices(q)).toEqual([
      { value: "Kafka (Recommandé)", label: "Kafka", description: "Durable", recommended: true },
      { value: "SQS", label: "SQS", preview: "send()" },
    ]);

    expect(D.permissionChoices(options).map((c) => `${c.value}:${c.description}`)).toEqual([
      "yes:Autorisé cette fois seulement",
      "always:Autorisé sans redemander pour ce genre d'action",
      "no:L'agent ne le fait pas et continue autrement",
    ]);
    const withThread = D.permissionChoices([
      { optionId: "always", name: "Always", kind: "allow_always" },
      { optionId: "no", name: "Reject", kind: "reject_once" },
      {
        optionId: "moon:thread",
        name: "Autoriser pour ce fil",
        kind: "allow_always",
        scope: "thread",
      },
      { optionId: "yes", name: "Allow", kind: "allow_once" },
    ]);
    expect(withThread).toEqual([
      { value: "moon:thread", label: "Autoriser pour ce fil", recommended: true },
      { value: "yes", label: "Autoriser cette fois" },
      { value: "no", label: "Refuser" },
    ]);
    const mismatched = D.permissionChoices([
      { optionId: "a", name: "Refuser", kind: "allow_always" },
      { optionId: "b", name: "Autoriser une fois", kind: "reject_once" },
    ]);
    expect(mismatched).toEqual([
      {
        value: "a",
        label: "Refuser",
        description: "Autorisé sans redemander pour ce genre d'action",
      },
      {
        value: "b",
        label: "Autoriser une fois",
        description: "L'agent ne le fait pas et continue autrement",
      },
    ]);

    const one = [{ question: "Quoi ?", options: ["A", "B"] }];
    expect(D.answerText(one, [{ picks: ["A"], text: " et C " }])).toBe("A, et C");
    const two = [...one, { question: "Où ?", options: ["X", "Y"] }];
    expect(D.answerText(two, [{ picks: ["A"] }, { picks: [], text: "Ici" }])).toBe(
      "Quoi ? A\nOù ? Ici",
    );

    const keys: [string, number, number, unknown][] = [
      ["2", 4, 1, { do: "pick", index: 1 }],
      ["5", 4, 1, undefined],
      ["ArrowDown", 4, 1, { do: "move", by: 1 }],
      ["ArrowRight", 4, 1, undefined],
      ["ArrowLeft", 4, 3, { do: "page", by: -1 }],
      ["Enter", 4, 1, { do: "confirm" }],
      ["Escape", 4, 1, { do: "fold" }],
      ["a", 4, 1, undefined],
    ];
    for (const [k, n, pages, exp] of keys) expect(D.cardKey(k, n, pages)).toEqual(exp);
  });
});

it("identifies each of ten permissions across three threads by pending option, not by label or order", () => {
  for (let i = 0; i < 10; i++) {
    const threadId = `p${i % 3}`,
      itemId = `item${i}`;
    const option: PermissionOption = {
      optionId: "moon:thread",
      name: "Même bouton",
      kind: i % 2 ? "reject_once" : "allow_once",
    };
    const r = { threadId, itemId, title: "Même demande", at: i, options: [option] };
    const wait = { kind: "permission" as const, id: itemId, ...r };
    expect(D.stillPending([r], wait, option.optionId)).toBe(true);
    expect(D.stillPending([], wait, option.optionId)).toBe(false);
    expect(D.stillPending([{ ...r, threadId: "other" }], wait, option.optionId)).toBe(false);
    expect(
      D.stillPending(
        [{ ...r, options: [{ ...option, kind: "allow_always" }] }],
        wait,
        option.optionId,
      ),
    ).toBe(false);
    expect(D.permissionScope(option)).toContain(i % 2 ? "refusée" : "peut démarrer");
    expect(D.permissionChoices([option])[0]!.recommended).toBeUndefined();
  }
});

it("never maps a free-text answer to a lasting rule even if it is the only refusal", () => {
  const forever: PermissionOption = { kind: "reject_always", optionId: "deny", name: "Refuser" };
  const once: PermissionOption = { ...forever, kind: "reject_once", optionId: "only" };
  expect(D.refusal([forever])).toBeUndefined();
  expect(D.refusal([forever, once])).toBe(once);
  expect(D.permissionScope(forever)).toContain("Refus durable");
});

it("requires the same thread, request and complete form immediately before answering", () => {
  const question = { question: "Couleur", options: ["Bleu", "Jaune"] };
  const form = { threadId: "here", itemId: "question", at: 42, questions: [question] };
  const shown = D.waits({ thread: idle, requests: [], questions: [form] })[0]!;
  if (shown.kind !== "question") throw Error("missing question");
  expect(D.stillAsking([], shown)).toBe(false);
  expect(D.stillAsking([form], shown)).toBe(true);
  expect(
    D.stillAsking(
      [
        {
          ...form,
          questions: [{ options: question.options, multi: false, question: question.question }],
        },
      ],
      shown,
    ),
  ).toBe(true);
  for (const edit of [
    { threadId: "elsewhere" },
    { itemId: "other" },
    { at: 43 },
    { questions: [] },
    { questions: [question, question] },
    ...[
      { question: "Lieu" },
      { options: ["Jaune", "Bleu"] },
      { multi: true },
      { descriptions: ["A", "B"] },
      { previews: ["A", "B"] },
    ].map((change) => ({ questions: [{ ...question, ...change }] })),
  ])
    expect(D.stillAsking([{ ...form, ...edit }], shown)).toBe(false);
});
