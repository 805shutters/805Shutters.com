import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OWNER_ALERT_FROM_PHONE } from "@/lib/notify/owner-alert-routing";
import { sendSms } from "@/lib/notify/twilio";
import { MERCURY_OWNER_ALERTS_TWILIO_805_FLAG, sendMercuryOwnerAlertSms } from "./mercury-owner-alert-sms";

vi.mock("@/lib/notify/twilio", () => ({ sendSms: vi.fn() }));

const ACCOUNT = `AC${"4".repeat(32)}`;
const SERVICE = `MG60d4${"a".repeat(28)}`;
const FROM = "+18055550199";
const MIKE = "+18055550101";
const JESSICA = "+18055550102";
const CUSTOMER = "+18055550999";
const TOKEN = "test-805-token";
const SHARED_ACCOUNT = `AC${"2".repeat(32)}`;
const MTS_ACCOUNT = `AC${"9".repeat(32)}`;
const BODY = `805 Shutters: Mercury check deposit needs a match.\nCall ${CUSTOMER} if needed.`;

function enable805(extra: Record<string, string> = {}) {
  vi.stubEnv(MERCURY_OWNER_ALERTS_TWILIO_805_FLAG, "true");
  vi.stubEnv("TWILIO_805_ACCOUNT_SID", ACCOUNT);
  vi.stubEnv("TWILIO_805_AUTH_TOKEN", TOKEN);
  vi.stubEnv("TWILIO_805_MESSAGING_SERVICE_SID", SERVICE);
  vi.stubEnv("TWILIO_805_FROM_PHONE", FROM);
  vi.stubEnv("MIKE_805_SALES_SMS_NUMBER", MIKE);
  vi.stubEnv("JESSICA_805_SALES_SMS_NUMBER", JESSICA);
  for (const [key, value] of Object.entries(extra)) vi.stubEnv(key, value);
}

function otherTwilioAccounts() {
  vi.stubEnv("TWILIO_ACCOUNT_SID", SHARED_ACCOUNT);
  vi.stubEnv("TWILIO_AUTH_TOKEN", "shared-token");
  vi.stubEnv("TWILIO_FROM_PHONE", OWNER_ALERT_FROM_PHONE);
  vi.stubEnv("TWILIO_MESSAGING_SERVICE_SID", `MG${"3".repeat(32)}`);
  vi.stubEnv("MTS_TWILIO_ACCOUNT_SID", MTS_ACCOUNT);
  vi.stubEnv("MTS_TWILIO_AUTH_TOKEN", "mts-token");
  vi.stubEnv("MTS_TWILIO_FROM_PHONE", CUSTOMER);
  vi.stubEnv("VOICE_805_STAFF_SMS_ACCOUNT_SID", `AC${"8".repeat(32)}`);
  vi.stubEnv("VOICE_805_STAFF_SMS_AUTH_TOKEN", "voice-token");
  vi.stubEnv("VOICE_805_STAFF_SMS_MESSAGING_SERVICE_SID", SERVICE);
  vi.stubEnv("VOICE_805_STAFF_SMS_FROM", "+18055908050");
}

