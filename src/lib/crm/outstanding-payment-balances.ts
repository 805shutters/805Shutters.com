import type { MobilePaymentCustomer } from './mobile-payment-queue';

/** Financial membership is independent of link history and operational status.
 * Archiving/closing a sold job does not settle its ledger. Sending eligibility
 * remains a separate check, so unlinked and archived debt stays visible.
 */
export function isOutstandingSale(row: MobilePaymentCustomer): boolean {
  return row.sold && row.outstanding !== null && Number.isFinite(row.outstanding) && row.outstanding > 0;
}

function saleTime(row: MobilePaymentCustomer): number {
  const time = Date.parse(row.soldDate || '');
  return Number.isFinite(time) ? time : Infinity;
}

export function compareOutstandingSales(a: MobilePaymentCustomer, b: MobilePaymentCustomer): number {
  return (saleTime(a) - saleTime(b)) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

/** Age of the recorded sale, never a guessed invoice due date or send date. */
export function saleAge(soldDate: string | null, now = Date.now()): string {
  const time = Date.parse(soldDate || '');
  if (!Number.isFinite(time)) return 'Sale date not recorded';
  const days = Math.max(0, Math.floor((now - time) / 86_400_000));
  return days === 0 ? 'Less than 1 day since sale' : `${days} ${days === 1 ? 'day' : 'days'} since sale`;
}
