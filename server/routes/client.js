const express = require("express");
const { db, createNotification, recordAudit, getClientAssignedEmployeeIds } = require("../db");
const { requireAuth, requireRole } = require("../security");
const { broadcastEvent } = require("../events");

const router = express.Router();
router.use(requireAuth, requireRole("CLIENT"));

router.get("/dashboard", (req, res) => {
  const client = db.getById("clients", req.user.clientId);
  if (!client) return res.status(404).json({ error: "Client profile not found" });

  const empMap = new Map(db.all("employees").map((e) => [e.id, e]));

  const projects = db
    .all("projects", (p) => p.client_id === client.id)
    .sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")) || b.id - a.id)
    .map((p) => {
      const emp = p.assigned_employee_id ? empMap.get(p.assigned_employee_id) : null;
      return {
        ...p,
        assigned_employee_name: emp ? emp.full_name : null,
        assigned_emp_id: emp ? emp.emp_id : null,
        assigned_designation: emp ? emp.designation : null
      };
    });

  const projectsWithLogs = projects.map((p) => {
    const completion_logs = db
      .all("completion_logs", (cl) => Number(cl.project_id) === Number(p.id))
      .sort((a, b) => String(b.completion_date || "").localeCompare(String(a.completion_date || "")) || b.id - a.id)
      .map((cl) => {
        const emp = cl.employee_id ? empMap.get(Number(cl.employee_id)) : null;
        return {
          ...cl,
          employee_name: emp ? emp.full_name : null
        };
      });
    const feedback = db
      .all("project_feedback", (fb) => Number(fb.project_id) === Number(p.id))
      .sort((a, b) => b.id - a.id)
      .map((fb) => {
        const repEmp = fb.replied_by_employee_id ? empMap.get(Number(fb.replied_by_employee_id)) : null;
        return {
          ...fb,
          replied_by_name: repEmp ? repEmp.full_name : null
        };
      });
    return { ...p, completion_logs, feedback };
  });

  const quotations = db
    .all("quotations", (q) => q.client_id === client.id && q.status !== "Draft")
    .sort((a, b) => b.id - a.id);

  const invoices = db
    .all("invoices", (i) => i.client_id === client.id)
    .sort((a, b) => b.id - a.id);

  const assignedIds = getClientAssignedEmployeeIds(client);
  const assignedMembers = assignedIds
    .map((eid) => empMap.get(eid))
    .filter(Boolean)
    .map((emp) => ({
      id: emp.id,
      emp_id: emp.emp_id,
      full_name: emp.full_name,
      designation: emp.designation || "",
      department: emp.department || "General",
      photo_url: emp.photo_url || ""
    }));

  res.json({
    client,
    assignedMembers,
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

  const quotation = db.find(
    "quotations",
    (q) => q.id === Number(req.params.id) && q.client_id === req.user.clientId
  );

  if (!quotation) return res.status(404).json({ error: "Quotation not found" });
  if (quotation.status === "Draft") {
    return res.status(400).json({ error: "Draft quotations cannot be responded to." });
  }

  db.updateById("quotations", quotation.id, {
    status: decision,
    updated_at: db.nowSql()
  });

  if (decision === "Accepted" || decision === "Rejected") {
    const admins = db.all("users", (u) => u.role === "ADMIN");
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

router.post("/projects/:id/feedback", (req, res) => {
  const project = db.find(
    "projects",
    (p) => p.id === Number(req.params.id) && p.client_id === req.user.clientId
  );
  if (!project) return res.status(404).json({ error: "Project not found." });

  const { completionLogId, commentText, voiceData } = req.body || {};
  const cleanComment = String(commentText || "").trim();
  const cleanVoice = String(voiceData || "").trim();
  if (!cleanComment && !cleanVoice) {
    return res.status(400).json({ error: "Please enter a comment or attach a voice message." });
  }
  if (cleanVoice && !cleanVoice.startsWith("data:audio/")) {
    return res.status(400).json({ error: "Invalid voice message format." });
  }

  const fbRes = db.insert("project_feedback", {
    project_id: project.id,
    completion_log_id: completionLogId ? Number(completionLogId) : null,
    client_id: req.user.clientId,
    comment_text: cleanComment,
    voice_data: cleanVoice,
    seen_by_employee: 0,
    seen_at: "",
    employee_reply: "",
    replied_at: "",
    replied_by_employee_id: null,
    created_at: new Date().toISOString()
  });

  if (project.assigned_employee_id) {
    const emp = db.getById("employees", project.assigned_employee_id);
    if (emp) {
      createNotification(
        emp.user_id,
        "Client Feedback Received",
        `${req.user.companyName || "Client"} sent feedback on "${project.project_name}".`,
        "project"
      );
    }
  }

  db.all("users", (u) => u.role === "ADMIN").forEach((a) =>
    createNotification(
      a.id,
      "Client Project Feedback",
      `${req.user.companyName || "Client"} commented on "${project.project_name}".`,
      "project"
    )
  );

  recordAudit(req.user, "CLIENT_PROJECT_FEEDBACK", "project", project.id, cleanComment.slice(0, 120) || "Voice feedback");
  broadcastEvent("project_updated", { projectId: project.id });

  res.status(201).json({ ok: true, id: fbRes.lastInsertRowid, feedback: fbRes.row });
});

router.delete("/feedback/:id/voice", (req, res) => {
  const fb = db.getById("project_feedback", Number(req.params.id));
  if (!fb || fb.client_id !== req.user.clientId) {
    return res.status(404).json({ error: "Feedback not found." });
  }
  if (Number(fb.seen_by_employee) === 1) {
    return res.status(400).json({ error: "Cannot delete voice message after the employee has seen it." });
  }
  if (!String(fb.comment_text || "").trim()) {
    db.removeById("project_feedback", fb.id);
  } else {
    db.updateById("project_feedback", fb.id, { voice_data: "" });
  }
  recordAudit(req.user, "CLIENT_VOICE_DELETED", "project_feedback", fb.id, "Deleted unseen voice message");
  broadcastEvent("project_updated", { projectId: fb.project_id });
  res.json({ ok: true });
});

router.delete("/feedback/:id", (req, res) => {
  const fb = db.getById("project_feedback", Number(req.params.id));
  if (!fb || fb.client_id !== req.user.clientId) {
    return res.status(404).json({ error: "Feedback not found." });
  }
  if (Number(fb.seen_by_employee) === 1) {
    return res.status(400).json({ error: "Cannot delete feedback after the employee has seen it." });
  }
  db.removeById("project_feedback", fb.id);
  recordAudit(req.user, "CLIENT_FEEDBACK_DELETED", "project_feedback", fb.id, "Deleted unseen feedback");
  broadcastEvent("project_updated", { projectId: fb.project_id });
  res.json({ ok: true });
});

module.exports = router;
