const express = require("express");
const { db, recordAudit } = require("../db");
const { verifyPassword, hashPassword, signToken, requireAuth } = require("../security");

const router = express.Router();

function buildUserContext(user) {
  const ctx = {
    id: user.id,
    username: user.username,
    email: user.email,
    role: user.role,
    full_name: user.full_name
  };
  if (user.role === "EMPLOYEE") {
    const emp = db.prepare(`SELECT id, emp_id, designation, department FROM employees WHERE user_id = ?`).get(user.id);
    if (emp) {
      ctx.employeeId = emp.id;
      ctx.empId = emp.emp_id;
      ctx.designation = emp.designation;
      ctx.department = emp.department;
    }
  } else if (user.role === "CLIENT") {
    const client = db.prepare(`SELECT id, client_code, company_name FROM clients WHERE user_id = ?`).get(user.id);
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
  if (!identifier || !password) {
    return res.status(400).json({ error: "Username/Email and password are required." });
  }

  const normalized = String(identifier).trim().toLowerCase();
  const user = db
    .prepare(
      `SELECT * FROM users WHERE (lower(username) = ? OR lower(email) = ?) AND is_active = 1`
    )
    .get(normalized, normalized);

  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: "Invalid credentials." });
  }

  const context = buildUserContext(user);
  const token = signToken(context);

  recordAudit(context, "LOGIN", "user", user.id, `${user.role} signed in`);

  res.cookie("tkm_token", token, {
    httpOnly: true,
    sameSite: "lax",
    maxAge: 1000 * 60 * 60 * 12
  });

  res.json({ user: context, token });
});

router.post("/logout", requireAuth, (req, res) => {
  if (req.user.role === "EMPLOYEE" && req.user.employeeId) {
    const activeAtt = db
      .prepare(`SELECT * FROM attendance WHERE employee_id = ? AND status = 'Active' ORDER BY id DESC LIMIT 1`)
      .get(req.user.employeeId);
    if (activeAtt) {
      const nowIso = new Date().toISOString();
      const totalMins = Math.max(
        1,
        Math.round((Date.now() - new Date(activeAtt.punch_in_at).getTime()) / 60000)
      );
      db.prepare(`UPDATE attendance SET punch_out_at = ?, total_minutes = ?, status = 'Completed' WHERE id = ?`).run(
        nowIso,
        totalMins,
        activeAtt.id
      );
      db.prepare(
        `INSERT INTO attendance_incidents (employee_id, attendance_id, incident_type, detected_at, status)
         VALUES (?, ?, 'SIGNOUT', ?, 'LOCKED')`
      ).run(req.user.employeeId, activeAtt.id, nowIso);
    }
  }
  recordAudit(req.user, "LOGOUT", "user", req.user.id, `${req.user.role} signed out`);
  res.clearCookie("tkm_token");
  res.json({ ok: true });
});

router.get("/me", requireAuth, (req, res) => {
  const user = db.prepare(`SELECT * FROM users WHERE id = ? AND is_active = 1`).get(req.user.id);
  if (!user) return res.status(401).json({ error: "User inactive" });
  res.json({ user: buildUserContext(user) });
});

router.post("/change-password", requireAuth, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: "New password must be at least 6 characters." });
  }
  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.user.id);
  if (!user || !verifyPassword(currentPassword, user.password_hash)) {
    return res.status(400).json({ error: "Current password is incorrect." });
  }
  db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(
    hashPassword(newPassword),
    req.user.id
  );
  recordAudit(req.user, "PASSWORD_CHANGED", "user", req.user.id, "Updated account password");
  res.json({ ok: true });
});

module.exports = router;
