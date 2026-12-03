import { requireEmailIdentity } from "../lib/auth";
import { getDatabase } from "../lib/firebase";
import { ApiError, withPost } from "../lib/http";
import { verifyCode } from "../lib/verification";

export default withPost(async (request) => {
  const identity = await requireEmailIdentity(request);
  const contentType = request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") throw new ApiError("INVALID_FORMAT");

  let code: unknown;
  try {
    code = request.body?.code;
  } catch {
    throw new ApiError("INVALID_FORMAT");
  }
  if (typeof code !== "string" || code.length !== 6 || !/^[0-9]{6}$/.test(code)) {
    throw new ApiError("INVALID_FORMAT");
  }
  await verifyCode(getDatabase(), identity, code);
  return {};
});
