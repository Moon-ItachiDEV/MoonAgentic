import { type ComponentType, use } from "react";

/** A screen loaded on demand, that can be asked for again after its file could not be fetched. */
export type OnDemand<P> = ComponentType<P> & {
  /** Forgets a failed load, so the next time it is drawn its file is asked for again. */
  retry: () => void;
};

/**
 * A screen kept out of the first load, like `React.lazy`, with one difference: `lazy` keeps a
 * failed fetch for good, so a screen that could not be loaded once (a phone that lost its
 * network for a moment) stays broken until the whole page is reloaded. This one keeps the
 * failure only until `retry()` is called: the same error is thrown at each drawing meanwhile
 * (React draws a failed component twice before giving up), and nothing is fetched in a loop.
 *
 * `retry()` only makes `load` run again. Whether the file is then fetched again is up to the
 * browser: some keep a failed `import()` and answer the next one with the same failure, so
 * the caller needs a way out that does not depend on it (`LazyOverlay` offers the page).
 */
export function onDemand<P extends object>(load: () => Promise<ComponentType<P>>): OnDemand<P> {
  let Loaded: ComponentType<P> | undefined;
  let failure: Error | undefined;
  let pending: Promise<void> | undefined;
  function Screen(props: P) {
    if (!Loaded) {
      if (failure) throw failure;
      pending ??= load().then(
        (component) => {
          Loaded = component;
        },
        (error: unknown) => {
          failure = error instanceof Error ? error : new Error(String(error));
        },
      );
      use(pending);
      if (failure) throw failure;
    }
    const Component = Loaded!;
    return <Component {...props} />;
  }
  Screen.retry = () => {
    if (!failure) return;
    failure = undefined;
    pending = undefined;
  };
  return Screen;
}
