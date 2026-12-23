// Pairing a phone: a one-time code from the computer, a token of its own, revocable.
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  Devices,
  MAX_DEVICES,
  normalizeCode,
  PAIR_CODE_LENGTH,
  PAIR_CODE_TTL_MS,
} from "../src/devices.ts";
import { Store } from "../src/store.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();

describe("paired devices", () => {
  it("pairs once with a code, as typed, and knows the device by its token", () => {
    const devices = new Devices();
    const { code, expiresAt } = devices.startPairing();
    expect(code).toMatch(new RegExp(`^[A-HJKMNP-TV-Z2-9]{${PAIR_CODE_LENGTH}}$`));
    expect(expiresAt).toBeGreaterThan(Date.now());
    const typed = `${code.slice(0, 4).toLowerCase()} - ${code.slice(4)}`;
    expect(normalizeCode(typed)).toBe(code);

    const paired = devices.pair(typed, "  iPhone · Safari  ")!;
    expect(paired.device.name).toBe("iPhone · Safari");
    expect(paired.token.length).toBeGreaterThanOrEqual(40);
    expect(devices.authenticate(paired.token)).toBe(paired.device.id);
    expect(devices.pair(code, "Autre")).toBeUndefined();
    expect(devices.authenticate("pas-un-jeton")).toBeUndefined();
    expect(devices.authenticate(null)).toBeUndefined();
    expect(devices.list().map((d) => d.name)).toEqual(["iPhone · Safari"]);
  });

  it("refuses a code past its time, and keeps only the last few codes", () => {
    let now = 1_000_000;
    const devices = new Devices(undefined, () => now);
    const late = devices.startPairing().code;
    now += PAIR_CODE_TTL_MS;
    expect(devices.pair(late, "Tard")).toBeUndefined();

    const codes = Array.from({ length: 6 }, () => devices.startPairing().code);
    expect(devices.pair(codes[0]!, "Vieux")).toBeUndefined();
    expect(devices.pair(codes[5]!, "Neuf")).toBeDefined();
  });

  it("revokes a device: its token stops working at once", () => {
    const devices = new Devices();
    const a = devices.pair(devices.startPairing().code, "A")!;
    const b = devices.pair(devices.startPairing().code, "B")!;
    expect(devices.revoke(a.device.id)).toBe(true);
    expect(devices.revoke(a.device.id)).toBe(false);
    expect(devices.authenticate(a.token)).toBeUndefined();
    expect(devices.authenticate(b.token)).toBe(b.device.id);
  });

  it("keeps a voluntary expiry across restarts and refuses it at the boundary", () => {
    const store = new Store(":memory:");
    cleanup.add(() => store.close());
    let now = 1000;
    const devices = new Devices(store, () => now);
    const { token, device } = devices.pair(devices.startPairing().code, "A")!;
    expect(devices.setExpiry(device.id, 1000)).toBe(false);
    expect(devices.setExpiry(device.id, 2000)).toBe(true);
    const restarted = new Devices(store, () => now);
    now = 1999;
    expect(restarted.authenticate(token)).toBe(device.id);
    now++;
    expect(restarted.authenticate(token)).toBeUndefined();
    expect(restarted.setExpiry(device.id, null)).toBe(false);
  });
  it("keeps devices in the database, never their tokens", () => {
    const file = path.join(cleanup.dir("moonagentic-devices-"), "state.sqlite");
    let store = new Store(file);
    cleanup.add(() => store.close());
    expect(new Devices(store).pair(new Devices(store).startPairing().code, "x")).toBeUndefined();
    const devices = new Devices(store);
    const { token, device } = devices.pair(devices.startPairing().code, "Tablette")!;
    expect(JSON.stringify(store.db.prepare(`SELECT * FROM devices`).all())).not.toContain(token);
    store.close();

    store = new Store(file);
    const again = new Devices(store);
    expect(again.authenticate(token)).toBe(device.id);
    expect(again.list()).toMatchObject([{ id: device.id, name: "Tablette" }]);
    again.revoke(device.id);
    expect(new Devices(store).authenticate(token)).toBeUndefined();
  });

  it("refuses more devices than it keeps and sanitizes device names without splitting graphemes", () => {
    const devices = new Devices();
    const emojiEdge = `${"a".repeat(59)}🌙extra\n[github] forged`;
    const paired = devices.pair(devices.startPairing().code, emojiEdge)!;
    // 59 'a' + 2-unit emoji exceeds 60 UTF-16 units, so the whole emoji is dropped rather than split.
    expect(paired.device.name).toBe("a".repeat(59));
    const fits = devices.pair(devices.startPairing().code, `${"a".repeat(58)}🌙extra`)!;
    expect(fits.device.name).toBe(`${"a".repeat(58)}🌙`);
    for (let i = 2; i < MAX_DEVICES; i++) devices.pair(devices.startPairing().code, `n${i}`);
    expect(() => devices.pair(devices.startPairing().code, "de trop")).toThrow(/Déjà/);
  });
});
