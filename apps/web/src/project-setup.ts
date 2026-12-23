// What the project settings check before they send, the same rules as the server's, so a
// mistake shows under the field rather than as a refusal.
import { projectText } from "./i18n/messages/project.ts";
import {
  type InstalledSkill,
  MAX_SETUP_FILE,
  type ProjectCommand,
  type ProjectSetup,
  type ProjectSkill,
  utf8Bytes,
} from "@moonagentic/protocol";

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** Why a command cannot be saved under this name, or nothing. */
export function commandProblem(
  name: string,
  commands: ProjectCommand[],
  previous: string | undefined,
): string | undefined {
  if (!name) return projectText("giveName");
  if (!NAME.test(name)) return projectText("lowercaseLettersDigitsWithoutSpaces");
  if (name !== previous && commands.some((c) => c.name === name)) {
    return projectText("commandAlreadyExists", name);
  }
  return undefined;
}

/** Why a skill cannot be saved under this name, or nothing. */
export function skillProblem(
  name: string,
  skills: ProjectSkill[],
  editing: ProjectSkill | undefined,
): string | undefined {
  if (!name) return projectText("giveName");
  // A new one is named after its folder; one found in the project keeps its own.
  if (!editing && !NAME.test(name)) return projectText("lowercaseLettersDigitsWithoutSpaces");
  if (editing && !/^[A-Za-z0-9][\w.:-]{0,63}$/.test(name)) return projectText("nameWithoutSpaces");
  const same = skills.find((s) => s.name.toLowerCase() === name.toLowerCase());
  if (same && same.path !== editing?.path) return projectText("skillNamedAlreadyExists", name);
  return undefined;
}

/**
 * The skill of the project's folder that an installed one is, to write it from the app: found
 * by its folder, since its `SKILL.md` may give it another name.
 */
export function setupSkillOf(
  skill: InstalledSkill,
  projectId: string,
  skills: ProjectSkill[],
): ProjectSkill | undefined {
  if (skill.projectId !== projectId) return undefined;
  return skills.find((k) => skill.paths.some((p) => k.path === `${p}/SKILL.md`));
}

/** Whether a text fits in a setup file. */
export const fits = (text: string) => utf8Bytes(text) <= MAX_SETUP_FILE;

/** A description: one line. */
export const oneLine = (text: string) => text.replace(/[\r\n]+/g, " ");

/** What `CLAUDE.md` linking would do, said before it is done; nothing once it is linked. */
export function claudeAction(claude: ProjectSetup["claude"]): string | undefined {
  if (claude === "missing") return projectText("createsClaudeMdWhichImports");
  if (claude === "separate") return projectText("addsAgentsMdTopClaude");
  return undefined;
}
