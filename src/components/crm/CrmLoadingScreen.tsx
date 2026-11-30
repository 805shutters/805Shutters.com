"use client";

import { useEffect, useState } from "react";
import styles from "./CrmLoadingScreen.module.css";

export const CRM_LOADING_TIMEOUT_MS = 20_000;

type CrmLoadingScreenProps = {
  error?: string | null;
  onRetry?: () => void;
  onBack?: () => void;
};

export function CrmLoadingScreen({ error, onRetry, onBack }: CrmLoadingScreenProps = {}) {
  const [timedOut, setTimedOut] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Auth can wait on another tab's session-refresh lock before any request is
  // sent. Keep recovery available even when that promise never settles.
  useEffect(() => {
    if (error) return;
    const timer = window.setTimeout(() => setTimedOut(true), CRM_LOADING_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [error, attempt]);

  const displayedError = error || (timedOut
    ? "The workspace is taking too long to respond. Your saved work has not been changed. Try again in a moment."
    : null);

  function retry() {
    setTimedOut(false);
    setAttempt((value) => value + 1);
    if (onRetry) onRetry();
    else window.location.reload();
  }

  return (
    <div className={`crm-app-shell ${styles.screen}`}>
      <section className={styles.content} aria-label="805 workspace">
        <div className={styles.logoFrame}>
          <div className={`${styles.indicator} ${displayedError ? styles.stopped : ""}`} aria-hidden="true" />
          <img className={styles.brand} src="/brand/805-shutters-logo-exact-transparent.png" alt="805 Shutters" width={286} height={270} />
        </div>
        <div role={displayedError ? "alert" : "status"} aria-live={displayedError ? "assertive" : "polite"}>
          <h1 className={styles.title}>{displayedError ? "Jobs could not be loaded." : "Loading workspace…"}</h1>
          <p className={styles.description}>{displayedError || "Your jobs will appear shortly."}</p>
        </div>
        {onBack || displayedError ? (
          <div className={styles.actions}>
            {displayedError ? <button type="button" className={styles.retry} onClick={retry}>Retry</button> : null}
            {onBack ? (
              <button type="button" className={styles.back} onClick={onBack}>
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M19 12H5m7-7-7 7 7 7" /></svg>
                Back to active jobs
              </button>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
