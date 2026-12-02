/** Actor stamped on records this intake writes. It does not send mail or texts. */
export const EMAIL_INTAKE_ACTOR = "805-financial-email-intake";

export const EMAIL_INTAKE_HANDLED_TYPES = ["INSTALL_INVOICE", "PAYMENT", "PAYMENT_VOID"] as const;

export type EmailIntakeHandledType = (typeof EMAIL_INTAKE_HANDLED_TYPES)[number];

export function isEmailIntakeHandledType(value: string): value is EmailIntakeHandledType {
  return (EMAIL_INTAKE_HANDLED_TYPES as readonly string[]).includes(value);
}
