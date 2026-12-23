import { settingsText, settingsCount } from "../i18n/messages/settings.ts";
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
      <PrefSection title={settingsText("lock")} text={settingsText("codeCreatedKeptComputer")}>
        <PrefRow title={tr("lockApp")} text={touch ? undefined : formatKey(keys.lock)}>
          <button className="pfb press" onClick={() => lockApp(props.lockPin)}>
            <I n="lock" s={15} />
            {settingsText("lock2")}
          </button>
        </PrefRow>
        <PrefRow title={settingsText("lockAfter")} text={settingsText("whenStopUsingDevice")}>
          <ChoiceRow
            title={settingsText("lockAfter")}
            value={after}
            shown={LOCK_AFTER.find((o) => o.value === after)?.label ?? tr("never")}
            choices={LOCK_AFTER.map((o) => ({ value: o.value, label: o.label }))}
            onPick={(value) => appLock.setAfter(value as LockAfter)}
            pill={{ muted: after === "never" }}
          />
        </PrefRow>
        <PrefRow
          title={settingsText("n6DigitCode")}
          text={
            props.pairedDevice
              ? settingsText("createdChangedComputer")
              : props.lockPin
                ? undefined
                : settingsText("noCode")
          }
        >
          {props.lockPin && <span className="okp">{settingsText("set")}</span>}
          {props.owner && (
            <button
              className="pfb press"
              aria-label={props.lockPin ? settingsText("changeCode") : settingsText("setCode")}
              onClick={() => lockSheet.open(props.lockPin ? { kind: "change" } : { kind: "set" })}
            >
              {props.lockPin ? tr("change") : settingsText("set2")}
            </button>
          )}
        </PrefRow>
      </PrefSection>
      {projects.length > 0 && (
        <PrefSection
          title={settingsText("lockedProjects")}
          text={settingsText("hiddenEverywhereUntilCodeEntered")}
        >
          {projects.map((p) => (
            <PrefRow key={p.id} title={p.name}>
              <Toggle
                label={p.locked ? settingsText("unlock", p.name) : settingsText("lock3", p.name)}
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
      title={settingsText("connectedDevices")}
      text={settingsText("thoseCanOpenMoonagenticDont")}
      action={
        devices && devices.length > 1 ? (
          <button
            className="pfb press"
            onClick={() =>
              props.confirm({
                title: settingsText("revokeAllDevices", devices.length),
                text: settingsText("theyWillHavePairedAgain"),
                action: settingsText("revokeAll"),
                run: () => revokeAll(devices),
              })
            }
          >
            {settingsText("revokeAll2")}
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
            <span className="okp">{tr("thisDevice")}</span>
          </span>
          {props.ready && (
            <small>
              {props.pairedDevice ? settingsText("paired") : settingsText("computersToken")}
            </small>
          )}
        </span>
      </div>
      {error && (
        <PrefRow
          title={
            devices ? settingsText("lastKnownListCouldntRefresh") : settingsText("pairedDevices")
          }
          text={<span className="mer">{error}</span>}
        >
          <button className="pfb press" onClick={load}>
            {tr("retry")}
          </button>
        </PrefRow>
      )}
      {sending && (
        <PrefRow
          title={settingsText("removalRequested", sending)}
          text={settingsText("waitingHost")}
        />
      )}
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
                {settingsCount("sessionAccessExpiry", d.sessions ?? 0, d.sessions ?? 0)}
              </summary>
              <small>
                {settingsText(
                  "accessibleProjectsLockedOnesAside",
                  props.projects
                    .filter((p) => !p.locked)
                    .map((p) => p.name)
                    .join(", ") || tr("none"),
                )}
              </small>
              <small>
                {settingsText(
                  "sessionsWillHavePairedAgain",
                  d.expiresAt
                    ? settingsText("expires", stamp(d.expiresAt))
                    : settingsText("noPlannedExpiry"),
                )}
              </small>
              <label>
                {settingsText("expiry")}
                <select
                  aria-label={settingsText("expiry2", d.name)}
                  value=""
                  onChange={(event) => {
                    const days = Number(event.target.value);
                    props.confirm({
                      title: days
                        ? days === 1
                          ? settingsText("removeAccess24H")
                          : settingsText("removeAccessDays", days)
                        : settingsText("removeExpiryDate"),
                      text: d.name,
                      action: settingsText("confirm"),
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
                    {settingsText("choose2")}
                  </option>
                  <option value="1">{settingsText("n24H")}</option>
                  <option value="7">{settingsText("n7Days")}</option>
                  <option value="30">{settingsText("n30Days")}</option>
                  {d.expiresAt && <option value="0">{settingsText("noExpiry")}</option>}
                </select>
              </label>
            </details>
          </span>
          <span className="pfc">
            <button
              className="pfb press"
              aria-label={settingsText("revoke", d.name)}
              onClick={() =>
                props.confirm({
                  title: settingsText("revoke2", d.name),
                  text: settingsText("willHavePairedAgain"),
                  action: settingsText("revoke3"),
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
              {settingsText("revoke3")}
            </button>
          </span>
        </div>
      ))}
      {devices && reports.length > 0 && (
        <>
          <PrefRow
            title={settingsText("removalsLastTenMinutes")}
            text={settingsText("receiptCoversAppsTokenDrafts")}
          >
            <button className="pfb press" onClick={load}>
              {tr("refresh")}
            </button>
          </PrefRow>
          {reports.map((r, i) => (
            <PrefRow
              key={i}
              title={`${r.name} · ${r.expired ? settingsText("accessExpired") : settingsText("accessRemoved")}`}
              text={settingsCount(
                "sessionsRenew",
                r.sessions,
                new Date(r.at).toLocaleTimeString(region()),
                r.sessions,
                r.cleared
                  ? settingsText(
                      "localErasureReported",
                      r.cleared,
                      r.sessions,
                      r.cleared < r.sessions ? settingsText("otherSessionsStillHaveChecked") : "",
                    )
                  : r.sessions
                    ? settingsText("localErasureNotConfirmed")
                    : settingsText("deviceOfflineErasureNotConfirmed"),
              )}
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
              Discord
              {props.hermes.lastSeen
                ? settingsText("seenSuffix", seenAgo(props.hermes.lastSeen, now))
                : ""}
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
      title={settingsText("remoteAccess")}
      text={settingsText("whereMoonagenticAnswersRightNow")}
      action={
        <button className="pfb press" onClick={open}>
          {tr("remote")}
        </button>
      }
    >
      {!access && !error && <PrefRow title={settingsText("lookingAddresses")} />}
      {error && (
        <PrefRow title={settingsText("addresses")} text={<span className="mer">{error}</span>}>
          <button className="pfb press" onClick={load}>
            {tr("retry")}
          </button>
        </PrefRow>
      )}
      {access && !access.addresses.length && !access.exposed && (
        <PrefRow title={settingsText("computerOnly")} text={`127.0.0.1:${access.port}`}>
          <span className="okp">{settingsText("closed")}</span>
        </PrefRow>
      )}
      {access && !access.addresses.length && access.exposed && (
        <PrefRow
          title={settingsText("openNetwork")}
          text={settingsText("listensPortSoonNetworkConnected", access.port)}
        >
          <span className="pvp warn">{settingsText("open")}</span>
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
        title={settingsText("exportMyConversations")}
        text={count ? settingsCount("threadsEachMarkdownZip", count, count) : tr("noThreads")}
      >
        <button className="pfb press" disabled={!!progress || !count} onClick={() => void run()}>
          <I n="dl" s={15} />
          {progress ? `${progress.done} / ${progress.total}` : settingsText("export")}
        </button>
      </PrefRow>
      {review && available && (
        <ShareCheck
          dest={settingsText("zipArchiveDeviceIfNothing")}
          source={review.source}
          label={settingsText("downloadZip")}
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
    <PrefRow title={settingsText("onlineLibraries")} text="Tailwind, jsDelivr, unpkg, Google Fonts">
      <Toggle
        label={settingsText("onlineLibraries")}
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
    <PrefPage text={settingsText("whatStaysHiddenWhoCan")}>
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
        title={settingsText("agentsPages")}
        text={settingsText("whatPageCreatedAgentMay")}
      >
        <LibrariesRow />
      </PrefSection>
      <Transfers />
      <PrefSection title={settingsText("data")}>
        <ExportRow />
        {owner && (
          <PrefRow
            title={settingsText("verifiableBackups")}
            text={settingsText("inventoryIntegrityCheckSimulationSeparate")}
          >
            <button className="pfb press" onClick={() => openBackup(true)}>
              {settingsText("backups")}
            </button>
          </PrefRow>
        )}
        {owner && backup && <Backups onClose={() => openBackup(false)} />}
        {owner && (
          <PrefRow
            title={settingsText("renewToken")}
            text={settingsText("computersOtherWindowsWillHave")}
          >
            <button
              className="pfb red press"
              onClick={() =>
                setConfirm({
                  title: settingsText("renewToken2"),
                  text: settingsText("otherWindowsOpenedOldLink"),
                  action: settingsText("renew"),
                  run: async () => void (await connection.renewToken()),
                })
              }
            >
              {settingsText("renew")}
            </button>
          </PrefRow>
        )}
        {props.lockPin && owner && (
          <PrefRow
            title={settingsText("resetCode")}
            text={settingsText("lockedProjectsBecomeVisibleAgain")}
          >
            <button
              className="pfb red press"
              onClick={() =>
                setConfirm({
                  title: settingsText("resetCode2"),
                  text: settingsText("lockedProjectsBecomeVisibleAgain"),
                  action: settingsText("reset"),
                  run: async () => {
                    await connection.request({ type: "lock.reset", requestId: newId() });
                  },
                })
              }
            >
              {settingsText("reset")}
            </button>
          </PrefRow>
        )}
      </PrefSection>
      {confirm && <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />}
    </PrefPage>
  );
}
