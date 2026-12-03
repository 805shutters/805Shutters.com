export const calendarCustomerFields = ["name", "phone", "email", "address", "city", "notes"] as const;
export type CalendarCustomerFields = Record<typeof calendarCustomerFields[number], string>;
export type CalendarCustomerEditor = {
  fields: CalendarCustomerFields;
  revision: string;
  returnVisit: boolean;
};

/** The appointment snapshot is authoritative, including deliberately cleared values. */
export function appointmentCustomerFields(
  event: { title: string; location: string | null; notes: string | null; meta?: Record<string, unknown> | null },
  job?: { customer_name: string; phone: string | null; email: string | null; address: string | null; city: string | null; notes: string | null } | null
): CalendarCustomerFields {
  const meta = event.meta || {};
  const saved = (meta.appointmentCustomer || {}) as Record<string, unknown>;
  const field = (key: string, fallback: unknown) => typeof saved[key] === "string" ? saved[key] as string : String(fallback || "");
  const legacy = Boolean(meta.sales_805_appointment_id);
  return {
    name: legacy ? String(meta.customer_name || event.title.replace(/ consultation$/i, "")) : field("name", job?.customer_name || meta.customer_name || event.title.replace(/ consultation$/i, "")),
    phone: legacy ? String(meta.customer_phone || "") : field("phone", job?.phone || meta.customer_phone),
    email: field("email", job?.email || meta.customer_email),
    address: typeof saved.address === "string" || meta.returnVisit || legacy ? event.location || "" : event.location || job?.address || String(meta.customer_address || ""),
    city: field("city", job?.city || meta.customer_city),
    notes: typeof saved.notes === "string" || meta.returnVisit || legacy ? event.notes || "" : event.notes || job?.notes || ""
  };
}
