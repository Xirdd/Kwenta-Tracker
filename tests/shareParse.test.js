import { test } from "node:test";
import assert from "node:assert/strict";
import { extractAmount } from "../src/shareParse.js";

test("reads amounts with an explicit currency marker", () => {
  assert.equal(extractAmount("You paid PHP 350.00 to Jollibee"), 350);
  assert.equal(extractAmount("Paid PHP 1,500 via GCash"), 1500);
  assert.equal(extractAmount("Sent ₱1,234.50 to Ana"), 1234.5);
});

test("bare P needs a space or money-style formatting", () => {
  assert.equal(extractAmount("Total P 99"), 99);
  assert.equal(extractAmount("Paid P1,200 today"), 1200);
  assert.equal(extractAmount("Paid P1,234,567.89"), 1234567.89);
});

test("ignores reference numbers and unmarked digits", () => {
  assert.equal(extractAmount("Order #P2093 shipped"), null);
  assert.equal(extractAmount("Your code is 123456"), null);
  assert.equal(extractAmount("Ref 12345"), null);
});

test("empty or zero input gives null", () => {
  assert.equal(extractAmount(""), null);
  assert.equal(extractAmount(null), null);
  assert.equal(extractAmount("PHP 0"), null);
});
