import test from "node:test";
import assert from "node:assert/strict";
import {
  daysInMonth,
  dueDayFor,
  dueDateFor,
  dueRuleLabel,
  nextMonthKey,
  clampInt,
  normalize,
  paidCount,
  isActive,
  progressLabel,
  progressPercent,
  remainingBalance,
} from "../src/installmentRules.js";

test("daysInMonth knows month lengths and leap years", () => {
  assert.equal(daysInMonth(2026, 2), 28);
  assert.equal(daysInMonth(2028, 2), 29); // leap year
  assert.equal(daysInMonth(2026, 4), 30);
  assert.equal(daysInMonth(2026, 12), 31);
});

test('"15th" always falls on the 15th', () => {
  assert.equal(dueDateFor("15th", "2026-11"), "2026-11-15");
  assert.equal(dueDateFor("15th", "2026-02"), "2026-02-15");
});

test('"last" is the real last day, including February', () => {
  assert.equal(dueDateFor("last", "2026-11"), "2026-11-30");
  assert.equal(dueDateFor("last", "2026-12"), "2026-12-31");
  assert.equal(dueDateFor("last", "2026-02"), "2026-02-28");
  assert.equal(dueDateFor("last", "2028-02"), "2028-02-29");
  assert.equal(dueDayFor("last", "2026-09"), 30);
});

test("nextMonthKey rolls over the year", () => {
  assert.equal(nextMonthKey("2026-11"), "2026-12");
  assert.equal(nextMonthKey("2026-12"), "2027-01");
});

test("due rule labels, with a safe fallback", () => {
  assert.equal(dueRuleLabel("15th"), "15th of the month");
  assert.equal(dueRuleLabel("last", { short: true }), "Month end");
  assert.equal(dueRuleLabel("nonsense"), "Last day of the month");
});

test("clampInt keeps numbers in range and survives junk", () => {
  assert.equal(clampInt(5.6, 1, 10), 6);
  assert.equal(clampInt(-3, 1, 10), 1);
  assert.equal(clampInt(999, 1, 120), 120);
  assert.equal(clampInt("abc", 1, 10), 1);
});

test("normalize cleans form input", () => {
  const p = normalize({
    name: "  Acer monitor ",
    totalAmount: "7308",
    monthlyAmount: "2436",
    totalMonths: "3",
    dueRule: "15th",
  });
  assert.deepEqual(p, {
    name: "Acer monitor",
    totalAmount: 7308,
    monthlyAmount: 2436,
    totalMonths: 3,
    remainingMonths: 3,
    dueRule: "15th",
  });
});

test("normalize: remaining months default to the full term and never exceed it", () => {
  assert.equal(normalize({ totalMonths: 6 }).remainingMonths, 6);
  assert.equal(
    normalize({ totalMonths: 6, remainingMonths: "" }).remainingMonths,
    6,
  );
  assert.equal(
    normalize({ totalMonths: 6, remainingMonths: 2 }).remainingMonths,
    2,
  );
  assert.equal(
    normalize({ totalMonths: 6, remainingMonths: 99 }).remainingMonths,
    6,
  );
  assert.equal(
    normalize({ totalMonths: 6, remainingMonths: 0 }).remainingMonths,
    0,
  );
});

test("normalize: bad rule falls back to month end, bad numbers to zero", () => {
  const p = normalize({
    dueRule: "tuesday",
    totalAmount: "x",
    monthlyAmount: null,
  });
  assert.equal(p.dueRule, "last");
  assert.equal(p.totalAmount, 0);
  assert.equal(p.monthlyAmount, 0);
  assert.equal(p.totalMonths, 1);
});

test("progress counts paid months and labels the current one", () => {
  const plan = { totalMonths: 3, remainingMonths: 2, monthlyAmount: 100 };
  assert.equal(paidCount(plan), 1);
  assert.equal(progressLabel(plan), "Month 2 of 3");
  assert.equal(Math.round(progressPercent(plan)), 33);
});

test("a finished plan reads Completed and is no longer active", () => {
  const done = { totalMonths: 3, remainingMonths: 0, monthlyAmount: 100 };
  assert.equal(progressLabel(done), "Completed");
  assert.equal(progressPercent(done), 100);
  assert.equal(isActive(done), false);
});

test("isActive respects the active flag", () => {
  assert.equal(isActive({ totalMonths: 3, remainingMonths: 2 }), true);
  assert.equal(
    isActive({ totalMonths: 3, remainingMonths: 2, active: false }),
    false,
  );
});

test("remainingBalance is exact in pesos", () => {
  assert.equal(
    remainingBalance({ remainingMonths: 2, monthlyAmount: 2436 }),
    4872,
  );
  assert.equal(
    remainingBalance({ remainingMonths: 3, monthlyAmount: 0.1 }),
    0.3,
  );
  assert.equal(remainingBalance({ remainingMonths: 0, monthlyAmount: 500 }), 0);
});
