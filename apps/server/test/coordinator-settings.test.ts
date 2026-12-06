// Coordinator settings, model/effort probing, `list_agents` caching, `effort_applied` tracking,
// route setting inheritance, and model-switch preservation.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AgentSetting } from "@moonagentic/protocol";
import { describe, expect, it, vi } from "vitest";
import type { Hub } from "../src/hub.ts";
import { createCoordinatedEnv, soon, useCleanup, writeMockSettingsAgent } from "./helpers.ts";

const cleanup = useCleanup();
const is = (a: unknown, b: unknown) => expect(a).toBe(b);
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b);
const has = (a: unknown, b: object) => expect(a).toMatchObject(b);
const effort = (...ids: string[]): AgentSetting => {
  const choices = ids.map((id) => ({ id, name: id[0]!.toUpperCase() + id.slice(1) }));
  return { id: "effort", kind: "effort", choices, current: ids[0]! };
};

type MItem = { id: string; default?: boolean; efforts?: string | string[] };
type ListedAgent = { id: string; models: string | MItem[] };
type ShownThread = {
  id: string;
  state: string;
  model?: string;
  effort?: string;
  effort_applied?: boolean;
};
type OpenResult = { already_open?: boolean; note?: string; opened: ShownThread };
type ModelSpec = { name: string; efforts?: string[]; mode?: boolean };
type Specs = Record<string, ModelSpec>;
type ProbeOpts = { switchDelayMs?: number; failSwitch?: boolean };
type Rec = Record<string, unknown>;

const CLAUDE_LIKE: Specs = {
  sonnet: { name: "Sonnet", efforts: ["low", "medium", "high"], mode: true },
  opus: { name: "Opus", efforts: ["low", "medium", "high", "xhigh", "max"], mode: true },
  haiku: { name: "Haiku", mode: true },
};

function mockProbeAgent(hub: Hub, name: string, models: Specs, o: ProbeOpts = {}) {
  const dir = cleanup.dir("moonagentic-probe-mock-");
  const [log, script] = [path.join(dir, "log.jsonl"), path.join(dir, "mock.mjs")];
  writeFileSync(log, "");
  writeFileSync(
    script,
    `import rl from "node:readline";import fs from "node:fs";
const M=${JSON.stringify(models)},L=${JSON.stringify(log)},D=${o.switchDelayMs ?? 0},F=${!!o.failSwitch};
const ids=Object.keys(M);let m=ids[0],e=null;
const cap=(s)=>s[0].toUpperCase()+s.slice(1),note=(x)=>fs.appendFileSync(L,JSON.stringify(x)+"\\n");
const opts=()=>{const s=M[m],out=[{id:"model",name:"Model",category:"model",type:"select",currentValue:m,options:ids.map((id)=>({value:id,name:M[id].name}))}];
if(s.mode)out.push({id:"mode",name:"Mode",category:"mode",type:"select",currentValue:"agent",options:[{value:"agent",name:"Agent"}]});
if(s.efforts?.length){if(!e||!s.efforts.includes(e))e=s.efforts.includes("medium")?"medium":s.efforts[0];out.push({id:"effort",name:"Effort",category:"thought_level",type:"select",currentValue:e,options:s.efforts.map((v)=>({value:v,name:cap(v)}))});}return out;};
const send=(x)=>process.stdout.write(JSON.stringify({jsonrpc:"2.0",...x})+"\\n");
rl.createInterface({input:process.stdin}).on("line",(line)=>{if(!line.trim())return;const {id,method,params:p}=JSON.parse(line);
if(method==="initialize")send({id,result:{protocolVersion:1,agentCapabilities:{},agentInfo:{name:"mock",version:"1.0.0"}}});
else if(method==="session/new"){note({ev:"new",cwd:p.cwd});send({id,result:{sessionId:"s"+Math.random().toString(36).slice(2),configOptions:opts()}});}
else if(method==="session/set_config_option"){note({ev:"set",id:p.configId,value:p.value});if(F&&p.configId==="model")return send({id,error:{code:-32000,message:"model unavailable"}});const go=()=>{if(p.configId==="model"){m=p.value;e=null;}else if(p.configId==="effort")e=p.value;send({id,result:{configOptions:opts()}});};if(p.configId==="model"&&D)setTimeout(go,D);else go();}
else if(method==="session/prompt"){send({method:"session/update",params:{sessionId:p.sessionId,update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"ran:"+m+":"+e}}}});send({id,result:{stopReason:"end_turn"}});}});`,
  );
  const id = hub.addCustomAgent({ name, command: process.execPath, args: [script] });
  const events = () => {
    const raw = readFileSync(log, "utf8").split("\n").filter(Boolean);
    return raw.map((l) => JSON.parse(l) as { ev: string; cwd?: string });
  };
  return { id, events };
}

