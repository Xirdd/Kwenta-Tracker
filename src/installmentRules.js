import { sumPesos } from "./money.js";

// Pure installment rules: due dates, plan shape, progress and balance. No app
// state, storage or network in here, so it can be unit-tested on its own
// (tests/installmentRules.test.js). installments.js re-exports everything.

// Matches Shopee SPayLater cycles.
export const DUE_RULES = [
  { id: "15th", label: "15th of the month", short: "15th" },
  { id: "last", label: "Last day of the month", short: "Month end" },
];
export const RULE_IDS = DUE_RULES.map((r) => r.id);
export const DEFAULT_RULE = "last";

export const pad = (n) => String(n).padStart(2, "0");

export function daysInMonth(y, m /* 1-indexed */) {
  return new Date(y, m, 0).getDate();
}

export function dueDayFor(rule, monthKey) {
  if (rule === "15th") return 15;
  const [y, m] = monthKey.split("-").map(Number);
  return daysInMonth(y, m); // 28/29/30/31, so "last day" is always real
}

// "YYYY-MM-DD" for the plan's due date in the given "YYYY-MM" month.
export function dueDateFor(rule, monthKey) {
  return `${monthKey}-${pad(dueDayFor(rule, monthKey))}`;
}

export function dueRuleLabel(rule, { short = false } = {}) {
  const found = DUE_RULES.find((r) => r.id === rule) || DUE_RULES[1];
  return short ? found.short : found.label;
}

export function nextMonthKey(monthKey) {
  let [y, m] = monthKey.split("-").map(Number);
  m += 1;
  if (m > 12) {
    m = 1;
    y += 1;
  }
  return `${y}-${pad(m)}`;
}

// ── Create / edit / delete ──────────────────────────────────────────────
export function clampInt(n, min, max) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return min;
  return Math.min(Math.max(v, min), max);
}

// Cleans form input into the stored shape. Remaining months defaults to the
// full term and can never exceed it.
export function normalize(f) {
  const totalMonths = clampInt(f.totalMonths, 1, 120);
  const hasRemaining =
    f.remainingMonths !== undefined &&
    f.remainingMonths !== null &&
    f.remainingMonths !== "";
  return {
    name: String(f.name || "").trim(),
    totalAmount: Number(f.totalAmount) || 0,
    monthlyAmount: Number(f.monthlyAmount) || 0,
    totalMonths,
    remainingMonths: hasRemaining
      ? clampInt(f.remainingMonths, 0, totalMonths)
      : totalMonths,
    dueRule: RULE_IDS.includes(f.dueRule) ? f.dueRule : DEFAULT_RULE,
  };
}

export function paidCount(plan) {
  return Math.max(0, plan.totalMonths - plan.remainingMonths);
}

export function isActive(plan) {
  return plan.active !== false && plan.remainingMonths > 0;
}

export function progressLabel(plan) {
  if (plan.remainingMonths <= 0) return "Completed";
  return `Month ${Math.min(plan.totalMonths, paidCount(plan) + 1)} of ${plan.totalMonths}`;
}

export function progressPercent(plan) {
  return plan.totalMonths > 0
    ? Math.min(100, (paidCount(plan) / plan.totalMonths) * 100)
    : 0;
}

// What is still owed: remaining payments at the monthly amount.
export function remainingBalance(plan) {
  return sumPesos(
    Array.from({ length: plan.remainingMonths }),
    () => plan.monthlyAmount,
  );
}
