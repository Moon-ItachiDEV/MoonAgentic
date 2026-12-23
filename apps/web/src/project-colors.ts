import { appText } from "./i18n/messages/app.ts";
import type { ProjectColor } from "@moonagentic/protocol";

/** The tints a project can take, as the app names them. */
export const COLOR_NAME: Record<ProjectColor, string> = {
  get moon() {
    return appText("moon");
  },
  get sky() {
    return appText("sky");
  },
  get mint() {
    return appText("mint");
  },
  get sun() {
    return appText("sun");
  },
  get coral() {
    return appText("coral");
  },
  get rose() {
    return appText("pink");
  },
  get violet() {
    return appText("purple");
  },
  get slate() {
    return appText("slate");
  },
};
