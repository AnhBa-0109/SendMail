import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { FieldValue, Timestamp, type Firestore } from "firebase-admin/firestore";
import sendEndpoint from "../api/send-code";
import verifyEndpoint from "../api/verify-code";
import * as firebase from "../lib/firebase";
import { ApiError, withPost } from "../lib/http";
import { sendCode, verifyCode } from "../lib/verification";

const identity = { uid: "account", email: "listener@example.test" };
const challengePath = "emailVerifications/account";
const limitsPath = "emailVerificationLimits/account";
const userPath = "users/account";

type Document = Record<string, unknown>;

function fakeFirestore() {
  const records = new Map<string, Document>();
  let queue: Promise<unknown> = Promise.resolve();
  function get(path: string) {
    const data = records.get(path);
    return {
      data: () => data,
      get: (key: string) => key.split(".").reduce<unknown>((value, segment) =>
        (value as Document | undefined)?.[segment], data),
    };
  }
  const db = {
    collection: (name: string) => ({ doc: (id: string) => name + "/" + id }),
    runTransaction<T>(operation: (tx: object) => Promise<T>) {
      const result = queue.then(async () => {
        const writes: Array<() => unknown> = [];
        const value = await operation({
          get,
          getAll: (...paths: string[]) => paths.map(get),
          set: (path: string, data: Document, options?: { merge: boolean }) => writes.push(() =>
            records.set(path, options?.merge ? { ...records.get(path), ...data } : data)),
          update: (path: string, data: Document) => writes.push(() => {
            const next = { ...records.get(path) };
            for (const [key, field] of Object.entries(data)) {
              if (field instanceof FieldValue && field.isEqual(FieldValue.delete())) delete next[key];
              else next[key] = field;
            }
            records.set(path, next);
          }),
          delete: (path: string) => writes.push(() => records.delete(path)),
        });
        writes.forEach((write) => write());
        return value;
      });
      queue = result.catch(() => {});
      return result;
    },
  };
  return { db: db as unknown as Firestore, records };
}

const oldSecret = process.env.CODE_HASH_SECRET;
before(() => { process.env.CODE_HASH_SECRET = "test-only-secret-that-is-long-enough"; });
after(() => {
  if (oldSecret === undefined) delete process.env.CODE_HASH_SECRET;
  else process.env.CODE_HASH_SECRET = oldSecret;
});

function hasCode(code: ApiError["code"], details?: ApiError["details"]) {
  return (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, code);
    if (details) assert.deepEqual(error.details, details);
    return true;
  };
}

test("OTP is hashed, bound to the token email and only consumed once", async () => {
  const { db, records } = fakeFirestore();
  records.set(userPath, { displayName: "GrandSoniq" });
  let code = "";
  assert.deepEqual(await sendCode(db, identity, async (email, issued) => {
    assert.equal(email, identity.email);
    code = issued;
  }), { expiresInSeconds: 600, resendAfterSeconds: 60 });
  assert.match(code, /^[0-9]{6}$/);
  assert.match(String(records.get(challengePath)?.codeHash), /^[0-9a-f]{64}$/);
  assert.ok(!Object.values(records.get(challengePath) ?? {}).includes(code));

  await assert.rejects(verifyCode(db, { ...identity, email: "changed@example.test" }, code), hasCode("CODE_NOT_FOUND"));
  const attempts = await Promise.allSettled([verifyCode(db, identity, code), verifyCode(db, identity, code)]);
  assert.equal(attempts[0].status, "fulfilled");
  assert.equal(attempts[1].status, "rejected");
  if (attempts[1].status === "rejected") hasCode("CODE_NOT_FOUND")(attempts[1].reason);
  assert.equal(records.has(challengePath), false);
  assert.equal(records.get(userPath)?.emailVerified, true);
  assert.equal(records.get(userPath)?.email, identity.email);
  assert.equal(records.get(userPath)?.displayName, "GrandSoniq");
  await assert.rejects(sendCode(db, identity, async () => {}), hasCode("ALREADY_VERIFIED"));
});

test("only one concurrent send reaches SMTP and a confirmed failure releases the slot", async () => {
  const { db, records } = fakeFirestore();
  const started = Promise.withResolvers<string>();
  const smtp = Promise.withResolvers<void>();
  const first = sendCode(db, identity, async (_email, code) => {
    started.resolve(code);
    await smtp.promise;
  });

  const code = await started.promise;
  await assert.rejects(verifyCode(db, identity, code), hasCode("CODE_NOT_FOUND"));
  await assert.rejects(sendCode(db, identity, async () => assert.fail()), hasCode("RATE_LIMITED"));
  const failed = assert.rejects(first, hasCode("EMAIL_SEND_FAILED"));
  smtp.reject(new Error("SMTP refused"));
  await failed;
  assert.equal(records.has(challengePath), false);
  assert.deepEqual(records.get(limitsPath)?.sentAt, []);
  await sendCode(db, identity, async () => {});
  await assert.rejects(sendCode(db, identity, async () => assert.fail()), hasCode("RATE_LIMITED"));
});

