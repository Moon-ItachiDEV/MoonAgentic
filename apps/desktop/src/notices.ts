// The notices the interface asks to show, checked: they come from a web page.

export interface DesktopNotice {
  title: string;
  body: string;
  tag: string;
  threadId: string;
}

/** The OS can lock independently of the web view, even while it is unloaded. */
export function screenNotice(notice: DesktopNotice, locked: boolean) {
  return locked
    ? { title: "MoonAgentic", body: "Ouvre l’application pour consulter l’alerte." }
    : { title: notice.title, body: notice.body };
}

const text = (value: unknown, max: number) =>
  typeof value === "string" ? value.slice(0, max) : undefined;

/** The notice as the shell shows it, or undefined when it is not one. */
export function readNotice(value: unknown): DesktopNotice | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  const title = text(v.title, 200);
  const body = text(v.body, 1_000);
  const tag = text(v.tag, 200);
  const threadId = text(v.threadId, 200);
  if (!title || body === undefined || !tag || threadId === undefined) return undefined;
  return { title, body, tag, threadId };
}

// Limit the raw array before copying or scanning it. A partial list could leak muted alerts.
export const MAX_MUTED_PROJECTS = 4096;

export interface DesktopNotificationPrefs {
  mutedOverflow?: boolean;
  enabled: boolean;
  mutedProjects: string[];
}

/** Validates per-device notification toggles synced from the interface. */
export function readNotificationPrefs(value: unknown): DesktopNotificationPrefs | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  if (typeof v.enabled !== "boolean" || !Array.isArray(v.mutedProjects)) return undefined;
  if (v.mutedProjects.length > MAX_MUTED_PROJECTS) {
    return { enabled: false, mutedProjects: [], mutedOverflow: true };
  }
  const mutedProjects = [
    ...new Set(
      v.mutedProjects.filter(
        (id): id is string => typeof id === "string" && id.length > 0 && id.length <= 200,
      ),
    ),
  ];
  return { enabled: v.enabled, mutedProjects };
}
