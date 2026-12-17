const express = require("express");
const config = require("../config");
const { db, recordAudit } = require("../db");
const { verifyPassword, hashPassword, signToken, bumpUserTokenVersion, getClientIp, requireAuth } = require("../security");

const router = express.Router();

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

module.exports = router;
