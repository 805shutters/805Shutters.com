"use client";

import { useEffect, useRef, useState } from "react";
import { DrawnSignature } from "./DrawnSignature";
import { SignatureSubmissionError, submitSignature } from "./submit-signature";

export function SignQuote({ token, customerName, total, selectedLineIds, done: doneFromParent, onSigned, onBusyChange, onConflict, formId, onConsentChange, placement = "bottom", compact = false, disabled = false }: {
  token: string; customerName: string; total: number; selectedLineIds?: string[];
  formId?: string; onConsentChange?: (agreed: boolean) => void;
  disabled?: boolean; done?: boolean; onSigned?: () => void; onBusyChange?: (busy: boolean) => void; onConflict?: (message: string) => void; placement?: "top" | "bottom"; compact?: boolean;
}) {
  const submitting = useRef(false);
  const errorNotice = useRef<HTMLParagraphElement>(null);
  const consentKey = JSON.stringify([token, total, selectedLineIds?.slice().sort()]);
  const [name, setName] = useState(customerName && customerName !== "Valued customer" ? customerName : "");
  const [signatureMode, setSignatureMode] = useState<"type" | "draw">("type");
  const [drawnSignature, setDrawnSignature] = useState<string | null>(null);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [localDone, setLocalDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { setAgree(false); setDrawnSignature(null); }, [consentKey]);

  useEffect(() => {
    if (error) errorNotice.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  useEffect(() => {
    onConsentChange?.(agree);
    return () => onConsentChange?.(false);
  }, [agree, onConsentChange]);

  async function submit() {
    if (submitting.current || disabled) return;
    if (!name.trim()) {
      setError("Please type your full name to sign.");
      return;
    }
    if (signatureMode === "draw" && !drawnSignature) {
      setError("Please draw your signature or choose Type signature.");
      return;
    }
    if (!agree) {
      setError("Check the “I have reviewed my contract” authorization box, then tap Sign & approve.");
      return;
    }
    submitting.current = true;
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    try {
      await submitSignature(token, {
        printedName: name.trim(), signature: signatureMode === "draw" ? drawnSignature! : name.trim(), acknowledgedTotal: total,
        ...(selectedLineIds ? { selectedLineIds } : {}),
      });
      setLocalDone(true);
      onSigned?.();
    } catch (e) {
      if (e instanceof SignatureSubmissionError && e.status === 409) onConflict?.(e.message);
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      submitting.current = false;
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  const done = doneFromParent ?? localDone;

  if (done) {
    return (
      <div style={{ background: "#f4f4f2", border: "1px solid #b8b6ae", borderRadius: 10, padding: compact ? 14 : 20, marginTop: compact ? 0 : 20 }}>
        <h3 style={{ margin: "0 0 6px" }}>Your contract is signed.</h3>
        <p style={{ margin: 0 }}>Continue below to make your deposit.</p>
      </div>
    );
  }

  return (
    <form id={formId} onSubmit={event => { event.preventDefault(); void submit(); }} style={compact ? { margin: 0 } : { border: "1px solid #d8d8d2", borderRadius: 10, padding: 20, marginTop: 20 }}>
      {!compact ? (
        <>
          <div style={{ marginBottom: 8, fontSize: 12, fontWeight: 800, letterSpacing: 0.7, textTransform: "uppercase", opacity: 0.65 }}>
            {placement === "top" ? "Start here" : "Ready to proceed?"}
          </div>
          <h3 style={{ marginTop: 0 }}>Review &amp; sign this contract</h3>
        </>
      ) : null}
      <p style={{ margin: compact ? "0 0 10px" : undefined, fontSize: compact ? 13 : 14, lineHeight: 1.45, opacity: 0.8 }}>
        Confirm your full legal name below. Choose a signature method, check the agreement box, then click Sign &amp; approve.
      </p>
      <label style={{ display: "block", marginBottom: compact ? 9 : 12 }}>
        <span style={{ display: "block", fontSize: 13, marginBottom: 4 }}>Full legal name</span>
        <input
          disabled={busy}
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Jane Smith"
          style={{ width: "100%", maxWidth: compact ? "none" : 360, boxSizing: "border-box", padding: "10px 12px", fontSize: 16, border: "1px solid #d8d8d2", borderRadius: 8, fontFamily: "cursive" }}
        />
      </label>
      <fieldset disabled={busy || disabled} style={{ border: 0, padding: 0, margin: "0 0 12px" }}>
        <legend style={{ fontSize: 13, marginBottom: 8 }}>Signature method</legend>
        {(["type", "draw"] as const).map(mode => <label key={mode} style={{ display: "inline-flex", alignItems: "center", gap: 8, marginRight: 20, padding: "8px 0", minHeight: 44, whiteSpace: "nowrap" }}>
          <input type="radio" name={`signature-method-${placement}`} checked={signatureMode === mode}
            style={{ flex: "0 0 20px", width: 20, height: 20, padding: 0, margin: 0 }}
            onChange={() => { setSignatureMode(mode); setDrawnSignature(null); setAgree(false); setError(null); }} />
          {mode === "type" ? "Type signature" : "Draw signature"}
        </label>)}
      </fieldset>
      {signatureMode === "type" && <p style={{ fontSize: 13, lineHeight: 1.45, margin: "0 0 12px" }}>Your name above is your typed signature. No drawing is required.</p>}
      {signatureMode === "draw" && <DrawnSignature key={consentKey} disabled={busy || disabled} onChange={setDrawnSignature} />}
      <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: compact ? 12 : 14, lineHeight: 1.4, marginBottom: compact ? 12 : 16 }}>
        <input type="checkbox" disabled={busy || disabled} checked={agree} onChange={(e) => { setAgree(e.target.checked); setError(null); }} style={{ flex: "0 0 18px", width: 18, height: 18, marginTop: 2 }} />
        <span>I have reviewed my contract and agreed to the details and terms.</span>
      </label>
      {error && <p ref={errorNotice} role="alert" style={{ color: "#781c17", background: "#fff1ee", padding: 10, borderRadius: 6, fontWeight: 600, scrollMarginBlock: 80 }}>{error}</p>}
      <button
        type="submit"
        disabled={busy || disabled}
        style={{ width: compact ? "100%" : undefined, background: "#0b0b0b", color: "#ffffff", border: "none", borderRadius: 8, padding: "12px 22px", fontSize: 16, cursor: "pointer", opacity: busy || disabled ? 0.6 : 1 }}
      >
        {busy ? "Submitting…" : "Sign & approve"}
      </button>
    </form>
  );
}
