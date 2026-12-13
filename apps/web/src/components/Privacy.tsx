import { tr } from "../i18n/text.ts";
import { region, stamp } from "../i18n/locale.ts";
import { formatKey, useKeymap } from "../access/keys.ts";
// Réglages › Confidentialité: what /lock hides, the devices that can open MoonAgentic, the
// addresses it answers at, what the agents' pages may load from the internet, and the
// discussions taken out of it. Every line is what the server or this device says right now.
import {
  type HermesStatus,
  type PairedDevice,
  type Revocation,
  type Project,
  type RemoteAccess,
} from "@moonagentic/protocol";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { changeMedia, resetTotals, sessionTotals, sizeLabel, useMediaPrefs } from "../transfers.ts";
import { appLock, LOCK_AFTER, type LockAfter } from "../app-lock.ts";
import { connection, newId } from "../connection.ts";
import { collect } from "../backup/collect.ts";
import { Backups } from "../backup/Backups.tsx";
import ShareCheck from "../sharing/ShareCheck.tsx";
import {
  archiveName,
  downloadZip,
  reviewedArchive,
  zipParts,
  ExportCancelled,
  type ZipFile,
} from "../data-export.ts";
import { isDiscussionsProject } from "../default-models.ts";
import { HERMES_AVATAR } from "../hermes.ts";
import { lockSheet, toggleLock } from "../lock.ts";
import { addressLine, deviceIcon, deviceLine, isHandheld } from "../privacy.ts";
import { deviceName, seenAgo } from "../remote.ts";
import { navigate } from "../router.ts";
import { ChoiceRow } from "../v2/ChoiceRow.tsx";
import { I } from "../v2/I.tsx";
import { PrefPage, PrefRow, PrefSection } from "../v2/Pref.tsx";
import { lockApp } from "./AppLock.tsx";
import { type Confirmation, ConfirmDialog } from "./ConfirmDialog.tsx";
import { Toggle } from "./Settings.tsx";
import "../v2/privacy.css";

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));
const userAgent = () => (typeof navigator !== "undefined" ? navigator.userAgent : "");

/** /lock: locking this device now or after a while, the code, and the projects it hides. */
function Locking(props: {
  projects: Project[];
  lockPin: boolean;
  owner: boolean;
  pairedDevice: boolean;
}) {
  const keys = useKeymap();
  // A phone or a tablet has no keyboard shortcut to show.
  const touch = isHandheld(deviceName(userAgent()));
  const after = useSyncExternalStore(appLock.subscribe, appLock.after);
  const projects = props.projects.filter((p) => !isDiscussionsProject(p));
  return (
    <>
      <PrefSection title="Verrouillage" text="Ton code se crée et se garde sur l'ordinateur.">
        <PrefRow title="Verrouiller l'app" text={touch ? undefined : formatKey(keys.lock)}>
          <button className="pfb press" onClick={() => lockApp(props.lockPin)}>
            <I n="lock" s={15} />
            Verrouiller
          </button>
        </PrefRow>
        <PrefRow title="Verrouiller après" text="Quand tu ne touches plus à cet appareil">
          <ChoiceRow
            title="Verrouiller après"
            value={after}
            shown={LOCK_AFTER.find((o) => o.value === after)?.label ?? "Jamais"}
            choices={LOCK_AFTER.map((o) => ({ value: o.value, label: o.label }))}
            onPick={(value) => appLock.setAfter(value as LockAfter)}
            pill={{ muted: after === "never" }}
          />
        </PrefRow>
        <PrefRow
          title="Code à 6 chiffres"
          text={
            props.pairedDevice
              ? "Se crée et se change sur l'ordinateur"
              : props.lockPin
                ? undefined
                : "Aucun code"
          }
        >
          {props.lockPin && <span className="okp">Défini</span>}
          {props.owner && (
            <button
              className="pfb press"
              aria-label={props.lockPin ? "Changer le code" : "Définir le code"}
              onClick={() => lockSheet.open(props.lockPin ? { kind: "change" } : { kind: "set" })}
            >
              {props.lockPin ? "Changer" : "Définir"}
            </button>
          )}
        </PrefRow>
      </PrefSection>
      {projects.length > 0 && (
        <PrefSection
          title="Projets verrouillés"
          text="Invisibles partout tant que le code n'est pas tapé. Leurs agents, eux, continuent."
        >
          {projects.map((p) => (
            <PrefRow key={p.id} title={p.name}>
              <Toggle
                label={p.locked ? `Déverrouiller ${p.name}` : `Verrouiller ${p.name}`}
                on={!!p.locked}
                onChange={() => toggleLock(p, props.lockPin)}
              />
            </PrefRow>
          ))}
        </PrefSection>
      )}
    </>
  );
}

