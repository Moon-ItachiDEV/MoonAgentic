import { expect, it } from "vitest";
import {
  receivedMessage,
  receivedMedia,
  resetTotals,
  sessionTotals,
  deferMedia,
} from "./transfers.ts";
it("counts received payloads as UTF-8 bytes separately from media and forgets the session on reset", () => {
  resetTotals();
  receivedMessage("é🌘");
  receivedMedia(1024);
  receivedMedia(-1);
  expect(sessionTotals()).toEqual({ messages: 6, media: 1024 });
  resetTotals();
  expect(sessionTotals()).toEqual({ messages: 0, media: 0 });
});
it("requires a gesture before decoding heavy images or any thumbnail in data saving mode", () => {
  const settings = { manual: false, save: false, large: true };
  expect(deferMedia(settings, 1024 * 1024 - 1)).toBe(false);
  expect(deferMedia(settings, 1024 * 1024)).toBe(true);
  expect(deferMedia({ ...settings, save: true })).toBe(true);
  expect(deferMedia({ ...settings, manual: true }, 5)).toBe(true);
});
