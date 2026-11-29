import { OWNER_ALERT_FROM_PHONE } from "@/lib/notify/owner-alert-routing";
import { toE164 } from "@/lib/notify/phone";
import { sendSms } from "@/lib/notify/twilio";

/** Off unless the value is exactly "true". */
export const MERCURY_OWNER_ALERTS_TWILIO_805_FLAG = "MERCURY_OWNER_ALERTS_TWILIO_805_ENABLED";

const MESSAGING_SERVICE_PREFIX = "MG60d4";
const INCOMPLETE = "Mercury owner alert was not sent. 805 Twilio configuration is incomplete.";
const OWNER_MISSING = "Mercury owner alert was not sent. Owner number is not configured.";
const DESTINATION_REFUSED = "Mercury owner alert was not sent. Destination is not a configured owner or staff number.";
const REQUEST_FAILED = "Mercury owner alert was not sent. The 805 Twilio request failed.";

function enabled(env: NodeJS.ProcessEnv): boolean {
  return env[MERCURY_OWNER_ALERTS_TWILIO_805_FLAG] === "true";
}

function ownerAndStaffNumbers(env: NodeJS.ProcessEnv): Set<string> {
  const numbers = [env.MIKE_805_SALES_SMS_NUMBER, env.JESSICA_805_SALES_SMS_NUMBER]
    .map((value) => toE164(value))
    .filter((value): value is string => Boolean(value));
  return new Set(numbers);
}

function logFailure(message: string) {
  console.error(message);
}

/**
 * Today's sender. Uses the existing owner-alert text path and does not read
 * TWILIO_805_* or place its own Twilio request.
 */
async function sendWithCurrentOwnerAlert(body: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const to = toE164(env.MIKE_805_SALES_SMS_NUMBER);
  if (!to) return false;
  try {
    const result = await sendSms({ to, ownerAlert: true, body, timeoutMs: 4000 });
    // An uncertain provider response may already have been accepted.
    return result.sent || result.uncertain === true;
  } catch {
    return false;
  }
}

function read805Config(env: NodeJS.ProcessEnv):
  | { ok: true; accountSid: string; authToken: string; messagingServiceSid: string; fromPhone: string; to: string }
  | { ok: false; reason: string } {
  const accountSid = env.TWILIO_805_ACCOUNT_SID?.trim() || "";
  const authToken = env.TWILIO_805_AUTH_TOKEN?.trim() || "";
  const messagingServiceSid = env.TWILIO_805_MESSAGING_SERVICE_SID?.trim() || "";
  const fromPhone = toE164(env.TWILIO_805_FROM_PHONE);
  const to = toE164(env.MIKE_805_SALES_SMS_NUMBER);
  if (!accountSid || !authToken || !messagingServiceSid || !fromPhone) return { ok: false, reason: INCOMPLETE };
  if (!/^AC[0-9a-f]{32}$/i.test(accountSid)) return { ok: false, reason: INCOMPLETE };
  if (!messagingServiceSid.toUpperCase().startsWith(MESSAGING_SERVICE_PREFIX.toUpperCase())) {
    return { ok: false, reason: INCOMPLETE };
  }
  if (fromPhone === OWNER_ALERT_FROM_PHONE) return { ok: false, reason: INCOMPLETE };
  if (!to) return { ok: false, reason: OWNER_MISSING };
  if (!ownerAndStaffNumbers(env).has(to)) return { ok: false, reason: DESTINATION_REFUSED };
  return { ok: true, accountSid, authToken, messagingServiceSid, fromPhone, to };
}

async function sendWith805Twilio(body: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const config = read805Config(env);
  if (!config.ok) {
    logFailure(config.reason);
    return false;
  }
  const params = new URLSearchParams({
    To: config.to,
    Body: body,
    MessagingServiceSid: config.messagingServiceSid,
    From: config.fromPhone,
  });
  let response: Response;
  try {
    response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}/Messages.json`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    // A dropped request may already have been accepted. Do not retry it.
    console.warn("Mercury owner alert Twilio response was uncertain.");
    return true;
  }
  if (!response.ok) {
    if (response.status >= 500) {
      console.warn("Mercury owner alert Twilio response was uncertain.");
      return true;
    }
    logFailure(REQUEST_FAILED);
    return false;
  }
  const data = (await response.json().catch(() => ({}))) as { sid?: string };
  if (!data.sid) {
    console.warn("Mercury owner alert Twilio response was uncertain.");
    return true;
  }
  return true;
}

/**
 * Mercury needs_review and reversed texts. The flag defaults off.
 * Off matches today's owner-alert sender. On uses only TWILIO_805_* and
 * texts MIKE_805_SALES_SMS_NUMBER when that number is an owner or staff number.
 * The message body is never used as a destination.
 */
export async function sendMercuryOwnerAlertSms(body: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (!enabled(env)) return sendWithCurrentOwnerAlert(body, env);
  return sendWith805Twilio(body, env);
}
