import { useState } from "react";
import { ActionResult } from "../access/ActionResult.tsx";
import { PrefSection, PrefRow } from "../v2/Pref.tsx";
import { regions, parseLocale, setLocale, useLocale, type Locale } from "./locale.ts";
import { tr } from "./text.ts";

export function LanguageSettings() {
  const saved = useLocale();
  const [draft, setDraft] = useState<Locale>();
  const [result, setResult] = useState<"savedLanguage" | "sessionLanguage">();
  const next = draft ?? saved;
  const edit = (value: Locale) => {
    setDraft(value);
    setResult(undefined);
  };
  const country =
    typeof Intl.DisplayNames === "function"
      ? new Intl.DisplayNames([saved.language], { type: "region" })
      : undefined;
  const territories = regions.map((code) => ({
    code,
    label: country?.of(code.split("-")[1]!) ?? code,
  }));
  const sample = new Date(2026, 1, 14, 17, 30);
  return (
    <PrefSection title={tr("languageSettings")} text={tr("languageHint")}>
      <PrefRow title={tr("interfaceLanguage")}>
        <select
          className="display-choice"
          aria-label={tr("interfaceLanguage")}
          value={next.language}
          onChange={(e) => edit(parseLocale(e.target.value, next.region))}
        >
          <option value="fr" lang="fr">
            Français
          </option>
          <option value="en" lang="en">
            English
          </option>
        </select>
      </PrefRow>
      <PrefRow title={tr("formats")}>
        <select
          className="display-choice"
          aria-label={tr("formats")}
          value={next.region}
          onChange={(e) => edit(parseLocale(next.language, e.target.value))}
        >
          {territories.map(({ code, label }) => (
            <option key={code} value={code}>
              {label} ({code.startsWith("fr") ? "FR" : "EN"})
            </option>
          ))}
        </select>
      </PrefRow>
      <PrefRow
        title={tr("localExample")}
        text={
          <span lang={next.region}>
            {new Intl.DateTimeFormat(next.region, {
              dateStyle: "medium",
              timeStyle: "short",
            }).format(sample)}{" "}
            · {(12345.67).toLocaleString(next.region)}
          </span>
        }
      />
      <div className="display-actions detail-actions">
        <button
          className="b2 ink press"
          disabled={!draft}
          onClick={() => {
            const persisted = setLocale(next);
            setDraft(undefined);
            setResult(persisted ? "savedLanguage" : "sessionLanguage");
          }}
        >
          {tr("updateLanguage")}
        </button>
      </div>
      <ActionResult message={result ? tr(result) : ""} />
      <details className="key-map">
        <summary>{tr("glossary")}</summary>
        <p>
          <b>{tr("termThread")}</b> · {tr("threadDefinition")}
        </p>
        <p>
          <b>{tr("termRole")}</b> · {tr("roleDefinition")}
        </p>
        <p>
          <b>{tr("termQuota")}</b> · {tr("quotaDefinition")}
        </p>
      </details>
    </PrefSection>
  );
}
