// The short lines the bots' pages say after an action: « Nova est créé », « ID copié ».
import { connection } from "../connection.ts";

export const notify = (message: string): void => connection.notify(message);

/** Says why an action failed. */
export const failed = (error: unknown): void =>
  connection.notify(error instanceof Error ? error.message : String(error));
