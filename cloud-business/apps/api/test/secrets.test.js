import assert from "node:assert/strict";
import { test } from "node:test";
import { decryptSecret, encryptSecret } from "../src/secrets.js";

test("tenant API credentials are encrypted with AES-256-GCM and round-trip", () => {
  const key = "ab".repeat(32);
  const encrypted = encryptSecret("sk-bf-secret-value", key);
  assert.notEqual(encrypted.ciphertext, "sk-bf-secret-value");
  assert.equal(decryptSecret(encrypted, key), "sk-bf-secret-value");
  assert.throws(() => decryptSecret(encrypted, "cd".repeat(32)));
});

test("credential encryption rejects malformed encryption keys", () => {
  assert.throws(() => encryptSecret("secret", "short"));
  assert.throws(() => decryptSecret({ ciphertext: "a", iv: "b", authTag: "c" }, "short"));
});
