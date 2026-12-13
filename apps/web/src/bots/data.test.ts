import { it, expect, vi } from "vitest";
import { cachedRoutines, loadRoutines, setRoutineActive } from "./data.ts";

const remote = vi.hoisted(() => ({
  ask: vi.fn(),
  notify: vi.fn(),
  whenOpen: () => Promise.resolve(),
}));
vi.mock("../connection.ts", () => ({ connection: remote, newId: () => "request" }));

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}
it.each(["resolve", "reject"] as const)(
  "retains only the last requested schedule, even for two manual reads of revision 42 (%s)",
  async (finish) => {
    const id = "bot-" + finish;
    const late = deferred<unknown>();
    remote.ask
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce({ routines: [{ name: "New" }] });
    const first = loadRoutines(id, 42);
    await loadRoutines(id, 42);
    expect(cachedRoutines(id, 42)?.[0]?.name).toBe("New");
    if (finish === "resolve") late.resolve({ routines: [{ name: "Older" }] });
    else late.reject(new Error("offline"));
    await first;
    expect(cachedRoutines(id, 42)?.[0]?.name).toBe("New");
  },
);

it("does not roll back a newer separate refresh after a delayed activation error", async () => {
  const routine = { id: "r", active: false, name: "A" };
  const late = deferred<void>();
  remote.ask
    .mockResolvedValueOnce({ routines: [routine] })
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ routines: [{ ...routine, active: true, name: "Other device" }] });
  await loadRoutines("bot", 1);
  setRoutineActive("bot", "r", true, "v1");
  await loadRoutines("bot", 2);
  late.reject(new Error("Ancienne routine"));
  await Promise.resolve();
  expect(remote.notify).toHaveBeenCalledWith("Ancienne routine");
  expect(cachedRoutines("bot", 2)?.[0]).toMatchObject({ name: "Other device", active: true });
});
