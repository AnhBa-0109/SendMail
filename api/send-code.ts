import { requireEmailIdentity } from "../lib/auth";
import { getDatabase } from "../lib/firebase";
import { withPost } from "../lib/http";
import { sendVerificationEmail } from "../lib/mailer";
import { sendCode } from "../lib/verification";

export default withPost(async (request, setStep) => {
  const identity = await requireEmailIdentity(request, setStep);
  setStep("getDatabase", identity.email);
  return sendCode(getDatabase(), identity, sendVerificationEmail, setStep);
});
