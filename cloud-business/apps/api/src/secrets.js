import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

function keyBytes(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value)) {
    throw new Error("BIFROST_KEY_ENCRYPTION_KEY must be a 32-byte hexadecimal key");
  }
  return Buffer.from(value, "hex");
}

export function encryptSecret(plaintext, keyHex) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(keyHex), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64")
  };
}

export function decryptSecret(encrypted, keyHex) {
  if (!encrypted || typeof encrypted.ciphertext !== "string" ||
      typeof encrypted.iv !== "string" || typeof encrypted.authTag !== "string") {
    throw new Error("Encrypted credential is incomplete");
  }
  const decipher = createDecipheriv("aes-256-gcm", keyBytes(keyHex), Buffer.from(encrypted.iv, "base64"));
  decipher.setAuthTag(Buffer.from(encrypted.authTag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(encrypted.ciphertext, "base64")),
    decipher.final()
  ]).toString("utf8");
}
