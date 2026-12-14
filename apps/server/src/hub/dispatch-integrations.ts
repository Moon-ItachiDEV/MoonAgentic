// ClientMessage handlers for skills, bots, Hermes, memory, MCP, agents, locks, updates, push, and stats.
import { readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import type { ClientMessage, Defaults, RoleMascots } from "@moonagentic/protocol";
import { artifactUrl, servedType } from "../artifacts.ts";
import { COMPUTER_ACTOR } from "../locks.ts";
import { publicTools } from "../mcp.ts";
import { probeMcpTools } from "../mcp-probe.ts";
import {
  checkUpdate,
  compareSkill,
  installFromRepo,
  moveSkill,
  parseSkillSource,
  planCommand,
  removeSkillEverywhere,
  revisionOf,
  scanSkills,
  setSkillAgents,
  SkillError,
  skillsIn,
} from "../skills.ts";
import type { DispatchHost } from "./dispatch.ts";
import { BOT_TEXT_MAX, DEFAULTS, ROLE_MASCOTS, type Client } from "./helpers.ts";

export type IntegrationClientMessage = Extract<
  ClientMessage,
  {
    type:
      | "ping"
      | "quotas.refresh"
      | "defaults.set"
      | "roleMascots.set"
      | "memory.list"
      | "memory.remember"
      | "memory.forget"
      | "memory.move"
      | "lock.setPin"
      | "lock.project"
      | "lock.unlock"
      | "lock.check"
      | "lock.reset"
      | "planner.add"
      | "planner.procedure"
      | "planner.update"
      | "planner.run"
      | "planner.delete"
      | "bots.open"
      | "bot.create"
      | "bot.update"
      | "bot.delete"
      | "bot.retry"
      | "bot.routines"
      | "bot.routineActive"
      | "bot.routineDelete"
      | "bot.routineRun"
      | "bot.files"
      | "bot.readFile"
      | "bot.settings"
      | "bot.templates"
      | "bot.share"
      | "bot.templateDelete"
      | "hermes.get"
      | "hermes.gateway"
      | "hermes.install"
      | "hermes.setModel"
      | "hermes.connect"
      | "hermes.cut"
      | "hermes.set"
      | "hermes.test"
      | "push.state"
      | "app.check"
      | "app.install"
      | "app.cancel"
      | "app.settings"
      | "push.subscribe"
      | "push.unsubscribe"
      | "notifications.set"
      | "server.setMaxTurns"
      | "skills.list"
      | "skills.find"
      | "skills.install"
      | "skills.previewUpdate"
      | "first.check"
      | "mcp.applyScope"
      | "skills.update"
      | "skills.checkUpdates"
      | "skills.setAgents"
      | "skills.move"
      | "skills.remove"
      | "skills.preview"
      | "skills.run"
      | "skills.runInput"
      | "skills.runStop"
      | "skills.runDismiss"
      | "skills.setUsage"
      | "activity"
      | "usage"
      | "agent.setMascot"
      | "favorites.toggle"
      | "favorites.reorder"
      | "mcp.add"
      | "mcp.setEnabled"
      | "mcp.setScope"
      | "mcp.remove"
      | "mcp.setAgents"
      | "mcp.tools"
      | "agent.discover"
      | "agent.addCustom"
      | "agent.removeCustom";
  }
>;

export async function handleIntegrationMessage(
  host: DispatchHost,
  client: Client,
  message: IntegrationClientMessage,
): Promise<void> {
  switch (message.type) {
    case "ping":
      client.send({ type: "pong" });
      return;
    case "quotas.refresh":
      await host.quotas.asked(message.agentId);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "defaults.set": {
      const current = host.store.getSetting<Defaults | null>(DEFAULTS, null, "object");
      const defaults: Defaults = {
        permissionMode: message.permissionMode ?? current?.permissionMode ?? "supervised",
        isolated: message.isolated ?? current?.isolated ?? true,
      };
      host.store.setSetting(DEFAULTS, defaults);
      host.broadcast({ type: "defaults", defaults });
      if (message.permissionMode !== undefined) {
        host.syncCoordinatorsAccess(defaults.permissionMode);
      }
      return;
    }
    case "roleMascots.set": {
      const current = host.store.getSetting<RoleMascots>(ROLE_MASCOTS, {}, "object");
      const { [message.job]: _old, ...rest } = current;
      const mascots: RoleMascots = message.look ? { ...rest, [message.job]: message.look } : rest;
      host.store.setSetting(ROLE_MASCOTS, mascots);
      host.broadcast({ type: "roleMascots", mascots });
      return;
    }
    case "memory.list":
    case "memory.remember":
    case "memory.forget":
    case "memory.move": {
      const ctx = host.memoryContext();
      switch (message.type) {
        case "memory.remember":
          if (!host.memory.knownScope(message.scope, ctx)) throw new Error("Projet introuvable.");
          host.memory.remember(message.scope, message.text);
          break;
        case "memory.forget":
          await host.memory.forgetEntry(message.entryId, ctx);
          break;
        case "memory.move":
          host.memory.moveEntry(message.entryId, message.scope, ctx);
          break;
      }
      client.send({
        type: "memory",
        requestId: message.requestId,
        memory: await host.memory.overview(ctx),
      });
      return;
    }
    case "lock.setPin":
      host.locks.setPin(message.pin, message.current, COMPUTER_ACTOR);
      host.sendSnapshots();
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "lock.project":
      if (!host.store.getProject(message.projectId)) throw new Error("Projet introuvable.");
      host.locks.lock(host.lockedTogether(message.projectId));
      host.sendSnapshots();
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "lock.unlock":
      host.locks.unlock(
        host.lockedTogether(message.projectId),
        message.pin,
        client.deviceId ?? COMPUTER_ACTOR,
      );
      host.sendSnapshots();
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "lock.check":
      host.locks.verify(message.pin, client.deviceId ?? COMPUTER_ACTOR);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "lock.reset":
      host.locks.reset();
      host.sendSnapshots();
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "planner.procedure":
    case "planner.add": {
      const { type: _type, requestId, ...input } = message;
      if (host.locks.isLocked(input.projectId)) throw new Error("Ce projet est verrouillé.");
      if (host.isDiscussions(input.projectId)) {
        throw new Error("Les discussions hors projet n'ont pas de coordinateur.");
      }
      const coordinator = host.store
        .listThreads()
        .find((t) => t.projectId === input.projectId && t.kind === "coordinator" && !t.archived);
      if (!coordinator) {
        throw new Error("Ce projet n'a pas encore de coordinateur : ouvre-le une fois.");
      }
      const task = "stages" in input ? host.planner.procedure(input)[0]! : host.planner.add(input);
      client.send({ type: "created", requestId, id: task.id });
      return;
    }
    case "planner.update": {
      const { type: _type, requestId, id, ...patch } = message;
      host.planner.update(id, patch);
      client.send({ type: "done", requestId });
      return;
    }
    case "planner.run": {
      const task = host.planner.run(message.id);
      client.send({ type: "created", requestId: message.requestId, id: task.id });
      return;
    }
    case "planner.delete":
      host.planner.remove(message.id);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "bots.open":
      host.bots.ensure();
      client.send({ type: "done", requestId: message.requestId });
      // The routines' latest runs come in as the page opens.
      void host.bots.pollRoutines();
      return;
    case "bot.create": {
      const bot = host.bots.create({
        name: message.name,
        shape: message.shape,
        color: message.color,
        template: message.template,
      });
      client.send({ type: "created", requestId: message.requestId, id: bot.id });
      return;
    }
    case "bot.update":
      await host.bots.update(message);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "bot.delete":
      await host.bots.remove(message.botId);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "bot.retry":
      await host.bots.retry(message.botId);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "bot.routines": {
      try {
        const routines = await host.bots.routines(message.botId);
        client.send({
          type: "botRoutines",
          requestId: message.requestId,
          botId: message.botId,
          routines,
        });
      } catch (error) {
        client.send({
          type: "botRoutines",
          requestId: message.requestId,
          botId: message.botId,
          routines: [],
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }
    case "bot.routineActive":
      if (message.active && !message.expected)
        throw new Error("Simule cette routine avant de l’activer.");
      await host.bots.updateRoutine(
        message.botId,
        message.routineId,
        { active: message.active },
        false,
        message.expected,
      );
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "bot.routineDelete":
      await host.bots.deleteRoutine(message.botId, message.routineId);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "bot.routineRun":
      await host.bots.runRoutine(message.botId, message.routineId);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "bot.files": {
      const { folder, files } = host.bots.files(message.botId);
      client.send({
        type: "botFiles",
        requestId: message.requestId,
        botId: message.botId,
        folder,
        files,
      });
      return;
    }
    case "bot.readFile": {
      const bot = host.bots.get(message.botId);
      if (!bot) throw new Error("Ce bot n'existe plus.");
      const file = host.bots.file(message.botId, message.path);
      const { size } = statSync(file);
      const name = path.basename(file);
      const served = servedType(file);
      if (served) {
        const { ticket } = host.artifactLinks.issueFile(bot.threadId, file, client.deviceId);
        client.send({
          type: "botFile",
          requestId: message.requestId,
          botId: bot.id,
          path: message.path,
          name,
          size,
          url: artifactUrl(ticket, name),
          mime: served,
        });
        return;
      }
      const bytes = size <= BOT_TEXT_MAX ? readFileSync(file) : undefined;
      const text =
        bytes && !bytes.subarray(0, 8000).includes(0) ? bytes.toString("utf8") : undefined;
      client.send({
        type: "botFile",
        requestId: message.requestId,
        botId: bot.id,
        path: message.path,
        name,
        size,
        ...(text !== undefined ? { text } : {}),
      });
      return;
    }
    case "bot.settings":
      client.send({
        type: "botSettings",
        requestId: message.requestId,
        botId: message.botId,
        ...(await host.bots.settings(message.botId)),
      });
      return;
    case "bot.templates":
      client.send({
        type: "botTemplates",
        requestId: message.requestId,
        templates: host.bots.templates(),
      });
      return;
    case "bot.share":
      await host.bots.share(message.botId);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "bot.templateDelete":
      host.bots.deleteTemplate(message.templateId);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "hermes.get":
      client.send({ type: "hermes", hermes: host.hermes.status() });
      // Its model and its gateway are read from Hermes itself, and sent once known.
      void host.hermes.readModel();
      void host.hermes.watchGateway(true);
      return;
    case "hermes.gateway":
      await host.hermes.watchGateway();
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "hermes.install":
      host.hermes.install();
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "hermes.setModel":
      host.hermes.setModel(message.model);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "hermes.connect":
      host.hermes.connect();
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "hermes.cut":
      host.hermes.cut();
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "hermes.set":
      host.hermes.set(message);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "hermes.test":
      await host.hermes.test();
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "push.state":
      client.send({
        type: "pushState",
        requestId: message.requestId,
        publicKey: host.push.publicKey(),
        subscribed: !!message.endpoint && host.push.subscribed(message.endpoint, client.deviceId),
      });
      return;
    case "app.check":
      host.app.check();
      return;
    case "app.install": {
      const device = client.deviceId
        ? host.store.listDevices().find((d) => d.id === client.deviceId)
        : undefined;
      host.app.requestInstall(
        message.when,
        client.deviceId ? `depuis ${device?.name ?? "un appareil jumelé"}` : "sur cet ordinateur",
        message.version,
        message.notBefore,
      );
      return;
    }
    case "app.cancel":
      host.app.cancel();
      return;
    case "app.settings": {
      const { type: _type, ...patch } = message;
      host.app.setSettings(patch);
      return;
    }
    case "push.subscribe":
      host.push.subscribe(message, client.deviceId);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "push.unsubscribe":
      host.push.unsubscribe(message.endpoint, client.deviceId);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "notifications.set":
      host.push.setSettings(message.settings);
      host.broadcast({
        type: "notifications",
        settings: host.push.settings(),
        ...(message.changeId ? { changeId: message.changeId } : {}),
      });
      return;
    case "server.setMaxTurns":
      host.coordinators.setCoordinatorSettings({
        ...host.coordinators.coordinatorSettings(),
        maxTurns: message.maxTurns,
      });
      // More places: the turns already in line take them now.
      host.admit();
      return;
    case "skills.list":
      client.send(host.skillsReply(message.requestId));
      return;
    case "skills.find": {
      const src = parseSkillSource(message.source);
      if (!src) {
        throw new SkillError(
          "Indique un dépôt GitHub (propriétaire/nom ou son adresse) ou une page skills.sh.",
        );
      }
      const repo = `${src.owner}/${src.name}`;
      const dir = await host.skillRepos.get(repo, src.ref);
      let skills = skillsIn(dir, src.name, src.path ?? "");
      if (src.skill) {
        const one = skills.filter((f) => f.name.toLowerCase() === src.skill!.toLowerCase());
        if (one.length) skills = one;
      }
      if (skills.length === 0) throw new SkillError(`Aucune skill (SKILL.md) dans ${repo}.`);
      client.send({
        type: "skillsFound",
        requestId: message.requestId,
        repo,
        ...(src.ref ? { ref: src.ref } : {}),
        skills,
      });
      return;
    }
    case "skills.install": {
      const place = host.skillPlace(message.projectId);
      const repoName = message.repo.split("/")[1] ?? message.repo;
      const dir = await host.skillRepos.get(message.repo, message.ref);
      const names = installFromRepo(place, dir, repoName, message.paths, message.agents);
      // The commit and the folder's tree it came from: what tells an update later.
      const revisions = await Promise.all(message.paths.map((p) => revisionOf(dir, p)));
      message.paths.forEach((p, i) => {
        const name = names[i];
        if (!name) return;
        const rev = revisions[i];
        host.skillRecords.set({
          name,
          ...(message.projectId ? { projectId: message.projectId } : {}),
          source: {
            kind: "github",
            repo: message.repo,
            path: p,
            ...(message.ref ? { ref: message.ref } : {}),
            ...(rev ? { commit: rev.commit, tree: rev.tree } : {}),
          },
          installedAt: Date.now(),
        });
      });
      client.send(host.skillsReply(message.requestId));
      return;
    }
    case "first.check": {
      const result = await host.firstCheck(message);
      client.send({ type: "firstResult", requestId: message.requestId, result });
      return;
    }
    case "mcp.applyScope": {
      host.catalog.applyMcpScope(message);
      client.send({ type: "mcpScopeApplied", requestId: message.requestId });
      return;
    }
    case "skills.previewUpdate":
    case "skills.update": {
      host.skillPlace(message.projectId);
      const record = host.skillRecords.get(message.name, message.projectId);
      if (record?.source?.kind !== "github") {
        throw new SkillError("Seule une skill venue de GitHub se met à jour d'ici.");
      }
      const { repo, path: at, ref } = record.source;
      const dir = await host.skillRepos.fresh(repo, ref);
      try {
        const rev = await revisionOf(dir, at);
        const place = host.skillPlace(message.projectId);
        const checked = host.skillRecords.get(message.name, message.projectId);
        if (
          checked?.installedAt !== record.installedAt ||
          JSON.stringify(checked?.source) !== JSON.stringify(record.source)
        ) {
          throw new SkillError("Installation modifiée entre-temps. Recommence la comparaison.");
        }
        if (message.type === "skills.previewUpdate" || message.expected) {
          if (!rev) throw new SkillError("La révision Git de cette skill reste inconnue.");
          const comparison = compareSkill(place, message.name, dir, at, rev.commit);
          if (message.type === "skills.previewUpdate") {
            client.send({
              type: "skillComparison",
              requestId: message.requestId,
              projectId: message.projectId,
              commit: rev.commit,
              from: record.source.commit ?? "locale",
              ...comparison,
            });
            return;
          }
          if (comparison.fingerprint !== message.expected)
            throw new SkillError(
              "Version modifiée depuis la comparaison. Recommence l’essai avant l’installation.",
            );
        }
        // Under its own name and for its own agents, even when its source renamed it.
        installFromRepo(place, dir, repo.split("/")[1] ?? repo, [at], ["claude"], {
          replace: true,
          name: message.name,
        });
        const { latest: _seen, ...kept } = record;
        const { commit: _c, tree: _t, ...from } = record.source;
        host.skillRecords.set({
          ...kept,
          source: { ...from, ...(rev ? { commit: rev.commit, tree: rev.tree } : {}) },
          installedAt: Date.now(),
        });
      } finally {
        rmSync(path.dirname(dir), { recursive: true, force: true });
      }
      client.send(host.skillsReply(message.requestId));
      return;
    }
    case "skills.checkUpdates": {
      const wanted = host.skillRecords
        .all()
        .filter((r) => r.source?.kind === "github")
        .filter((r) => !r.projectId || !host.locks.isLocked(r.projectId))
        .filter(
          (r) =>
            !message.name ||
            (r.name.toLowerCase() === message.name.toLowerCase() &&
              r.projectId === message.projectId),
        );
      // Each repository cloned anew once, whatever how many of its skills are checked, apart
      // from the clones kept for installs: one running now keeps reading its own.
      const fresh = new Map<string, Promise<string>>();
      const heads = new Map<string, Promise<string | undefined>>();
      const keyOf = (repo: string, ref?: string) => `${repo.toLowerCase()}@${ref ?? ""}`;
      const from = {
        remoteCommit: (repo: string, ref?: string) => {
          const key = keyOf(repo, ref);
          const head = heads.get(key) ?? host.skillsRemoteCommit(repo, ref);
          heads.set(key, head);
          return head;
        },
        freshClone: (repo: string, ref?: string) => {
          const key = keyOf(repo, ref);
          let clone = fresh.get(key);
          if (!clone) {
            clone = host.skillRepos.fresh(repo, ref);
            fresh.set(key, clone);
          }
          return clone;
        },
      };
      const failed: string[] = [];
      try {
        // One after the other: a few repositories, each read once.
        for (const record of wanted) {
          try {
            const place = host.skillPlace(record.projectId);
            const installed = scanSkills(place).find(
              (s) => s.name.toLowerCase() === record.name.toLowerCase(),
            );
            if (!installed) continue;
            const checked = await checkUpdate(record, from, installed.copies[0]?.dir);
            // Removed, moved or updated meanwhile: what was read is about another install.
            const now = host.skillRecords.get(record.name, record.projectId);
            if (!now || now.installedAt !== record.installedAt) continue;
            host.skillRecords.set({
              ...now,
              source: checked.source,
              ...(checked.latest ? { latest: checked.latest } : {}),
            });
          } catch (error) {
            failed.push(
              `${record.name} : ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      } finally {
        for (const clone of fresh.values()) {
          // A folder Windows still holds is left behind: never a rejection to crash on.
          void clone.then(
            (dir) => {
              try {
                rmSync(path.dirname(dir), { recursive: true, force: true, maxRetries: 3 });
              } catch {
                // left in the temporary folder
              }
            },
            () => {},
          );
        }
      }
      // Asked for one skill, its failure is the answer; for all, the others still are.
      if (message.name && failed.length) throw new SkillError(failed[0]);
      client.send(host.skillsReply(message.requestId));
      return;
    }
    case "skills.setAgents":
      setSkillAgents(host.skillPlace(message.projectId), message.name, message.agents);
      client.send(host.skillsReply(message.requestId));
      return;
    case "skills.move": {
      if (message.to === message.projectId) {
        client.send(host.skillsReply(message.requestId));
        return;
      }
      moveSkill(host.skillPlace(message.projectId), host.skillPlace(message.to), message.name);
      const record = host.skillRecords.get(message.name, message.projectId);
      if (record) {
        host.skillRecords.drop(message.name, message.projectId);
        const { projectId: _from, ...rest } = record;
        host.skillRecords.set({ ...rest, ...(message.to ? { projectId: message.to } : {}) });
      }
      client.send(host.skillsReply(message.requestId));
      return;
    }
    case "skills.remove":
      removeSkillEverywhere(host.skillPlace(message.projectId), message.name);
      host.skillRecords.drop(message.name, message.projectId);
      client.send(host.skillsReply(message.requestId));
      return;
    case "skills.preview": {
      const place = host.skillPlace(message.projectId);
      client.send({
        type: "skillCommand",
        requestId: message.requestId,
        plan: await planCommand(message.command, place.base),
      });
      return;
    }
    case "skills.run": {
      const place = host.skillPlace(message.projectId);
      host.skillRuns.start(
        message.runId,
        message.command,
        place,
        (added) => {
          for (const name of added) {
            host.skillRecords.set({
              name,
              ...(message.projectId ? { projectId: message.projectId } : {}),
              source: { kind: "command", command: message.command },
              installedAt: Date.now(),
            });
          }
        },
        { confirmed: message.confirmed === true, projectId: message.projectId },
      );
      client.send({ type: "done", requestId: message.requestId });
      return;
    }
    case "skills.runInput":
      host.skillRuns.input(message.runId, message.text, message.end);
      return;
    case "skills.runStop":
      host.skillRuns.stop(message.runId);
      return;
    case "skills.runDismiss":
      host.skillRuns.dismiss(message.runId);
      return;
    case "skills.setUsage": {
      const known = host
        .allSkills()
        .some(
          (s) =>
            s.name.toLowerCase() === message.name.toLowerCase() &&
            (s.projectId ?? "") === (message.projectId ?? ""),
        );
      if (!known) throw new SkillError("Cette skill n'est plus là.");
      const record = host.skillRecords.get(message.name, message.projectId);
      host.skillRecords.set({
        ...(record ?? {
          name: message.name,
          ...(message.projectId ? { projectId: message.projectId } : {}),
        }),
        usage: message.usage,
      });
      client.send(host.skillsReply(message.requestId));
      return;
    }
    case "activity": {
      host.flushAll();
      const offsetMs = message.tzOffset * 60_000;
      // From the start of the oldest day asked for, in the client's time zone.
      const today = Math.floor((Date.now() - offsetMs) / 86_400_000);
      const since = (today - message.days + 1) * 86_400_000 + offsetMs;
      client.send({
        type: "activity",
        requestId: message.requestId,
        // Not even how much a locked project's threads were written in.
        days: host.store.activityDays(since, offsetMs, host.locks.lockedProjects()),
        firstAt: host.store.firstThreadAt(host.locks.lockedProjects()),
      });
      return;
    }
    case "usage": {
      const offsetMs = message.tzOffset * 60_000;
      const today = Math.floor((Date.now() - offsetMs) / 86_400_000);
      // Pad by 1 day when bucketing with an IANA time zone so DST fall-back / midnight skew
      // never drops turns on the first day of the previous month.
      const since = (today - message.days + (message.timeZone ? 0 : 1)) * 86_400_000 + offsetMs;
      const hidden = host.locks.lockedProjects();
      const first = host.store.firstUsageAt(hidden);
      client.send({
        type: "usage",
        requestId: message.requestId,
        // Not even what a locked project's threads used.
        rows: host.store.usageRows(since, offsetMs, hidden, message.timeZone),
        ...(first !== undefined ? { since: first } : {}),
      });
      return;
    }
    case "agent.setMascot":
      host.setMascot(message.agentId, message.mascot);
      return;
    case "favorites.toggle":
      host.catalog.toggleFavorite(message.agentId, message.model, message.starred);
      return;
    case "favorites.reorder":
      host.reorderFavorites(message.order);
      return;
    case "mcp.add": {
      const id = await host.catalog.addMcpServer(message.server);
      client.send({ type: "created", requestId: message.requestId, id });
      return;
    }
    case "mcp.setEnabled":
      host.catalog.setMcpEnabled(message.id, message.enabled);
      return;
    case "mcp.setScope":
      host.catalog.setMcpScope(
        message.id,
        message.projectIds,
        message.allRoles,
        message.exceptProjectIds,
      );
      return;
    case "mcp.remove":
      await host.catalog.removeMcpServer(message.id);
      return;
    case "mcp.setAgents":
      host.catalog.setMcpAgents(message.id, message.agentIds);
      return;
    case "mcp.tools": {
      const server = (await host.catalog.mcpServers()).find((s) => s.id === message.id);
      if (!server) throw new Error("Ce serveur MCP n'existe plus.");
      const tools = publicTools(
        server,
        await probeMcpTools(server).catch(() => {
          throw new Error("Le connecteur n’a pas confirmé ses outils. Vérifie sa configuration.");
        }),
      );
      client.send({ type: "mcpTools", requestId: message.requestId, tools });
      return;
    }
    case "agent.discover":
      await host.discover(message.agentId, message.projectId);
      return;
    case "agent.addCustom": {
      const id = host.catalog.addCustomAgent(message.agent);
      client.send({ type: "created", requestId: message.requestId, id });
      return;
    }
    case "agent.removeCustom":
      host.catalog.removeCustomAgent(message.agentId);
      return;
  }
}