/** The device this page is open on, then the paired ones and Hermes. */
function Devices(props: {
  projects: Project[];
  hermes: HermesStatus | null;
  ready: boolean;
  pairedDevice: boolean;
  confirm: (confirm: Confirmation) => void;
}) {
  // `null` on a paired device, which cannot see or change the others.
  const [reports, setReports] = useState<Revocation[]>([]);
  // An old poll must not put a device back after a removal or an expiry change.
  const revision = useRef(0);
  const [sending, setSending] = useState<string>();
  const [devices, setDevices] = useState<PairedDevice[] | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const load = useCallback(() => {
    const request = ++revision.current;
    if (!props.ready || props.pairedDevice) {
      setDevices(props.pairedDevice ? null : undefined);
      setReports([]);
      setError(null);
      return;
    }
    connection.deviceReport().then(
      (list) => {
        if (mounted.current && request === revision.current) {
          setDevices(list.devices);
          setReports(list.revocations ?? []);
          setError(null);
        }
      },
      (e: unknown) => {
        if (mounted.current && request === revision.current) setError(reason(e));
      },
    );
  }, [props.ready, props.pairedDevice]);
  useEffect(load, [load]);
  useEffect(() => {
    if (!props.ready || props.pairedDevice) return;
    const refresh = () => {
      if (document.visibilityState === "visible") load();
    };
    const timer = setInterval(refresh, 10_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      clearInterval(timer);
    };
  }, [load, props.ready, props.pairedDevice]);
  const now = Date.now();
  const here = deviceName(userAgent());
  const revokeAll = async (selected: PairedDevice[]) => {
    // Retry only devices still present from the set shown at confirmation.
    // A pairing created in the meantime is outside this user's choice.
    const reviewed = new Set(selected.map((d) => d.id));
    const current = await connection.devices();
    if (!current) {
      if (mounted.current) setDevices(null);
      return;
    }
    let left: PairedDevice[] = current;
    let firstError: unknown;
    for (const device of current) {
      if (!reviewed.has(device.id)) continue;
      try {
        setSending(device.name);
        left = await connection.revokeDevice(device.id);
        if (mounted.current) setDevices(left);
      } catch (e) {
        // Already revoked from another tab/device: refresh and continue with the rest.
        if (reason(e).includes("n'est plus là")) {
          const fresh = await connection.devices().catch(() => undefined);
          if (fresh) {
            left = fresh;
            if (mounted.current) setDevices(left);
          }
          continue;
        }
        firstError ??= e;
      }
    }
    if (mounted.current) setDevices(left);
    setSending(undefined);
    load();
    if (firstError) throw firstError;
  };
  return (
    <PrefSection
      title="Appareils connectés"
      text="Ceux qui peuvent ouvrir MoonAgentic. Un appareil que tu ne reconnais pas ? Révoque-le."
      action={
        devices && devices.length > 1 ? (
          <button
            className="pfb press"
            onClick={() =>
              props.confirm({
                title: `Révoquer les ${devices.length} appareils ?`,
                text: "Ils devront être appairés à nouveau",
                action: "Tout révoquer",
                run: () => revokeAll(devices),
              })
            }
          >
            Révoquer tout
          </button>
        ) : undefined
      }
    >
      <div className="it ro pfr pvd">
        <span className="pvi">
          <I n={deviceIcon(here)} s={17} />
        </span>
        <span className="tx">
          <span className="pvn">
            {here}
            <span className="okp">Cet appareil</span>
          </span>
          {props.ready && (
            <small>{props.pairedDevice ? "Appairé" : "Avec le jeton de l'ordinateur"}</small>
          )}
        </span>
      </div>
      {error && (
        <PrefRow
          title={
            devices ? "Dernière liste connue · actualisation impossible" : "Appareils appairés"
          }
          text={<span className="mer">{error}</span>}
        >
          <button className="pfb press" onClick={load}>
            Réessayer
          </button>
        </PrefRow>
      )}
      {sending && <PrefRow title={`Retrait demandé · ${sending}`} text="En attente de l’hôte" />}
      {devices?.map((d) => (
        <div key={d.id} className="it ro pfr pvd">
          <span className="pvi">
            <I n={deviceIcon(d.name)} s={17} />
          </span>
          <span className="tx">
            {d.name}
            <small>{deviceLine(d, now)}</small>
            <details className="access-preview">
              <summary>
                {d.sessions ?? 0} session{(d.sessions ?? 0) > 1 ? "s" : ""} · Accès et expiration
              </summary>
              <small>
                Projets accessibles, hors verrouillage ·{" "}
                {props.projects
                  .filter((p) => !p.locked)
                  .map((p) => p.name)
                  .join(", ") || "Aucun"}
              </small>
              <small>
                {d.expiresAt ? `Expire le ${stamp(d.expiresAt)}` : "Sans expiration programmée"}.
                Les sessions devront être jumelées à nouveau après retrait.
              </small>
              <label>
                Échéance
                <select
                  aria-label={`Expiration de ${d.name}`}
                  value=""
                  onChange={(event) => {
                    const days = Number(event.target.value);
                    props.confirm({
                      title: days
                        ? days === 1
                          ? "Retirer l’accès dans 24 h ?"
                          : `Retirer l’accès dans ${days} jours ?`
                        : "Retirer la date d’expiration ?",
                      text: d.name,
                      action: "Confirmer",
                      run: async () => {
                        const list = await connection.setExpiry(
                          d.id,
                          days ? Date.now() + days * 86400000 : null,
                        );
                        revision.current++;
                        setDevices(list.devices);
                        setReports(list.revocations ?? []);
                        setError(null);
                      },
                    });
                  }}
                >
                  <option value="" disabled>
                    Choisir…
                  </option>
                  <option value="1">Dans 24 h</option>
                  <option value="7">Dans 7 jours</option>
                  <option value="30">Dans 30 jours</option>
                  {d.expiresAt && <option value="0">Sans expiration</option>}
                </select>
              </label>
            </details>
          </span>
          <span className="pfc">
            <button
              className="pfb press"
              aria-label={`Révoquer ${d.name}`}
              onClick={() =>
                props.confirm({
                  title: `Révoquer « ${d.name} » ?`,
                  text: "Il devra être appairé à nouveau",
                  action: "Révoquer",
                  run: async () => {
                    setSending(d.name);
                    try {
                      setDevices(await connection.revokeDevice(d.id));
                    } finally {
                      setSending(undefined);
                      load();
                    }
                  },
                })
              }
            >
              Révoquer
            </button>
          </span>
        </div>
      ))}
      {devices && reports.length > 0 && (
        <>
          <PrefRow
            title="Retraits des dix dernières minutes"
            text="Un reçu concerne le jeton et les brouillons de l’application. Les fichiers téléchargés restent sur l’appareil."
          >
            <button className="pfb press" onClick={load}>
              Actualiser
            </button>
          </PrefRow>
          {reports.map((r, i) => (
            <PrefRow
              key={i}
              title={`${r.name} · ${r.expired ? "Accès expiré" : "Accès retiré"}`}
              text={`${new Date(r.at).toLocaleTimeString(region())} · ${r.sessions} session${r.sessions > 1 ? "s" : ""} à renouveler. ${r.cleared ? `Effacement local signalé par ${r.cleared} sur ${r.sessions}.${r.cleared < r.sessions ? " Les autres sessions restent à vérifier." : ""}` : r.sessions ? "Effacement local non confirmé." : "Appareil hors ligne, effacement non confirmé."}`}
            />
          ))}
        </>
      )}
      {props.hermes?.connected && (
        <button
          className="it pfr pvd"
          onClick={() => navigate({ name: "settings", section: "hermes" }, { replace: true })}
        >
          <img className="pvi hav" src={HERMES_AVATAR} alt="" width={34} height={34} />
          <span className="tx">
            Hermes
            <small>
              Discord{props.hermes.lastSeen ? ` · vu ${seenAgo(props.hermes.lastSeen, now)}` : ""}
            </small>
          </span>
          <span className="rt">
            <I n="right" s={15} />
          </span>
        </button>
      )}
    </PrefSection>
  );
}

