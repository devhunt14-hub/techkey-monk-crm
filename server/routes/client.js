const express = require("express");
const { db, createNotification, recordAudit } = require("../db");
const { requireAuth, requireRole } = require("../security");
const { broadcastEvent } = require("../events");

const router = express.Router();
router.use(requireAuth, requireRole("CLIENT"));

router.get("/dashboard", (req, res) => {
  const client = db.prepare(`SELECT * FROM clients WHERE id = ?`).get(req.user.clientId);
  if (!client) return res.status(404).json({ error: "Client profile not found" });

  const projects = db
    .prepare(
      `SELECT p.*, e.full_name AS assigned_employee_name, e.emp_id AS assigned_emp_id, e.designation AS assigned_designation
       FROM projects p
       LEFT JOIN employees e ON p.assigned_employee_id = e.id
       WHERE p.client_id = ?
       ORDER BY p.updated_at DESC, p.id DESC`
    )
    .all(client.id);

  const logsStmt = db.prepare(
    `SELECT cl.*, e.full_name AS employee_name
     FROM completion_logs cl
     LEFT JOIN employees e ON cl.employee_id = e.id
     WHERE cl.project_id = ?
     ORDER BY cl.completion_date DESC, cl.id DESC`
  );

  const projectsWithLogs = projects.map((p) => ({
    ...p,
    completion_logs: logsStmt.all(p.id)
  }));

  const quotations = db
    .prepare(`SELECT * FROM quotations WHERE client_id = ? ORDER BY id DESC`)
    .all(client.id);

  const invoices = db
    .prepare(`SELECT * FROM invoices WHERE client_id = ? ORDER BY id DESC`)
    .all(client.id);

  res.json({
    client,
    projects: projectsWithLogs,
    quotations,
    invoices
  });
});

router.post("/quotations/:id/respond", (req, res) => {
  const { decision } = req.body || {};
  if (!["Accepted", "Rejected", "Viewed"].includes(decision)) {
    return res.status(400).json({ error: "Decision must be Viewed, Accepted, or Rejected." });
  }

  const quotation = db
    .prepare(`SELECT * FROM quotations WHERE id = ? AND client_id = ?`)
    .get(Number(req.params.id), req.user.clientId);

  if (!quotation) return res.status(404).json({ error: "Quotation not found" });
  if (quotation.status === "Draft") {
    return res.status(400).json({ error: "Draft quotations cannot be responded to." });
  }

  db.prepare(`UPDATE quotations SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(
    decision,
    quotation.id
  );

  if (decision === "Accepted" || decision === "Rejected") {
    const admins = db.prepare(`SELECT id FROM users WHERE role = 'ADMIN'`).all();
    admins.forEach((a) =>
      createNotification(
        a.id,
        `Quotation ${decision}`,
        `${req.user.companyName} ${decision.toLowerCase()} quotation ${quotation.quotation_number}.`,
        "billing"
      )
    );
    recordAudit(req.user, `QUOTATION_${decision.toUpperCase()}`, "quotation", quotation.id, quotation.quotation_number);
    broadcastEvent("billing_updated", { quotationId: quotation.id, status: decision });
  }

  res.json({ ok: true, status: decision });
});

module.exports = router;
