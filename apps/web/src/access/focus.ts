import { type RefObject, useLayoutEffect } from "react";

const tabbable = "button,a[href],input,textarea,select,summary,[contenteditable=true],[tabindex]";
interface Scope {
  node: HTMLElement;
  before: HTMLElement[];
  modal: boolean;
}
const stack: Scope[] = [];
let last: WeakRef<HTMLElement>[] = [];
let keyboard = false;

/** Capture the initiator before React can unmount it or apply autoFocus. Only
 * keep a few recent elements, never the typed key, input value or selection. */
export function watchFocus() {
  const remember = (e: Event) => {
    keyboard = e.type === "keydown";
    if (e.target instanceof HTMLElement) {
      const button = e.target.closest<HTMLElement>(tabbable);
      if (button && button !== document.body)
        last = [
          new WeakRef(button),
          ...last.filter((n) => button !== n.deref() && n.deref()?.isConnected),
        ].slice(0, 4);
    }
  };
  document.addEventListener("keydown", remember, true);
  document.addEventListener("pointerdown", remember, true);
}
function available(node: HTMLElement) {
  return (
    node.isConnected &&
    !node.closest("[inert],[hidden],[aria-hidden=true]") &&
    !node.matches(":disabled") &&
    !!node.getClientRects().length &&
    getComputedStyle(node).visibility !== "hidden"
  );
}
function targets(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>(tabbable)].filter(
    (n) => n.tabIndex >= 0 && available(n),
  );
}
function first(scope: Scope, back = false) {
  const buttons = targets(scope.node);
  const item = back ? buttons.at(-1) : buttons[0];
  if (!item) scope.node.focus({ preventScroll: true });
  else item.focus();
}
const front = () => stack.at(-1);
function tab(e: KeyboardEvent) {
  const top = front();
  if (
    !top ||
    e.key !== "Tab" ||
    e.defaultPrevented ||
    e.metaKey ||
    e.ctrlKey ||
    e.altKey ||
    e.isComposing
  )
    return;
  const active = document.activeElement;
  // A nested menu rendered through its own portal keeps its own key handling.
  if (
    active instanceof HTMLElement &&
    !top.node.contains(active) &&
    active.closest(".ddm,.cfm,[role=alertdialog]")
  )
    return;
  if (!top.modal && !top.node.contains(active) && active !== document.body) return;
  const list = targets(top.node);
  const i = list.findIndex((node) => node === active);
  if (i < 0 && active && active !== top.node && top.node.contains(active)) {
    // A heading or a newly spoken receipt has tabindex=-1. Continue from
    // that position in document order instead of restarting in the sidebar.
    const relation = e.shiftKey
      ? Node.DOCUMENT_POSITION_PRECEDING
      : Node.DOCUMENT_POSITION_FOLLOWING;
    if (list.some((n) => active.compareDocumentPosition(n) & relation)) return;
  }
  if (i < 0 || (!e.shiftKey && i === list.length - 1) || (e.shiftKey && i === 0)) {
    e.preventDefault();
    first(top, e.shiftKey);
  }
}
export function focusScope(
  node: HTMLElement,
  options: {
    modal?: boolean;
    opener?: HTMLElement | null;
    fallback?: string;
    initial?: string;
  } = {},
) {
  const active = document.activeElement;
  const before = [options.opener, active, ...last.map((ref) => ref.deref())].filter(
    (el): el is HTMLElement =>
      el instanceof HTMLElement && el !== document.body && !node.contains(el),
  );
  const scope: Scope = { node, before, modal: options.modal !== false };
  const existing = stack.findIndex((s) => node.contains(s.node));
  if (existing < 0) stack.push(scope);
  else stack.splice(existing, 0, scope);
  if (stack.length === 1) document.addEventListener("keydown", tab);
  // Wait for portals, nested scopes and autofocus fields in this commit.
  queueMicrotask(() => {
    if (front() !== scope || !available(node) || node.contains(document.activeElement)) return;
    if (!keyboard && !scope.modal) return;
    const target = options.initial && node.querySelector<HTMLElement>(options.initial);
    if (target && available(target)) target.focus({ preventScroll: true });
    else node.focus({ preventScroll: true });
  });
  return () => {
    const pos = stack.indexOf(scope);
    if (pos < 0) return;
    const restore =
      front() === scope &&
      (node.contains(document.activeElement) || document.activeElement === document.body);
    stack.splice(pos, 1);
    if (!stack.length) document.removeEventListener("keydown", tab);
    if (!restore) return;
    queueMicrotask(() => {
      const next = front();
      const active = document.activeElement;
      if (
        active &&
        active !== document.body &&
        !node.contains(active) &&
        active.isConnected &&
        !(active instanceof HTMLElement && active.closest("[inert]"))
      )
        return;
      const fallback = options.fallback && document.querySelector<HTMLElement>(options.fallback);
      const target = [...before, fallback].find(
        (t): t is HTMLElement => !!t && available(t) && (!next || next.node.contains(t)),
      );
      if (target) target.focus({ preventScroll: true });
      else if (next && available(next.node)) first(next);
      else if (keyboard)
        document
          .querySelector<HTMLElement>(
            '#main:not([inert]) [data-a="drawer"],#drawer:not([inert]) button.srch',
          )
          ?.focus({ preventScroll: true });
    });
  };
}
export function useFocusScope(
  root: RefObject<HTMLElement | null>,
  open: boolean,
  options: {
    modal?: boolean;
    opener?: HTMLElement | null;
    fallback?: string;
    initial?: string;
  } = {},
) {
  const { modal, opener, fallback, initial } = options;
  useLayoutEffect(() => {
    if (open && root.current) return focusScope(root.current, { modal, opener, fallback, initial });
  }, [root, open, modal, opener, fallback, initial]);
}
export const keyboardActive = () => keyboard;
export const panelOpen = () => !!front();