/** Where MoonAgentic answers right now, each address with how safe it is. */
function Exposure() {
  const [access, setAccess] = useState<RemoteAccess | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const load = useCallback(() => {
    setError(null);
    connection.remoteAccess().then(
      (found) => {
        if (mounted.current) setAccess(found);
      },
      (e: unknown) => {
        if (mounted.current) setError(reason(e));
      },
    );
  }, []);
  useEffect(load, [load]);
  const open = () => navigate({ name: "settings", section: "remote" }, { replace: true });
  return (
    <PrefSection
      title="Accès à distance"
      text="Là où MoonAgentic répond en ce moment."
      action={
        <button className="pfb press" onClick={open}>
          Accès distant
        </button>
      }
    >
      {!access && !error && <PrefRow title="Recherche des adresses…" />}
      {error && (
        <PrefRow title="Adresses" text={<span className="mer">{error}</span>}>
          <button className="pfb press" onClick={load}>
            Réessayer
          </button>
        </PrefRow>
      )}
      {access && !access.addresses.length && !access.exposed && (
        <PrefRow title="Cet ordinateur seulement" text={`127.0.0.1:${access.port}`}>
          <span className="okp">Fermé</span>
        </PrefRow>
      )}
      {access && !access.addresses.length && access.exposed && (
        <PrefRow
          title="Ouvert sur le réseau"
          text={`Écoute sur le port ${access.port} dès qu'un réseau est connecté`}
        >
          <span className="pvp warn">Ouvert</span>
        </PrefRow>
      )}
      {access?.addresses.map((address, i) => {
        const line = addressLine(address);
        return (
          <PrefRow
            key={`${address.kind}:${address.url}:${i}`}
            title={line.title}
            text={<span className="mono">{address.url}</span>}
          >
            <span className={line.tone === "ok" ? "okp" : `pvp ${line.tone}`}>{line.pill}</span>
          </PrefRow>
        );
      })}
    </PrefSection>
  );
}

