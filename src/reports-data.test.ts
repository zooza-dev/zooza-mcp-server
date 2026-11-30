import { describe, expect, it } from "vitest";
import { REPORT_VIEWS, focusReport } from "./reports-data.js";

const range = { from: "2026-09-01", to: "2026-10-01" };

const payload = {
  names: {
    currency: "EUR",
    courses: { "1": "Ballet", "2": "Swimming" },
    places: { "7": "Main hall", "8": "Pool" },
    schedules: { "11": "Ballet Mon", "12": "Ballet Wed", "21": "Swim Tue" },
  },
  companyAll: [
    { period: "2026-09-01", received_payments: 1000, net_revenue: 900, cash_payments_sum: 200, cash_payments_count: 4, card_payments_sum: 800, card_payments_count: 10, refunds: 50, discounts: 20 },
    { period: "2026-10-01", received_payments: 500, net_revenue: 450, cash_payments_sum: 100, cash_payments_count: 2, card_payments_sum: 400, card_payments_count: 5, refunds: 0, discounts: 10 },
  ],
  coursesAll: [
    { period: "2026-09-01", course_id: 1, active_schedules: 2, current_enrollments: 18, new_enrollments: 3, sessions: 8, received_payments: 600, churn_rate: 0.1 },
    { period: "2026-10-01", course_id: 1, active_schedules: 2, current_enrollments: 20, new_enrollments: 2, sessions: 8, received_payments: 300, churn_rate: 0.05 },
    { period: "2026-10-01", course_id: 2, active_schedules: 1, current_enrollments: 9, new_enrollments: 1, sessions: 4, received_payments: 200, churn_rate: 0 },
  ],
  // One row per venue AND programme per month, as api-v1 returns it.
  locationsAll: [
    { period: "2026-09-01", place_id: 7, course_id: 1, active_courses: 1, current_enrollments: 18, new_enrollments: 3, sessions: 8, received_payments: 600 },
    { period: "2026-10-01", place_id: 7, course_id: 1, active_courses: 1, current_enrollments: 20, new_enrollments: 2, sessions: 8, received_payments: 300 },
    { period: "2026-10-01", place_id: 7, course_id: 2, active_courses: 1, current_enrollments: 4, new_enrollments: 0, sessions: 2, received_payments: 80 },
    { period: "2026-10-01", place_id: 8, course_id: 2, active_courses: 1, current_enrollments: 5, new_enrollments: 1, sessions: 2, received_payments: 120 },
  ],
  schedulesAll: [
    { period: "2026-09-01", schedule_id: 11, course_id: 1, current_enrollments: 9, new_enrollments: 2, sessions: 4, received_payments: 300, unpaid_enrollments: 1, churn_rate: 0.1 },
    { period: "2026-10-01", schedule_id: 11, course_id: 1, current_enrollments: 10, new_enrollments: 1, sessions: 4, received_payments: 150, unpaid_enrollments: 2, churn_rate: 0 },
    { period: "2026-10-01", schedule_id: 12, course_id: 1, current_enrollments: 10, new_enrollments: 1, sessions: 4, received_payments: 150, unpaid_enrollments: 0, churn_rate: 0 },
    { period: "2026-10-01", schedule_id: 21, course_id: 2, current_enrollments: 9, new_enrollments: 1, sessions: 4, received_payments: 200, unpaid_enrollments: 0, churn_rate: 0 },
  ],
};

describe("REPORT_VIEWS", () => {
  it("serves every page the report-discovery skill routes to with real numbers", () => {
    for (const v of ["payments", "schedules", "courses", "locations"]) {
      expect(REPORT_VIEWS).toContain(v);
    }
  });

  it("does not offer instructors — api-v1 has no per-instructor table to read", () => {
    // business_instructor_overview does not exist in production (checked 2026-11-30),
    // so the dataset is always empty; a view would always report "no activity".
    expect(REPORT_VIEWS).not.toContain("instructors");
  });
});

describe("focusReport — venues", () => {
  it("adds up a venue's programme rows for the latest month", () => {
    // Venue 7 has two programmes in October: 20 + 4 clients. Reading one row gave 4.
    const r = focusReport(payload, "clients_by_location", range);
    expect(r.rows).toEqual([
      { name: "Main hall", clients: 24, programmes: 2 },
      { name: "Pool", clients: 5, programmes: 1 },
    ]);
    expect(r.headline).toEqual({ total_clients: 29, venue_count: 2 });
  });

  it("locations sums payments over the period and clients over the latest month", () => {
    const r = focusReport(payload, "locations", range);
    expect(r.rows[0]).toEqual({ name: "Main hall", clients: 24, programmes: 2, new_enrollments: 5, sessions: 18, received: 980 });
    expect(r.headline).toEqual({ venue_count: 2, total_clients: 29, received_payments: 1100 });
  });
});

describe("focusReport — programmes and classes", () => {
  it("courses counts classes from the class rows, not from summed monthly counts", () => {
    // active_schedules sums to 4 across the two months for Ballet; it has 2 classes.
    const r = focusReport(payload, "courses", range);
    expect(r.rows[0]).toEqual({ name: "Ballet", clients: 20, new_enrollments: 5, classes: 2, sessions: 16, received: 900, churn_pct: 5 });
    expect(r.headline.programme_count).toBe(2);
    expect(r.headline.received_payments).toBe(1100);
  });

  it("schedules lists each class with its programme, sorted by payments received", () => {
    const r = focusReport(payload, "schedules", range);
    expect(r.rows.map((x) => x.name)).toEqual(["Ballet Mon", "Swim Tue", "Ballet Wed"]);
    expect(r.rows[0]).toMatchObject({ programme: "Ballet", clients: 10, received: 450, unpaid: 2 });
    expect(r.headline).toEqual({ class_count: 3, total_clients: 29, received_payments: 800, total_sessions: 16 });
  });
});

describe("focusReport — payments", () => {
  it("breaks payments down by method and leaves out unused methods", () => {
    const r = focusReport(payload, "payments", range);
    expect(r.rows).toEqual([
      { method: "Card", amount: 1200, count: 15 },
      { method: "Cash", amount: 300, count: 6 },
    ]);
    expect(r.headline).toEqual({ received_payments: 1500, net_revenue: 1350, refunds: 50, discounts: 30, top_method: "Card" });
  });

  it("says so when nothing was paid", () => {
    expect(focusReport({ names: {} }, "payments", range).note).toBe("No payments recorded for this period.");
  });
});
