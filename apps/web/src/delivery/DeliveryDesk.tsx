import type { ClientMessage, Project, Thread } from "@moonagentic/protocol";
import { deliveryQueries, readDelivery, type DeliveryRecord } from "@moonagentic/protocol/delivery";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { connection, newId } from "../connection.ts";
import { appLock } from "../app-lock.ts";
import { Sheet } from "../v2/Sheet.tsx";
import type { Selection } from "./open.ts";
import { Branches, Checks, Link, Release } from "./Record.tsx";
import { Repair } from "./Repair.tsx";

type Query = Extract<ClientMessage, { type: "project.delivery" }>["query"];
type View = DeliveryRecord["view"];
interface Props {
  selection: Selection;
  projects: Project[];
  threads: Thread[];
  onClose: () => void;
}
const labels: Record<View, string> = {
  map: "Dépendances",
  checks: "Contrôles",
  release: "Livraison",
  issue: "Dossier de correction",
};
function queryFor(view: View, n: string, tag: string): Query | undefined {
  if (view === "map") return { view };
  if (!/^[1-9]\d{0,8}$/.test(n)) return;
  const number = Number(n);
  if (view === "release")
    return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(tag) ? { view, number, tag } : undefined;
  return { view, number };
}
type Snapshot = { data: DeliveryRecord; source: "file" | "live"; sequence: number };
export default function DeliveryDesk(props: Props) {
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  const [projectId, pick] = useState(
    props.selection.projectId ??
      props.projects.find((p) => p.git)?.id ??
      props.projects[0]?.id ??
      "",
  );
  const project = props.projects.find((p) => p.id === projectId);
  useEffect(() => {
    if (locked || (!project && projectId)) props.onClose();
  }, [locked, project, projectId, props.onClose]);
  if (locked || (!project && projectId)) return null;
  return (
    <Sheet open tall onClose={props.onClose} title="Suivi GitHub" sub="Lecture seule">
      <div className="detail-page">
        {props.projects.length > 0 && (
          <label>
            Projet
            <select value={projectId} onChange={(e) => pick(e.target.value)}>
              {props.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <Desk
          key={projectId}
          projectId={projectId}
          threads={props.threads.filter((t) => t.projectId === projectId)}
          selection={props.selection.projectId === projectId ? props.selection : {}}
        />
      </div>
    </Sheet>
  );
}
function Desk({
  projectId,
  selection,
  threads,
}: {
  projectId: string;
  selection: Selection;
  threads: Thread[];
}) {
  const [view, setView] = useState<View>(selection.number ? "checks" : "map");
  const [number, setNumber] = useState(selection.number ? String(selection.number) : "");
  const [tag, setTag] = useState("");
  const [baseline, setBaseline] = useState<Selection>(selection);
  const [snap, setSnap] = useState<Snapshot>(),
    [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const serial = useRef(0);
  const liveMap = useRef(false);
  const merged = threads
    .filter((t) => t.pr?.state === "merged")
    .map((t) => t.pr!.url)
    .sort()
    .join("\n");
  const card = threads.find((t) => t.id === baseline.threadId)?.pr;
  const expected =
    card?.number === baseline.number ? (card?.checkedHead ?? baseline.head) : baseline.head;
  const query = queryFor(view, number, tag);
  const clear = () => {
    serial.current++;
    liveMap.current = false;
    setLoading(false);
    setError("");
    setSnap(undefined);
  };
  async function load(input: Query, file?: File, repo?: string) {
    const sequence = ++serial.current;
    liveMap.current = !file && input.view === "map";
    setLoading(true);
    setError("");
    setSnap(undefined);
    try {
      if (file && file.size > 6 * 1024 * 1024) throw new Error("Limite de 6 Mio par fichier.");
      const data = file
        ? readDelivery(JSON.parse(await file.text()), input.view, Date.now(), { ...input, repo })
        : (
            await connection.ask({
              type: "project.delivery",
              projectId,
              query: input,
              requestId: newId(),
            })
          ).record;
      if (serial.current !== sequence) return;
      if (
        data.view !== input.view ||
        (repo && data.repo.toLowerCase() !== repo.toLowerCase()) ||
        (input.view !== "map" && !("number" in data && data.number === input.number))
      )
        throw new Error("Ce relevé concerne une autre sélection.");
      setSnap({ data, sequence, source: file ? "file" : "live" });
    } catch (e) {
      if (serial.current === sequence)
        setError(
          file
            ? "Relevé JSON invalide ou incompatible avec la sélection."
            : e instanceof Error
              ? e.message
              : "Lecture impossible.",
        );
    } finally {
      if (serial.current === sequence) setLoading(false);
    }
  }
  const refreshed = useRef(merged);
  useEffect(() => {
    if (refreshed.current === merged) return;
    refreshed.current = merged;
    if (view === "map" && liveMap.current) void load({ view: "map" });
  }, [merged, view]);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  const data = snap?.data;
  const mismatch =
    data?.view === "checks" &&
    ((expected && expected !== data.head) ||
      (baseline.threadId && card && card.number !== data.number));
  return (
    <>
      <div className="detail-actions">
        {(Object.keys(labels) as View[]).map((k) => (
          <button
            key={k}
            className="b2 soft press"
            aria-pressed={k === view}
            onClick={() => {
              if (view === k) return;
              clear();
              setView(k);
              if (view === "issue" || k === "issue") setNumber("");
              setBaseline(k === "checks" && String(selection.number) === number ? selection : {});
            }}
          >
            {labels[k]}
          </button>
        ))}
      </div>
      {view !== "map" && (
        <label>
          {view === "issue" ? "Numéro de l’issue" : "Numéro de la PR"}
          <input
            inputMode="numeric"
            maxLength={9}
            value={number}
            onChange={(e) => {
              clear();
              setNumber(e.target.value);
              setBaseline(
                view === "checks" && String(selection.number) === e.target.value ? selection : {},
              );
            }}
          />
        </label>
      )}
      {view === "release" && (
        <label>
          Tag
          <input
            placeholder="v0.1.43"
            autoCapitalize="off"
            maxLength={128}
            value={tag}
            onChange={(e) => {
              clear();
              setTag(e.target.value.trim());
            }}
          />
        </label>
      )}
      <div className="detail-actions">
        <button
          className="b2 ink press"
          disabled={!projectId || !query || loading}
          onClick={() => query && void load(query, undefined, baseline.repo)}
        >
          {loading ? "Lecture…" : snap?.source === "live" ? "Actualiser" : "Lire sur GitHub"}
        </button>
      </div>
      <details className="detail-card">
        <summary>Importer un relevé GitHub</summary>
        <p>
          Choisis la réponse JSON de cette requête GraphQL, avec les variables du dépôt et de la
          sélection. Pour une livraison, « ref » vaut refs/tags/ suivi du tag. Lecture locale
          uniquement.
        </p>
        <label>
          Relevé JSON
          <input
            type="file"
            accept=".json,application/json"
            disabled={!query}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file && query) void load(query, file, baseline.repo);
            }}
          />
        </label>
        <details>
          <summary>Requête à reproduire</summary>
          <pre>{deliveryQueries[view]}</pre>
        </details>
      </details>
      {error && <p role="alert">{error}</p>}
      {snap && data && (
        <div key={snap.sequence} className="delivery-report">
          <small>
            {data.repo} · {snap.source === "file" ? "Import local non vérifié du " : "Lecture du "}
            {new Date(data.at).toLocaleString()}
          </small>
          {data.view !== "map" && (
            <h3>
              <Link url={data.url}>
                #{data.number} · {data.title}
              </Link>
            </h3>
          )}
          {data.partial && <p>Relevé partiel · certaines informations sont inconnues.</p>}
          {data.view === "map" && (
            <Branches
              data={data}
              onCheck={(n, head) => {
                clear();
                setView("checks");
                setNumber(String(n));
                setBaseline({ number: n, head, repo: data.repo });
                if (snap.source === "live")
                  void load({ view: "checks", number: n }, undefined, data.repo);
              }}
            />
          )}
          {data.view === "release" && <Release data={data} />}
          {data.view === "issue" && (
            <Repair issue={data} projectId={snap.source === "live" ? projectId : undefined} />
          )}
          {data.view === "checks" && (
            <>
              <p>
                {data.branch} → {data.base}
              </p>
              <code>{data.head}</code>
              {mismatch ? (
                <p role="alert">
                  La révision a changé. Contrôles de la tête courante inconnus. Actualise la PR.
                </p>
              ) : (
                <>
                  <p>
                    {data.rules
                      ? "Obligations de branche accessibles sur le relevé."
                      : "Liste des obligations de branche inconnue. Seuls les contrôles retournés sont décrits."}
                  </p>
                  <Checks checks={data.checks} head={data.head} />
                </>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}