/** Every discussion this device sees, as a ZIP of Markdown files. */
function ExportRow() {
  const threads = useSyncExternalStore(connection.subscribe, () => connection.getState().threads);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [review, setReview] = useState<{ files: ZipFile[]; source: string[]; ids: Set<string> }>();
  const available = !review || [...review.ids].every((id) => threads.some((t) => t.id === id));
  useEffect(() => {
    if (!available) setReview(undefined);
  }, [available]);
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const run = async () => {
    if (running.current || appLock.locked()) return;
    running.current = true;
    const shouldStop = () => !mounted.current || appLock.locked();
    try {
      const parts = await collect(shouldStop, (done, total) => {
        if (mounted.current) setProgress({ done, total });
      });
      if (!shouldStop() && parts.length > 1) {
        const decoder = new TextDecoder();
        const index = JSON.parse(decoder.decode(parts.at(-1)!.data)) as { id: string }[];
        setReview({
          files: parts,
          source: parts.slice(0, -1).map((f) => decoder.decode(f.data)),
          ids: new Set(index.map((row) => row.id)),
        });
      }
    } catch (e) {
      if (!(e instanceof ExportCancelled)) connection.notify(reason(e));
    } finally {
      running.current = false;
      if (mounted.current) setProgress(null);
    }
  };
  const count = threads.length;
  return (
    <>
      <PrefRow
        title="Exporter mes discussions"
        text={
          count
            ? `${count} ${count > 1 ? "fils" : "fil"}, chacun en Markdown, dans un ZIP`
            : "Aucun fil"
        }
      >
        <button className="pfb press" disabled={!!progress || !count} onClick={() => void run()}>
          <I n="dl" s={15} />
          {progress ? `${progress.done} / ${progress.total}` : "Exporter"}
        </button>
      </PrefRow>
      {review && available && (
        <ShareCheck
          dest="Archive ZIP sur cet appareil. Sans modification, les titres et les noms de projets figurent aussi dans l’index et les chemins. Si tu modifies une copie, tous les fichiers sont numérotés et leurs métadonnées retirées."
          source={review.source}
          label="Télécharger le ZIP"
          onClose={() => setReview(undefined)}
          onConfirm={(copies) => {
            const live = connection.getState();
            if (
              [...review.ids].every((id) =>
                live.threads.some(
                  (t) =>
                    t.id === id && live.projects.some((p) => p.id === t.projectId && !p.locked),
                ),
              )
            ) {
              downloadZip(
                archiveName(),
                copies === review.source ? zipParts(review.files) : reviewedArchive(copies),
              );
            }
            setReview(undefined);
          }}
        />
      )}
    </>
  );
}

/** Whether agents' pages may load the known libraries and fonts, for every device. */
function LibrariesRow() {
  const on = useSyncExternalStore(
    connection.subscribe,
    () => connection.getState().artifactLibraries,
  );
  return (
    <PrefRow title="Bibliothèques en ligne" text="Tailwind, jsDelivr, unpkg, Google Fonts">
      <Toggle
        label="Bibliothèques en ligne"
        on={on}
        onChange={(next) => connection.send({ type: "artifacts.setLibraries", on: next })}
      />
    </PrefRow>
  );
}