test("fifth wrong guess persists and locks the challenge until resend", async () => {
  const { db, records } = fakeFirestore();
  let correct = "";
  await sendCode(db, identity, async (_email, code) => { correct = code; });
  const wrong = correct === "000000" ? "000001" : "000000";
  for (let left = 4; left >= 0; left--) {
    await assert.rejects(verifyCode(db, identity, wrong), hasCode("INVALID_CODE", { attemptsLeft: left }));
  }
  assert.equal(records.get(challengePath)?.attempts, 5);
  await assert.rejects(verifyCode(db, identity, correct), hasCode("TOO_MANY_ATTEMPTS"));
});

test("expiry deletes the challenge while the rolling hourly quota is retained", async () => {
  const { db, records } = fakeFirestore();
  const now = Date.now();
  records.set(limitsPath, { sentAt: [5, 4, 3, 2].map((minutes) => now - minutes * 60_000) });
  let code = "";
  await sendCode(db, identity, async (_email, issued) => { code = issued; });
  const challenge = records.get(challengePath);
  assert.ok(challenge);
  challenge.expiresAt = Timestamp.fromMillis(now);
  await assert.rejects(verifyCode(db, identity, code), hasCode("CODE_EXPIRED"));
  assert.equal(records.has(challengePath), false);
  await assert.rejects(sendCode(db, identity, async () => assert.fail()), (error: unknown) => {
    hasCode("RATE_LIMITED")(error);
    assert.ok((error as ApiError).details.retryAfterSeconds! > 60);
    return true;
  });
});

async function callEndpoint(
  endpoint: typeof sendEndpoint,
  method: string,
  requestHeaders: Record<string, string> = {},
) {
  const headers = new Map<string, string>();
  let status: number | undefined;
  let body: Document | undefined;
  const response = {
    setHeader: (name: string, value: string) => headers.set(name, value),
    status: (value: number) => { status = value; return response; },
    json: (value: Document) => { body = value; },
  };
  await endpoint(
    { method, headers: requestHeaders } as Parameters<typeof endpoint>[0],
    response as unknown as Parameters<typeof endpoint>[1],
  );
  return { status, body, headers };
}

test("both routes respond with JSON for wrong methods and missing credentials", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  for (const endpoint of [sendEndpoint, verifyEndpoint]) {
    for (const [method, expectedStatus, expectedError] of [
      ["GET", 405, "METHOD_NOT_ALLOWED"],
      ["POST", 401, "UNAUTHENTICATED"],
    ] as const) {
      const { status, body, headers } = await callEndpoint(endpoint, method);
      assert.equal(status, expectedStatus);
      assert.equal(body?.error, expectedError);
      assert.equal(body?.ok, false);
      assert.equal(headers.get("Cache-Control"), "no-store");
      assert.equal(headers.get("Allow"), method === "GET" ? "POST" : undefined);
    }
  }
  assert.equal(log.mock.callCount(), 0);
});

test("500 responses log the failed step and redact sensitive data from the original error", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const token = "test-request-token";
  const smtpPassword = "test-app-password";
  const privateKey = "-----BEGIN PRIVATE KEY-----\nprivate-material\n-----END PRIVATE KEY-----";
  const oldPassword = process.env.GMAIL_APP_PASSWORD;
  process.env.GMAIL_APP_PASSWORD = smtpPassword;
  t.after(() => {
    if (oldPassword === undefined) delete process.env.GMAIL_APP_PASSWORD;
    else process.env.GMAIL_APP_PASSWORD = oldPassword;
  });

  const { db } = fakeFirestore();
  const send = withPost((_request, setStep) => sendCode(db, identity, async (email, code) => {
    throw Object.assign(
      new Error(`SMTP refused ${email} with OTP=${code}, token=${token}, password=${smtpPassword}, key=${privateKey}`),
      { name: "SmtpError", code: "EAUTH" },
    );
  }, setStep));
  const mailFailure = await callEndpoint(send, "POST", { authorization: `Bearer ${token}` });
  assert.equal(mailFailure.status, 500);
  assert.equal(mailFailure.body?.error, "EMAIL_SEND_FAILED");

  const failedDb = fakeFirestore().db;
  t.mock.method(failedDb, "runTransaction", async () => {
    throw Object.assign(new Error("Firestore unavailable"), { code: 14 });
  });
  const verify = withPost(async (_request, setStep) => {
    await verifyCode(failedDb, identity, "123456", setStep);
    return {};
  });
  const transactionFailure = await callEndpoint(verify, "POST");
  assert.equal(transactionFailure.status, 500);
  assert.equal(transactionFailure.body?.error, "INTERNAL_ERROR");

  t.mock.method(firebase, "getFirebaseAuth", () => ({
    async verifyIdToken(idToken: string) {
      throw Object.assign(new Error(`Auth unavailable for ${idToken}`), { code: "auth/internal-error" });
    },
  }));
  const authFailure = await callEndpoint(sendEndpoint, "POST", { authorization: `Bearer ${token}` });
  assert.equal(authFailure.status, 500);
  assert.equal(authFailure.body?.error, "INTERNAL_ERROR");

  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [
    [{
      step: "send-mail",
      name: "SmtpError",
      code: "EAUTH",
      message: "SMTP refused [REDACTED] with OTP=[REDACTED], token=[REDACTED], password=[REDACTED], key=[REDACTED]",
    }],
    [{ step: "firestore-transaction", name: "Error", code: 14, message: "Firestore unavailable" }],
    [{
      step: "verifyIdToken",
      name: "Error",
      code: "auth/internal-error",
      message: "Auth unavailable for [REDACTED]",
    }],
  ]);
});
