import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import type { EmailIdentity } from "./auth";

export function generateCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

export function hashCode({ uid, email }: EmailIdentity, code: string): string {
  const secret = process.env.CODE_HASH_SECRET;
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("CODE_HASH_SECRET must contain at least 32 bytes");
  }
  return createHmac("sha256", secret).update(JSON.stringify([uid, email, code])).digest("hex");
}

export function matchesCode(storedHash: string, suppliedHash: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(storedHash)) return false;
  return timingSafeEqual(Buffer.from(storedHash, "hex"), Buffer.from(suppliedHash, "hex"));
}
