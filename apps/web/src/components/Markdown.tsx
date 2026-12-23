import { appText } from "../i18n/messages/app.ts";
import { useLocale } from "../i18n/locale.ts";
import { tr } from "../i18n/text.ts";
import DOMPurify from "dompurify";
import {
  type KeyboardEvent,
  lazy,
  type MouseEvent,
  type RefObject,
  Suspense,
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { answerBlocks } from "../answer-blocks.ts";
import { highlightClass, SHORT_HIGHLIGHT } from "../highlight.ts";
import { fileLink, forgetFileLink, knownLink, markedRef, refName } from "../local-files.ts";
import { deferMedia, mediaPrefs, sizeLabel } from "../transfers.ts";
import { shapeTable } from "../md-table.ts";
import { prStates } from "../pr-states.ts";
import { pullRequestUrl } from "../pull-request.ts";

const FileViewer = lazy(() => import("./FileViewer.tsx").then((m) => ({ default: m.FileViewer })));

/** What a link to a thread does: set by the app, which knows how to open one. */
let openThreadLink: (id: string) => void = () => undefined;
export function onThreadLink(open: (id: string) => void): void {
  openThreadLink = open;
}

/** A link to a pull request, drawn as GitHub draws it. */
const PR_LINK = "a.prchip[data-pr]";

/** A block of an answer, as it is on the page. */
interface Part {
  /** Its HTML before it was cleaned: the same again is the same block, left as it is. */
  html: string;
  /** What it is on the page, right under the answer. */
  nodes: ChildNode[];
  /** The pull requests it links to. */
  prs: string[];
}

/**
 * Renders agent Markdown; links open outside the app. The files of the computer it names,
 * such as an image it generated, are shown from the server when `threadId` is given.
 */
export const Markdown = memo(function Markdown({
  text,
  threadId,
}: {
  text: string;
  threadId?: string;
}) {
  // Worked out once per text: a pull request's state, when it comes, redraws every answer
  // on the page, and none of them should be parsed and cleaned again for that.
  const { language } = useLocale();
  const blocks = useMemo(() => answerBlocks(text), [text]);
  const root = useRef<HTMLDivElement>(null);
  /** What is on the page: which blocks, of which thread, and what each became. */
  const drawn = useRef<{ blocks: string[]; threadId: string | undefined; parts: Part[] }>(
    undefined,
  );
  const here = useRef(true);
  useLayoutEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  /** The pull requests the answer links to, an address a line. */
  const [prs, setPrs] = useState("");
  // An answer being written grows by its end, ten times a second. Only the blocks that
  // changed are cleaned and put on the page again: what was read stays as it is, with the
  // text selected in it and its images, and a long answer costs no more than a short one.
  useLayoutEffect(() => {
    const el = root.current;
    const was = drawn.current;
    if (!el || (was?.blocks === blocks && was.threadId === threadId)) return;
    const { parts, kept } = draw(
      el,
      // Its images are its thread's: in another one, all of it is drawn again.
      was && was.threadId === threadId ? was.parts : [],
      // Seen for the first time, it is cleaned in one piece: most answers never grow.
      was ? blocks : [blocks.join("")],
    );
    drawn.current = { blocks, threadId, parts };
    for (const part of parts.slice(kept)) {
      for (const link of within<HTMLElement>(part.nodes, PR_LINK)) paint(link);
      // A caption can arrive a few words after its image was loaded.
      if (threadId)
        for (const link of within<HTMLAnchorElement>(part.nodes, "p > a.md-file")) {
          checkImageCaption(link, threadId);
        }
      // The images of the computer it names: each is asked for, then shown from its address.
      for (const img of within<HTMLImageElement>(part.nodes, "img[data-local]")) {
        showImage(img, threadId, here);
      }
    }
    setPrs([...new Set(parts.flatMap((part) => part.prs))].join("\n"));
  }, [blocks, threadId]);
  useLayoutEffect(() => {
    // Update labels in place so changing language does not reload images
    // or move a text selection in an answer that is still growing.
    for (const label of root.current?.querySelectorAll<HTMLElement>(".md-task") ?? [])
      labelTask(label);
  }, [language]);
  const states = useSyncExternalStore(prStates.subscribe, prStates.version);
  // Links to pull requests take the color of their state on GitHub, once it is known.
  useLayoutEffect(() => {
    for (const link of root.current?.querySelectorAll<HTMLElement>(PR_LINK) ?? []) paint(link);
  }, [states]);
  useLayoutEffect(() => (prs ? prStates.show(prs.split("\n")) : undefined), [prs]);
  const [opened, setOpened] = useState<string>();
  const open = (event: MouseEvent | KeyboardEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const keep = target?.closest<HTMLButtonElement>("button[data-keep]");
    if (keep && threadId) {
      if ("key" in event) return;
      event.preventDefault();
      void keepImage(threadId, keep.dataset.keep ?? "");
      return;
    }
    const linked = target?.closest<HTMLElement>("a.thlink[data-thread]");
    if (linked) {
      if ("key" in event && event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      openThreadLink(linked.dataset.thread ?? "");
      return;
    }
    const local = target?.closest<HTMLElement>("[data-local]");
    if (!local || !threadId) return;
    if ("key" in event && event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    setOpened(local.dataset.local);
  };
  return (
    <>
      <div ref={root} className="md md-own" onClick={open} onKeyDown={open} />
      {opened && threadId && (
        <Suspense fallback={null}>
          <FileViewer threadId={threadId} fileRef={opened} onClose={() => setOpened(undefined)} />
        </Suspense>
      )}
    </>
  );
});

function labelTask(label: HTMLElement) {
  label.textContent = tr(label.nextElementSibling?.textContent === "[x]" ? "done" : "todo") + " – ";
}

/**
 * Puts an answer's blocks on the page, from the first that is not there already: what is
 * before it is left untouched. Gives what each block is now, and how many were left so.
 */
function draw(root: HTMLElement, was: Part[], blocks: string[]): { parts: Part[]; kept: number } {
  let kept = 0;
  while (kept < was.length && kept < blocks.length && was[kept]!.html === blocks[kept]) kept += 1;
  // The last node that stays. A block followed by another holds no HTML of the answer's own,
  // where an image stands in the answer itself and is put in a box: what it is made of is
  // where it was put. Were it not, all of the answer is drawn again.
  let last: ChildNode | undefined;
  for (let i = kept - 1; i >= 0 && !last; i -= 1) last = was[i]!.nodes.at(-1);
  if (last && last.parentNode !== root) {
    kept = 0;
    last = undefined;
  }
  const after = () => (last ? last.nextSibling : root.firstChild);
  for (let node = after(); node; node = after()) node.remove();
  const parts = was.slice(0, kept);
  for (const html of blocks.slice(kept)) {
    const end = root.lastChild;
    // Read in the answer itself, as its HTML always was.
    root.insertAdjacentHTML("beforeend", cleaned(html, parts.length === 0));
    const nodes: ChildNode[] = [];
    for (let node = end ? end.nextSibling : root.firstChild; node; node = node.nextSibling) {
      nodes.push(node);
    }
    // Its tables, read on a phone too: what each cell is, which columns hold figures.
    for (const table of within<HTMLTableElement>(nodes, "table")) shapeTable(table);
    // Expose text checklists to assistive technology after sanitization. Keep the
    // literal marker available for copying without creating interactive controls.
    for (const li of within<HTMLElement>(nodes, "li")) {
      const marker =
        li.firstElementChild?.tagName === "P" ? li.firstElementChild.firstChild : li.firstChild;
      if (
        marker instanceof HTMLSpanElement &&
        marker.childNodes.length === 1 &&
        marker.firstChild instanceof Text &&
        /^\[[ x]\]$/.test(marker.firstChild.data)
      ) {
        // Some readers announce an inline image at the start of a list as
        // a link. Read plain text instead, leaving the marker for copying.
        const label = document.createElement("span");
        label.className = "vh md-task";
        marker.setAttribute("aria-hidden", "true");
        marker.before(label);
        labelTask(label);
      }
    }
    const prs = within<HTMLElement>(nodes, PR_LINK).map((link) => link.dataset.pr ?? "");
    parts.push({ html, nodes, prs });
  }
  return { parts, kept };
}

/**
 * A block's HTML, cleaned. The cleaner reads what it is given as a page of its own, and the
 * start of a page is not read as the rest of it: there a title or a template is kept out of
 * it, and a closing tag alone is nothing. A block that follows others is read as such: behind
 * a line, taken off once it is cleaned.
 */
function cleaned(html: string, first: boolean): string {
  if (first) return DOMPurify.sanitize(html, CLEAN);
  const clean = DOMPurify.sanitize(`<hr>${html}`, CLEAN);
  return clean.startsWith("<hr>") ? clean.slice(4) : DOMPurify.sanitize(html, CLEAN);
}

/** The elements a selector names among these nodes, and inside them. */
function within<T extends Element>(nodes: ChildNode[], selector: string): T[] {
  const found: T[] = [];
  for (const node of nodes) {
    if (!(node instanceof Element)) continue;
    if (node.matches(selector)) found.push(node as T);
    for (const inner of node.querySelectorAll<T>(selector)) found.push(inner);
  }
  return found;
}

/** A link to a pull request takes the color of its state on GitHub, once it is known. */
function paint(link: HTMLElement) {
  const state = prStates.get(link.dataset.pr ?? "");
  if (state) link.dataset.state = state;
  else delete link.dataset.state;
}

/**
 * A generated image is often followed by "File saved: [name.jpg](name.jpg)".
 * That link can also name an entirely different file. Only hide a standalone
 * caption when both paths have the same server ticket in this thread. Reading
 * a ticket does not download the file, and a deferred image never gets here.
 */
function checkImageCaption(link: HTMLAnchorElement, threadId: string, loaded?: HTMLImageElement) {
  const name = link.dataset.local;
  const line = link.parentElement;
  const root = link.closest(".md-own");
  if (
    !name ||
    !root ||
    !line ||
    line.hidden ||
    name !== refName(name) ||
    link.textContent?.trim() !== name
  )
    return;
  let label = "";
  for (const node of line.childNodes) {
    if (node === link || node instanceof HTMLBRElement) continue;
    if (!(node instanceof Text)) return;
    label += node.data;
  }
  if (label.trim() && !/^.{1,40}:$/.test(label.trim())) return;
  // Only fold captions below their image. Removing or replacing that image
  // during streaming then redraws its caption as well.
  const images = loaded
    ? [loaded]
    : [...root.querySelectorAll<HTMLImageElement>("img[data-local]")];
  const candidates = images.filter(
    (img) =>
      img.naturalWidth &&
      refName(img.dataset.local ?? "") === name &&
      img.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  if (!candidates.length) return;
  void fileLink(threadId, name).then(
    ({ url }) => {
      if (candidates.some((img) => root.contains(img) && img.getAttribute("src") === url))
        line.hidden = true;
    },
    () => {},
  ); // On an inconclusive lookup the link stays available.
}

/**
 * An image of the computer the answer names: asked for, then shown from its address, for as
 * long as the answer is `here` and the image in it.
 */
function showImage(
  img: HTMLImageElement,
  threadId: string | undefined,
  here: RefObject<boolean>,
  confirmed = false,
) {
  const ref = img.dataset.local ?? "";
  const gone = () => {
    if (!here.current || !img.isConnected) return;
    const note = document.createElement("span");
    note.className = "md-img-gone";
    note.textContent = appText("imageUnavailable", img.alt || refName(ref));
    (img.parentElement?.classList.contains("md-img-box") ? img.parentElement : img).replaceWith(
      note,
    );
  };
  if (!threadId) {
    gone();
    return;
  }
  const defer = (size?: number) => {
    if (confirmed || !deferMedia(mediaPrefs(), size)) return false;
    const load = document.createElement("button");
    load.type = "button";
    load.className = "manual-media";
    load.textContent =
      tr("transferLoad", img.alt || refName(ref)) +
      (size === undefined ? "" : ` · ${sizeLabel(size)}`);
    const box = img.parentElement?.classList.contains("md-img-box") ? img.parentElement : img;
    load.onclick = (e) => {
      e.stopPropagation();
      load.replaceWith(img);
      img.classList.remove("waiting");
      showImage(img, threadId, here, true);
    };
    box.replaceWith(load);
    return true;
  };
  if (defer()) return;
  boxed(img, ref);
  const ask = () =>
    fileLink(threadId, ref).then((link) => {
      if (!here.current || !img.isConnected) return;
      if (defer(link.size)) return;
      img.classList.remove("waiting");
      img.src = link.url;
    }, gone);
  img.onload = () => {
    prepareShare(threadId, ref, img.currentSrc || img.src);
    for (const link of img
      .closest(".md-own")
      ?.querySelectorAll<HTMLAnchorElement>("p > a.md-file") ?? []) {
      if (link.dataset.local === refName(ref)) checkImageCaption(link, threadId, img);
    }
  };
  // An address that no longer serves it, the server having started again: asked anew once.
  img.onerror = () => {
    img.onerror = gone;
    forgetFileLink(threadId, ref);
    void ask();
  };
  const known = knownLink(threadId, ref);
  if (known) {
    if (defer(known.size)) return;
    img.src = known.url;
    return;
  }
  img.classList.add("waiting");
  void ask();
}

/**
 * What is kept of an answer. It is text to read, written by an agent that may repeat what a
 * page or a file told it to: it never passes for a piece of the app, nor stands over it.
 */
const CLEAN = {
  // Nothing that submits, and nothing the browser itself lays over the page.
  FORBID_TAGS: ["form", "input", "button", "textarea", "select", "option", "style", "dialog"],
  // No style of its own, and none of the app's: a class, an id, a name or a role is what the
  // page's styles and code know their own pieces by. The few an answer needs are set below,
  // once it is cleaned.
  FORBID_ATTR: ["style", "class", "id", "name", "role", "slot", "part", "popover", "tabindex"],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  // The level of a highlight, read once the answer is cleaned and turned into its class.
  ADD_ATTR: ["data-hl"],
};

const KEEP_ICON =
  '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 10V2.5M5 5.25 8 2.25l3 3M4.5 7.5H4a1.5 1.5 0 0 0-1.5 1.5v3.5A1.5 1.5 0 0 0 4 14h8a1.5 1.5 0 0 0 1.5-1.5V9A1.5 1.5 0 0 0 12 7.5h-.5"/></svg>';

/**
 * Puts an answer's image in a box of its own with, over its corner, what keeps it: shared to
 * Photos or another app on a phone, downloaded on a computer. Drawn here, once the answer is
 * cleaned: nothing an answer writes becomes a button.
 */
function boxed(img: HTMLImageElement, ref: string) {
  if (img.parentElement?.classList.contains("md-img-box")) return;
  const box = document.createElement("span");
  box.className = "md-img-box";
  img.replaceWith(box);
  box.append(img);
  const keep = document.createElement("button");
  keep.type = "button";
  keep.className = "md-img-keep";
  keep.dataset.keep = ref;
  const label = canShareFiles() ? appText("shareImage") : appText("downloadImage");
  keep.setAttribute("aria-label", label);
  keep.title = label;
  keep.innerHTML = KEEP_ICON;
  box.append(keep);
}

function canShareFiles(): boolean {
  try {
    return (
      typeof navigator.canShare === "function" &&
      navigator.canShare({ files: [new File([""], "x.png", { type: "image/png" })] })
    );
  } catch {
    return false;
  }
}

/** The images already read, ready to share: a share sheet opens only right after the tap. */
const ready = new Map<string, File>();
const readyKey = (threadId: string, ref: string) => `${threadId}\n${ref}`;

/** Reads a shown image once more, from the page's cache, so the tap can share it at once. */
function prepareShare(threadId: string, ref: string, url: string) {
  const key = readyKey(threadId, ref);
  if (ready.has(key) || !canShareFiles()) return;
  const link = knownLink(threadId, ref);
  if (!link) return;
  void fetch(url)
    .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
    .then((blob) => {
      ready.set(key, new File([blob], link.name, { type: link.mime }));
      while (ready.size > 20) ready.delete(ready.keys().next().value!);
    })
    .catch(() => undefined);
}

/** Shares an image to the device's apps (Photos on an iPhone), or downloads it. */
async function keepImage(threadId: string, ref: string) {
  const file = ready.get(readyKey(threadId, ref));
  if (file && canShareFiles() && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (e) {
      // The user closed the share sheet: nothing more to do.
      if (e instanceof DOMException && e.name === "AbortError") return;
    }
  }
  const link = await fileLink(threadId, ref).catch(() => undefined);
  if (!link) return;
  const a = document.createElement("a");
  a.href = link.url;
  a.download = link.name;
  document.body.append(a);
  a.click();
  a.remove();
}

/**
 * Whether a link leads out of the app: to a page of another site, or to a letter to write.
 * The address is read as the browser reads it, from the page it is on, so `#…`, `?…`, `/…`
 * or `http:…` on the app's own server all count as the app itself.
 */
function leadsOut(href: string): boolean {
  let url: URL;
  try {
    url = new URL(href, document.baseURI);
  } catch {
    return false;
  }
  if (url.protocol === "mailto:") return true;
  return (url.protocol === "http:" || url.protocol === "https:") && url.origin !== location.origin;
}

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  // A file of the computer: shown and opened in the app, from an address the server gives.
  const local = markedRef(node.getAttribute(node.tagName === "IMG" ? "src" : "href"));
  // Only what carries the mark is opened so, never a `data-local` the answer wrote. An answer
  // can write the mark itself in its HTML: it then names a file, as its Markdown would.
  node.removeAttribute("data-local");
  node.classList.remove("md-img", "md-file");
  // A highlight takes the colour of its level; a « mark » of the answer's own HTML is one
  // too, of the level « to note ». A word or two stays on one line, as a pen marks it.
  const level = node.getAttribute("data-hl");
  node.removeAttribute("data-hl");
  if (node.tagName === "MARK") {
    node.className = highlightClass(level);
    if ((node.textContent ?? "").length <= SHORT_HIGHLIGHT) node.classList.add("hl-short");
  }
  if (node.tagName === "IMG") {
    if (local) {
      node.removeAttribute("src");
      node.setAttribute("data-local", local);
      node.classList.add("md-img");
      node.setAttribute("tabindex", "0");
      node.setAttribute("role", "button");
      node.setAttribute("aria-label", tr("enlarge", node.getAttribute("alt") || appText("image")));
    }
    return;
  }
  if (node.tagName === "A" && local) {
    node.setAttribute("data-local", local);
    node.setAttribute("title", local);
    node.classList.add("md-file");
    // Opened by the app, on a click or a key: it keeps no address of its own. With one, a
    // middle click, a long press or « open in a new tab » opened the app itself there, and
    // an answer writes what follows the mark.
    node.removeAttribute("href");
    node.setAttribute("tabindex", "0");
    node.setAttribute("role", "link");
    node.removeAttribute("target");
    node.removeAttribute("rel");
    return;
  }
  // Only the links of the text lead anywhere. What else can carry an address (a link drawn
  // in a picture, an area of one, a piece of a formula, which some browsers follow) leads
  // nowhere rather than take the app's own page elsewhere. A picture in a drawing keeps its
  // source: it is shown, not followed.
  if (node.tagName !== "A") {
    if (node.localName !== "image") {
      node.removeAttribute("href");
      node.removeAttribute("xlink:href");
    }
    return;
  }
  // A coordinator's link to a thread, `[title](fil:id)`: it opens that thread in the app,
  // and leads nowhere else. Which thread it is the app decides, from its own list.
  node.removeAttribute("data-thread");
  node.classList.remove("thlink");
  const thread = /^#fil:([\w-]{1,80})$/.exec(node.getAttribute("href") ?? "");
  if (thread) {
    node.removeAttribute("href");
    node.removeAttribute("target");
    node.removeAttribute("rel");
    node.setAttribute("data-thread", thread[1]!);
    node.classList.add("thlink");
    node.setAttribute("tabindex", "0");
    node.setAttribute("role", "link");
    return;
  }
  // A link to the app itself leads nowhere, an answer having neither anchors nor pages of
  // its own there: followed, it would open the app at an address of the answer's choosing,
  // where a token or a pairing code is read.
  if (!leadsOut(node.getAttribute("href") ?? "")) {
    node.removeAttribute("href");
    node.removeAttribute("target");
    node.removeAttribute("rel");
    return;
  }
  node.setAttribute("target", "_blank");
  node.setAttribute("rel", "noopener noreferrer");
  // A link to a pull request is drawn as GitHub draws it: its icon, then its number.
  const pr = pullRequestUrl(node.getAttribute("href") ?? "");
  node.classList.remove("prchip");
  node.removeAttribute("data-pr");
  node.removeAttribute("data-state");
  if (pr) {
    node.classList.add("prchip");
    node.setAttribute("data-pr", pr.url);
    // A bare address is long and says less than the number it ends with.
    if (node.textContent?.trim() === node.getAttribute("href")) node.textContent = `#${pr.number}`;
  }
});
