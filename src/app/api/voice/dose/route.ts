import { NextResponse, type NextRequest } from "next/server";
import { sha256 } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { voiceWebhookUrl } from "@/lib/reminder-runner";
import * as repo from "@/lib/repo";
import { isValidTwilioSignature } from "@/lib/twilio";
import type { Language } from "@/lib/validation";
import { LANGUAGES } from "@/lib/validation";
import { doseCallTwiml, doseResponseTwiml, TWIML_HEADERS } from "@/lib/voice";

export const dynamic = "force-dynamic";

const twiml = (xml: string) => new NextResponse(xml, { headers: TWIML_HEADERS });
const asLanguage = (v: string): Language => (v in LANGUAGES ? (v as Language) : "en");

/**
 * Twilio webhook for dose reminder calls. The first request reads the reminder
 * and waits for a key press; the second (with `Digits`) records the answer.
 * Every request must carry a valid Twilio signature, and the opaque token in
 * the URL maps to exactly one dose (stored only as a hash, expires in hours).
 */
export async function POST(req: NextRequest) {
  const authToken = env().TWILIO_AUTH_TOKEN;
  const token = req.nextUrl.searchParams.get("t") ?? "";
  if (!authToken || !/^[A-Za-z0-9_-]{20,64}$/.test(token)) return new NextResponse("Not found", { status: 404 });

  const form = await req.formData();
  const params: Record<string, string> = {};
  form.forEach((value, key) => {
    if (typeof value === "string") params[key] = value;
  });
  const url = voiceWebhookUrl(token);
  if (!isValidTwilioSignature(authToken, url, params, req.headers.get("x-twilio-signature"))) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  const db = await getDb();
  const tokenHash = sha256(token);
  const session = await repo.getCallSession(db, tokenHash);
  if (!session) return twiml(doseResponseTwiml("en", "expired"));
  const language = asLanguage(session.language);

  const [circle, med] = await Promise.all([repo.getCircle(db, session.circleId), repo.getMedication(db, session.circleId, session.medicationId)]);
  if (!circle || !med) return twiml(doseResponseTwiml(language, "expired"));

  const digits = params.Digits;
  if (digits === undefined) {
    return twiml(doseCallTwiml({ elderName: circle.elderName, medicationName: med.name, dosage: med.dosage, language }, url));
  }
  if (digits !== "1") return twiml(doseResponseTwiml(language, "unknown", url));

  // Twilio may retry a webhook: only the first "1" logs the dose.
  if (await repo.answerCallSession(db, tokenHash, digits)) {
    const actor = `${circle.elderName} (phone call)`;
    await repo.logDose(db, circle.id, med.id, session.scheduledAt, "taken", actor);
    await repo.addActivity(db, circle.id, actor, `confirmed ${med.name} as taken by pressing 1`);
  }
  return twiml(doseResponseTwiml(language, "taken"));
}
