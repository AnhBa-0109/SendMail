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

export class ApiError extends Error {
  constructor(
    readonly code: keyof typeof errors,
    readonly details: { retryAfterSeconds?: number; attemptsLeft?: number } = {},
  ) {
    super(errors[code][1]);
  }
}

export function withPost(handler: (request: VercelRequest) => Promise<object>) {
  return async (request: VercelRequest, response: VercelResponse) => {
    response.setHeader("Cache-Control", "no-store");
    try {
      if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        throw new ApiError("METHOD_NOT_ALLOWED");
      }
      const data = await handler(request);
      response.status(200).json({ ok: true, ...data });
    } catch (error) {
      const failure = error instanceof ApiError ? error : new ApiError("INTERNAL_ERROR");
      const [status, message] = errors[failure.code];
      if (failure.details.retryAfterSeconds !== undefined) {
        response.setHeader("Retry-After", failure.details.retryAfterSeconds);
      }
      response.status(status).json({ ok: false, error: failure.code, message, ...failure.details });
    }
  };
}
