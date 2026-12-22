const crypto = require("node:crypto");
const express = require("express");
const config = require("../config");
const { db, recordAudit } = require("../db");
const { verifyPassword, hashPassword, signToken, bumpUserTokenVersion, getClientIp, requireAuth } = require("../security");
const { sendPasswordResetOtpEmail } = require("../mailer");

const router = express.Router();

const OTP_SETTING_KEY = "password_reset_otp_json";
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const OTP_RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
const OTP_MAX_ATTEMPTS = 5;

function hashOtp(otp, userId) {
  return crypto
    .createHmac("sha256", config.SESSION_SECRET)
    .update(`${userId}:${String(otp || "").trim()}`)
    .digest("hex");
}

function readOtpRecord() {
  try {
    const raw = db.getSetting(OTP_SETTING_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeOtpRecord(rec) {
  db.setSetting(OTP_SETTING_KEY, rec ? JSON.stringify(rec) : "");
}

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;
const loginAttempts = new Map();

function checkLoginRateLimit(key) {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || now > entry.resetAt) {
    return { blocked: false, remaining: LOGIN_MAX_ATTEMPTS };
  }
  if (entry.count >= LOGIN_MAX_ATTEMPTS) {
    return { blocked: true, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
  }
  return { blocked: false, remaining: LOGIN_MAX_ATTEMPTS - entry.count };
}

function recordFailedLogin(key) {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function clearFailedLogin(key) {
  loginAttempts.delete(key);
}

function buildUserContext(user) {
  const ctx = {
    id: user.id,
    username: user.username,
    email: user.email,
    role: user.role,
    full_name: user.full_name
  };
  if (user.role === "EMPLOYEE") {
    const emp = db.find("employees", (e) => e.user_id === user.id);
    if (emp) {
      ctx.employeeId = emp.id;
      ctx.empId = emp.emp_id;
      ctx.designation = emp.designation;
      ctx.department = emp.department;
    }
  } else if (user.role === "CLIENT") {
    const client = db.find("clients", (c) => c.user_id === user.id);
    if (client) {
      ctx.clientId = client.id;
      ctx.clientCode = client.client_code;
      ctx.companyName = client.company_name;
    }
  }
  return ctx;
}

router.post("/login", (req, res) => {
  const { identifier, password } = req.body || {};
  if (!identifier || !password || typeof identifier !== "string" || typeof password !== "string") {
    return res.status(400).json({ error: "Username/Email and password are required." });
  }

  const normalized = identifier.trim().toLowerCase();
  if (!normalized || normalized.length > 150 || password.length > 200) {
    return res.status(400).json({ error: "Invalid credentials format." });
  }

  const ip = getClientIp(req) || "unknown";
  const rateKey = `${ip}:${normalized}`;
  const rate = checkLoginRateLimit(rateKey);
  if (rate.blocked) {
    return res.status(429).json({
      error: `Too many failed login attempts. Try again in ${rate.retryAfterSec} seconds.`
    });
  }

  const user = db.find(
    "users",
    (u) =>
      u.is_active === 1 &&
      (String(u.username || "").toLowerCase() === normalized ||
        String(u.email || "").toLowerCase() === normalized)
  );

  if (!user || !verifyPassword(password, user.password_hash)) {
    recordFailedLogin(rateKey);
    return res.status(401).json({ error: "Invalid credentials." });
  }

  clearFailedLogin(rateKey);
  const context = buildUserContext(user);
  const token = signToken(context);

  recordAudit(context, "LOGIN", "user", user.id, `${user.role} signed in`);

  const isHttps = Boolean(config.IS_VERCEL || req.secure || req.headers["x-forwarded-proto"] === "https");
  res.cookie("tkm_token", token, {
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax",
    path: "/",
    maxAge: config.TOKEN_TTL_MS
  });

  res.json({ user: context });
});

router.post("/logout", requireAuth, (req, res) => {
  if (req.user.role === "EMPLOYEE" && req.user.employeeId) {
    const activeList = db
      .all("attendance", (a) => a.employee_id === req.user.employeeId && a.status === "Active")
      .sort((a, b) => b.id - a.id);
    const activeAtt = activeList[0];
    if (activeAtt) {
      const nowIso = new Date().toISOString();
      const totalMins = Math.max(
        1,
        Math.round((Date.now() - new Date(activeAtt.punch_in_at).getTime()) / 60000)
      );
      db.updateById("attendance", activeAtt.id, {
        punch_out_at: nowIso,
        total_minutes: totalMins,
        status: "Completed"
      });
      db.insert("attendance_incidents", {
        employee_id: req.user.employeeId,
        attendance_id: activeAtt.id,
        incident_type: "SIGNOUT",
        detected_at: nowIso,
        resumed_at: "",
        employee_reason: "",
        inactive_minutes: 0,
        geo_enc: "",
        status: "LOCKED"
      });
    }
  }
  bumpUserTokenVersion(req.user.id);
  recordAudit(req.user, "LOGOUT", "user", req.user.id, `${req.user.role} signed out`);
  res.clearCookie("tkm_token", { path: "/" });
  res.json({ ok: true });
});

router.get("/me", requireAuth, (req, res) => {
  const user = db.find("users", (u) => u.id === req.user.id && u.is_active === 1);
  if (!user) return res.status(401).json({ error: "User inactive" });
  res.json({ user: buildUserContext(user) });
});

router.post("/change-password", requireAuth, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (
    !currentPassword ||
    !newPassword ||
    typeof newPassword !== "string" ||
    newPassword.trim().length < 6
  ) {
    return res.status(400).json({ error: "New password must be at least 6 non-space characters." });
  }
  const user = db.getById("users", req.user.id);
  if (!user || !verifyPassword(currentPassword, user.password_hash)) {
    return res.status(400).json({ error: "Current password is incorrect." });
  }
  db.updateById("users", req.user.id, { password_hash: hashPassword(newPassword) });
  bumpUserTokenVersion(req.user.id);
  recordAudit(req.user, "PASSWORD_CHANGED", "user", req.user.id, "Updated account password");
  res.clearCookie("tkm_token", { path: "/" });
  res.json({ ok: true, reloginRequired: true });
});

router.post("/forgot-password", async (req, res) => {
  const { identifier } = req.body || {};
  const normalized = String(identifier || "").trim().toLowerCase();
  if (!normalized || normalized.length > 150) {
    return res.status(400).json({ error: "Please enter your username or email." });
  }

  const user = db.find(
    "users",
    (u) =>
      u.is_active === 1 &&
      (String(u.username || "").toLowerCase() === normalized ||
        String(u.email || "").toLowerCase() === normalized)
  );
  if (!user) {
    return res.status(404).json({ error: "No active account found with that username or email." });
  }

  const now = Date.now();
  const prev = readOtpRecord();
  if (prev && prev.lastSentAt && now - prev.lastSentAt < OTP_RESEND_COOLDOWN_MS) {
    const waitSec = Math.ceil((OTP_RESEND_COOLDOWN_MS - (now - prev.lastSentAt)) / 1000);
    return res.status(429).json({ error: `Please wait ${waitSec} seconds before requesting another OTP.` });
  }

  const otp = String(crypto.randomInt(100000, 1000000));
  const record = {
    userId: user.id,
    otpHash: hashOtp(otp, user.id),
    expiresAt: now + OTP_TTL_MS,
    lastSentAt: now,
    attempts: 0
  };

  try {
    await sendPasswordResetOtpEmail({
      otp,
      username: user.username,
      role: user.role
    });
  } catch (err) {
    const status = err.statusCode || 502;
    return res.status(status).json({ error: err.message || "Failed to send OTP email." });
  }

  writeOtpRecord(record);
  recordAudit(
    { id: user.id, full_name: user.full_name || user.username, role: user.role },
    "PASSWORD_RESET_OTP_SENT",
    "user",
    user.id,
    "Sent 6-digit password reset OTP email"
  );

  res.json({
    ok: true,
    message: "A 6-digit OTP has been sent to the registered recovery email."
  });
});

router.post("/reset-password", (req, res) => {
  const { identifier, otp, newPassword } = req.body || {};
  const normalized = String(identifier || "").trim().toLowerCase();
  const cleanOtp = String(otp || "").trim();

  if (!normalized || !/^\d{6}$/.test(cleanOtp)) {
    return res.status(400).json({ error: "Please enter a valid 6-digit OTP." });
  }
  if (!newPassword || typeof newPassword !== "string" || newPassword.trim().length < 6) {
    return res.status(400).json({ error: "New password must be at least 6 non-space characters." });
  }
  if (newPassword.length > 200) {
    return res.status(400).json({ error: "Password is too long." });
  }

  const user = db.find(
    "users",
    (u) =>
      u.is_active === 1 &&
      (String(u.username || "").toLowerCase() === normalized ||
        String(u.email || "").toLowerCase() === normalized)
  );
  if (!user) {
    return res.status(400).json({ error: "Invalid OTP or account." });
  }

  const rec = readOtpRecord();
  if (!rec || rec.userId !== user.id || !rec.otpHash || !rec.expiresAt) {
    return res.status(400).json({ error: "No active OTP found. Please request a new OTP." });
  }
  if (Date.now() > Number(rec.expiresAt)) {
    writeOtpRecord(null);
    return res.status(400).json({ error: "OTP has expired. Please request a new OTP." });
  }
  if (Number(rec.attempts || 0) >= OTP_MAX_ATTEMPTS) {
    writeOtpRecord(null);
    return res.status(429).json({ error: "Too many invalid OTP attempts. Please request a new OTP." });
  }

  const expected = Buffer.from(String(rec.otpHash), "hex");
  const actual = Buffer.from(hashOtp(cleanOtp, user.id), "hex");
  const match = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);

  if (!match) {
    const nextAttempts = Number(rec.attempts || 0) + 1;
    if (nextAttempts >= OTP_MAX_ATTEMPTS) {
      writeOtpRecord(null);
      return res.status(429).json({ error: "Too many invalid OTP attempts. Please request a new OTP." });
    }
    writeOtpRecord({ ...rec, attempts: nextAttempts });
    return res.status(400).json({
      error: `Invalid OTP. ${OTP_MAX_ATTEMPTS - nextAttempts} attempt(s) remaining.`
    });
  }

  db.updateById("users", user.id, { password_hash: hashPassword(newPassword) });
  bumpUserTokenVersion(user.id);
  writeOtpRecord(null);
  recordAudit(
    { id: user.id, full_name: user.full_name || user.username, role: user.role },
    "PASSWORD_RESET_OTP",
    "user",
    user.id,
    "Reset password using 6-digit email OTP"
  );
  res.clearCookie("tkm_token", { path: "/" });
  res.json({ ok: true, message: "Password reset successfully. Please sign in with your new password." });
});

module.exports = router;
