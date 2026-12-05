/**
 * End-to-end phone reminder flow against embedded Postgres, with Twilio's
 * REST API stubbed: the runner places a call → Twilio fetches the script →
 * the elder presses 1 → the dose is logged for the whole family.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db";
import * as repo from "@/lib/repo";
import { computeTwilioSignature } from "@/lib/twilio";
import { medicationSchema } from "@/lib/validation";
import { testDb } from "./helpers";

const holder = vi.hoisted(() => ({ db: null as unknown as Db }));
vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));

const { runRemindersForCircle, voiceWebhookUrl } = await import("@/lib/reminder-runner");
const { POST } = await import("@/app/api/voice/dose/route");

const AUTH = "test-auth-token";
const twilioRequests: { url: string; body: URLSearchParams }[] = [];

function stubTwilio() {
  vi.stubEnv("TWILIO_ACCOUNT_SID", "AC123");
  vi.stubEnv("TWILIO_AUTH_TOKEN", AUTH);
  vi.stubEnv("TWILIO_FROM_NUMBER", "+15005550006");
  vi.stubEnv("TWILIO_WHATSAPP_FROM", "+14155238886");
  vi.stubEnv("APP_URL", "https://care.example");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      twilioRequests.push({ url, body: new URLSearchParams(init.body as URLSearchParams) });
      return new Response(JSON.stringify({ sid: `SM${twilioRequests.length}` }), { status: 201 });
    }),
  );
}

function twilioPost(token: string, params: Record<string, string>, signature?: string) {
  const url = voiceWebhookUrl(token);
  return new NextRequest(url, {
    method: "POST",
    body: new URLSearchParams(params),
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-twilio-signature": signature ?? computeTwilioSignature(AUTH, url, params),
    },
  });
}

let circleId: string;
let medId: string;

beforeEach(async () => {
  twilioRequests.length = 0;
  stubTwilio();
  holder.db = await testDb();
  const circle = await repo.createCircle(holder.db, { elderName: "Amma", timezone: "Asia/Kolkata", language: "hi", passcodeHash: "h" });
  circleId = circle.id;
  await repo.updateElderPhone(holder.db, circleId, { elderPhone: "+919000000001", callElder: true });
  const family = await repo.addMember(holder.db, circleId, { name: "Priya", email: null, role: "family" });
  await repo.updateMember(holder.db, circleId, family.id, { email: null, notify: true, phone: "+919000000002", phoneChannel: "whatsapp" });
  const med = await repo.createMedication(
    holder.db,
    circleId,
    medicationSchema.parse({ name: "Metformin 500mg", dosage: "1 tablet", instructions: "", times: ["08:00"], daysOfWeek: [], startDate: "2026-11-01", endDate: null, stock: 10, refillThreshold: 2 }),
  );
  medId = med.id;
  await holder.db.query(`UPDATE medications SET created_at = '2026-11-01' WHERE id = $1`, [medId]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Places the 8:00 am reminder call and returns the token Twilio would call back with. */
async function placeCall(): Promise<string> {
  await runRemindersForCircle(holder.db, circleId, { force: true, now: new Date("2026-11-15T02:35:00Z") });
  const call = twilioRequests.find((r) => r.url.endsWith("/Calls.json"))!;
  expect(call.body.get("To")).toBe("+919000000001");
  return new URL(call.body.get("Url")!).searchParams.get("t")!;
}