async function openHeldEnv(prefix?: string) {
  const env = await createCoordinatedEnv({ cleanup, prefix });
  await env.say("/fils");
  await env.hold();
  const open = (task_key: string, a?: string, m?: string, e?: string, ex: Rec = {}) => {
    const args = Object.assign(
      { task_key, title: "Opus", brief: "B" },
      a && { agent: a },
      m && { model: m },
      e && { effort: e },
      ex,
    );
    return env.call<OpenResult>("open_thread", args);
  };
  return { ...env, open };
}

async function withSettingsMock() {
  const env = await createCoordinatedEnv({ cleanup, prefix: "moonagentic-settings-" });
  const { script, setCfg } = writeMockSettingsAgent(cleanup.dir("moonagentic-settings-agent-"));
  const cfg = { name: "Mock", command: process.execPath, args: [script] };
  const agentId = env.hub.addCustomAgent(cfg);
  await env.hub.discover(agentId);
  await env.say("/fils");
  await env.hold();
  const shownOf = async (id: string) =>
    ((await env.call<ShownThread[]>("list_threads")).result ?? []).find((t) => t.id === id)!;
  const open = async (brief: string) => {
    const key = `t-${Math.random().toString(36).slice(2, 8)}`;
    const args = { task_key: key, title: "Relecture", brief, agent: agentId, effort: "high" };
    const opened = await env.call<OpenResult>("open_thread", args);
    is(opened.error, undefined);
    return opened.result!.opened.id;
  };
  const set = (threadId: string, settingId: string, value: string) =>
    env.hub.handle(env.client, { type: "thread.setSetting", threadId, settingId, value });
  const setModel = (threadId: string, model: string) =>
    env.hub.handle(env.client, { type: "thread.setModel", threadId, model });
  const send = async (threadId: string, text: string) => {
    await env.hub.handle(env.client, { type: "thread.send", threadId, text });
    await env.hub.whenIdle(threadId);
  };
  const lastAnswer = (id: string) => {
    const last = env.store.listItems(id).findLast((i) => i.kind === "agent" && "text" in i);
    return (last as { text: string } | undefined)?.text;
  };
  return { ...env, agentId, setCfg, shownOf, open, set, setModel, send, lastAnswer };
}

