/**
 * Reminder planning is a pure function of (circle data, now) so it is easy to
 * test; delivery is idempotent through notification dedupe keys, so the job
 * can safely run as often as we like (cron, GitHub Actions, page loads).
 *
 * Who hears what:
 *  - The elder gets a phone call at dose time ("press 1 when taken") if the
 *    family switched it on — no smartphone or app needed.
 *  - Everyone who opted in gets an email before each dose and appointment.
 *  - Caretakers and family get missed-dose and refill alerts by email and,
 *    if they added a phone number, by SMS or WhatsApp.
 */
import { buildDaySchedule, MISSED_AFTER_MS, needsRefill } from "./schedule";
import { addDays, formatDateTime, formatTime, localDate, TIME } from "./time";
import type { Appointment, DoseLog, Medication, Member, PhoneChannel, ReminderKind, Role } from "./types";
import type { Language } from "./validation";

export const UPCOMING_DOSE_LEAD_MS = 30 * TIME.MINUTE;
export const APPOINTMENT_LEAD_MS = 24 * 60 * TIME.MINUTE;
/** Missed-dose alerts are only sent for doses missed within this window. */
export const MISSED_LOOKBACK_MS = 6 * 60 * TIME.MINUTE;
/** The elder is called from the dose time until this long after (one call per dose). */
export const CALL_WINDOW_MS = 25 * TIME.MINUTE;

export interface PhoneRecipient {
  to: string;
  channel: Exclude<PhoneChannel, "none">;
}

export interface ElderCall {
  to: string;
  medicationId: string;
  medicationName: string;
  dosage: string;
  scheduledAt: Date;
}

export interface PlannedReminder {
  dedupeKey: string;
  kind: ReminderKind;
  /** Email recipients. */
  recipients: string[];
  /** SMS / WhatsApp recipients. */
  phones: PhoneRecipient[];
  /** A dose-time voice call to the elder (only for kind "elder_call"). */
  call?: ElderCall;
  subject: string;
  /** Full email body. */
  text: string;
  /** One-line message for SMS, WhatsApp and the share button. */
  short: string;
}

export interface ReminderContext {
  circleId: string;
  elderName: string;
  timezone: string;
  language: Language;
  /** E.164 number to call at dose time, or null when calls are off. */
  elderPhone: string | null;
  members: Member[];
  medications: Medication[];
  logs: DoseLog[];
  appointments: Appointment[];
  appUrl: string;
}

const inRoles = (m: Member, roles?: Role[]) => m.notify && (!roles || roles.includes(m.role));

function emails(members: Member[], roles?: Role[]): string[] {
  return members.filter((m) => inRoles(m, roles) && m.email).map((m) => m.email!);
}

function phones(members: Member[], roles?: Role[]): PhoneRecipient[] {
  return members
    .filter((m) => inRoles(m, roles) && m.phone && m.phoneChannel !== "none")
    .map((m) => ({ to: m.phone!, channel: m.phoneChannel as PhoneRecipient["channel"] }));
}

