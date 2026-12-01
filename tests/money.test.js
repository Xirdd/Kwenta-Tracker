import test from "node:test";
import assert from "node:assert/strict";
import {
  pesosToCentavos, centavosToPesos, centavosToDecimalString,
  sumPesos, addPesos, subPesos, asCentavos,
} from "../src/money.js";

test("pesosToCentavos avoids float errors", () => {
  assert.equal(pesosToCentavos(1.005), 101); // 1.005 * 100 = 100.49999… in plain floats
  assert.equal(pesosToCentavos(4.35), 435); // 4.35 * 100 = 434.99999…
  assert.equal(pesosToCentavos("100.50"), 10050);
});

test("pesosToCentavos handles empty, bad and negative input", () => {
  assert.equal(pesosToCentavos(""), 0);
  assert.equal(pesosToCentavos(null), 0);
  assert.equal(pesosToCentavos("abc"), 0);
  assert.equal(pesosToCentavos(-2.5), -250);
  assert.equal(Object.is(pesosToCentavos(-0), 0), true); // no negative zero
});

test("centavos round trip", () => {
  assert.equal(centavosToPesos(10050), 100.5);
  assert.equal(centavosToPesos("nope"), 0);
  assert.equal(centavosToDecimalString(10050), "100.50");
  assert.equal(centavosToDecimalString(-5), "-0.05");
  assert.equal(asCentavos(undefined), 0);
});

test("sums stay exact", () => {
  assert.equal(addPesos(0.1, 0.2), 0.3);
  assert.equal(sumPesos(Array(10).fill(0.1)), 1);
  assert.equal(subPesos(10, 0.1), 9.9);
  assert.equal(sumPesos([{ a: 1.1 }, { a: 2.2 }], (x) => x.a), 3.3);
});