describe("effort_applied on stopped threads & settings preserved on model switch", () => {
  it("keeps effort_applied on no-op/mode edits, clears it on real effort/model changes", async () => {
    const { hub, store, shownOf, open, set, setModel, send } = await withSettingsMock();
    const tid = await open("EXIT_AFTER");
    await hub.whenIdle(tid);
    await soon(() => hub.liveAgents).toBe(1);
    expect(store.getSessionId(tid)).not.toBeNull();
    has(await shownOf(tid), { effort: expect.stringMatching(/^high/), effort_applied: true });
    const model = store.getThread(tid)!.model!;
    await setModel(tid, model);
    is(store.getThread(tid)!.model, model);
    has(await shownOf(tid), { effort_applied: true });
    await set(tid, "effort", "high");
    has(await shownOf(tid), { effort_applied: true });
    await set(tid, "mode", "plan");
    has(await shownOf(tid), { effort: expect.stringMatching(/^high/), effort_applied: true });
    await set(tid, "effort", "low");
    has(await shownOf(tid), { effort: expect.stringMatching(/^low/), effort_applied: false });
    const other = model === "opus" ? "sonnet" : "opus";
    await set(tid, "effort", "high");
    await setModel(tid, other);
    has(await shownOf(tid), { effort: expect.stringMatching(/^high/), effort_applied: false });
    await send(tid, "reprends");
    has(await shownOf(tid), { effort_applied: true });
  });

  it("keeps saved settings on config-less resumed model switch, reports & applies on restart", async () => {
    const { hub, store, setCfg, shownOf, open, setModel, send, lastAnswer } =
      await withSettingsMock();
    const tid = await open("EXIT_AFTER");
    await hub.whenIdle(tid);
    await soon(() => hub.liveAgents).toBe(1);
    setCfg({ load: "none", restore: false });
    await send(tid, "reprends");
    has(store.getThread(tid), { settings: { effort: "high", mode: "default" } });
    await setModel(tid, "opus");
    is(store.getThread(tid)!.model, "opus");
    eq(store.getThread(tid)!.settings, { effort: "high", mode: "default" });
    has(await shownOf(tid), { effort: expect.stringMatching(/^high/) });
    await send(tid, "EXIT_AFTER");
    await soon(() => hub.liveAgents).toBe(1);
    setCfg({ load: "full", restore: false });
    await send(tid, "reprends encore");
    eq([store.getThread(tid)!.status, lastAnswer(tid)], ["idle", "ran:opus:high:default"]);
  });
});

describe("list_agents against open_thread", () => {
  it("reports [] models, flags unobserved models until probed, ignores flat settings, no N+1", async () => {
    const { hub, store, call, open } = await openHeldEnv();
    const demo2 = async () =>
      (await call<ListedAgent[]>("list_agents")).result!.find((a) => a.id === "demo-2")!
        .models as MItem[];
    const prev = process.env.MOONAGENTIC_DEMO_MODELS;
    process.env.MOONAGENTIC_DEMO_MODELS = "none";
    try {
      await hub.discover("demo-2");
    } finally {
      if (prev === undefined) delete process.env.MOONAGENTIC_DEMO_MODELS;
      else process.env.MOONAGENTIC_DEMO_MODELS = prev;
    }
    eq(await demo2(), []);
    const three = ["Bas", "Moyen", "Haut (UltraMoon)"];
    const models = [
      { id: "rapide", name: "Démo rapide" },
      { id: "precis", name: "Démo précis" },
    ];
    const base = { models, current: "rapide", settings: [effort("bas", "moyen", "haut")] };
    store.setAgentModels("demo-2", base);
    is(hub.catalog.needsModelProbe("demo-2", "precis"), true);
    expect((await demo2()).find((m) => m.id === "precis")!.efforts).not.toEqual(three);
    store.setAgentModels("demo-2", { ...base, modelSettings: { rapide: base.settings } });
    is(hub.catalog.needsModelProbe("demo-2", "precis"), true);
    const listed = await demo2();
    eq(listed.find((m) => m.id === "rapide")!.efforts, three);
    is(typeof listed.find((m) => m.id === "precis")!.efforts, "string");
    const opened = await open("probe-ok", "demo-2", "precis", "max", { title: "Probe" });
    is(opened.error, undefined);
    is(hub.catalog.needsModelProbe("demo-2", "precis"), false);
    const probed = (await demo2()).find((m) => m.id === "precis")!.efforts;
    eq(probed, ["Bas", "Moyen", "Haut", "Max (UltraMoon)"]);

    const reads = vi.spyOn(store, "getAgentModels");
    const readsFor = async (count: number) => {
      const ids = Array.from({ length: count }, (_, i) => `m${i}`);
      const modelSettings = Object.fromEntries(
        ids.map((id) => [id, [effort("low", "medium", "high")]]),
      );
      const cfg = {
        models: ids.map((id) => ({ id, name: `Modèle ${id}` })),
        current: "m0",
        settings: [effort("low", "high")],
        modelSettings,
      };
      store.setAgentModels("demo-2", cfg);
      reads.mockClear();
      expect(await demo2()).toHaveLength(count);
      return reads.mock.calls.length;
    };
    await readsFor(2);
    is(await readsFor(40), await readsFor(2));
  });
});

