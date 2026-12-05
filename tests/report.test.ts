import { describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db";
import { computeAdherenceRange } from "@/lib/schedule";
import type { DoseLog } from "@/lib/types";
import { med, testDb } from "./helpers";

const holder = vi.hoisted(() => ({ db: null as unknown as Db }));
vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));

const { currentMonth, isMonth, loadMonthlyReport, monthRange } = await import("@/lib/report");
const { seedDemoCircle } = await import("@/lib/demo");

const TZ = "Asia/Kolkata";

describe("month helpers", () => {
  it("finds month boundaries, including leap years and December", () => {
    expect(monthRange("2026-11")).toEqual({ start: "2026-11-01", end: "2026-11-30" });
    expect(monthRange("2028-02")).toEqual({ start: "2028-02-01", end: "2028-02-29" });
    expect(monthRange("2026-12")).toEqual({ start: "2026-12-01", end: "2026-12-31" });
  });

  it("uses the circle's timezone for 'this month' and validates input", () => {
    expect(currentMonth(new Date("2026-11-30T20:00:00Z"), TZ)).toBe("2026-12"); // already 1 Dec in India
    expect(isMonth("2026-11")).toBe(true);
    expect(isMonth("2026-13")).toBe(false);
    expect(isMonth("../x")).toBe(false);
    expect(isMonth(undefined)).toBe(false);
  });
});

describe("computeAdherenceRange", () => {
  it("reports per-medicine counts and lists missed doses newest first", () => {
    const m = med({ times: ["08:00"], createdAt: new Date("2026-10-01T00:00:00Z") });
    const log = (iso: string, status: DoseLog["status"]): DoseLog => ({ id: iso, medicationId: "med-1", scheduledAt: new Date(iso), status, loggedBy: "x", loggedAt: new Date(iso) });
    const logs = [log("2026-11-01T02:30:00Z", "taken"), log("2026-11-02T02:30:00Z", "skipped")];
    const r = computeAdherenceRange([m], logs, TZ, new Date("2026-11-05T12:00:00Z"), "2026-11-01", "2026-11-05");
    expect(r.byMedicationDetail[0]).toMatchObject({ taken: 1, skipped: 1, missed: 3, rate: 25 });
    expect(r.missedDoses.map((d) => d.scheduledAt.toISOString())).toEqual([
      "2026-11-05T02:30:00.000Z",
      "2026-11-04T02:30:00.000Z",
      "2026-11-03T02:30:00.000Z",
    ]);
    expect(r.days).toHaveLength(5);
  });
});

describe("loadMonthlyReport", () => {
  it("reports the month so far without counting future days", async () => {
    holder.db = await testDb();
    const now = new Date("2026-11-15T09:00:00Z");
    const { circle } = await seedDemoCircle(holder.db, "Judge", now);
    const report = await loadMonthlyReport(circle.id, TZ, "2026-11", now);
    expect(report).toMatchObject({ start: "2026-11-01", end: "2026-11-30", until: "2026-11-15" });
    expect(report.adherence?.days).toHaveLength(15);
    expect(report.adherence?.missed).toBeGreaterThan(0);
    expect(report.adherence?.missedDoses.length).toBe(report.adherence?.missed);
    expect(report.medications).toHaveLength(4);

    const future = await loadMonthlyReport(circle.id, TZ, "2026-12", now);
    expect(future.adherence).toBeNull();
  });
});
