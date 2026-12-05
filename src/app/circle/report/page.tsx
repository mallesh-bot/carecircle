import type { Metadata } from "next";
import Link from "next/link";
import { PrintButton } from "@/components/PrintButton";
import { currentMonth, isMonth, loadMonthlyReport } from "@/lib/report";
import { requireViewer } from "@/lib/session";
import { addDays, formatDateTime } from "@/lib/time";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Doctor report", robots: { index: false } };

const MONTH = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const DAY = new Intl.DateTimeFormat("en-IN", { day: "numeric", timeZone: "UTC" });
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const monthLabel = (month: string) => MONTH.format(new Date(`${month}-01T00:00:00Z`));
const shiftMonth = (month: string, delta: number) => {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

function cellTone(taken: number, missed: number): { className: string; label: string } {
  const total = taken + missed;
  if (total === 0) return { className: "bg-stone-100 text-stone-400", label: "no doses due" };
  const pct = Math.round((taken / total) * 100);
  if (pct === 100) return { className: "bg-[var(--ok-soft)] text-[var(--ok)]", label: `all ${total} taken` };
  if (pct >= 50) return { className: "bg-[var(--warn-soft)] text-[var(--warn)]", label: `${taken} of ${total} taken` };
  return { className: "bg-[var(--danger-soft)] text-[var(--danger)]", label: `${taken} of ${total} taken` };
}

/**
 * Printable monthly adherence report to take to the doctor: overall and
 * per-medicine adherence, a day-by-day calendar, the missed doses, and the
 * current medicine list with allergies.
 */
export default async function ReportPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const { circle } = await requireViewer();
  const now = new Date();
  const { month: requested } = await searchParams;
  const thisMonth = currentMonth(now, circle.timezone);
  const month = isMonth(requested) && requested <= thisMonth ? requested : thisMonth;
  const { start, end, until, medications, adherence, appointments } = await loadMonthlyReport(circle.id, circle.timezone, month, now);
  const days = new Map(adherence?.days.map((d) => [d.date, d]) ?? []);
  const leadingBlanks = new Date(`${start}T00:00:00Z`).getUTCDay();
  const calendar: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) calendar.push(d);
  const active = medications.filter((m) => m.active && (!m.endDate || m.endDate >= start));

  return (
    <main id="main" className="mx-auto max-w-4xl px-4 py-8">
      <nav aria-label="Report navigation" className="no-print mb-6 flex flex-wrap items-center justify-between gap-3">
        <Link href="/circle" className="btn-ghost text-sm">
          ← Back to the circle
        </Link>
        <div className="flex items-center gap-2">
          <Link href={`/circle/report?month=${shiftMonth(month, -1)}`} className="btn-ghost text-sm" aria-label={`Previous month, ${monthLabel(shiftMonth(month, -1))}`}>
            ←
          </Link>
          {month < thisMonth && (
            <Link href={`/circle/report?month=${shiftMonth(month, 1)}`} className="btn-ghost text-sm" aria-label={`Next month, ${monthLabel(shiftMonth(month, 1))}`}>
              →
            </Link>
          )}
          <PrintButton />
        </div>
      </nav>

      <article className="card flex flex-col gap-6 print:border-0 print:shadow-none">
        <header className="border-b border-[var(--line)] pb-4">
          <p className="text-sm font-semibold uppercase tracking-wider text-[var(--brand)]">Medication adherence report</p>
          <h1 className="text-3xl font-extrabold">{circle.elderName}</h1>
          <p className="text-[var(--muted)]">
            {monthLabel(month)}
            {until < end && ` (1 – ${DAY.format(new Date(`${until}T00:00:00Z`))}, month in progress)`}
          </p>
          <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            {circle.conditions && (
              <div>
                <dt className="inline font-semibold">Conditions: </dt>
                <dd className="inline">{circle.conditions}</dd>
              </div>
            )}
            <div>
              <dt className="inline font-semibold">Allergies: </dt>
              <dd className={`inline ${circle.allergies ? "font-bold text-[var(--danger)]" : ""}`}>{circle.allergies || "None recorded"}</dd>
            </div>
            {circle.bloodGroup && (
              <div>
                <dt className="inline font-semibold">Blood group: </dt>
                <dd className="inline">{circle.bloodGroup}</dd>
              </div>
            )}
          </dl>
        </header>

        {!adherence ? (
          <p className="text-[var(--muted)]">No data for this month yet.</p>
        ) : (
          <>
            <section aria-labelledby="summary-title">
              <h2 id="summary-title" className="section-title">
                Summary
              </h2>
              <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ["Adherence", adherence.rate === null ? "—" : `${adherence.rate}%`],
                  ["Doses taken", String(adherence.taken)],
                  ["Doses missed", String(adherence.missed)],
                  ["Skipped (by choice)", String(adherence.skipped)],
                ].map(([k, v]) => (
                  <div key={k} className="rounded-xl border border-[var(--line)] p-3 text-center">
                    <dt className="text-xs text-[var(--muted)]">{k}</dt>
                    <dd className="text-2xl font-bold">{v}</dd>
                  </div>
                ))}
              </dl>
            </section>

            <section aria-labelledby="by-med-title">
              <h2 id="by-med-title" className="section-title">
                By medicine
              </h2>
              <table className="mt-3 w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--line)]">
                    <th scope="col" className="py-2">Medicine</th>
                    <th scope="col" className="py-2 text-right">Taken</th>
                    <th scope="col" className="py-2 text-right">Missed</th>
                    <th scope="col" className="py-2 text-right">Skipped</th>
                    <th scope="col" className="py-2 text-right">Adherence</th>
                  </tr>
                </thead>
                <tbody>
                  {adherence.byMedicationDetail
                    .filter((m) => m.taken + m.missed + m.skipped > 0)
                    .map((m) => (
                      <tr key={m.medicationId} className="border-b border-[var(--line)]">
                        <th scope="row" className="py-2 font-semibold">{m.name}</th>
                        <td className="py-2 text-right">{m.taken}</td>
                        <td className={`py-2 text-right ${m.missed ? "font-bold text-[var(--danger)]" : ""}`}>{m.missed}</td>
                        <td className="py-2 text-right">{m.skipped}</td>
                        <td className="py-2 text-right font-semibold">{m.rate === null ? "—" : `${m.rate}%`}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </section>

            <section aria-labelledby="calendar-title">
              <h2 id="calendar-title" className="section-title">
                Day by day
              </h2>
              <div className="mt-3 grid grid-cols-7 gap-1 text-center text-xs" role="list" aria-label={`Doses taken each day in ${monthLabel(month)}`}>
                {WEEKDAYS.map((w) => (
                  <span key={w} aria-hidden className="font-semibold text-[var(--muted)]">
                    {w}
                  </span>
                ))}
                {Array.from({ length: leadingBlanks }, (_, i) => (
                  <span key={`blank-${i}`} aria-hidden />
                ))}
                {calendar.map((date) => {
                  const d = days.get(date);
                  const future = date > until;
                  const tone = future ? { className: "text-stone-300", label: "not yet" } : cellTone(d?.taken ?? 0, d?.missed ?? 0);
                  const dayNum = DAY.format(new Date(`${date}T00:00:00Z`));
                  return (
                    <span key={date} role="listitem" className={`rounded-md py-2 font-semibold ${tone.className}`} aria-label={`${dayNum}: ${tone.label}`}>
                      {dayNum}
                    </span>
                  );
                })}
              </div>
              <p className="mt-2 text-xs text-[var(--muted)]">Green: all doses taken · Amber: some missed · Red: most missed · Grey: nothing due</p>
            </section>

            {adherence.missedDoses.length > 0 && (
              <section aria-labelledby="missed-title">
                <h2 id="missed-title" className="section-title">
                  Missed doses ({adherence.missedDoses.length})
                </h2>
                <ul className="mt-2 columns-1 text-sm sm:columns-2">
                  {adherence.missedDoses.slice(0, 40).map((m) => (
                    <li key={`${m.medicationId}-${m.scheduledAt.toISOString()}`} className="py-0.5">
                      {formatDateTime(m.scheduledAt, circle.timezone)} — {m.name}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}

        <section aria-labelledby="meds-title">
          <h2 id="meds-title" className="section-title">
            Current medicines
          </h2>
          {active.length === 0 ? (
            <p className="text-[var(--muted)]">None recorded.</p>
          ) : (
            <ul className="mt-2 text-sm">
              {active.map((m) => (
                <li key={m.id} className="border-b border-[var(--line)] py-1.5">
                  <strong>{m.name}</strong>
                  {m.dosage && ` · ${m.dosage}`} · {m.times.join(", ")}
                  {m.instructions && <span className="text-[var(--muted)]"> · {m.instructions}</span>}
                </li>
              ))}
            </ul>
          )}
        </section>

        {appointments.length > 0 && (
          <section aria-labelledby="appts-title">
            <h2 id="appts-title" className="section-title">
              Upcoming appointments
            </h2>
            <ul className="mt-2 text-sm">
              {appointments.slice(0, 5).map((a) => (
                <li key={a.id}>
                  {formatDateTime(a.startsAt, circle.timezone)} — {a.title}
                  {a.doctor && ` with ${a.doctor}`}
                </li>
              ))}
            </ul>
          </section>
        )}

        <footer className="border-t border-[var(--line)] pt-3 text-xs text-[var(--muted)]">
          Generated by CareCircle from doses logged by the family, caretaker and the elder. A dose counts as missed if nobody logged it within an hour of its time.
        </footer>
      </article>
    </main>
  );
}