describe("route settings follow the model the thread really runs on", () => {
  it.each([
    ["implied default keeps effort", undefined, undefined, "precis", true],
    ["explicit default keeps effort", "precis", undefined, "precis", true],
    ["orchestrator fallback keeps effort", undefined, "orchestrator-demo", "precis", true],
    ["other explicit model ignores effort", "rapide", undefined, "rapide", false],
  ] as const)("%s", async (_label, model, coordModel, wantModel, keepsEffort) => {
    const { hub, store, coordinatorId, client, open } = await openHeldEnv();
    if (coordModel) store.updateThread(coordinatorId, { model: coordModel });
    const msg = {
      type: "coordinator.setRoute" as const,
      kind: "relecture" as const,
      agentId: "demo",
      settings: { effort: "bas" },
    };
    await hub.handle(client, msg);
    const extra = { title: "Relecture", kind: "relecture" };
    const res = await open(`route-${wantModel}`, "demo", model, undefined, extra);
    is(res.error, undefined);
    const id = res.result!.opened.id;
    is(store.getThread(id)!.model, wantModel);
    if (keepsEffort) has(store.getThread(id)!.settings, { effort: "bas" });
    else {
      expect(store.getThread(id)!.settings?.effort).not.toBe("bas");
      await soon(() => store.getSessionId(id)).not.toBeNull();
      is(store.getThread(id)!.settings?.effort, "moyen");
    }
  });
});

