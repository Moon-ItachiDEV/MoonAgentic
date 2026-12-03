// Réglages › Confidentialité: what /lock hides, the devices that can open MoonAgentic, the
// addresses it answers at, what the agents' pages may load from the internet, and the
// discussions taken out of it. Every line is what the server or this device says right now.
import type { HermesStatus, PairedDevice, Project, RemoteAccess } from "@moonagentic/protocol";
import { useEffect, useState, useSyncExternalStore } from "react";
import { appLock, LOCK_AFTER, type LockAfter } from "../app-lock.ts";
import { connection, newId } from "../connection.ts";
import { archiveName, downloadZip, exportArchive } from "../data-export.ts";
import { isDiscussionsProject } from "../default-models.ts";
import { HERMES_AVATAR } from "../hermes.ts";
import { lockSheet, toggleLock } from "../lock.ts";
import { addressLine, deviceIcon, deviceLine, isHandheld } from "../privacy.ts";
import { deviceName, seenAgo } from "../remote.ts";
import { navigate } from "../router.ts";
import { ChoiceRow } from "../v2/ChoiceRow.tsx";
import { I } from "../v2/I.tsx";
import { PrefPage, PrefRow, PrefSection } from "../v2/Pref.tsx";
import { MAX_PAGE_ITEMS } from "@moonagentic/protocol";
import { lockApp } from "./AppLock.tsx";
import { type Confirmation, ConfirmDialog } from "./ConfirmDialog.tsx";
import { Toggle } from "./Settings.tsx";

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** /lock: locking this device now or after a while, the code, and the projects it hides. */
function Locking(props: { projects: Project[]; lockPin: boolean; pairedDevice: boolean }) {
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  // A phone or a tablet has no keyboard shortcut to show.
  const touch = isHandheld(deviceName(navigator.userAgent));
  const after = useSyncExternalStore(appLock.subscribe, appLock.after);
  const projects = props.projects.filter((p) => !isDiscussionsProject(p));
  return (
    <>
      <PrefSection title="Verrouillage" text="Ton code se crée et se garde sur l'ordinateur.">
        <PrefRow title="Verrouiller l'app" text={touch ? undefined : mac ? "⌘ ⇧ L" : "Ctrl Maj L"}>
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
          {!props.pairedDevice && (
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
  hermes: HermesStatus | null;
  pairedDevice: boolean;
  confirm: (confirm: Confirmation) => void;
}) {
  // `null` on a paired device, which cannot see or change the others.
  const [devices, setDevices] = useState<PairedDevice[] | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const now = Date.now();
  useEffect(() => {
    connection.devices().then(setDevices, (e: unknown) => setError(reason(e)));
  }, []);
  const here = deviceName(navigator.userAgent);
  const revokeAll = async (list: PairedDevice[]) => {
    let left: PairedDevice[] = list;
    for (const device of list) left = await connection.revokeDevice(device.id);
    setDevices(left);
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
          <small>{props.pairedDevice ? "Appairé" : "Avec le jeton de l'ordinateur"}</small>
        </span>
      </div>
      {error && devices === undefined && (
        <PrefRow title="Appareils appairés" text={<span className="mer">{error}</span>} />
      )}
      {devices?.map((d) => (
        <div key={d.id} className="it ro pfr pvd">
          <span className="pvi">
            <I n={deviceIcon(d.name)} s={17} />
          </span>
          <span className="tx">
            {d.name}
            <small>{deviceLine(d, now)}</small>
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
                  run: async () => setDevices(await connection.revokeDevice(d.id)),
                })
              }
            >
              Révoquer
            </button>
          </span>
        </div>
      ))}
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
  useEffect(() => {
    connection.remoteAccess().then(setAccess, (e: unknown) => setError(reason(e)));
  }, []);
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
      {error && <PrefRow title="Adresses" text={<span className="mer">{error}</span>} />}
      {access && !access.addresses.length && (
        <PrefRow title="Cet ordinateur seulement" text={`127.0.0.1:${access.port}`}>
          <span className="okp">Fermé</span>
        </PrefRow>
      )}
      {access?.addresses.map((address) => {
        const line = addressLine(address);
        return (
          <PrefRow
            key={address.url}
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
  const run = async () => {
    const state = connection.getState();
    try {
      const data = await exportArchive({
        threads: state.threads,
        projects: state.projects,
        agents: state.agents,
        page: async (threadId, before) => {
          const page = await connection.ask({
            type: "thread.page",
            requestId: newId(),
            threadId,
            before,
            size: MAX_PAGE_ITEMS,
            apart: true,
          });
          return { items: page.items, first: page.first, earlier: page.earlier };
        },
        onProgress: (done, total) => setProgress({ done, total }),
      });
      downloadZip(archiveName(), data);
    } catch (e) {
      connection.notify(reason(e));
    } finally {
      setProgress(null);
    }
  };
  const count = threads.length;
  return (
    <PrefRow
      title="Exporter mes discussions"
      text={
        count
          ? `${count} ${count > 1 ? "fils" : "fil"}, chacun en Markdown, dans un ZIP`
          : "Aucun fil"
      }
    >
      <button
        className="pfb press"
        disabled={!!progress || !count}
        aria-live="polite"
        onClick={() => void run()}
      >
        <I n="dl" s={15} />
        {progress ? `${progress.done} / ${progress.total}` : "Exporter"}
      </button>
    </PrefRow>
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

export function Privacy(props: {
  projects: Project[];
  lockPin: boolean;
  hermes: HermesStatus | null;
}) {
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const pairedDevice = useSyncExternalStore(
    connection.subscribe,
    () => connection.getState().pairedDevice,
  );
  return (
    <PrefPage text="Ce qui reste caché, qui peut entrer, et ce qui quitte ton ordinateur.">
      <Locking projects={props.projects} lockPin={props.lockPin} pairedDevice={pairedDevice} />
      <Devices hermes={props.hermes} pairedDevice={pairedDevice} confirm={setConfirm} />
      {!pairedDevice && <Exposure />}
      <PrefSection
        title="Pages des agents"
        text="Ce qu'une page créée par un agent a le droit de charger sur Internet."
      >
        <LibrariesRow />
      </PrefSection>
      <PrefSection title="Données">
        <ExportRow />
        {!pairedDevice && (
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
        {props.lockPin && !pairedDevice && (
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
