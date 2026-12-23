import { backupText } from "../i18n/messages/backup.ts";
import { tr } from "../i18n/text.ts";
import { stamp } from "../i18n/locale.ts";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { appLock } from "../app-lock.ts";
import { connection } from "../connection.ts";
import { archiveName, downloadZip } from "../data-export.ts";
import ShareCheck from "../sharing/ShareCheck.tsx";
import { readTheme } from "../theme.ts";
import { Sheet } from "../v2/Sheet.tsx";
import {
  type Edition,
  type Library,
  type Profile,
  inspectBackup,
  makeBackup,
  numbered,
  simulate,
} from "./archive.ts";
import { collect } from "./collect.ts";
import {
  type Header,
  listProfiles,
  openProfile,
  removeProfile,
  commitProfile,
} from "./profiles.ts";
import { ImportPlan, Passphrase, ProfileText } from "./ReadProfile.tsx";
import { MAX_ARCHIVE } from "./zip.ts";
interface Release {
  source: string[];
  groups: number[];
  ids: Set<string>;
  version: Edition;
}
function accessible(ids?: Set<string>) {
  const s = connection.getState();
  if (appLock.locked() || s.status !== "open" || !s.ready || s.pairedDevice) return false;
  if (!ids) return true;
  const allowed = new Set(s.projects.filter((p) => !p.locked).map((p) => p.id));
  const visible = new Set(s.threads.filter((t) => allowed.has(t.projectId)).map((t) => t.id));
  return [...ids].every((id) => visible.has(id));
}
export function Backups({ onClose }: { onClose: () => void }) {
  const state = useSyncExternalStore(connection.subscribe, connection.getState);
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  const [version, choose] = useState<Edition>(1);
  const [review, setReview] = useState<Release>();
  const [file, pick] = useState<File>();
  const [library, load] = useState<Library>();
  const [profile, read] = useState<Profile>();
  const [expected, compare] = useState("");
  const [phrase, set] = useState("");
  const [rows, list] = useState<Header[]>([]);
  const [id, select] = useState("");
  const [deleting, confirm] = useState(false);
  const [notice, inform] = useState("");
  const [progress, report] = useState("");
  const [issue, warn] = useState("");
  const active = useRef<AbortController | undefined>(undefined);
  const mounted = useRef(true);
  const busy = !!progress;
  const available = accessible(review?.ids);
  const refresh = async () => {
    const all = await listProfiles();
    if (mounted.current) {
      list(all);
      select(all[0]?.id ?? "");
      confirm(false);
    }
  };
  useEffect(() => {
    mounted.current = true;
    void refresh().catch(() => {
      if (mounted.current) warn(backupText("copiesDeviceCantShown"));
    });
    return () => {
      mounted.current = false;
      active.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (locked || !available) {
      active.current?.abort();
      onClose();
    }
  }, [locked, available, onClose]);
  const task = async (label: string, action: (signal: AbortSignal) => Promise<void>) => {
    if (active.current || !accessible()) return;
    const ctl = new AbortController();
    active.current = ctl;
    report(label);
    inform("");
    warn("");
    try {
      await action(ctl.signal);
    } catch (e) {
      if (mounted.current) {
        if (ctl.signal.aborted) inform(backupText("operationCancelledOriginalsUntouched"));
        else warn(e instanceof Error ? e.message : backupText("storageUnavailable"));
      }
    } finally {
      active.current = undefined;
      if (mounted.current) report("");
    }
  };
  const prepare = () =>
    task(tr("preparing"), async (signal) => {
      const parts = await collect(
        () => signal.aborted || !accessible(),
        (done, total) => report(backupText("preparing", done, total)),
      );
      signal.throwIfAborted();
      const decoder = new TextDecoder();
      const items = JSON.parse(decoder.decode(parts.at(-1)!.data)) as { id: string }[];
      if (!items.length) throw Error(backupText("noThreadAvailable"));
      const data = numbered(
        items.map(({ id }, i) => {
          const thread = connection.getState().threads.find((t) => t.id === id);
          if (!thread) throw Error(backupText("threadNoLongerAvailable"));
          return { projectId: thread.projectId, text: decoder.decode(parts[i]!.data) };
        }),
        connection.getToken(),
      );
      setReview({
        source: data.map((d) => d.text),
        groups: data.map((d) => d.group),
        ids: new Set(items.map((t) => t.id)),
        version,
      });
    });
  const download = (r: Release, texts: string[]) => {
    setReview(undefined);
    void task(backupText("computingFingerprints"), async (signal) => {
      const { bytes, digest } = await makeBackup(
        texts.map((text, i) => ({ text, group: r.groups[i] })),
        r.version,
        readTheme(),
        signal,
        connection.getToken(),
      );
      signal.throwIfAborted();
      if (!accessible(r.ids)) throw Error(backupText("projectLockedThreadNoLonger"));
      downloadZip("sauvegarde-v" + r.version + "-" + archiveName(), bytes);
      inform(backupText("keepSha256FingerprintSeparately") + digest);
    });
  };
  const checkFile = async (signal: AbortSignal, hash: string) => {
    if (!file || file.size > MAX_ARCHIVE) throw Error(backupText("chooseMoonagenticZip64Mib"));
    const bytes = new Uint8Array(await file.arrayBuffer());
    return inspectBackup(
      bytes,
      signal,
      (n, total) => report(backupText("checking", n, total)),
      hash,
    );
  };
  const submit = (plan: Profile, secret: string) =>
    void task(backupText("checkingAgain"), async (signal) => {
      const checked = await checkFile(signal, plan.library.digest);
      const ready = () =>
        accessible() &&
        simulate(
          checked,
          plan.links,
          connection.getState().projects,
          plan.useAppearance,
          readTheme(),
        ).ready;
      if (!ready()) throw Error(backupText("referenceNoLongerAvailableCheck"));
      signal.throwIfAborted();
      report(backupText("encryptingProfile"));
      const current = { ...plan, library: checked };
      const entry = await commitProfile(current, secret, signal, ready);
      if (!mounted.current) return;
      list((rows) => [entry, ...rows]);
      select(entry.id);
      read(current);
      load(undefined);
      pick(undefined);
      compare("");
      inform(backupText("copyImportedIntoSeparateProfile"));
    });
  const reset = () => {
    read(undefined);
    load(undefined);
    pick(undefined);
    compare("");
    set("");
    warn("");
    inform("");
    confirm(false);
  };
  if (!available || locked) return null;
  if (review)
    return (
      <ShareCheck
        title={backupText("reviewBackup")}
        source={review.source}
        dest={backupText("localZipNotEncryptedFiles")}
        label={backupText("createVerifiableZip")}
        onClose={() => setReview(undefined)}
        onConfirm={(texts) => download(review, texts)}
      />
    );
  return (
    <Sheet
      open
      tall
      onClose={() => {
        active.current?.abort();
        onClose();
      }}
      title={backupText("backups")}
    >
      <div className="detail-page" style={{ overflowWrap: "anywhere" }}>
        {notice && <p role="status">{notice}</p>}
        {issue && <p role="alert">{issue}</p>}
        {busy && (
          <section className="detail-card">
            <div role="status">{progress}</div>
            <button className="b2 soft press" onClick={() => active.current?.abort()}>
              {backupText("cancelOperation")}
            </button>
          </section>
        )}
        {!profile && !library && (
          <>
            <section className="detail-card">
              <h4>{backupText("createArchive")}</h4>
              <p>{backupText("accessibleThreadsCopiedMarkdownProject")}</p>
              <label>
                {backupText("backupContents")}
                <select
                  disabled={busy}
                  value={version}
                  onChange={(e) => choose(Number(e.target.value) as Edition)}
                >
                  <option value="1">{backupText("v1ConversationsOnly")}</option>
                  <option value="2">{backupText("v2ConversationsAnonymousProjectGroups")}</option>
                  <option value="3">{backupText("v3ConversationsGroupsTheme")}</option>
                </select>
              </label>
              <button
                className="b2 soft press"
                disabled={busy || !state.threads.length}
                onClick={() => void prepare()}
              >
                {backupText("prepareBackup")}
              </button>
            </section>
            <section className="detail-card">
              <h4>{backupText("verifyRestore")}</h4>
              <p>{backupText("chooseMoonagenticZipHasNot")}</p>
              <label>
                {backupText("zipVerify")}
                <input
                  type="file"
                  accept=".zip,application/zip"
                  disabled={busy}
                  onChange={(e) => {
                    pick(e.target.files?.[0]);
                    warn("");
                    inform("");
                  }}
                />
              </label>
              <label>
                {backupText("referenceSha256FingerprintOptional")}
                <input
                  type="text"
                  disabled={busy}
                  maxLength={70}
                  value={expected}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => compare(e.target.value)}
                />
              </label>
              <button
                className="b2 ink press"
                disabled={!file || busy}
                onClick={() =>
                  void task(backupText("readingInventory"), async (signal) => {
                    const restored = await checkFile(signal, expected);
                    signal.throwIfAborted();
                    load(restored);
                  })
                }
              >
                {backupText("verifyOpenReadOnly")}
              </button>
            </section>
            {rows.length > 0 && (
              <section className="detail-card">
                <h4>{backupText("readingProfilesDevice")}</h4>
                <label>
                  {backupText("encryptedProfile")}
                  <select
                    value={id}
                    disabled={busy}
                    onChange={(e) => {
                      select(e.target.value);
                      confirm(false);
                      set("");
                    }}
                  >
                    {rows.map((h, i) => (
                      <option key={h.id} value={h.id}>
                        {stamp(h.at)} · {rows.length - i}
                      </option>
                    ))}
                  </select>
                </label>
                <Passphrase phrase={phrase} set={set} />
                <div className="detail-actions">
                  <button
                    className="b2 soft press"
                    disabled={busy || !phrase}
                    onClick={() =>
                      void task(backupText("opening"), async (signal) => {
                        const found = await openProfile(id, phrase);
                        signal.throwIfAborted();
                        set("");
                        read(found);
                      })
                    }
                  >
                    {backupText("readProfile")}
                  </button>
                  {!deleting ? (
                    <button className="b2 soft press" disabled={busy} onClick={() => confirm(true)}>
                      {backupText("deleteProfile")}
                    </button>
                  ) : (
                    <>
                      <button
                        className="b2 soft press"
                        disabled={busy}
                        onClick={() => confirm(false)}
                      >
                        {backupText("keepProfile")}
                      </button>
                      <button
                        className="b2 ink press"
                        disabled={busy}
                        onClick={() => {
                          void task(backupText("deleting"), async (signal) => {
                            await removeProfile(id, signal);
                            set("");
                            await refresh();
                            inform(backupText("localProfileDeleted"));
                          });
                        }}
                      >
                        {backupText("confirmLocalDeletion")}
                      </button>
                    </>
                  )}
                </div>
              </section>
            )}
          </>
        )}
        {profile && (
          <ProfileText library={profile.library} profile={profile} projects={state.projects} />
        )}
        {library && (
          <>
            <ProfileText library={library} projects={state.projects} />
            <ImportPlan library={library} projects={state.projects} busy={busy} submit={submit} />
          </>
        )}
        {(profile || library) && (
          <button className="b2 soft press" disabled={busy} onClick={reset}>
            {profile ? backupText("closeProfile") : backupText("cancelRestore")}
          </button>
        )}
      </div>
    </Sheet>
  );
}
