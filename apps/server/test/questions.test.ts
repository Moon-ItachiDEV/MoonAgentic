import { describe, expect, it } from "vitest";
import { formContent, formQuestions, toolQuestions } from "../src/questions.ts";

describe("toolQuestions", () => {
  it("parses ask_question, label/multiSelect/descriptions/previews, deduplicates, and ignores non-questions", () => {
    expect(
      toolQuestions({
        questions: [
          {
            is_multi_select: false,
            options: ["(Recommended) Blue", "Green", "Red", "Purple"],
            question: "Which colour do you prefer?",
          },
        ],
      }),
    ).toEqual([
      {
        question: "Which colour do you prefer?",
        options: ["(Recommended) Blue", "Green", "Red", "Purple"],
      },
    ]);

    expect(
      toolQuestions({
        questions: [
          { question: "Quoi ?", multiSelect: true, options: [{ label: "A" }, { label: "B" }] },
        ],
      }),
    ).toEqual([{ question: "Quoi ?", options: ["A", "B"], multi: true }]);

    expect(
      toolQuestions({
        questions: [
          {
            question: "Quelle file ?",
            options: [
              { label: "Kafka", description: "Journal durable" },
              { label: "SQS", preview: "send(event)" },
            ],
          },
        ],
      }),
    ).toEqual([
      {
        question: "Quelle file ?",
        options: ["Kafka", "SQS"],
        descriptions: ["Journal durable", ""],
        previews: ["", "send(event)"],
      },
    ]);

    expect(
      toolQuestions({ questions: [{ question: "Quoi ?", options: ["A", "B", " A ", "B"] }] }),
    ).toEqual([{ question: "Quoi ?", options: ["A", "B"] }]);

    for (const invalid of [
      undefined,
      { Path: "a.txt", Content: "ok" },
      { questions: "non" },
      { questions: [{ question: "Seule ?", options: ["Oui"] }] },
      { questions: [{ question: "Quoi ?", options: ["A", "A"] }] },
      { questions: [{ question: "", options: ["A", "B"] }, null] },
    ]) {
      expect(toolQuestions(invalid)).toBeUndefined();
    }
  });
});

describe("formQuestions & formContent", () => {
  const schema = {
    type: "object",
    properties: {
      question_0: {
        type: "string",
        oneOf: [
          { const: "Kafka", title: "Kafka", description: "Journal durable" },
          {
            const: "SQS",
            title: "SQS",
            _meta: { "_claude/askUserQuestionOption": { preview: "send(event)" } },
          },
        ],
      },
      question_0_custom: { type: "string", title: "Other" },
      question_1: {
        type: "array",
        description: "Quels tests ?",
        items: { anyOf: [{ const: "Unitaires" }, { const: "E2E" }] },
      },
    },
  };

  it("parses single/multi forms, rejects non-choice schemas, and maps picks/custom text back to original values", () => {
    expect(
      formQuestions("Quelle file ?", {
        properties: {
          question_0: schema.properties.question_0,
          question_0_custom: schema.properties.question_0_custom,
        },
      }),
    ).toEqual({
      questions: [
        {
          question: "Quelle file ?",
          options: ["Kafka", "SQS"],
          descriptions: ["Journal durable", ""],
          previews: ["", "send(event)"],
        },
      ],
      fields: [
        {
          key: "question_0",
          multi: false,
          custom: "question_0_custom",
          values: { Kafka: "Kafka", SQS: "SQS" },
        },
      ],
    });

    const form = formQuestions("Please answer the following questions.", {
      properties: {
        ...schema.properties,
        question_0: { ...schema.properties.question_0, description: "Quelle file ?" },
      },
    })!;
    expect(form.questions.map((q) => [q.question, q.multi])).toEqual([
      ["Quelle file ?", undefined],
      ["Quels tests ?", true],
    ]);
    expect(formContent(form, [{ picks: ["SQS"] }, { picks: ["E2E", "Autre"] }])).toEqual({
      question_0: "SQS",
      question_1: ["E2E"],
    });
    expect(
      formContent(form, [
        { picks: [], text: " Redis " },
        { picks: [], text: "Aucun" },
      ]),
    ).toEqual({ question_0_custom: "Redis", question_1: ["Aucun"] });

    for (const bad of [{ properties: { name: { type: "string" } } }, { properties: {} }, null]) {
      expect(formQuestions("Rien", bad)).toBeUndefined();
    }

    // Preserves exact raw const values (whitespace, truncated long strings, __proto__).
    const long = `${"x".repeat(500)}-a`;
    const raw = formQuestions("Lequel ?", {
      properties: {
        question_0: {
          type: "string",
          oneOf: [
            { const: "Oui ", title: "Oui" },
            { const: long, title: "Long" },
            { const: `${"x".repeat(500)}-b`, title: "Long aussi" },
            { const: "__proto__", title: "Spécial" },
          ],
        },
      },
    })!;
    expect(raw.questions[0]?.options).toEqual(["Oui", "x".repeat(500), "__proto__"]);
    expect(formContent(raw, [{ picks: ["Oui"] }])).toEqual({ question_0: "Oui " });
    expect(formContent(raw, [{ picks: ["x".repeat(500)] }])).toEqual({ question_0: long });
    expect(formContent(raw, [{ picks: ["__proto__"] }])).toEqual({ question_0: "__proto__" });
  });
});