function twilioOk() {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ sid: "SM805", status: "queued" }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("Mercury owner alert SMS", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sendSms).mockResolvedValue({ sent: true, sid: "SMlegacy" });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("makes no Twilio call when the flag is off and keeps today's owner-alert sender", async () => {
    enable805();
    vi.stubEnv(MERCURY_OWNER_ALERTS_TWILIO_805_FLAG, "false");
    otherTwilioAccounts();
    const fetchMock = twilioOk();

    const sent = await sendMercuryOwnerAlertSms(BODY);

    expect(sent).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sendSms).toHaveBeenCalledTimes(1);
    expect(sendSms).toHaveBeenCalledWith({ to: MIKE, ownerAlert: true, body: BODY, timeoutMs: 4000 });
  });

  it.each(["", "false", "TRUE", "1", "yes"])("treats %j as off and does not call Twilio", async (value) => {
    enable805();
    vi.stubEnv(MERCURY_OWNER_ALERTS_TWILIO_805_FLAG, value);
    const fetchMock = twilioOk();

    await sendMercuryOwnerAlertSms(BODY);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(sendSms).toHaveBeenCalledTimes(1);
  });

  it("uses the TWILIO_805 account, sender, and owner number when the flag is on", async () => {
    enable805();
    otherTwilioAccounts();
    const fetchMock = twilioOk();

    const sent = await sendMercuryOwnerAlertSms(BODY);

    expect(sent).toBe(true);
    expect(sendSms).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, request] = fetchMock.mock.calls[0];
    const form = new URLSearchParams(request.body);
    expect(String(url)).toBe(`https://api.twilio.com/2010-04-01/Accounts/${ACCOUNT}/Messages.json`);
    expect(String(url)).not.toContain(SHARED_ACCOUNT);
    expect(String(url)).not.toContain(MTS_ACCOUNT);
    expect(String(url)).not.toContain(`AC${"8".repeat(32)}`);
    expect(request.headers.Authorization).toBe(`Basic ${Buffer.from(`${ACCOUNT}:${TOKEN}`).toString("base64")}`);
    expect(request.headers.Authorization).not.toContain("shared-token");
    expect(request.headers.Authorization).not.toContain("mts-token");
    expect(request.headers.Authorization).not.toContain("voice-token");
    expect(form.get("To")).toBe(MIKE);
    expect(form.get("To")).not.toBe(CUSTOMER);
    expect(form.get("To")).not.toBe(JESSICA);
    expect(form.get("From")).toBe(FROM);
    expect(form.get("From")).not.toBe(OWNER_ALERT_FROM_PHONE);
    expect(form.get("MessagingServiceSid")).toBe(SERVICE);
    expect(form.get("Body")).toBe(BODY);
  });

  it("fails safely and logs when the flag is on and 805 Twilio config is missing", async () => {
    enable805({ TWILIO_805_AUTH_TOKEN: "" });
    otherTwilioAccounts();
    const fetchMock = twilioOk();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const sent = await sendMercuryOwnerAlertSms(BODY);

    expect(sent).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sendSms).not.toHaveBeenCalled();
    const logged = error.mock.calls.flat().join(" ");
    expect(logged).toContain("805 Twilio configuration is incomplete.");
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain(ACCOUNT);
    expect(logged).not.toContain(CUSTOMER);
    expect(logged).not.toContain("shared-token");
    expect(logged).not.toContain("mts-token");
  });

  it("does not call Twilio when the flag is on and the owner number is missing", async () => {
    enable805({ MIKE_805_SALES_SMS_NUMBER: "" });
    const fetchMock = twilioOk();
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const sent = await sendMercuryOwnerAlertSms(BODY);

    expect(sent).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sendSms).not.toHaveBeenCalled();
  });

  it("refuses the shared owner-alert sender and a messaging service outside the 805 prefix", async () => {
    const fetchMock = twilioOk();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    enable805({ TWILIO_805_FROM_PHONE: OWNER_ALERT_FROM_PHONE });
    expect(await sendMercuryOwnerAlertSms(BODY)).toBe(false);

    enable805({ TWILIO_805_MESSAGING_SERVICE_SID: `MG${"3".repeat(32)}` });
    expect(await sendMercuryOwnerAlertSms(BODY)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sendSms).not.toHaveBeenCalled();
  });

  it("does not name MTS, voice, or shared Twilio variables", () => {
    const source = readFileSync(new URL("./mercury-owner-alert-sms.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/MTS_/);
    expect(source).not.toMatch(/VOICE_805_/);
    expect(source).not.toMatch(/TWILIO_ACCOUNT_SID/);
    expect(source).not.toMatch(/TWILIO_AUTH_TOKEN/);
    expect(source).not.toMatch(/TWILIO_FROM_PHONE/);
    expect(source).not.toMatch(/TWILIO_MESSAGING_SERVICE_SID/);
  });
});
