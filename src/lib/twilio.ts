import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "./env";

/**
 * Minimal Twilio client over its REST API (no SDK): SMS, WhatsApp, voice
 * calls, and verification of signed webhooks. Everything is optional — when
 * Twilio isn't configured, reminders still appear in the app.
 */

const API = "https://api.twilio.com/2010-04-01";
const TIMEOUT_MS = 15_000;

export function smsEnabled(): boolean {
  const e = env();
  return Boolean(e.TWILIO_ACCOUNT_SID && e.TWILIO_AUTH_TOKEN && e.TWILIO_FROM_NUMBER);
}

export function whatsappEnabled(): boolean {
  const e = env();
  return Boolean(e.TWILIO_ACCOUNT_SID && e.TWILIO_AUTH_TOKEN && e.TWILIO_WHATSAPP_FROM);
}

/** Voice calls use the same number as SMS. */
export const callsEnabled = smsEnabled;

export class TwilioError extends Error {}

async function post(resource: "Messages" | "Calls", params: Record<string, string>): Promise<string> {
  const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: token } = env();
  if (!sid || !token) throw new TwilioError("Twilio is not configured");
  let res: Response;
  try {
    res = await fetch(`${API}/Accounts/${encodeURIComponent(sid)}/${resource}.json`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch {
    throw new TwilioError(`Couldn't reach Twilio (${resource})`);
  }
  const body = (await res.json().catch(() => ({}))) as { sid?: string; message?: string; code?: number };
  if (!res.ok || !body.sid) throw new TwilioError(`Twilio ${resource} failed (${res.status}${body.code ? ` / ${body.code}` : ""})`);
  return body.sid;
}

/** SMS bodies are kept short so they fit in one or two segments. */
export async function sendSms(to: string, text: string): Promise<string> {
  return post("Messages", { To: to, From: env().TWILIO_FROM_NUMBER!, Body: text.slice(0, 320) });
}

export async function sendWhatsApp(to: string, text: string): Promise<string> {
  return post("Messages", { To: `whatsapp:${to}`, From: `whatsapp:${env().TWILIO_WHATSAPP_FROM}`, Body: text.slice(0, 1000) });
}

/** Starts an outbound call; Twilio fetches TwiML instructions from `webhookUrl`. */
export async function startCall(to: string, webhookUrl: string): Promise<string> {
  return post("Calls", { To: to, From: env().TWILIO_FROM_NUMBER!, Url: webhookUrl, Method: "POST", Timeout: "30" });
}

/**
 * Twilio signs every webhook: base64(HMAC-SHA1(authToken, url + sorted params)).
 * See https://www.twilio.com/docs/usage/security#validating-requests
 */
export function computeTwilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + params[key], url);
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

export function isValidTwilioSignature(authToken: string, url: string, params: Record<string, string>, signature: string | null): boolean {
  if (!signature) return false;
  const expected = Buffer.from(computeTwilioSignature(authToken, url, params));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
