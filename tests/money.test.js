import { test } from "node:test";
import assert from "node:assert/strict";
import {
  pesosToCentavos,
  centavosToPesos,
  centavosToDecimalString,
  asCentavos,
  sumPesos,
  addPesos,
  subPesos,
  dataPesosToCentavos,
} from "../src/money.js";

test("pesosToCentavos avoids binary-float rounding traps", () => {
  assert.equal(pesosToCentavos(1.005), 101);
  assert.equal(pesosToCentavos(4.35), 435);
  assert.equal(pesosToCentavos("100.50"), 10050);
  assert.equal(pesosToCentavos(-1.5), -150);
});

test("pesosToCentavos treats empty and invalid input as zero", () => {
  assert.equal(pesosToCentavos(""), 0);
  assert.equal(pesosToCentavos(null), 0);
  assert.equal(pesosToCentavos(undefined), 0);
  assert.equal(pesosToCentavos("abc"), 0);
});

test("centavosToPesos converts back", () => {
  assert.equal(centavosToPesos(10050), 100.5);
  assert.equal(centavosToPesos("x"), 0);
});

test("centavosToDecimalString uses integer math only", () => {
  assert.equal(centavosToDecimalString(12345), "123.45");
  assert.equal(centavosToDecimalString(100), "1.00");
  assert.equal(centavosToDecimalString(-5), "-0.05");
});

test("asCentavos coerces junk into whole numbers", () => {
  assert.equal(asCentavos("x"), 0);
  assert.equal(asCentavos(10.6), 11);
});

test("sums do not drift", () => {
  assert.equal(addPesos(0.1, 0.2), 0.3);
  assert.equal(
    sumPesos([{ a: 1.1 }, { a: 2.2 }], (x) => x.a),
    3.3,
  );
  assert.equal(subPesos(0.3, 0.1), 0.2);
});

test("dataPesosToCentavos converts legacy peso data", () => {
  const out = dataPesosToCentavos({ transactions: [{ amount: 1.5 }] });
  assert.equal(out.transactions[0].amount, 150);
});
