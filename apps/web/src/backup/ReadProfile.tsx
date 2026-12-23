import { backupText, backupCount } from "../i18n/messages/backup.ts";
import { tr } from "../i18n/text.ts";
import type { Project } from "@moonagentic/protocol";
import { useState } from "react";
import { readTheme } from "../theme.ts";
import { type Library, type Profile, groupsOf, simulate } from "./archive.ts";

export function ProfileText({
  library,
  profile,
  projects,
}: {
  library: Library;
  profile?: Profile;
  projects: Project[];
}) {
  const [index, show] = useState(0);
  const copy = library.copies[index]!;
  const count = library.copies.length;
  const current = profile && copy.group && profile.links[copy.group];
  const reference = current
    ? projects.find((p) => p.id === current && !p.locked && !p.archived)?.name
    : undefined;
  const theme = profile?.useAppearance ? library.theme : undefined;
  const color =
    theme === "dark"
      ? { background: "#171719", color: "#f5f5f5" }
      : theme === "light"
        ? { background: "#fff", color: "#202024" }
        : undefined;
  return (
    <section className="detail-card">
      <h4>{backupCount("readOnlyThreads", count, count)}</h4>
      <p>
        {library.version
          ? backupText("formatSha256FingerprintsVerified", library.version)
          : backupText("oldExportCrcOnlyCan")}
      </p>
      <p>
        {backupText(
          "agentSessionsAttachmentsPermissionsKeys",
          library.version >= 2
            ? backupText("projectGroupsIncluded")
            : backupText("noProjectReferences"),
          library.theme ? backupText("themeIncluded") : backupText("noSettings"),
        )}
      </p>
      <details>
        <summary>{backupText("zipFileFingerprint")}</summary>
        <code style={{ overflowWrap: "anywhere" }}>{library.digest}</code>
      </details>
      {count > 1 && (
        <label>
          {backupText("savedConversation")}
          <select value={index} onChange={(e) => show(Number(e.target.value))}>
            {library.copies.map((c, i) => (
              <option value={i} key={i}>
                {backupText("thread", i + 1, c.group ? backupText("group") + c.group : "")}
              </option>
            ))}
          </select>
        </label>
      )}
      {copy.group && (
        <strong>
          {backupText(
            "group2",
            copy.group,
            current ? " · " + (reference ?? backupText("projectUnavailable")) : "",
          )}
        </strong>
      )}
      <pre
        tabIndex={0}
        aria-label={backupText("readOnlyContent")}
        style={{
          ...color,
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          maxHeight: "35dvh",
          overflow: "auto",
          padding: 10,
          borderRadius: 8,
        }}
      >
        {copy.text}
      </pre>
    </section>
  );
}

export function Passphrase({
  phrase,
  set,
  creating = false,
}: {
  phrase: string;
  set: (p: string) => void;
  creating?: boolean;
}) {
  return (
    <label>
      {backupText("readingPassphrase", creating ? backupText("n12CharactersMinimum") : "")}
      <input
        type="password"
        autoComplete={creating ? "new-password" : "off"}
        maxLength={256}
        value={phrase}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );
}

export function ImportPlan({
  library,
  projects,
  busy,
  submit,
}: {
  library: Library;
  projects: Project[];
  busy: boolean;
  submit: (p: Profile, phrase: string) => void;
}) {
  const [links, link] = useState<Record<string, string>>({});
  const [useAppearance, choose] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [phrase, set] = useState("");
  const [group, select] = useState(groupsOf(library)[0]);
  const result = simulate(library, links, projects, useAppearance, readTheme());
  const groups = groupsOf(library);
  if (!library.version) return null;
  return (
    <section className="detail-card">
      <h4>{backupText("prepareNewProfile")}</h4>
      <p>{backupText("referencesLocalBookmarksTheyAdd")}</p>
      {group !== undefined && (
        <>
          <label>
            {backupText("groupLink")}
            <select value={group} disabled={busy} onChange={(e) => select(Number(e.target.value))}>
              {groups.map((g) => (
                <option key={g} value={g}>
                  {backupText("group2", g, links[g] ? backupText("linked") : "")}
                </option>
              ))}
            </select>
          </label>
          <label>
            {backupText("referenceComputer")}
            <select
              value={links[group] ?? ""}
              disabled={busy}
              onChange={(e) => {
                link({ ...links, [group]: e.target.value });
                setReviewed(false);
              }}
            >
              <option value="">{tr("noneFeminine")}</option>
              {projects
                .filter((p) => !p.locked && !p.archived)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
          </label>
        </>
      )}
      {library.theme && (
        <label className="check-line">
          <input
            type="checkbox"
            checked={useAppearance}
            disabled={busy}
            onChange={(e) => {
              choose(e.target.checked);
              setReviewed(false);
            }}
          />
          {backupText(
            "applyThemeCopy",
            library.theme === "dark"
              ? backupText("dark")
              : library.theme === "light"
                ? backupText("light")
                : backupText("system"),
          )}
        </label>
      )}
      <button className="b2 soft press" disabled={busy} onClick={() => setReviewed(true)}>
        {backupText("simulateImport")}
      </button>
      {reviewed && (
        <>
          <div role="status">
            <strong>
              {backupCount("simulationThreadsAddEmptyProfile", result.count, result.count)}
            </strong>
            <p>
              {backupText(
                "unlinkedGroupsDestinationConflictsUnavailable",
                result.unbound,
                result.clashes,
                result.missing,
              )}
            </p>
            {!!result.clashes && <p>{backupText("chooseDifferentProjectEachLinked")}</p>}
            {result.themeConflict && <p>{backupText("themeDifferentAppsCurrentSetting")}</p>}
            <p>{backupText("noOriginalReplacedNoCall")}</p>
          </div>
          {result.ready && (
            <>
              <p>{backupText("copyStaysEncryptedBrowsersStorage")}</p>
              <Passphrase phrase={phrase} set={set} creating />
              <button
                className="b2 ink press"
                disabled={busy || phrase.trim().length < 12}
                onClick={() => submit({ library, links, useAppearance }, phrase)}
              >
                {backupText("importIntoEmptyProfile")}
              </button>
            </>
          )}
        </>
      )}
    </section>
  );
}
