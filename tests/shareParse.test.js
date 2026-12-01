import test from "node:test";
import assert from "node:assert/strict";
import { extractAmount } from "../src/shareParse.js";

test("finds amounts with a currency marker", () => {
  assert.equal(extractAmount("You paid PHP 350.00 to Jollibee"), 350);
  assert.equal(extractAmount("Sent ₱1,234.50 via GCash"), 1234.5);
  assert.equal(extractAmount("Paid Php500 today"), 500);
});

test("bare P needs a space or money formatting", () => {
  assert.equal(extractAmount("Total P 99"), 99);
  assert.equal(extractAmount("Total P1,234,567.89"), 1234567.89);
  assert.equal(extractAmount("Total P12.50"), 12.5);
});

test("does not mistake reference numbers for money", () => {
  assert.equal(extractAmount("Order #P2093 confirmed"), null);
  assert.equal(extractAmount("Ref 123456789"), null);
  assert.equal(extractAmount("Call 09171234567"), null);
});

test("ignores empty, zero and absurd values", () => {
  assert.equal(extractAmount(""), null);
  assert.equal(extractAmount(null), null);
  assert.equal(extractAmount("PHP 0"), null);
  assert.equal(extractAmount("PHP 9999999999"), null);
});