describe("open_thread unobserved model probing, concurrency, cap & already_open notes", () => {
  it("deduplicates parallel probes for same or distinct subjects", async () => {
    const { hub, store, projectPath, open } = await openHeldEnv();
    const multi = mockProbeAgent(hub, "Mock Claude", CLAUDE_LIKE, { switchDelayMs: 250 });
    await hub.discover(multi.id);
    is(hub.catalog.needsModelProbe(multi.id, "opus"), true);
    const [one, two, other] = await Promise.all([
      open("meme-sujet", multi.id, "opus", "max"),
      open("meme-sujet", multi.id, "opus", "max"),
      open("sujet-b", multi.id, "opus", "xhigh", { title: "B" }),
    ]);
    for (const r of [one, two, other]) is(r.error, undefined);
    expect([one, two].filter((r) => r.result?.already_open)).toHaveLength(1);
    expect(store.listThreads().filter((t) => t.taskKey === "meme-sujet")).toHaveLength(1);
    has(store.getThread(other.result!.opened.id), { settings: { effort: "xhigh" } });
    expect(multi.events().filter((e) => e.ev === "new" && e.cwd === projectPath)).toHaveLength(1);
  });

  it("re-checks coordinator turn status and permission mode after probe completes", async () => {
    const { hub, store, coordinatorId, say, hold, release, call } = await createCoordinatedEnv({
      cleanup,
    });
    const m1 = mockProbeAgent(hub, "Mock Access", CLAUDE_LIKE, { switchDelayMs: 250 });
    const m2 = mockProbeAgent(hub, "Mock Stop", CLAUDE_LIKE, { switchDelayMs: 250 });
    await Promise.all([hub.discover(m1.id), hub.discover(m2.id)]);
    await say("/fils");
    hub.setPermissionMode(coordinatorId, "full");
    await hold();
    const base = { title: "Opus", brief: "B", model: "opus", effort: "max" };
    const open = (task_key: string, agent: string) =>
      call<OpenResult>("open_thread", { ...base, task_key, agent });

    const p1 = open("acces", m1.id);
    await new Promise((r) => setTimeout(r, 80));
    hub.setPermissionMode(coordinatorId, "supervised");
    const out1 = await p1;
    is(out1.error, undefined);
    is(store.getThread(out1.result!.opened.id)!.permissionMode, "supervised");

    const before = store.listThreads().length;
    const p2 = open("tard", m2.id);
    await new Promise((r) => setTimeout(r, 80));
    await release();
    const out2 = await p2;
    expect(out2.error).toContain("n'agit que pendant");
    expect(store.listThreads()).toHaveLength(before);
  });

  it("reports probe failure accurately and enforces the 4-thread per-turn cap across parallel probes", async () => {
    const { hub, store, open } = await openHeldEnv();
    const failing = mockProbeAgent(hub, "Mock Fail", CLAUDE_LIKE, { failSwitch: true });
    const multi = mockProbeAgent(hub, "Mock Cap", CLAUDE_LIKE, { switchDelayMs: 150 });
    await Promise.all([hub.discover(failing.id), hub.discover(multi.id)]);
    expect(hub.catalog.list().find((a) => a.id === failing.id)!.models).toHaveLength(3);

    const before = store.listThreads().length;
    const failOut = await open("sonde-ratee", failing.id, "opus", "max");
    expect(failOut.error).toContain("n'a pas pu vérifier les niveaux d'effort");
    expect(failOut.error).not.toContain("doit avoir démarré une fois");
    expect(store.listThreads()).toHaveLength(before);

    const one = (i: number) =>
      open(`sujet-${i}`, multi.id, "opus", "high", { title: `Sujet ${i}` });
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => one(i)));
    expect(results.filter((r) => r.result?.opened)).toHaveLength(4);
    expect(results.filter((r) => r.error?.includes("déjà ouvert 4 fils"))).toHaveLength(2);
    expect(store.listThreads().filter((t) => t.taskKey?.startsWith("sujet-"))).toHaveLength(4);
  });

  it("formats already_open notes across aliases, mismatched efforts, and accent-sensitive names", async () => {
    const { hub, store, open } = await openHeldEnv();
    const multi = mockProbeAgent(hub, "Mock Claude", CLAUDE_LIKE);
    const acc = {
      m1: { name: "Précis", efforts: ["low", "high"] },
      m2: { name: "Precis", efforts: ["low", "high"] },
    };
    const accents = mockProbeAgent(hub, "Mock Accents", acc);
    await Promise.all([hub.discover(multi.id), hub.discover(accents.id)]);

    const exact = await open("accents", accents.id, "Precis", undefined, { title: "Precis" });
    is(exact.error, undefined);
    is(store.getThread(exact.result!.opened.id)!.model, "m2");

    const xh = await open("xh", multi.id, "opus", "xhigh");
    has(store.getThread(xh.result!.opened.id), { settings: { effort: "xhigh" } });
    for (const again of ["xhigh", "extra-high", "Extra High", "x-high", "XHIGH", "Xhigh"]) {
      const out = await open("xh", undefined, undefined, again);
      expect(out.result?.already_open, again).toBe(true);
      expect(out.result?.note, again).toBeUndefined();
    }
    const diff = await open("xh", undefined, undefined, "low");
    is(diff.result?.already_open, true);
    expect(diff.result?.note).toContain("« low »");

    await open("langue", "demo", "precis", "haut", { title: "Précis" });
    for (const again of ["haut", "Haut", "high", "HIGH", "élevé"]) {
      const out = await open("langue", undefined, undefined, again, { title: "Précis" });
      expect(out.result?.already_open, again).toBe(true);
      expect(out.result?.note, again).toBeUndefined();
    }
    const um = await open("langue", undefined, undefined, "UltraMoon", { title: "Précis" });
    expect(um.result?.note).toContain("« UltraMoon »");
  });

  it("never says a queued thread « tourne sur » an effort before its agent starts", async () => {
    const { hub, store, open } = await openHeldEnv();
    const multi = mockProbeAgent(hub, "Mock Queue", CLAUDE_LIKE);
    await hub.discover(multi.id);
    await hub.handle({ send: () => undefined }, { type: "coordinator.setParallel", parallel: 1 });
    const first = await open("premier", "demo", undefined, undefined, { title: "Premier" });
    is(first.error, undefined);
    const queued = await open("en-file", multi.id, "sonnet", "high", { title: "En file" });
    is(queued.error, undefined);
    expect(store.getThread(queued.result!.opened.id)!.held).toBeTruthy();
    is(queued.result!.opened.effort_applied, false);
    const again = await open("en-file", undefined, undefined, "low", { title: "En file" });
    eq([again.result?.already_open, again.result?.opened.state], [true, "en file"]);
    expect(again.result?.note).not.toContain("tourne");
    expect(again.result?.note).toContain("n'a pas encore confirmé");
  });
});
