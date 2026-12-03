import type { VercelRequest } from "@vercel/node";
import { getFirebaseAuth } from "./firebase";
import { ApiError, type SetErrorStep } from "./http";

export type EmailIdentity = { uid: string; email: string };

const invalidTokenErrors = new Set([
  "auth/argument-error",
  "auth/invalid-argument",
  "auth/invalid-id-token",
  "auth/id-token-expired",
  "auth/id-token-revoked",
  "auth/user-disabled",
  "auth/user-not-found",
]);

export async function requireEmailIdentity(request: VercelRequest, setStep?: SetErrorStep): Promise<EmailIdentity> {
  const header = request.headers.authorization;
  const token = typeof header === "string" ? /^Bearer ([^\s,]+)$/i.exec(header)?.[1] : undefined;
  if (!token) throw new ApiError("UNAUTHENTICATED");

  setStep?.("getFirebaseAuth");
  const auth = getFirebaseAuth();
  try {
    setStep?.("verifyIdToken");
    const { uid, email } = await auth.verifyIdToken(token);
    if (!email) throw new ApiError("UNAUTHENTICATED");
    return { uid, email };
  } catch (error) {
    if (error && typeof error === "object" && "code" in error &&
        typeof error.code === "string" && invalidTokenErrors.has(error.code)) {
      throw new ApiError("UNAUTHENTICATED");
    }
    throw error;
  }
}