export function planReminders(ctx: ReminderContext, now: Date): PlannedReminder[] {
  const everyone = emails(ctx.members);
  const supporters = emails(ctx.members, ["caretaker", "family"]);
  const supporterPhones = phones(ctx.members, ["caretaker", "family"]);
  const link = `${ctx.appUrl}/circle`;
  const out: PlannedReminder[] = [];
  const tz = ctx.timezone;
  const today = localDate(now, tz);

  const slots = [today, addDays(today, -1)].flatMap((d) => buildDaySchedule(ctx.medications, ctx.logs, d, tz, now));

  for (const slot of slots) {
    const delta = slot.scheduledAt.getTime() - now.getTime();
    const when = formatTime(slot.scheduledAt, tz);
    const iso = slot.scheduledAt.toISOString();
    const medLabel = `${slot.medicationName}${slot.dosage ? ` (${slot.dosage})` : ""}`;

    if (delta > 0 && (slot.status === "due" || (slot.status === "upcoming" && delta <= UPCOMING_DOSE_LEAD_MS))) {
      out.push({
        dedupeKey: `upcoming:${slot.medicationId}:${iso}`,
        kind: "upcoming_dose",
        recipients: everyone,
        phones: [],
        subject: `Reminder: ${slot.medicationName} at ${when}`,
        text: `${ctx.elderName} has a dose of ${medLabel} at ${when}.` + (slot.instructions ? `\nInstructions: ${slot.instructions}` : "") + `\n\nMark it as taken: ${link}`,
        short: `CareCircle: ${ctx.elderName}'s ${medLabel} is due at ${when}.`,
      });
    }

    // Call the elder once, from the dose time until CALL_WINDOW_MS later, unless someone already logged it.
    if (ctx.elderPhone && delta <= 0 && -delta <= CALL_WINDOW_MS && (slot.status === "due" || slot.status === "upcoming")) {
      out.push({
        dedupeKey: `call:${slot.medicationId}:${iso}`,
        kind: "elder_call",
        recipients: [],
        phones: [],
        call: { to: ctx.elderPhone, medicationId: slot.medicationId, medicationName: slot.medicationName, dosage: slot.dosage, scheduledAt: slot.scheduledAt },
        subject: `Called ${ctx.elderName} for the ${when} ${slot.medicationName}`,
        text: "",
        short: `CareCircle called ${ctx.elderName} for the ${when} ${slot.medicationName}.`,
      });
    }

    if (slot.status === "missed" && -delta <= MISSED_AFTER_MS + MISSED_LOOKBACK_MS) {
      out.push({
        dedupeKey: `missed:${slot.medicationId}:${iso}`,
        kind: "missed_dose",
        recipients: supporters,
        phones: supporterPhones,
        subject: `Missed dose: ${ctx.elderName} hasn't taken ${slot.medicationName}`,
        text: `The ${when} dose of ${medLabel} hasn't been marked as taken.\nPlease check in with ${ctx.elderName}.\n\nUpdate it here: ${link}`,
        short: `CareCircle: ${ctx.elderName} hasn't taken the ${when} ${slot.medicationName}. Please check in. ${link}`,
      });
    }
  }

  for (const appt of ctx.appointments) {
    const delta = appt.startsAt.getTime() - now.getTime();
    if (delta > 0 && delta <= APPOINTMENT_LEAD_MS) {
      const when = formatDateTime(appt.startsAt, tz);
      out.push({
        dedupeKey: `appt:${appt.id}:${appt.startsAt.toISOString()}`,
        kind: "appointment",
        recipients: everyone,
        phones: phones(ctx.members),
        subject: `Upcoming appointment: ${appt.title} — ${when}`,
        text:
          `${ctx.elderName} has "${appt.title}"${appt.doctor ? ` with ${appt.doctor}` : ""} on ${when}.` +
          (appt.location ? `\nWhere: ${appt.location}` : "") +
          (appt.notes ? `\nNotes: ${appt.notes}` : ""),
        short: `CareCircle: ${ctx.elderName} has "${appt.title}"${appt.doctor ? ` with ${appt.doctor}` : ""} on ${when}.${appt.notes ? ` Note: ${appt.notes}` : ""}`,
      });
    }
  }

  for (const med of needsRefill(ctx.medications)) {
    out.push({
      dedupeKey: `refill:${med.id}:${today}`,
      kind: "refill",
      recipients: supporters,
      phones: supporterPhones,
      subject: `Refill needed: ${med.name} (${med.stock} left)`,
      text: `Only ${med.stock} dose(s) of ${med.name} are left for ${ctx.elderName}. Please arrange a refill.`,
      short: `CareCircle: only ${med.stock} dose(s) of ${med.name} left for ${ctx.elderName}. Please arrange a refill.`,
    });
  }

  // Reminders with no recipients still appear in the in-app notification log.
  return out;
}
