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
      setError(e instanceof Error ? e.message : "Erreur de préparation.");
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
      <p>
        Un dossier local autonome, sans HTML d’origine, chemin du poste ni journal de vote. Les noms
        publics sont facultatifs. Vérifie les informations visibles dans les images.
      </p>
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
                Titre public
                <input
                  disabled={working}
                  value={titles.get(f.id) ?? ""}
                  maxLength={140}
                  placeholder="Vue numérotée"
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
                    Remarque · {p.note}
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
                    Décision · {t.decision!.note}
                  </label>
                ))}
            </>
          )}
        </article>
      ))}
      <label>
        Ajouter une pièce locale (image ou texte simple)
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
                if (text.includes("\u0000")) throw Error("Fichier texte illisible.");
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
          Retirer la pièce {i + 1} · {item.kind === "png" ? "image" : "texte"}
        </button>
      ))}
      <small>
        Les pièces sont renommées. Les images sont réencodées. Le masquage de chemins, liens ou
        secrets dans les textes est indicatif.
      </small>
      <button
        className="b2 soft press"
        disabled={working || !board.frames.some((f) => chosen.has(f.id))}
        onClick={() => run(build)}
      >
        {working ? "Préparation…" : "Prévisualiser le dossier"}
      </button>
      {error && <p role="alert">{error}</p>}
      {built && (
        <>
          <iframe
            sandbox=""
            title="Dossier hors ligne"
            className="studio-preview"
            srcDoc={built.html}
            referrerPolicy="no-referrer"
          />
          <details>
            <summary>Contenu exact · {built.files.length} fichiers</summary>
            {built.files.map((file) => (
              <p key={file.path}>
                {file.path} · {file.data.length} octets
                <br />
                <small>{built.digests.find((h) => h.path === file.path)?.sha256}</small>
              </p>
            ))}
          </details>
          <button
            className="b2 ink press"
            onClick={() => downloadZip("presentation.zip", zipParts(built.files))}
          >
            Télécharger le ZIP vérifié à l’écran
          </button>
          <small>Décompresse le dossier puis ouvre index.html, même sans connexion.</small>
        </>
      )}
    </>
  );
}
