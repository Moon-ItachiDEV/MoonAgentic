import type { Role } from "@moonagentic/protocol";
import { tr } from "./i18n/text.ts";

/** Each role as the user reads it, with what it does. */
export const ROLE_TEXT: Record<Role, { title: string; text: string }> = {
  orchestrateur: {
    get title() {
      return tr("orchestrator");
    },
    get text() {
      return tr("orchestratorHint");
    },
  },
  builder: {
    get title() {
      return tr("builder");
    },
    get text() {
      return tr("builderHint");
    },
  },
  reviewer: {
    get title() {
      return tr("reviewer");
    },
    get text() {
      return tr("reviewerHint");
    },
  },
  recherche: {
    get title() {
      return tr("searchTitle");
    },
    get text() {
      return tr("researcherHint");
    },
  },
  tests: {
    get title() {
      return tr("ops");
    },
    get text() {
      return tr("opsHint");
    },
  },
  redaction: {
    get title() {
      return tr("writing");
    },
    get text() {
      return tr("writerHint");
    },
  },
};
