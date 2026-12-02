import type { SupabaseClient } from "@supabase/supabase-js";
import { CrmAuthError } from "@/lib/crm/auth";
import { EMAIL_INTAKE_HANDLED_TYPES, isEmailIntakeHandledType } from "./constants";
import { IntakeError } from "./errors";
import { recordInstallationInvoice } from "./install-invoice";
import { recordPayment, voidPayment } from "./payment";

export { EMAIL_INTAKE_HANDLED_TYPES };

export type EmailIntakeDispatchResult = {
  handled: true;
  status: number;
  body: Record<string, unknown>;
};

function statusFor(error: unknown) {
  const status = error instanceof IntakeError || error instanceof CrmAuthError ? error.status : 502;
  if (status === 400) return 422;
  if (status === 409 || status === 422 || status === 502 || status === 503) return status;
  return 502;
}

/**
 * Handles INSTALL_INVOICE, PAYMENT, and PAYMENT_VOID only.
 * The email-intake HTTP route was not on origin, so this dispatcher is the
 * integration point: call it after bearer auth, and keep going when it returns null.
 */
export async function dispatchEmailIntake(db: SupabaseClient, input: unknown): Promise<EmailIntakeDispatchResult | null> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { handled: true, status: 422, body: { error: "Email intake payload must be an object." } };
  }
  const type = (input as { type?: unknown }).type;
  if (typeof type !== "string" || !type.trim()) {
    return { handled: true, status: 422, body: { error: "Email intake type is required." } };
  }
  if (!isEmailIntakeHandledType(type)) return null;

  try {
    const body = type === "INSTALL_INVOICE"
      ? await recordInstallationInvoice(db, input)
      : type === "PAYMENT_VOID"
        ? await voidPayment(db, input)
        : await recordPayment(db, input);
    return { handled: true, status: 200, body };
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : "Email intake failed.";
    return { handled: true, status: statusFor(error), body: { error: message } };
  }
}
