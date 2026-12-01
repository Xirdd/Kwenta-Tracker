import test from "node:test";
import assert from "node:assert/strict";
import { todayISO, parseISODate, escapeHtml, csvEscape } from "../src/format.js";

test("todayISO uses local date parts, not UTC", () => {
  // 00:30 local on the 5th must still read as the 5th.
  assert.equal(todayISO(new Date(2026, 8, 5, 0, 30)), "2026-09-05");
  assert.equal(todayISO(new Date(2026, 11, 31, 23, 59)), "2026-12-31");
});

test("parseISODate gives local midnight", () => {
  const d = parseISODate("2026-09-16");
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 8);
  assert.equal(d.getDate(), 16);
  assert.equal(d.getHours(), 0);
});

test("escapeHtml blocks markup in user text", () => {
  assert.equal(
    escapeHtml(`<img src=x onerror="a('b')">&`),
    "&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;",
  );
});

test("csvEscape neutralises spreadsheet formulas and quotes", () => {
  assert.equal(csvEscape("=SUM(A1)"), "'=SUM(A1)");
  assert.equal(csvEscape("+1"), "'+1");
  assert.equal(csvEscape('say "hi", ok'), '"say ""hi"", ok"');
  assert.equal(csvEscape(null), "");
});