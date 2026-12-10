"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import type { CrmCalendarEvent } from "@/lib/crm/types";
import { readCrmResponse } from "@/lib/crm/client-response";
import { calendarCustomerFields, type CalendarCustomerEditor as EditorData, type CalendarCustomerFields } from "@/lib/crm/calendar-customer-fields";
import styles from "./CalendarAppointmentModal.module.css";

async function readEditorResponse<T>(response: Response, method = "GET") {
  const body = await readCrmResponse(response, "/api/crm/calendar/customer/", method);
  if (!response.ok) throw new Error(typeof body.message === "string" ? body.message : "Customer information could not be saved.");
  return body as T;
}

export function CalendarCustomerEditor({ session, event, onClose, onSaved }: {
  session: Session;
  event: CrmCalendarEvent;
  onClose: () => void;
  onSaved: (event: CrmCalendarEvent, fields: CalendarCustomerFields) => void;
}) {
  const [data, setData] = useState<EditorData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const dialog = useRef<HTMLDivElement>(null);
  const saving = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    fetch(`/api/crm/calendar/customer/?event_id=${encodeURIComponent(event.id)}`, {
      headers: { Authorization: `Bearer ${session.access_token}` }, cache: "no-store", signal: controller.signal
    }).then(response => readEditorResponse<EditorData>(response)).then(setData).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Customer information could not be loaded.");
    });
    return () => controller.abort();
  }, [event.id, session.access_token, attempt]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    return () => previous?.focus();
  }, []);
  useEffect(() => { if (data) dialog.current?.querySelector<HTMLInputElement>('input[name="name"]')?.focus(); }, [data]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || saving.current) return;
    const form = new FormData(event.currentTarget);
    const fields = Object.fromEntries(calendarCustomerFields.map(key => [key, String(form.get(key) || "").trim()])) as CalendarCustomerFields;
    saving.current = true;
    setBusy(true); setError(null);
    try {
      const response = await fetch("/api/crm/calendar/customer/", {
        method: "PATCH", headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ event_id: eventId, revision: data.revision, fields })
      });
      const result = await readEditorResponse<{ event: CrmCalendarEvent }>(response, "PATCH");
      onSaved(result.event, fields);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Customer information could not be saved."); }
    finally { saving.current = false; setBusy(false); }
  }
  const eventId = event.id;
  const close = () => { if (!saving.current) onClose(); };
  return <div ref={dialog} tabIndex={-1} className={`crm-slot-modal ${styles.modal}`} role="dialog" aria-modal="true" aria-labelledby="crm-customer-edit-title" onKeyDown={key => {
    if (key.key === "Escape") { key.preventDefault(); close(); }
    if (key.key === "Tab") {
      const focusable = Array.from(dialog.current?.querySelectorAll<HTMLElement>('section button:not(:disabled), input:not(:disabled), textarea:not(:disabled)') || []);
      const first = focusable[0], last = focusable.at(-1);
      if (key.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { key.preventDefault(); last?.focus(); }
      else if (!key.shiftKey && document.activeElement === last) { key.preventDefault(); first?.focus(); }
    }
  }}>
    <button type="button" tabIndex={-1} className="crm-slot-modal__backdrop" aria-label="Close customer editor" onClick={close} disabled={busy} />
    <section className={styles.panel}>
      <header className={styles.header}>
        <div><p className={styles.eyebrow}>Appointment / Customer</p><h2 className={styles.heading} id="crm-customer-edit-title">Edit customer information</h2></div>
        <button type="button" className={styles.close} aria-label="Close customer editor" onClick={close} disabled={busy}>×</button>
      </header>
      <form className={styles.form} onSubmit={save}>
        <div className={styles.body}>
          {!data && !error ? <p role="status">Loading customer information…</p> : null}
          {data ? <>
            <fieldset className={styles.group} disabled={busy}>
              <legend>Customer details</legend>
              <div className={styles.fields}>
                <label className={styles.full}>Customer name<input name="name" defaultValue={data.fields.name} required maxLength={500} autoComplete="name" /></label>
                <label>Phone<input name="phone" type="tel" defaultValue={data.fields.phone} maxLength={500} autoComplete="tel" /></label>
                <label>Email<input name="email" type="email" defaultValue={data.fields.email} maxLength={500} autoComplete="email" /></label>
                <label className={styles.full}>Street address<input name="address" defaultValue={data.fields.address} maxLength={500} autoComplete="street-address" /></label>
                <label className={styles.full}>City<input name="city" defaultValue={data.fields.city} maxLength={500} autoComplete="address-level2" /></label>
                <label className={styles.full}>Notes<textarea name="notes" defaultValue={data.fields.notes} maxLength={10000} rows={3} /></label>
              </div>
            </fieldset>
            {data.returnVisit ? <p className={styles.notice}>These details apply to this return visit. The original job’s customer information stays as recorded.</p> : null}
          </> : null}
          {error ? <p role="alert" className="crm-calendar-change-error">{error} {!data ? <button type="button" onClick={() => setAttempt(value => value + 1)}>Retry</button> : null}</p> : null}
        </div>
        <footer className={styles.footer}>
          <button type="button" className={styles.cancel} onClick={close} disabled={busy}>Cancel</button>
          <button type="submit" className={styles.submit} disabled={!data || busy}>{busy ? "Saving…" : "Save customer information"}</button>
        </footer>
      </form>
    </section>
  </div>;
}
