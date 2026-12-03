import type { VercelRequest, VercelResponse } from "@vercel/node";

const errors = {
  INVALID_FORMAT: [400, "Mã xác nhận phải gồm đúng 6 chữ số."],
  CODE_NOT_FOUND: [400, "Chưa có mã xác nhận. Hãy yêu cầu gửi mã."],
  CODE_EXPIRED: [400, "Mã xác nhận đã hết hạn. Hãy yêu cầu mã mới."],
  INVALID_CODE: [400, "Mã xác nhận không đúng."],
  ALREADY_VERIFIED: [400, "Email của bạn đã được xác nhận."],
  UNAUTHENTICATED: [401, "Hãy đăng nhập lại bằng tài khoản có email."],
  METHOD_NOT_ALLOWED: [405, "Chỉ hỗ trợ phương thức POST."],
  RATE_LIMITED: [429, "Bạn vừa yêu cầu gửi mã. Hãy chờ trước khi thử lại."],
  TOO_MANY_ATTEMPTS: [429, "Bạn đã nhập sai quá nhiều lần. Hãy yêu cầu mã mới."],
  INTERNAL_ERROR: [500, "Hệ thống đang gặp sự cố. Hãy thử lại sau."],
  EMAIL_SEND_FAILED: [500, "Không gửi được email xác nhận. Hãy thử lại sau."],
} as const;

export type SetErrorStep = (step: string, ...sensitiveValues: string[]) => void;

export class ApiError extends Error {
  constructor(
    readonly code: keyof typeof errors,
    readonly details: { retryAfterSeconds?: number; attemptsLeft?: number } = {},
    options?: ErrorOptions,
  ) {
    super(errors[code][1], options);
  }
}

function logError(step: string, error: unknown, authorization: unknown, sensitiveValues: string[]) {
  const privateKey = process.env.FIREBASE_PRIVATE_KEY;
  const secrets = [
    ...sensitiveValues,
    typeof authorization === "string" ? authorization.replace(/^Bearer\s+/i, "") : undefined,
    process.env.GMAIL_APP_PASSWORD,
    process.env.CODE_HASH_SECRET,
    privateKey,
    privateKey?.replace(/\\n/g, "\n"),
  ].filter((value): value is string => Boolean(value)).sort((a, b) => b.length - a.length);

  function redact(value: unknown) {
    if (typeof value !== "string" && typeof value !== "number") return undefined;
    let safe = String(value);
    for (const secret of secrets) safe = safe.replaceAll(secret, "[REDACTED]");
    safe = safe
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[REDACTED]")
      .replace(/\bBearer\s+[^\s,"';<>]+|\beyJ[\w-]+\.[\w-]+\.[\w-]+/gi, "[REDACTED]")
      .replace(/[^\s<>()\[\],;"\\]+@[\w.-]+/g, "[REDACTED]")
      .replace(/\b\d{6}\b/g, "[REDACTED]");
    return typeof value === "number" && safe === String(value) ? value : safe;
  }

  const original = error instanceof ApiError && "cause" in error ? error.cause : error;
  const fields = original && typeof original === "object"
    ? original as { name?: unknown; code?: unknown; message?: unknown }
    : { message: original };
  console.error({ step, name: redact(fields.name), code: redact(fields.code), message: redact(fields.message) });
}

export function withPost(handler: (request: VercelRequest, setStep: SetErrorStep) => Promise<object>) {
  return async (request: VercelRequest, response: VercelResponse) => {
    let step = "request";
    const sensitiveValues: string[] = [];
    response.setHeader("Cache-Control", "no-store");
    try {
      if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        throw new ApiError("METHOD_NOT_ALLOWED");
      }
      const data = await handler(request, (nextStep, ...values) => {
        step = nextStep;
        sensitiveValues.push(...values);
      });
      step = "write-response";
      response.status(200).json({ ok: true, ...data });
    } catch (error) {
      const failure = error instanceof ApiError ? error : new ApiError("INTERNAL_ERROR");
      if (failure.code === "INTERNAL_ERROR" || failure.code === "EMAIL_SEND_FAILED") {
        logError(step, error, request.headers.authorization, sensitiveValues);
      }
      const [status, message] = errors[failure.code];
      if (failure.details.retryAfterSeconds !== undefined) {
        response.setHeader("Retry-After", failure.details.retryAfterSeconds);
      }
      response.status(status).json({ ok: false, error: failure.code, message, ...failure.details });
    }
  };
}
