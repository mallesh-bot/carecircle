import "server-only";
import { randomToken, sha256 } from "./crypto";
import type { Db } from "./db";
import { sendEmail } from "./email";
import { env } from "./env";
import { planReminders, type PlannedReminder } from "./reminders";
import * as repo from "./repo";
import { TIME } from "./time";
import { callsEnabled, sendSms, sendWhatsApp, smsEnabled, startCall, whatsappEnabled } from "./twilio";
import type { Language } from "./validation";

/** Page loads and cron may both trigger reminders; a circle is checked at most this often. */
const MIN_INTERVAL_SECONDS = 120;
/** Circles processed in parallel by the cron job. */
const CONCURRENCY = 5;

export function appUrl(): string {
  const e = env();
  if (e.APP_URL) return e.APP_URL.replace(/\/$/, "");
  if (e.VERCEL_PROJECT_PRODUCTION_URL) return `https://${e.VERCEL_PROJECT_PRODUCTION_URL}`;
  return "http://localhost:3000";
}

/** Public URL Twilio calls for a reminder call's script (the token identifies the dose). */
export const voiceWebhookUrl = (token: string) => `${appUrl()}/api/voice/dose?t=${encodeURIComponent(token)}`;

/**
 * Delivers one claimed reminder on every channel it targets. Each channel
 * fails independently, and the reminder always stays visible in the app.
 */
async function deliver(db: Db, circleId: string, language: Language, reminder: PlannedReminder): Promise<string[]> {
  const via = new Set<string>();
  const attempt = async (channel: string, send: () => Promise<unknown>) => {
    try {
      if (await send()) via.add(channel);
    } catch (err) {
      console.error("reminder delivery failed", { circleId, kind: reminder.kind, channel, error: String(err) });
    }
  };

  if (reminder.recipients.length) {
    await attempt("email", () => sendEmail({ to: reminder.recipients, subject: reminder.subject, text: reminder.text }));
  }
  for (const phone of reminder.phones) {
    if (phone.channel === "sms" && smsEnabled()) await attempt("sms", () => sendSms(phone.to, reminder.short));
    if (phone.channel === "whatsapp" && whatsappEnabled()) await attempt("whatsapp", () => sendWhatsApp(phone.to, reminder.short));
  }
  if (reminder.call && callsEnabled()) {
    const { call } = reminder;
    await attempt("call", async () => {
      const token = randomToken();
      await repo.createCallSession(db, sha256(token), { circleId, medicationId: call.medicationId, scheduledAt: call.scheduledAt, language });
      return startCall(call.to, voiceWebhookUrl(token));
    });
  }
  return [...via];
}

/**
 * Plans and delivers due reminders for one circle. Idempotent: each reminder
 * is claimed by a unique dedupe key before it is sent. Unless `force` is set,
 * runs are throttled per circle so frequent triggers stay cheap.
 */
export async function runRemindersForCircle(db: Db, circleId: string, { force = false, now = new Date() } = {}): Promise<number> {
  if (!force && !(await repo.claimReminderRun(db, circleId, MIN_INTERVAL_SECONDS))) return 0;
  const circle = await repo.getCircle(db, circleId);
  if (!circle) return 0;
  const [members, medications, logs, appointments] = await Promise.all([
    repo.listMembers(db, circleId),
    repo.listMedications(db, circleId),
    repo.listDoseLogsSince(db, circleId, new Date(now.getTime() - 2 * TIME.DAY)),
    repo.listAppointments(db, circleId, now),
  ]);
  const planned = planReminders(
    {
      circleId,
      elderName: circle.elderName,
      timezone: circle.timezone,
      language: circle.language,
      // Only plan calls when they can actually be placed, so the log never claims a call that didn't happen.
      elderPhone: circle.callElder && callsEnabled() ? circle.elderPhone : null,
      members,
      medications,
      logs,
      appointments,
      appUrl: appUrl(),
    },
    now,
  );

  let created = 0;
  for (const reminder of planned) {
    const id = await repo.claimNotification(db, circleId, {
      dedupeKey: reminder.dedupeKey,
      kind: reminder.kind,
      recipients: [...reminder.recipients, ...reminder.phones.map((p) => p.to), ...(reminder.call ? [reminder.call.to] : [])],
      subject: reminder.subject,
    });
    if (!id) continue; // already handled by an earlier run
    created++;
    await repo.markNotificationDelivered(db, id, await deliver(db, circleId, circle.language, reminder));
  }
  return created;
}

/** Runs reminders for every circle that has something to remind about, a few at a time. */
export async function runAllReminders(db: Db, now = new Date()): Promise<number> {
  const queue = await repo.listCirclesNeedingReminders(db);
  let total = 0;
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      total += await runRemindersForCircle(db, id, { now });
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return total;
}
