import { NextRequest, NextResponse } from 'next/server';
import { CrmAuthError, crmAuthErrorResponse, requireCrmUser } from '@/lib/crm/auth';
import { isMikePaymentAdminEmail } from '@/lib/crm/allowed-users';
import { recordHubReceipt, updateHubCheck } from '@/lib/crm/payment-hub-mutations';
import { hubRecord } from '@/lib/crm/payment-hub';
import { notifyHandEnteredOwnerPayment } from '@/lib/crm/owner-payment-alert';
export const runtime='nodejs';
export async function POST(request: NextRequest) {
  try {
    const {supabase,email}=await requireCrmUser(request);
    if(!isMikePaymentAdminEmail(email)) throw new CrmAuthError(403,'Only Mike can record payments or update check clearance.');
    const body=hubRecord(await request.json());
    const result=body.action==='record' ? await recordHubReceipt(supabase,body,email) : body.action==='check' ? await updateHubCheck(supabase,body,email) : null;
    if(!result) throw new CrmAuthError(400,'Choose a supported payment action.');
    const receiptId = 'id' in result && typeof result.id === 'string' ? result.id : null;
    if(body.action==='record' && result.reused===false && receiptId && (body.method==='cash' || body.method==='check')) {
      await notifyHandEnteredOwnerPayment(supabase, { id: receiptId, payment_type: body.method, external_source: `payment_hub_${body.method}` });
    }
    return NextResponse.json(result,{headers:{'Cache-Control':'no-store'}});
  } catch(error) { return crmAuthErrorResponse(error); }
}