function Transfers() {
  const [usage, setUsage] = useState(sessionTotals);
  const prefs = useMediaPrefs();
  useEffect(() => {
    const period = setInterval(() => setUsage(sessionTotals()), 1500);
    return () => clearInterval(period);
  }, []);
  return (
    <PrefSection title={tr("transferTitle")} text={tr("transferAbout")}>
      <PrefRow title={tr("transferSaver")} text={tr("transferHelp")}>
        <Toggle
          label={tr("transferSaver")}
          on={prefs.save}
          onChange={(save) => changeMedia({ save })}
        />
      </PrefRow>
      {!prefs.save && (
        <PrefRow title={tr("transferAuto")}>
          <Toggle
            label={tr("transferAuto")}
            on={!prefs.manual}
            onChange={(on) => changeMedia({ manual: !on })}
          />
        </PrefRow>
      )}
      {!prefs.save && !prefs.manual && (
        <PrefRow title={tr("transferHeavy")} text={tr("transferPreview")}>
          <Toggle
            label={tr("transferHeavy")}
            on={prefs.large}
            onChange={(large) => changeMedia({ large })}
          />
        </PrefRow>
      )}
      <PrefRow
        title={tr("transferAmount")}
        text={tr("transferTotal", sizeLabel(usage.messages), sizeLabel(usage.media))}
      >
        <button
          className="b2 soft press"
          onClick={() => {
            resetTotals();
            setUsage(sessionTotals());
          }}
        >
          {tr("transferReset")}
        </button>
      </PrefRow>
    </PrefSection>
  );
}
export function Privacy(props: {
  projects: Project[];
  lockPin: boolean;
  hermes: HermesStatus | null;
}) {
  const [backup, openBackup] = useState(false);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const ready = useSyncExternalStore(connection.subscribe, () => connection.getState().ready);
  const pairedDevice = useSyncExternalStore(
    connection.subscribe,
    () => connection.getState().pairedDevice,
  );
  const owner = ready && !pairedDevice;
  return (
    <PrefPage text="Ce qui reste caché, qui peut entrer, et ce qui quitte ton ordinateur.">
      <Locking
        projects={props.projects}
        lockPin={props.lockPin}
        owner={owner}
        pairedDevice={pairedDevice}
      />
      <Devices
        projects={props.projects}
        hermes={props.hermes}
        ready={ready}
        pairedDevice={pairedDevice}
        confirm={setConfirm}
      />
      {owner && <Exposure />}
      <PrefSection
        title="Pages des agents"
        text="Ce qu'une page créée par un agent a le droit de charger sur Internet."
      >
        <LibrariesRow />
      </PrefSection>
      <Transfers />
      <PrefSection title="Données">
        <ExportRow />
        {owner && (
          <PrefRow
            title="Sauvegardes vérifiables"
            text="Inventaire, contrôle d’intégrité et simulation dans un profil de lecture distinct"
          >
            <button className="pfb press" onClick={() => openBackup(true)}>
              Sauvegardes
            </button>
          </PrefRow>
        )}
        {owner && backup && <Backups onClose={() => openBackup(false)} />}
        {owner && (
          <PrefRow
            title="Renouveler le jeton"
            text="Les autres fenêtres de l'ordinateur devront se reconnecter"
          >
            <button
              className="pfb red press"
              onClick={() =>
                setConfirm({
                  title: "Renouveler le jeton ?",
                  text: "Les autres fenêtres ouvertes avec l'ancien lien sont déconnectées. Les appareils appairés gardent leur accès.",
                  action: "Renouveler",
                  run: async () => void (await connection.renewToken()),
                })
              }
            >
              Renouveler
            </button>
          </PrefRow>
        )}
        {props.lockPin && owner && (
          <PrefRow
            title="Réinitialiser le code"
            text="Tes projets verrouillés redeviennent visibles"
          >
            <button
              className="pfb red press"
              onClick={() =>
                setConfirm({
                  title: "Réinitialiser le code ?",
                  text: "Tes projets verrouillés redeviennent visibles",
                  action: "Réinitialiser",
                  run: async () => {
                    await connection.request({ type: "lock.reset", requestId: newId() });
                  },
                })
              }
            >
              Réinitialiser
            </button>
          </PrefRow>
        )}
      </PrefSection>
      {confirm && <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />}
    </PrefPage>
  );
}
