const nodemailer = require("nodemailer");
const config = require("./config");

function isMailerConfigured() {
  return Boolean(config.SMTP_USER && config.SMTP_PASS && config.RESET_OTP_RECIPIENT);
}

function createTransport() {
  return nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: {
      user: config.SMTP_USER,
      pass: config.SMTP_PASS
    }
  });
}

async function sendPasswordResetOtpEmail({ otp, username, role }) {
  if (!isMailerConfigured()) {
    const err = new Error(
      "Password reset email service is not configured. Please set SMTP_USER, SMTP_PASS, and RESET_OTP_RECIPIENT."
    );
    err.statusCode = 503;
    throw err;
  }

  const fromName = config.SMTP_FROM_NAME || "LeadNote";
  const transporter = createTransport();
  const safeUser = String(username || "Account").replace(/[<>]/g, "");
  const safeRole = String(role || "").replace(/[<>]/g, "");

  await transporter.sendMail({
    from: `"${fromName}" <${config.SMTP_USER}>`,
    to: config.RESET_OTP_RECIPIENT,
    subject: `${fromName} — Password Reset OTP`,
    text: [
      `Your 6-digit password reset OTP for Techkey Monk Workspace is: ${otp}`,
      ``,
      `Account: ${safeUser}${safeRole ? ` (${safeRole})` : ""}`,
      `This OTP expires in 10 minutes.`,
      ``,
      `If you did not request a password reset, please ignore this email.`
    ].join("\n"),
    html: `
      <div style="font-family:Inter,Arial,sans-serif;max-width:460px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px;background:#ffffff;color:#121620;">
        <h2 style="margin:0 0 8px;font-size:18px;color:#121620;">Password Reset OTP</h2>
        <p style="margin:0 0 16px;font-size:14px;color:#555b68;">
          Use the 6-digit code below to reset the password for
          <strong>${safeUser}</strong>${safeRole ? ` (${safeRole})` : ""}.
        </p>
        <div style="font-size:32px;font-weight:800;letter-spacing:8px;text-align:center;padding:16px;border-radius:10px;background:#f2f4f7;color:#f33a3a;margin:0 0 16px;">
          ${otp}
        </div>
        <p style="margin:0 0 8px;font-size:13px;color:#555b68;">This OTP will expire in <strong>10 minutes</strong>.</p>
        <p style="margin:0;font-size:12px;color:#828a99;">If you did not request this reset, you can safely ignore this email.</p>
      </div>
    `
  });
}

module.exports = {
  isMailerConfigured,
  sendPasswordResetOtpEmail
};
