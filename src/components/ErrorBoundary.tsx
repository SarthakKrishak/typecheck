import React from "react";

type State = { error: Error | null };

/** Everything KeyKO keeps in this browser (a damaged save can crash every reload). */
const SAVE_KEY = "typecheck-arena";

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null };
  static getDerivedStateFromError(error: Error): State { return { error }; }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("KeyKO ErrorBoundary:", error, info);
  }
  render() {
    if (!this.state.error) return this.props.children;
    const reset = () => {
      try { localStorage.removeItem(SAVE_KEY); } catch { /* storage blocked */ }
      location.reload();
    };
    return (
      <div className="arena-root min-h-screen grid place-items-center p-6">
        <div className="a-card p-7 max-w-lg w-full text-center" role="alert">
          <h1 className="a-title text-4xl">The fight was stopped.</h1>
          <p className="text-lg mt-3">Something went wrong. Reloading usually fixes it, and your fighter is still saved.</p>
          <p className="a-mono a-muted text-sm mt-2 break-words">{this.state.error.message || "Unknown error"}</p>
          <div className="mt-6 flex flex-wrap gap-3 justify-center">
            <button type="button" className="a-btn a-btn-red" onClick={() => location.reload()}>Reload</button>
            <button type="button" className="a-btn a-btn-ghost a-btn-sm" onClick={reset}>Erase my fighter and start over</button>
          </div>
        </div>
      </div>
    );
  }
}