describe("dose-time call to the elder", () => {
  it("places one call, records it, and lets the elder confirm by pressing 1", async () => {
    const token = await placeCall();
    expect(twilioRequests.filter((r) => r.url.endsWith("/Calls.json"))).toHaveLength(1);
    const [note] = await repo.listNotifications(holder.db, circleId);
    expect(note).toMatchObject({ kind: "elder_call", deliveredVia: ["call"] });

    // Twilio fetches the script: Hindi voice + Gather.
    const script = await (await POST(twilioPost(token, { CallSid: "CA1" }))).text();
    expect(script).toContain('language="hi-IN"');
    expect(script).toContain("Metformin 500mg");
    expect(script).toContain("<Gather");

    // The elder presses 1 → dose logged as taken, stock reduced, activity recorded.
    const done = await (await POST(twilioPost(token, { CallSid: "CA1", Digits: "1" }))).text();
    expect(done).toContain("धन्यवाद");
    const logs = await repo.listDoseLogsSince(holder.db, circleId, new Date("2026-11-01"));
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ status: "taken", loggedBy: "Amma (phone call)" });
    expect((await repo.getMedication(holder.db, circleId, medId))?.stock).toBe(9);

    // A Twilio retry doesn't log twice.
    await POST(twilioPost(token, { CallSid: "CA1", Digits: "1" }));
    expect((await repo.getMedication(holder.db, circleId, medId))?.stock).toBe(9);

    // Re-running reminders doesn't call again.
    await runRemindersForCircle(holder.db, circleId, { force: true, now: new Date("2026-11-15T02:45:00Z") });
    expect(twilioRequests.filter((r) => r.url.endsWith("/Calls.json"))).toHaveLength(1);
  });

  it("asks again for any other key and doesn't log the dose", async () => {
    const token = await placeCall();
    const res = await (await POST(twilioPost(token, { Digits: "7" }))).text();
    expect(res).toContain("<Gather");
    expect(await repo.listDoseLogsSince(holder.db, circleId, new Date("2026-11-01"))).toHaveLength(0);
  });

  it("rejects unsigned or forged webhook requests", async () => {
    const token = await placeCall();
    expect((await POST(twilioPost(token, { Digits: "1" }, "forged"))).status).toBe(403);
    expect((await POST(twilioPost("short", { Digits: "1" }))).status).toBe(404);
    expect(await repo.listDoseLogsSince(holder.db, circleId, new Date("2026-11-01"))).toHaveLength(0);
  });

  it("answers unknown or expired tokens politely without touching data", async () => {
    const res = await (await POST(twilioPost("x".repeat(43), { Digits: "1" }))).text();
    expect(res).toContain("already been taken care of");
  });

  it("is disabled entirely when Twilio isn't configured", async () => {
    vi.stubEnv("TWILIO_AUTH_TOKEN", "");
    expect((await POST(twilioPost("x".repeat(43), {}))).status).toBe(404);
  });
});

describe("family text alerts", () => {
  it("sends missed-dose alerts on WhatsApp and records the channel", async () => {
    await runRemindersForCircle(holder.db, circleId, { force: true, now: new Date("2026-11-15T04:00:00Z") });
    const wa = twilioRequests.filter((r) => r.body.get("To") === "whatsapp:+919000000002");
    expect(wa).toHaveLength(1);
    expect(wa[0].body.get("From")).toBe("whatsapp:+14155238886");
    expect(wa[0].body.get("Body")).toContain("hasn't taken");
    const missed = (await repo.listNotifications(holder.db, circleId)).find((n) => n.kind === "missed_dose");
    expect(missed?.deliveredVia).toEqual(["whatsapp"]);
  });

  it("keeps the reminder in the app when Twilio fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ code: 21211, message: "bad number" }), { status: 400 })));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await runRemindersForCircle(holder.db, circleId, { force: true, now: new Date("2026-11-15T04:00:00Z") });
    const missed = (await repo.listNotifications(holder.db, circleId)).find((n) => n.kind === "missed_dose");
    expect(missed).toMatchObject({ delivered: false, deliveredVia: [] });
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });

  it("doesn't plan calls when Twilio isn't configured", async () => {
    vi.stubEnv("TWILIO_FROM_NUMBER", "");
    await runRemindersForCircle(holder.db, circleId, { force: true, now: new Date("2026-11-15T02:35:00Z") });
    expect((await repo.listNotifications(holder.db, circleId)).some((n) => n.kind === "elder_call")).toBe(false);
  });
});
