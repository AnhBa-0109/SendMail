import { randomUUID } from "node:crypto";
import { FieldValue, Timestamp, type Firestore } from "firebase-admin/firestore";
import type { EmailIdentity } from "./auth";
import { generateCode, hashCode, matchesCode } from "./code";
import { ApiError, type SetErrorStep } from "./http";

const expiresInSeconds = 600;
const resendAfterSeconds = 60;
const hourMs = 3_600_000;
const reservationMs = 120_000;
const maxSends = 5;
const maxAttempts = 5;

type SendHistory = {
  sentAt?: number[];
  pending?: { id: string; until: number };
};

type Challenge = {
  codeHash: string;
  email: string;
  expiresAt: Timestamp;
  attempts: number;
  deliveryId: string;
  deliveryPending: boolean;
};

export async function sendCode(
  db: Firestore,
  identity: EmailIdentity,
  sendEmail: (email: string, code: string) => Promise<void>,
  setStep?: SetErrorStep,
) {
  const { uid, email } = identity;
  const user = db.collection("users").doc(uid);
  const challenge = db.collection("emailVerifications").doc(uid);
  const limits = db.collection("emailVerificationLimits").doc(uid);
  setStep?.("generate-code");
  const deliveryId = randomUUID();
  const code = generateCode();
  setStep?.("hash-code", code);
  const codeHash = hashCode(identity, code);

  setStep?.("firestore-transaction");
  await db.runTransaction(async (tx) => {
    const [userSnapshot, limitSnapshot] = await tx.getAll(user, limits);
    if (userSnapshot.get("emailVerified") === true) throw new ApiError("ALREADY_VERIFIED");

    const now = Date.now();
    const { sentAt = [], pending } = (limitSnapshot.data() as SendHistory | undefined) ?? {};
    if (pending && pending.until > now) {
      throw new ApiError("RATE_LIMITED", { retryAfterSeconds: Math.ceil((pending.until - now) / 1000) });
    }

    // An interrupted function may have handed the email to SMTP before timing out.
    const recent = [...sentAt, ...(pending ? [pending.until] : [])].filter((time) => time > now - hourMs);
    const lastSentAt = recent.at(-1);
    const nextByCooldown = lastSentAt === undefined ? now : lastSentAt + resendAfterSeconds * 1000;
    const nextByWindow = recent.length >= maxSends ? recent[recent.length - maxSends] + hourMs : now;
    const retryAfterSeconds = Math.ceil((Math.max(nextByCooldown, nextByWindow) - now) / 1000);
    if (retryAfterSeconds > 0) throw new ApiError("RATE_LIMITED", { retryAfterSeconds });

    tx.set(limits, { sentAt: recent, pending: { id: deliveryId, until: now + reservationMs } });
    tx.set(challenge, {
      codeHash,
      email,
      expiresAt: Timestamp.fromMillis(now + expiresInSeconds * 1000),
      attempts: 0,
      lastSentAt: Timestamp.fromMillis(now),
      sendCount: recent.length + 1,
      sendWindowStart: Timestamp.fromMillis(recent[0] ?? now),
      deliveryId,
      deliveryPending: true,
    });
  });

  setStep?.("send-mail");
  try {
    await sendEmail(email, code);
  } catch (error) {
    try {
      await db.runTransaction(async (tx) => {
        const snapshot = await tx.get(limits);
        if (snapshot.get("pending.id") !== deliveryId) return;
        tx.update(limits, { pending: FieldValue.delete() });
        tx.delete(challenge);
      });
    } catch {
      // A temporary Firestore failure leaves the reservation protected by its lease.
    }
    throw new ApiError("EMAIL_SEND_FAILED", {}, { cause: error });
  }

  const sentAt = Date.now();
  setStep?.("firestore-transaction");
  await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(limits);
    if (snapshot.get("pending.id") !== deliveryId) throw new ApiError("INTERNAL_ERROR");

    const recent = ((snapshot.get("sentAt") as number[]) ?? []).filter((time) => time > sentAt - hourMs);
    tx.set(limits, { sentAt: [...recent, sentAt] });
    tx.update(challenge, {
      deliveryPending: false,
      expiresAt: Timestamp.fromMillis(sentAt + expiresInSeconds * 1000),
      lastSentAt: Timestamp.fromMillis(sentAt),
      sendCount: recent.length + 1,
      sendWindowStart: Timestamp.fromMillis(recent[0] ?? sentAt),
    });
  });

  return { expiresInSeconds, resendAfterSeconds };
}

export async function verifyCode(
  db: Firestore,
  identity: EmailIdentity,
  code: string,
  setStep?: SetErrorStep,
): Promise<void> {
  const { uid, email } = identity;
  const challenge = db.collection("emailVerifications").doc(uid);
  const user = db.collection("users").doc(uid);
  setStep?.("hash-code", code);
  const suppliedHash = hashCode(identity, code);

  setStep?.("firestore-transaction");
  const failure = await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(challenge);
    const record = snapshot.data() as Challenge | undefined;
    if (!record || record.email !== email || record.deliveryPending) {
      return new ApiError("CODE_NOT_FOUND");
    }
    if (record.expiresAt.toMillis() <= Date.now()) {
      tx.delete(challenge);
      return new ApiError("CODE_EXPIRED");
    }
    if (record.attempts >= maxAttempts) return new ApiError("TOO_MANY_ATTEMPTS");
    if (!matchesCode(record.codeHash, suppliedHash)) {
      const attempts = record.attempts + 1;
      tx.update(challenge, { attempts });
      return new ApiError("INVALID_CODE", { attemptsLeft: maxAttempts - attempts });
    }

    tx.delete(challenge);
    tx.set(user, { emailVerified: true, emailVerifiedAt: FieldValue.serverTimestamp(), email }, { merge: true });
    return null;
  });

  if (failure) throw failure;
}
