import test from "node:test";
import assert from "node:assert/strict";
import { encryptJSON, decryptEnvelope, isEncryptedEnvelope } from "../src/backupCrypto.js";

const backup = { kwentaBackupVersion: 1, data: { transactions: [{ id: "t1", amount: 100.5 }] } };

test("encrypt then decrypt returns the original data", async () => {
  const env = await encryptJSON(backup, "correct horse");
  assert.equal(isEncryptedEnvelope(env), true);
  assert.deepEqual(await decryptEnvelope(env, "correct horse"), backup);
});

test("a wrong password fails with a friendly error", async () => {
  const env = await encryptJSON(backup, "right");
  await assert.rejects(() => decryptEnvelope(env, "wrong"), /password is wrong/);
});

test("a tampered file fails instead of returning garbage", async () => {
  const env = await encryptJSON(backup, "pw");
  const bytes = Buffer.from(env.ciphertext, "base64");
  bytes[0] ^= 0xff;
  env.ciphertext = bytes.toString("base64");
  await assert.rejects(() => decryptEnvelope(env, "pw"));
});

test("each export uses a fresh salt and IV", async () => {
  const a = await encryptJSON(backup, "pw");
  const b = await encryptJSON(backup, "pw");
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.iv, b.iv);
});

test("isEncryptedEnvelope rejects ordinary backups", () => {
  assert.equal(isEncryptedEnvelope(backup), false);
  assert.equal(isEncryptedEnvelope(null), false);
});