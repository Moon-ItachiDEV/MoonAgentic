import {
  recipientRevision,
  contextWords,
  type ContextTarget,
  type AgentInfo,
  type Thread,
  type Project,
} from "@moonagentic/protocol";
import { useSyncExternalStore, useState } from "react";
import { type Submission } from "../commands.ts";
import { prParts } from "../pr-links.ts";
import { connection, newId } from "../connection.ts";
import { sizeLabel } from "../transfers.ts";
import type { ImageDrafts } from "../use-image-drafts.ts";
import ShareCheck from "./ShareCheck.tsx";

function Excerpts({
  value,
  project,
  thread,
  change,
}: {
  value: string;
  project: Project | undefined;
  thread: Thread | undefined;
  change: (value: string) => void;
}) {
  const [report, setReport] = useState<ContextTarget[] | "busy" | "failed">();
  const links = prParts(value).flatMap((part) => ("link" in part ? [part.link.url] : []));
  const words = contextWords(value);
  const counts = new Map<string, number>();
  for (const name of [...links, ...words.map((w) => w.raw)])
    counts.set(name, 1 + (counts.get(name) ?? 0));
  const preview = async () => {
    if (!project) return;
    setReport("busy");
    try {
      const answer = await connection.ask({
        type: "composer.context",
        requestId: newId(),
        projectId: project.id,
        ...(thread ? { threadId: thread.id } : {}),
        words: words.map((w) => w.raw),
      });
      setReport(answer.targets);
    } catch {
      setReport("failed");
    }
  };
  return (
    <div className="detail-card">
      <h4>Texte retenu · {sizeLabel(new TextEncoder().encode(value).length)}</h4>
      <p>Les extraits sont dans la copie ci-dessous. Les adresses de PR sont envoyées en entier.</p>
      {links.length > 0 && (
        <ul>
          {[...new Set(links)].map((x) => (
            <li key={x}>
              {x} {counts.get(x)! > 1 && " · en double"}
            </li>
          ))}
        </ul>
      )}
      {words.length > 0 && (
        <>
          <p>
            Les mentions peuvent joindre automatiquement des fichiers ou des instructions. Pour les
            vérifier, l’hôte reçoit seulement les mentions.
          </p>
          {project && words.length <= 100 && words.every((w) => w.raw.length <= 512) ? (
            <button
              className="b2 soft press"
              disabled={report === "busy"}
              onClick={() => void preview()}
            >
              Vérifier les mentions sur l’hôte
            </button>
          ) : (
            <p>Vérification indisponible pour cette liste</p>
          )}
          {report === "failed" && <p role="status">Impossible de vérifier ces mentions.</p>}
          <ul>
            {words.slice(0, 100).map((w) => {
              const target =
                Array.isArray(report) &&
                report.find(
                  (t) => t.name === w.name || t.name === w.name.replace(/[.,;:!?)\]'"»]+$/, ""),
                );
              return (
                <li key={w.from}>
                  {w.raw}
                  {counts.get(w.raw)! > 1 && " · en double"} ·{" "}
                  {!Array.isArray(report)
                    ? "non vérifiée"
                    : !target
                      ? "omise comme pièce"
                      : target.canEmbed
                        ? target.inline
                          ? "texte prévu"
                          : "texte ou lien selon l’agent"
                        : "lien prévu"}
                  <button
                    className="detail-link"
                    onClick={() => change(value.slice(0, w.from) + value.slice(w.to))}
                  >
                    Retirer la mention
                  </button>
                </li>
              );
            })}
          </ul>
          <small>
            Estimation à l’instant de la vérification. Fichiers et instructions peuvent changer
            avant le tour, notamment en file. Le texte des mentions absentes reste dans la copie.
          </small>
        </>
      )}
      <small>
        Le fournisseur peut ajouter, raccourcir ou ignorer du contexte. Nombre de jetons et lecture
        effective inconnus.
      </small>
    </div>
  );
}

