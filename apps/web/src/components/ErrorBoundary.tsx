import { appText } from "../i18n/messages/app.ts";
import { tr } from "../i18n/text.ts";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { reportUiError } from "../diagnostics.ts";

export interface ErrorBoundaryProps {
  children: ReactNode;
  /** Optional compact fallback (for narrow areas such as the settings sidebar). */
  fallback?: (error: Error, reload: () => void) => ReactNode;
  /** Called when the user clicks « Recharger »; defaults to reloading the page. */
  onReload?: () => void;
  /**
   * What the screen shows, such as a thread's id: when it changes, the error is forgotten,
   * so another thread opens even though the one before could not be drawn.
   */
  resetKey?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/** Catches render or chunk-load failures inside an on-demand screen so the rest of the app stays up. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidUpdate(before: ErrorBoundaryProps): void {
    if (this.state.error && before.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Erreur d'affichage :", error, info.componentStack);
    reportUiError("react", error, info.componentStack);
  }

  reload = (): void => {
    if (this.props.onReload) {
      this.setState({ error: null });
      this.props.onReload();
      return;
    }
    if (typeof location !== "undefined") location.reload();
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(error, this.reload);
    return (
      <div className="view">
        <div className="gate2" role="alert">
          <b>{appText("screenCantShown")}</b>
          {error.message && <p className="pcw t-err">{error.message}</p>}
          <button className="b2 ink press" type="button" onClick={this.reload}>
            {tr("refreshContent")}
          </button>
        </div>
      </div>
    );
  }
}

/**
 * The last resort, around the whole app: an error nothing else caught leaves this page
 * rather than a white screen. The server is another program, and goes on with its work.
 */
export function AppFailed({ error, reload }: { error: Error; reload: () => void }) {
  return (
    <div className="gate2" role="alert">
      <h1>{appText("moonagenticCouldntDisplayed")}</h1>
      <span className="ppill">{appText("agentsKeepWorkingServer")}</span>
      {error.message && <p className="pcw t-err">{error.message}</p>}
      <button className="b2 ink press" type="button" onClick={reload}>
        {tr("refreshContent")}
      </button>
    </div>
  );
}
