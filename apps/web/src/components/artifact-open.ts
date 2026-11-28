// How a thread's artifact card opens what it shows: the thread itself shows it, beside its
// conversation on a wide screen, in a sheet on a phone.
import { createContext } from "react";

/** Opens the artifact of this thread's item (by the item's id). */
export const ArtifactOpen = createContext<(itemId: string) => void>(() => {});