export default function SendPreview({
  thread,
  project,
  agent,
  model,
  mode,
  settings,
  images,
  running,
  isolated,
  busy,
  canSend,
  submission,
  onClose,
  onSend,
}: {
  thread: Thread | undefined;
  project: Project | undefined;
  agent: AgentInfo | undefined;
  model: string | undefined;
  mode: string;
  settings: Record<string, string>;
  images: ImageDrafts;
  running: boolean;
  isolated: boolean;
  busy: boolean;
  canSend: boolean;
  submission: Submission;
  onClose: () => void;
  onSend: (copy: { text: string; expected?: string }) => void;
}) {
  const online = useSyncExternalStore(
    connection.subscribe,
    () => connection.getState().status === "open" && connection.getState().ready,
  );
  const expected = thread ? recipientRevision(thread) : undefined;
  const action = submission.kind === "action";
  const source = submission.kind === "send" ? submission.text : "";
  const branch =
    thread?.workspace?.branch ?? (!thread && project?.git && isolated ? "Nouvelle branche" : "");
  const dest = [
    project?.name ?? "Discussions",
    thread?.title ?? "Nouvelle discussion",
    agent?.name ?? "Agent indisponible",
    model ?? "Modèle par défaut",
    mode,
    branch,
  ]
    .filter(Boolean)
    .join(" · ");
  const route = location.pathname;
  const revision = JSON.stringify([
    route,
    dest,
    expected,
    agent?.id,
    project?.id,
    settings,
    isolated,
    online,
    images.drafts.map((i) => [i.key, i.image?.id]),
  ]);
  const blocked =
    !online ||
    busy ||
    action ||
    !agent?.available ||
    project?.locked ||
    (!source && images.drafts.length === 0) ||
    (running ? images.drafts.length > 0 : !canSend);
  return (
    <ShareCheck
      title="Vérifier l’envoi"
      key={JSON.stringify([source, project?.id, thread?.id])}
      source={[source]}
      dest={dest}
      revision={revision}
      label={running ? "Mettre en file" : "Envoyer cette copie"}
      disabled={!!blocked}
      canSendEmpty={images.ready.length > 0}
      onClose={onClose}
      onConfirm={(copies) => {
        const state = connection.getState();
        const current = state.threads.find((t) => t.id === thread?.id);
        if (
          route !== location.pathname ||
          state.status !== "open" ||
          !state.ready ||
          (project && !state.projects.some((p) => p.id === project.id && !p.locked)) ||
          (thread && (!current || expected !== recipientRevision(current)))
        ) {
          onClose();
          connection.notify("Destination modifiée. Vérifie le message à nouveau.");
          return;
        }
        onSend({
          text: running ? copies[0]!.trim() : copies[0]!,
          ...(expected ? { expected } : {}),
        });
      }}
      extra={(value, change) => (
        <>
          {thread && (
            <small>
              Fil {thread.id} · Projet {thread.projectId}
            </small>
          )}
          {!online && <p role="status">Reconnexion nécessaire</p>}
          {action ? (
            <p>Commande locale. Reviens au brouillon pour la modifier. Rien ne sera exécuté ici.</p>
          ) : (
            <>
              <p>
                {running
                  ? `En file après le tour en cours · ${thread?.queue?.length ?? 0} en attente. L’agent peut changer après la mise en file.`
                  : "Envoi direct"}
              </p>
              <div className="detail-card">
                <h4>Pièces · {images.ready.length} reçues par l’hôte</h4>
                {images.drafts.map((d, i) => (
                  <div className="detail-actions" key={d.key}>
                    <span>
                      {d.image?.name ?? d.name} · {d.image ? sizeLabel(d.image.size) : "En attente"}
                      {d.image &&
                        images.drafts
                          .slice(0, i)
                          .some(
                            (other) =>
                              other.image?.name === d.image!.name &&
                              other.image?.size === d.image!.size,
                          ) &&
                        " · doublon possible"}
                    </span>
                    <button
                      type="button"
                      className="b2 soft press"
                      onClick={() => images.remove(d.key)}
                    >
                      Retirer du brouillon
                    </button>
                  </div>
                ))}
                {running && images.drafts.length > 0 && (
                  <p>La file ne prend aucune pièce. Retire-les ou attends la fin du tour.</p>
                )}
                {images.drafts.length > 0 && (
                  <small>
                    Vérifie aussi les noms et le contenu des pièces. Le masquage du texte ne modifie
                    aucun fichier.
                  </small>
                )}
              </div>
              <Excerpts
                key={value}
                value={value}
                change={change}
                thread={thread}
                project={project}
              />
            </>
          )}
        </>
      )}
    />
  );
}
