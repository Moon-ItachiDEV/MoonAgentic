// An artifact the agent published, in its thread: HTML pages show their place in the
// conversation, the page loaded and run once tapped, on demand with the rest of « Artefacts »;
// every card opens the artifact beside the conversation, or in a sheet on a phone.
import type { Item, Thread } from "@moonagentic/protocol";
import { lazy, Suspense, useContext, useSyncExternalStore } from "react";
import { artifactOf, KIND_LABEL } from "../artifacts.ts";
import { connection } from "../connection.ts";
import { I } from "../v2/I.tsx";
import { ArtifactOpen } from "./artifact-open.ts";
import { ImageThumb } from "./ArtifactThumb.tsx";

const InlineHtmlCard = lazy(() =>
  import("./Artifacts.tsx").then((m) => ({ default: m.InlineHtmlCard })),
);

/**
 * What the agent published, where it published it in the thread: HTML pages preview inline
 * inside the same sandbox as the sheet, and every card opens the version it made.
 */
export function ArtifactCard({
  item,
  thread,
}: {
  item: Extract<Item, { kind: "artifact" }>;
  thread: Thread;
}) {
  // Only whether it is online: the whole state changes with every chunk of an answer.
  const online = useSyncExternalStore(
    connection.subscribe,
    () => connection.getState().status === "open",
  );
  const open = useContext(ArtifactOpen);
  const artifact = artifactOf(item, thread);
  const openIt = () => open(item.id);
  const compact = (
    <button className="artc press" aria-label={`Ouvrir l'artefact ${item.title}`} onClick={openIt}>
      {item.artifactKind === "image" ? (
        <ImageThumb artifact={artifact} online={online} version={item.version} />
      ) : (
        <span className="thumb ic">
          <I n={item.artifactKind === "html" ? "code" : "file"} s={20} />
        </span>
      )}
      <span className="tx">
        <b>{item.title}</b>
        <small>
          {KIND_LABEL[item.artifactKind]}
          {item.version > 1 ? ` · version ${item.version}` : ""}
        </small>
      </span>
      <I n="right" s={15} className="go" />
    </button>
  );
  return item.artifactKind === "html" ? (
    <Suspense fallback={compact}>
      <InlineHtmlCard artifact={artifact} item={item} online={online} onOpen={openIt} />
    </Suspense>
  ) : (
    compact
  );
}
