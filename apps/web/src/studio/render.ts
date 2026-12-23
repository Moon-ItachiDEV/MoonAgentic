import type { Frame, Rect, TextArea } from "./board.ts";
import { hash } from "../preparation/file-store.ts";

export type Specs = Pick<Frame, "width" | "height" | "theme" | "environment" | "state">;
const validSize = (n: number) => Number.isInteger(n) && n >= 64 && n <= 4096;
export function checkSize({ width, height }: Pick<Specs, "width" | "height">) {
  if (!validSize(width) || !validSize(height) || width * height > 5000000)
    throw Error("Dimensions attendues de 64 à 4096 px, jusqu’à 5 millions de pixels.");
}
const safeTags = new Set(
  "a article aside b bdi blockquote br button caption code dd details div dl dt em fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr i label legend li main mark nav ol p pre section small span strong sub summary sup table tbody td tfoot th thead time tr u ul".split(
    " ",
  ),
);
const unescapeCss = (s: string) =>
  s.replace(/\\(?:([0-9a-f]{1,6})\s?|(.))/gi, (_, hex?: string, ch?: string) =>
    hex ? String.fromCodePoint(Math.min(0x10ffff, parseInt(hex, 16))) : (ch ?? ""),
  );
const BAD_CSS =
  /url\s*\(|@import|image-set\s*\(|expression\s*\(|behavior\s*:|-moz-binding\s*:|<(?=[/!])/i;
export const sanitizeStudioCss = (s: string) => {
  const cleaned = s
    .replace(/<(?=[/!])/g, "")
    .replace(/@import\b[^;]*(?:;|$)/gi, "")
    .replace(/\b(?:url|image-set|expression)\s*\([^)]*\)/gi, "")
    .replace(/\b(?:behavior|-moz-binding)\s*:[^;]*(?:;|$)/gi, "");
  return BAD_CSS.test(cleaned) || BAD_CSS.test(unescapeCss(cleaned)) ? "" : cleaned;
};
/** Construct a new, inert tree. No active document is inspected, and neither the
 * source nodes nor their event handlers, links, media or scripts enter our DOM. */
function staticMarkup(raw: string, spec: Specs) {
  if (raw.length > 2000000) throw Error("HTML trop volumineux. Importe une capture PNG.");
  const template = document.createElement("template");
  template.innerHTML = raw;
  const doc = document.implementation.createHTMLDocument("");
  const rules: string[] = [];
  let remaining = 6000;
  function copy(node: Node, target: Element, depth = 0) {
    if (depth > 100 || --remaining < 0) throw Error("Page complexe. Importe sa capture PNG.");
    if (node.nodeType === Node.TEXT_NODE) {
      target.append(doc.createTextNode(node.textContent ?? ""));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element,
      tag = element.localName;
    if (tag === "style") {
      rules.push(sanitizeStudioCss(element.textContent ?? ""));
      return;
    }
    if (!safeTags.has(tag)) return;
    const out = doc.createElement(tag);
    for (const name of ["id", "class", "lang", "dir", "role", "open", "style"]) {
      const value = element.getAttribute(name);
      if (value !== null)
        out.setAttribute(name, name === "style" ? sanitizeStudioCss(value) : value);
    }
    target.append(out);
    for (const child of element.childNodes) copy(child, out, depth + 1);
  }
  for (const child of template.content.childNodes) copy(child, doc.body);
  const dark = spec.theme === "sombre";
  const style = doc.createElement("style");
  style.textContent = `html{font-family:sans-serif;background:${dark ? "#121212" : "white"};color:${dark ? "white" : "#181818"};color-scheme:${dark ? "dark" : "light"}}body{margin:0}${rules.join("\n")} *{animation:none!important;transition:none!important}`;
  doc.head.append(style);
  return doc.documentElement;
}

/** A text range includes overflow outside a scrolling container. Crop the
 * reported rectangles to visible pixels, including nested clipping boxes.
 * Opacity, unlike visibility, is applied to an entire subtree. */
function visibleLines(doc: Document, node: Node, width: number, height: number): Rect[] {
  const view = doc.defaultView!;
  const parent = node.parentElement!;
  if (view.getComputedStyle(parent).visibility !== "visible") return [];
  let left = 0,
    top = 0,
    right = width,
    bottom = height;
  let containing: Element | null | undefined;
  for (let el: Element | null = parent; el; el = el.parentElement) {
    const style = view.getComputedStyle(el);
    if (style.opacity === "0" || style.contentVisibility === "hidden" || style.display === "none")
      return [];
    // An absolutely positioned element escapes intervening clipping boxes up
    // to its containing block, but still inherits the opacity of its ancestors.
    if (containing !== undefined && el !== containing) continue;
    containing = undefined;
    if (
      style.display !== "contents" &&
      style.display !== "inline" &&
      (style.overflowX !== "visible" || style.overflowY !== "visible")
    ) {
      const r = el.getBoundingClientRect();
      if (style.overflowX !== "visible") {
        left = Math.max(left, r.left + el.clientLeft);
        right = Math.min(right, r.left + el.clientLeft + el.clientWidth);
      }
      if (style.overflowY !== "visible") {
        top = Math.max(top, r.top + el.clientTop);
        bottom = Math.min(bottom, r.top + el.clientTop + el.clientHeight);
      }
      if (left >= right || top >= bottom) return [];
    }
    if (style.position === "absolute" || style.position === "fixed")
      containing = (el as HTMLElement).offsetParent;
  }
  const range = doc.createRange();
  range.selectNodeContents(node);
  return Array.from(range.getClientRects(), (r) => {
    const x = Math.max(left, r.left),
      y = Math.max(top, r.top);
    return { x, y, width: Math.min(right, r.right) - x, height: Math.min(bottom, r.bottom) - y };
  }).filter((r) => r.width > 0 && r.height > 0);
}

/** The interactive preview stays opaque. Measure a separate scriptless document:
 * only the inert, reconstructed allowlist above is copied into its empty body. */
async function measure(tree: HTMLElement, { width, height }: Specs) {
  const frame = document.createElement("iframe");
  frame.sandbox.add("allow-same-origin");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = `position:fixed;top:0;left:0;opacity:0;border:0;pointer-events:none;z-index:-1;width:${width}px;height:${height}px`;
  try {
    frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"><body></body>`;
    await new Promise<void>((ok, fail) => {
      const timer = setTimeout(() => fail(Error("Mesure indisponible.")), 6000);
      frame.onload = () => {
        clearTimeout(timer);
        ok();
      };
      document.body.append(frame);
    });
    const doc = frame.contentDocument;
    if (!doc || !doc.defaultView) throw Error("Mesure indisponible.");
    doc.head.append(doc.importNode(tree.querySelector("style")!, true));
    doc.body.replaceWith(doc.importNode(tree.querySelector("body")!, true));
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT),
      text: TextArea[] = [];
    let count = 0,
      partial = false;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim() || !node.parentElement) continue;
      const lines = visibleLines(doc, node, width, height);
      if (!lines.length) continue;
      count += lines.length;
      if (count > 1000) {
        partial = true;
        break;
      }
      text.push({ label: text.length + 1 + " · " + node.textContent.trim().slice(0, 80), lines });
    }
    return { text, partial, overflow: Math.max(0, doc.documentElement.scrollWidth - width) };
  } finally {
    frame.remove();
  }
}
function surface(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw Error("Dessin indisponible.");
  return ctx;
}
async function encode(canvas: HTMLCanvasElement) {
  const png = await new Promise<Blob>((ok, no) =>
    canvas.toBlob(
      (blob) => (blob ? ok(blob) : no(Error("Impossible de figer le rendu."))),
      "image/png",
    ),
  );
  return { png, digest: await hash(await png.arrayBuffer()) };
}
export async function renderPage(html: string, spec: Specs) {
  checkSize(spec);
  const { width, height } = spec;
  const tree = staticMarkup(html, spec);
  const geometry = await measure(tree, spec);
  const markup = new XMLSerializer().serializeToString(tree);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${markup}</foreignObject></svg>`;
  const img = new Image();
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  try {
    await img.decode();
    const ctx = surface(width, height);
    ctx.drawImage(img, 0, 0);
    return { ...geometry, ...(await encode(ctx.canvas)) };
  } catch {
    throw Error("Le navigateur ne permet pas de figer cette page. Importe une capture PNG.");
  }
}
export async function renderImage(blob: Blob, spec?: Specs) {
  if (blob.size > 20 * 1024 * 1024 || !/^image\/(?:png|jpeg|webp|gif|avif)$/i.test(blob.type))
    throw Error("Utilise une image PNG, JPEG, GIF, AVIF ou WebP de moins de 20 Mio.");
  const bitmap = await createImageBitmap(blob);
  try {
    const { width, height } = spec ?? bitmap;
    checkSize({ width, height });
    const ctx = surface(width, height);
    if (spec) {
      ctx.fillStyle = spec.theme === "clair" ? "#fff" : "#121212";
      ctx.fillRect(0, 0, width, height);
    }
    const scale = Math.min(width / bitmap.width, height / bitmap.height);
    const w = bitmap.width * scale,
      h = bitmap.height * scale;
    ctx.drawImage(bitmap, (width - w) / 2, (height - h) / 2, w, h);
    return { width, height, ...(await encode(ctx.canvas)) };
  } finally {
    bitmap.close();
  }
}
export async function differences(a: Frame, b: Frame) {
  const { width, height } = a;
  if (width !== b.width || height !== b.height) throw Error("Formats différents.");
  const read = async (blob: Blob) => {
    const bitmap = await createImageBitmap(blob);
    try {
      const ctx = surface(width, height);
      ctx.drawImage(bitmap, 0, 0);
      return ctx.getImageData(0, 0, width, height).data;
    } finally {
      bitmap.close();
    }
  };
  const [left, right] = await Promise.all([read(a.png), read(b.png)]);
  let x = width,
    y = height,
    lastX = 0,
    lastY = 0,
    count = 0;
  for (let i = 0; i < left.length; i += 4) {
    if (
      left[i] === right[i] &&
      left[i + 1] === right[i + 1] &&
      left[i + 2] === right[i + 2] &&
      left[i + 3] === right[i + 3]
    )
      continue;
    const col = (i / 4) % width,
      row = Math.floor(i / 4 / width);
    x = Math.min(x, col);
    y = Math.min(y, row);
    lastX = Math.max(lastX, col);
    lastY = Math.max(lastY, row);
    count++;
  }
  const box: Rect | undefined = count
    ? { x, y, width: lastX - x + 1, height: lastY - y + 1 }
    : undefined;
  return { count, box };
}
