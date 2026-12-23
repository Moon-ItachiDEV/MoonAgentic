import { locale } from "../i18n/locale.ts";
import { studioText } from "../i18n/messages/studio.ts";
import { type Frame, themeText } from "./board.ts";
import type { ZipFile } from "../data-export.ts";
import { hash } from "../preparation/file-store.ts";
import { mask, scan } from "../sharing/mask.ts";

export function safeCopy(value: string) {
  // Mask whole quoted paths before applying word-based rules. A folder name can
  // contain spaces, and a pasted directional mark must not split a sensitive key.
  const hidden = "[référence masquée]";
  const clean = value
    .replace(/[\p{Cc}\u200b\u202a-\u202e\u2066-\u2069]/gu, (ch) =>
      ch === "\n" || ch === "\t" ? ch : "",
    )
    .replace(
      /(["'`])([^\r\n]*?)\1|«([^»\r\n]*)»|“([^”\r\n]*)”/g,
      (
        span: string,
        _quote: string | undefined,
        plain?: string,
        french?: string,
        smart?: string,
      ) =>
        /^(?:(?:[a-z]:|~|\.\.?)?[\\/]|(?:file|smb):\/)/i.test(
          (plain ?? french ?? smart ?? "").trim(),
        )
          ? hidden
          : span,
    );
  // A date or a fraction standing alone (21/12/2026, 1/2) is not the path of a folder.
  return mask(clean, scan(clean)).replace(
    /((?<![\w\\/.:-])\d{1,4}(?:\/\d{1,4}){1,2}(?![\w\\/-]|\.[\w.]))|\b(?:https?|file|ftp|data|javascript|blob):\S+|(?:[a-z]:)?[\\/][^\s"']+|\bwww\.\S+/gi,
    (_, figures?: string) => figures ?? hidden,
  );
}
function escape(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
export interface Picked {
  frame: Frame;
  title: string;
  notes: string[];
  decisions: string[];
}
export type Extra = { kind: "png"; png: Blob } | { kind: "text"; text: string };
export interface Package {
  html: string;
  files: ZipFile[];
  digests: { path: string; sha256: string }[];
}
function dataUrl(bytes: Uint8Array) {
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 16384)
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 16384)));
  return "data:image/png;base64," + btoa(chunks.join(""));
}
/** Generate the preview and the ZIP from one immutable list. Never include a source
 * path, raw HTML, ticket, original file, trial identities or arbitrary destination. */
export async function buildPackage(picks: Picked[], extras: Extra[]): Promise<Package> {
  if (!picks.length) throw Error(studioText("chooseLeastOneCapture"));
  const files: ZipFile[] = [],
    digests: Package["digests"] = [],
    entries: string[] = [],
    links: string[] = [];
  const encoder = new TextEncoder();
  let total = 0;
  async function add(path: string, data: Uint8Array<ArrayBuffer>) {
    total += data.length;
    if (total > 96 * 1024 * 1024) throw Error(studioText("archiveTooLargeReduceSelection"));
    const sha256 = await hash(data.buffer);
    files.push({ path, data });
    digests.push({ path, sha256 });
    return sha256;
  }
  for (const [index, pick] of picks.entries()) {
    const i = index + 1,
      f = pick.frame;
    const data = new Uint8Array(await f.png.arrayBuffer());
    const path = "captures/vue-" + i + ".png";
    const sha = await add(path, data);
    if (sha !== f.digest) throw Error(studioText("damagedImageCreateCaptureAgain"));
    const title = escape(safeCopy(pick.title.trim()) || studioText("view") + i);
    const comments = pick.notes.map((n) => "<li>" + escape(safeCopy(n)) + "</li>").join("");
    const decisions = pick.decisions.map((n) => "<li>" + escape(safeCopy(n)) + "</li>").join("");
    links.push(`<li><a href="#vue-${i}">${title}</a></li>`);
    entries.push(
      `<article id="vue-${i}"><h2>${title}</h2><p>${escape(safeCopy(f.version))} · ${f.width} × ${f.height} · ${themeText(f.theme)}</p><img alt="${studioText("viewN", i)}" src="${dataUrl(data)}">${comments ? `<h3>${studioText("remarks")}</h3><ul>` + comments + "</ul>" : ""}${decisions ? `<h3>${studioText("decisionsMade")}</h3><ul>` + decisions + "</ul>" : ""}<small>${path} · SHA-256 · ${sha}</small></article>`,
    );
  }
  for (const [index, item] of extras.entries()) {
    const i = index + 1,
      path = "pieces/piece-" + i + (item.kind === "png" ? ".png" : ".txt");
    const text = item.kind === "text" ? safeCopy(item.text) : "";
    const data =
      item.kind === "png" ? new Uint8Array(await item.png.arrayBuffer()) : encoder.encode(text);
    const digest = await add(path, data);
    links.push(`<li><a href="#piece-${i}">${studioText("pieceN", i)}</a></li>`);
    entries.push(
      `<article id="piece-${i}"><h2>${studioText("pieceN", i)}</h2>${item.kind === "png" ? `<img alt="${studioText("pieceN", i)}" src="${dataUrl(data)}">` : "<pre>" + escape(text) + "</pre>"}<small>${path} · SHA-256 · ${digest}</small></article>`,
    );
  }
  const html = `<!doctype html><html lang="${locale().language}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Dossier de présentation</title><style>
 body{font:16px/1.5 system-ui;color:#22252a;background:#faf9f6;max-width:880px;margin:auto;padding:5%;overflow-wrap:anywhere}
 h1,h2,h3{line-height:1.2}article{padding:1.2em 0;break-before:page;border-top:1px solid #d8d6d1}img{display:block;max-width:100%;margin:1em auto;border-radius:12px}pre{white-space:pre-wrap}small{color:#565755}a{color:#234e92}li{margin-block:8px;white-space:pre-wrap}
 </style></head><body><h1>${studioText("presentationFile")}</h1><ol>${links.join("")}</ol>${entries.join("")}</body></html>`;
  await add("index.html", encoder.encode(html));
  files.push({ path: "empreintes.json", data: encoder.encode(JSON.stringify(digests, null, 2)) });
  return { html, files, digests };
}
