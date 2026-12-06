import { createElement as h, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup as html } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppFailed, ErrorBoundary } from "./components/ErrorBoundary.tsx";

function findButton(
  node: ReactNode,
  label: string,
): ReactElement<{ onClick?: () => void }> | undefined {
  if (!isValidElement(node)) return undefined;
  const props = node.props as { children?: ReactNode; onClick?: () => void };
  if (node.type === "button" && props.children === label)
    return node as ReactElement<{ onClick?: () => void }>;
  for (const c of Array.isArray(props.children) ? props.children : [props.children]) {
    const found = findButton(c, label);
    if (found) return found;
  }
  return undefined;
}
const errState = (e: unknown) => ErrorBoundary.getDerivedStateFromError(e);
const hasAll = (text: string, parts: string[]) => parts.forEach((p) => expect(text).toContain(p));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ErrorBoundary and AppFailed", () => {
  it("renders children, coerces errors, logs catches, resets on resetKey, and renders fallbacks", () => {
    expect(html(h(ErrorBoundary, null, h("p", null, "Contenu OK")))).toContain("Contenu OK");
    expect(errState(new Error("boom")).error?.message).toBe("boom");
    const nonErr = errState("échec brut").error;
    expect([nonErr instanceof Error, nonErr?.message]).toEqual([true, "échec brut"]);

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const b = new ErrorBoundary({ children: null, resetKey: "fil-2" });
    const err = new Error("crash");
    b.componentDidCatch(err, { componentStack: "\n  in Settings" });
    expect(errorSpy).toHaveBeenCalledWith("Erreur d'affichage :", err, "\n  in Settings");

    b.state = errState(new Error("Fil illisible"));
    const set1 = vi.spyOn(b, "setState").mockImplementation(() => undefined);
    b.componentDidUpdate({ children: null, resetKey: "fil-2" });
    expect(set1).not.toHaveBeenCalled();
    b.componentDidUpdate({ children: null, resetKey: "fil-1" });
    expect(set1).toHaveBeenCalledWith({ error: null });
    set1.mockClear();
    b.state = { error: null };
    b.componentDidUpdate({ children: null, resetKey: "fil-0" });
    expect(set1).not.toHaveBeenCalled();

    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    const def = new ErrorBoundary({ children: h("div", null, "OK") });
    def.state = errState(new Error("Chargement impossible"));
    const defTree = def.render();
    hasAll(html(defTree), [
      'role="alert"',
      "Impossible d&#x27;afficher cet écran.",
      "Chargement impossible",
      "Recharger",
    ]);
    const defBtn = findButton(defTree, "Recharger");
    expect(defBtn).toBeDefined();
    defBtn?.props.onClick?.();
    expect(reload).toHaveBeenCalledTimes(1);

    const onReload = vi.fn();
    const withCb = new ErrorBoundary({ children: h("div", null, "OK"), onReload });
    const set2 = vi.spyOn(withCb, "setState").mockImplementation(() => undefined);
    withCb.state = errState(new Error("Chunk manquant"));
    findButton(withCb.render(), "Recharger")?.props.onClick?.();
    expect(set2).toHaveBeenCalledWith({ error: null });
    expect(onReload).toHaveBeenCalledTimes(1);

    const custom = new ErrorBoundary({
      children: null,
      fallback: (e, onRetry) =>
        h(
          "div",
          null,
          h("span", null, `Erreur : ${e.message}`),
          h("button", { type: "button", onClick: onRetry }, "Recharger"),
        ),
    });
    custom.state = errState(new Error("Réglages cassés"));
    const customTree = custom.render();
    expect(html(customTree)).toContain("Erreur : Réglages cassés");
    findButton(customTree, "Recharger")?.props.onClick?.();
    expect(reload).toHaveBeenCalledTimes(2);

    const appReload = vi.fn();
    const appTree = AppFailed({ error: new Error("l is not a function"), reload: appReload });
    hasAll(html(appTree), [
      'role="alert"',
      "MoonAgentic n&#x27;a pas pu s&#x27;afficher",
      "Tes agents continuent sur le serveur",
      "l is not a function",
    ]);
    findButton(appTree, "Recharger")?.props.onClick?.();
    expect(appReload).toHaveBeenCalledTimes(1);
  });
});
