import "server-only";
import { getDb } from "./db";
import * as repo from "./repo";
import { computeAdherenceRange } from "./schedule";
import { addDays, localDate, zonedTimeToUtc } from "./time";

/** "2026-11" for the month containing `now` in the circle's timezone. */
export function currentMonth(now: Date, timeZone: string): string {
  return localDate(now, timeZone).slice(0, 7);
}

/** First and last local date of a "YYYY-MM" month. */
export function monthRange(month: string): { start: string; end: string } {
  const [y, m] = month.split("-").map(Number);
  const start = `${month}-01`;
  const nextMonth = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  return { start, end: addDays(nextMonth, -1) };
}

export const isMonth = (v: string | undefined): v is string => Boolean(v && /^\d{4}-(0[1-9]|1[0-2])$/.test(v));

/** Everything the printable doctor report needs for one month. */
export async function loadMonthlyReport(circleId: string, timeZone: string, month: string, now = new Date()) {
  const db = await getDb();
  const { start, end } = monthRange(month);
  const today = localDate(now, timeZone);
  const until = end < today ? end : today; // never report on days that haven't happened yet
  const [medications, logs, appointments] = await Promise.all([
    repo.listMedications(db, circleId),
    repo.listDoseLogsSince(db, circleId, zonedTimeToUtc(start, "00:00", timeZone)),
    repo.listAppointments(db, circleId, now),
  ]);
  const adherence = until >= start ? computeAdherenceRange(medications, logs, timeZone, now, start, until) : null;
  return { start, end, until, medications, adherence, appointments };
}
