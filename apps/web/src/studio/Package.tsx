import { studioText } from "../i18n/messages/studio.ts";
import { tr } from "../i18n/text.ts";
import { useState } from "react";
import { downloadZip, zipParts } from "../data-export.ts";
import type { Board } from "./board.ts";
import { type Package, type Extra, type Picked, buildPackage } from "./package.ts";
import { renderImage } from "./render.ts";
export function PackageBuilder({ board }: { board: Board }) {
  const [chosen, setChosen] = useState(new Set<string>());
  const [titles, rename] = useState(new Map<string, string>());
  const [extras, setExtras] = useState<Extra[]>([]);
  const [built, setBuilt] = useState<Package>();
  const [error, setError] = useState(""),
    [working, setWorking] = useState(false);
  function choose(id: string, on: boolean) {
    const next = new Set(chosen);
    if (on) next.add(id);
    else next.delete(id);
    setChosen(next);
    setBuilt(undefined);
  }
  async function run(work: () => Promise<void>) {
    setWorking(true);
    setError("");
    setBuilt(undefined);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : studioText("preparationError"));
    } finally {
      setWorking(false);
    }
  }
  async function build() {
    const picks: Picked[] = board.frames
      .filter((f) => chosen.has(f.id))
      .map((f) => ({
        frame: f,
        title: titles.get(f.id) ?? "",
        notes: board.pins
          .filter((p) => p.frame === f.id && chosen.has(p.id))
          .map((p) => `(${p.area.x}, ${p.area.y}) ${p.area.width} × ${p.area.height} · ${p.note}`),
        decisions: board.trials.flatMap((t) =>
          t.decision?.frame === f.id && chosen.has(t.id) ? [t.decision.note] : [],
        ),
      }));
    setBuilt(await buildPackage(picks, extras));
  }
  return (
    <>
      <p>{studioText("standaloneLocalFolderWithoutOriginal")}</p>
      {board.frames.map((f) => (
        <article key={f.id} className="detail-card">
          <label className="check-line">
            <input
              disabled={working}
              type="checkbox"
              checked={chosen.has(f.id)}
              onChange={(e) => choose(f.id, e.target.checked)}
            />
            {f.name} · {f.version} · {f.digest.slice(0, 8)}
          </label>
          {chosen.has(f.id) && (
            <>
              <label>
                {studioText("publicTitle")}
                <input
                  disabled={working}
                  value={titles.get(f.id) ?? ""}
                  maxLength={140}
                  placeholder={studioText("numberedView")}
                  onChange={(e) => {
                    setBuilt(undefined);
                    rename(new Map(titles).set(f.id, e.target.value));
                  }}
                />
              </label>
              {board.pins
                .filter((p) => p.frame === f.id)
                .map((p) => (
                  <label key={p.id} className="check-line">
                    <input
                      type="checkbox"
                      checked={chosen.has(p.id)}
                      disabled={working}
                      onChange={(e) => choose(p.id, e.target.checked)}
                    />
                    {studioText("comment2", p.note)}
                  </label>
                ))}
              {board.trials
                .filter((t) => t.decision?.frame === f.id)
                .map((t) => (
                  <label key={t.id} className="check-line">
                    <input
                      type="checkbox"
                      checked={chosen.has(t.id)}
                      disabled={working}
                      onChange={(e) => choose(t.id, e.target.checked)}
                    />
                    {studioText("decision", t.decision!.note)}
                  </label>
                ))}
            </>
          )}
        </article>
      ))}
      <label>
        {studioText("addLocalAttachmentImagePlain")}
        <input
          type="file"
          accept=".txt,image/png,image/jpeg,image/webp"
          disabled={working || extras.length >= 12}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            void run(async () => {
              let item: Extra;
              if (file.name.toLowerCase().endsWith(".txt") && file.size <= 100000) {
                const text = await file.text();
                if (text.includes("\u0000")) throw Error(studioText("textFileCantRead"));
                item = { kind: "text", text };
              } else item = { kind: "png", png: (await renderImage(file)).png };
              setExtras([...extras, item]);
            });
          }}
        />
      </label>
      {extras.map((item, i) => (
        <button
          key={i}
          className="b2 soft press"
          disabled={working}
          onClick={() => {
            setBuilt(undefined);
            setExtras(extras.filter((_, k) => k !== i));
          }}
        >
          {studioText(
            "removeAttachment",
            i + 1,
            item.kind === "png" ? "image" : studioText("text"),
          )}
        </button>
      ))}
      <small>{studioText("attachmentsRenamedImagesReEncoded")}</small>
      <button
        className="b2 soft press"
        disabled={working || !board.frames.some((f) => chosen.has(f.id))}
        onClick={() => run(build)}
      >
        {working ? tr("preparing") : studioText("previewFolder")}
      </button>
      {error && <p role="alert">{error}</p>}
      {built && (
        <>
          <iframe
            sandbox=""
            title={studioText("offlineFolder")}
            className="studio-preview"
            srcDoc={built.html}
            referrerPolicy="no-referrer"
          />
          <details>
            <summary>{studioText("exactContentsFiles", built.files.length)}</summary>
            {built.files.map((file) => (
              <p key={file.path}>
                {studioText("bytes", file.path, file.data.length)}
                <br />
                <small>{built.digests.find((h) => h.path === file.path)?.sha256}</small>
              </p>
            ))}
          </details>
          <button
            className="b2 ink press"
            onClick={() => downloadZip("presentation.zip", zipParts(built.files))}
          >
            {studioText("downloadZipCheckedScreen")}
          </button>
          <small>{studioText("unzipFolderThenOpenIndex")}</small>
        </>
      )}
    </>
  );
}
