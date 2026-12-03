import nodemailer from "nodemailer";

let transporter: ReturnType<typeof nodemailer.createTransport> | undefined;

export async function sendVerificationEmail(email: string, code: string): Promise<void> {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) throw new Error("SMTP credentials are missing");

  transporter ??= nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user, pass },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });

  const { accepted } = await transporter.sendMail({
    from: { name: process.env.MAIL_FROM_NAME || "GrandSoniq", address: user },
    to: [{ name: "", address: email }],
    subject: "Mã xác nhận email GrandSoniq",
    text: [
      "Mã xác nhận GrandSoniq của bạn là " + code + ".",
      "Mã hết hạn sau 10 phút. Đừng chia sẻ mã này với bất kỳ ai.",
    ].join("\n\n"),
  });
  if (accepted.length !== 1) throw new Error("SMTP did not accept the recipient");
}
