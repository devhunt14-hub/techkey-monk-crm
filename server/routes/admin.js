const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const config = require("../config");
const { db, createNotification, recordAudit, getOfficeSettings, getBufferSettings, nextCode } = require("../db");
const { requireAuth, requireRole, hashPassword, encryptField, decryptField } = require("../security");
const { broadcastEvent } = require("../events");

const router = express.Router();
router.use(requireAuth, requireRole("ADMIN"));

router.get("/dashboard", (req, res) => {
  const totalEmployees = db.prepare(`SELECT COUNT(*) AS cnt FROM employees`).get().cnt;
  const totalClients = db.prepare(`SELECT COUNT(*) AS cnt FROM clients`).get().cnt;
  const activeProjects = db
    .prepare(`SELECT COUNT(*) AS cnt FROM projects WHERE status NOT IN ('Completed', 'On Hold')`)
    .get().cnt;
  const completedProjects = db
    .prepare(`SELECT COUNT(*) AS cnt FROM projects WHERE status = 'Completed'`)
    .get().cnt;
  const pendingTasks = db
    .prepare(`SELECT COUNT(*) AS cnt FROM tasks WHERE status IN ('Pending', 'Accepted', 'In Progress')`)
    .get().cnt;

  const todayStr = new Date().toISOString().slice(0, 10);
  const todayAttendanceCount = db
    .prepare(`SELECT COUNT(DISTINCT employee_id) AS cnt FROM attendance WHERE work_date = ?`)
    .get(todayStr).cnt;

  const totalMinutes = db
    .prepare(`SELECT COALESCE(SUM(total_minutes), 0) AS mins FROM attendance`)
    .get().mins;

  const revenueRow = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'Paid' THEN grand_total ELSE paid_amount END), 0) AS collected,
         COALESCE(SUM(CASE WHEN status IN ('Pending Payment', 'Partially Paid', 'Overdue') THEN (grand_total - paid_amount) ELSE 0 END), 0) AS outstanding
       FROM invoices WHERE status != 'Cancelled'`
    )
    .get();

  const pendingQuotations = db
    .prepare(`SELECT COUNT(*) AS cnt FROM quotations WHERE status IN ('Draft', 'Sent', 'Viewed', 'Accepted') AND admin_verified = 0`)
    .get().cnt;

  const generatedInvoices = db.prepare(`SELECT COUNT(*) AS cnt FROM invoices`).get().cnt;

  res.json({
    kpis: {
      totalEmployees,
      totalClients,
      activeProjects,
      completedProjects,
      pendingTasks,
      todayAttendanceCount,
      totalWorkingHours: +(totalMinutes / 60).toFixed(1),
      collectedRevenue: revenueRow.collected,
      outstandingRevenue: revenueRow.outstanding,
      pendingQuotations,
      generatedInvoices
    },
    officeGeofence: getOfficeSettings()
  });
});

// Clients
router.get("/clients", (req, res) => {
  const clients = db
    .prepare(
      `SELECT c.*, u.username, u.is_active,
              e.full_name AS assigned_employee_name, e.emp_id AS assigned_emp_id,
              (SELECT COUNT(*) FROM projects p WHERE p.client_id = c.id) AS project_count
       FROM clients c
       JOIN users u ON c.user_id = u.id
       LEFT JOIN employees e ON c.assigned_employee_id = e.id
       ORDER BY c.id DESC`
    )
    .all();
  res.json({ clients });
});

router.post("/clients", (req, res) => {
  const { clientName, companyName, phone, email, address, services, assignedEmployeeId, username, password } = req.body || {};
  if (!clientName || !companyName || !phone || !email || !username || !password) {
    return res.status(400).json({ error: "All client fields including phone, mail address, username, and password are required." });
  }

  const servicesStr = Array.isArray(services)
    ? services.map((s) => String(s).trim()).filter(Boolean).join(", ")
    : String(services || "").trim();

  try {
    const userRes = db
      .prepare(
        `INSERT INTO users (username, email, password_hash, role, full_name) VALUES (?, ?, ?, 'CLIENT', ?)`
      )
      .run(username.trim().toLowerCase(), email.trim().toLowerCase(), hashPassword(password), clientName.trim());

    const clientCode = nextCode("TKM-CL", "clients", "client_code");
    const empIdNum = assignedEmployeeId ? Number(assignedEmployeeId) : null;

    const cRes = db
      .prepare(
        `INSERT INTO clients (user_id, client_code, client_name, company_name, phone, email, address, services, assigned_employee_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        userRes.lastInsertRowid,
        clientCode,
        clientName.trim(),
        companyName.trim(),
        phone.trim(),
        email.trim().toLowerCase(),
        (address || "").trim(),
        servicesStr,
        empIdNum
      );

    if (empIdNum) {
      const emp = db.prepare(`SELECT user_id FROM employees WHERE id = ?`).get(empIdNum);
      if (emp) {
        createNotification(
          emp.user_id,
          "New Client Assigned",
          `Client "${companyName.trim()}" (${clientCode}) has been assigned to you.`,
          "client"
        );
      }
    }

    recordAudit(req.user, "CLIENT_ONBOARDED", "client", cRes.lastInsertRowid, `${companyName} (${clientCode})`);
    broadcastEvent("client_updated", { clientId: cRes.lastInsertRowid, summary: `New client onboarded: ${companyName}` });
    res.status(201).json({ ok: true, id: cRes.lastInsertRowid, clientCode });
  } catch (err) {
    res.status(400).json({ error: err.message.includes("UNIQUE") ? "Username or email already exists." : err.message });
  }
});

router.put("/employees/:id", (req, res) => {
  const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(Number(req.params.id));
  if (!emp) return res.status(404).json({ error: "Employee not found." });

  const {
    fullName,
    phone,
    email,
    aadhaar,
    pan,
    salary,
    bloodGroup,
    socialLinks,
    joiningDate,
    designation,
    department
  } = req.body || {};

  if (!fullName || !phone || !email || !designation || !department) {
    return res.status(400).json({ error: "Required employee fields are missing." });
  }

  try {
    db.prepare(
      `UPDATE employees
       SET full_name = ?, phone = ?, email = ?, aadhaar_enc = ?, pan_enc = ?, salary_enc = ?,
           blood_group = ?, social_links = ?, joining_date = ?, designation = ?, department = ?
       WHERE id = ?`
    ).run(
      fullName.trim(),
      phone.trim(),
      email.trim().toLowerCase(),
      aadhaar !== undefined ? encryptField(aadhaar) : emp.aadhaar_enc,
      pan !== undefined ? encryptField(pan) : emp.pan_enc,
      salary !== undefined ? encryptField(salary) : emp.salary_enc,
      (bloodGroup ?? emp.blood_group).trim(),
      JSON.stringify(socialLinks || JSON.parse(emp.social_links || "{}")),
      joiningDate || emp.joining_date,
      designation.trim(),
      department.trim(),
      emp.id
    );
    db.prepare(`UPDATE users SET full_name = ?, email = ? WHERE id = ?`).run(
      fullName.trim(),
      email.trim().toLowerCase(),
      emp.user_id
    );

    recordAudit(req.user, "EMPLOYEE_UPDATED", "employee", emp.id, `${fullName} (${emp.emp_id})`);
    broadcastEvent("employee_updated", { employeeId: emp.id });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete("/employees/:id", (req, res) => {
  const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(Number(req.params.id));
  if (!emp) return res.status(404).json({ error: "Employee not found." });

  db.prepare(`DELETE FROM users WHERE id = ?`).run(emp.user_id);
  recordAudit(req.user, "EMPLOYEE_DELETED", "employee", emp.id, `${emp.full_name} (${emp.emp_id})`);
  broadcastEvent("employee_updated", { employeeId: emp.id });
  res.json({ ok: true });
});

// Admin Employee Activity & Active/Inactive Capsule Timeline
router.get("/employees/:id/activity", (req, res) => {
  const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(Number(req.params.id));
  if (!emp) return res.status(404).json({ error: "Employee not found." });

  const attendance = db
    .prepare(`SELECT * FROM attendance WHERE employee_id = ? ORDER BY id DESC LIMIT 30`)
    .all(emp.id);

  const incidents = db
    .prepare(`SELECT * FROM attendance_incidents WHERE employee_id = ? ORDER BY id DESC LIMIT 50`)
    .all(emp.id);

  const activeMinutes = attendance.reduce((sum, a) => sum + Number(a.total_minutes || 0), 0);
  const inactiveMinutes = incidents.reduce((sum, i) => sum + Number(i.inactive_minutes || 0), 0);

  res.json({
    employee: {
      id: emp.id,
      emp_id: emp.emp_id,
      full_name: emp.full_name,
      designation: emp.designation,
      department: emp.department,
      photo_url: emp.photo_url
    },
    summary: {
      activeMinutes,
      inactiveMinutes,
      hasLockedIncident: incidents.some((i) => i.status === "LOCKED")
    },
    attendance,
    incidents
  });
});

router.patch("/clients/:id/assign", (req, res) => {
  const { assignedEmployeeId } = req.body || {};
  const client = db.prepare(`SELECT * FROM clients WHERE id = ?`).get(Number(req.params.id));
  if (!client) return res.status(404).json({ error: "Client not found." });

  const empIdNum = assignedEmployeeId ? Number(assignedEmployeeId) : null;
  db.prepare(`UPDATE clients SET assigned_employee_id = ? WHERE id = ?`).run(empIdNum, client.id);

  if (empIdNum) {
    const emp = db.prepare(`SELECT user_id, full_name FROM employees WHERE id = ?`).get(empIdNum);
    if (emp) {
      createNotification(
        emp.user_id,
        "Client Assigned to You",
        `Client "${client.company_name}" (${client.client_code}) is now assigned to you.`,
        "client"
      );
      recordAudit(req.user, "CLIENT_ASSIGNED", "client", client.id, `${client.company_name} -> ${emp.full_name}`);
    }
  } else {
    recordAudit(req.user, "CLIENT_UNASSIGNED", "client", client.id, `${client.company_name} unassigned`);
  }

  broadcastEvent("client_updated", { clientId: client.id });
  res.json({ ok: true });
});

router.put("/clients/:id", (req, res) => {
  const client = db.prepare(`SELECT * FROM clients WHERE id = ?`).get(Number(req.params.id));
  if (!client) return res.status(404).json({ error: "Client not found." });

  const { clientName, companyName, phone, email, address, services, assignedEmployeeId } = req.body || {};
  if (!clientName || !companyName || !phone || !email) {
    return res.status(400).json({ error: "Client name, company, phone, and mail address are required." });
  }

  const servicesStr = Array.isArray(services)
    ? services.map((s) => String(s).trim()).filter(Boolean).join(", ")
    : String(services ?? client.services).trim();
  const empIdNum = assignedEmployeeId ? Number(assignedEmployeeId) : null;

  try {
    db.prepare(
      `UPDATE clients SET client_name = ?, company_name = ?, phone = ?, email = ?, address = ?, services = ?, assigned_employee_id = ? WHERE id = ?`
    ).run(
      clientName.trim(),
      companyName.trim(),
      phone.trim(),
      email.trim().toLowerCase(),
      (address || "").trim(),
      servicesStr,
      empIdNum,
      client.id
    );
    db.prepare(`UPDATE users SET full_name = ?, email = ? WHERE id = ?`).run(
      clientName.trim(),
      email.trim().toLowerCase(),
      client.user_id
    );

    recordAudit(req.user, "CLIENT_UPDATED", "client", client.id, `${companyName} (${client.client_code})`);
    broadcastEvent("client_updated", { clientId: client.id });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete("/clients/:id", (req, res) => {
  const client = db.prepare(`SELECT * FROM clients WHERE id = ?`).get(Number(req.params.id));
  if (!client) return res.status(404).json({ error: "Client not found." });

  db.prepare(`DELETE FROM users WHERE id = ?`).run(client.user_id);
  recordAudit(req.user, "CLIENT_DELETED", "client", client.id, `${client.company_name} (${client.client_code})`);
  broadcastEvent("client_updated", { clientId: client.id });
  broadcastEvent("project_updated", {});
  res.json({ ok: true });
});

// Employees
router.get("/employees", (req, res) => {
  const rows = db
    .prepare(
      `SELECT e.*, u.username, u.is_active,
              (SELECT COUNT(*) FROM tasks t WHERE t.assigned_to_employee_id = e.id AND t.status = 'Completed') AS completed_tasks,
              (SELECT COUNT(*) FROM tasks t WHERE t.assigned_to_employee_id = e.id AND t.status IN ('Pending', 'Accepted', 'In Progress')) AS active_tasks,
              (SELECT COALESCE(SUM(a.total_minutes), 0) FROM attendance a WHERE a.employee_id = e.id) AS total_minutes
       FROM employees e
       JOIN users u ON e.user_id = u.id
       ORDER BY e.id DESC`
    )
    .all();

  const employees = rows.map((e) => ({
    ...e,
    aadhaar: decryptField(e.aadhaar_enc),
    pan: decryptField(e.pan_enc),
    salary: decryptField(e.salary_enc),
    social_links: JSON.parse(e.social_links || "{}")
  }));

  res.json({ employees });
});

router.post("/employees", (req, res) => {
  const {
    fullName,
    phone,
    email,
    username,
    password,
    aadhaar,
    pan,
    salary,
    bloodGroup,
    socialLinks,
    joiningDate,
    designation,
    department
  } = req.body || {};

  if (!fullName || !phone || !email || !username || !password || !designation || !department) {
    return res.status(400).json({ error: "Required employee fields are missing." });
  }

  try {
    const userRes = db
      .prepare(
        `INSERT INTO users (username, email, password_hash, role, full_name) VALUES (?, ?, ?, 'EMPLOYEE', ?)`
      )
      .run(username.trim().toLowerCase(), email.trim().toLowerCase(), hashPassword(password), fullName.trim());

    const empId = nextCode("TKM-EMP", "employees", "emp_id");
    const eRes = db
      .prepare(
        `INSERT INTO employees (
          user_id, emp_id, full_name, phone, email, aadhaar_enc, pan_enc, salary_enc,
          blood_group, social_links, joining_date, designation, department
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        userRes.lastInsertRowid,
        empId,
        fullName.trim(),
        phone.trim(),
        email.trim().toLowerCase(),
        encryptField(aadhaar || ""),
        encryptField(pan || ""),
        encryptField(salary || "0"),
        (bloodGroup || "").trim(),
        JSON.stringify(socialLinks || {}),
        joiningDate || new Date().toISOString().slice(0, 10),
        designation.trim(),
        department.trim()
      );

    recordAudit(req.user, "EMPLOYEE_CREATED", "employee", eRes.lastInsertRowid, `${fullName} (${empId})`);
    broadcastEvent("employee_updated", { employeeId: eRes.lastInsertRowid, summary: `New employee added: ${fullName}` });
    res.status(201).json({ ok: true, id: eRes.lastInsertRowid, empId });
  } catch (err) {
    res.status(400).json({ error: err.message.includes("UNIQUE") ? "Username or email already exists." : err.message });
  }
});

router.put("/employees/:id", (req, res) => {
  const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(Number(req.params.id));
  if (!emp) return res.status(404).json({ error: "Employee not found." });

  const {
    fullName,
    phone,
    email,
    aadhaar,
    pan,
    salary,
    bloodGroup,
    socialLinks,
    joiningDate,
    designation,
    department
  } = req.body || {};

  if (!fullName || !phone || !email || !designation || !department) {
    return res.status(400).json({ error: "Required employee fields are missing." });
  }

  try {
    db.prepare(
      `UPDATE employees
       SET full_name = ?, phone = ?, email = ?, aadhaar_enc = ?, pan_enc = ?, salary_enc = ?,
           blood_group = ?, social_links = ?, joining_date = ?, designation = ?, department = ?
       WHERE id = ?`
    ).run(
      fullName.trim(),
      phone.trim(),
      email.trim().toLowerCase(),
      aadhaar !== undefined ? encryptField(aadhaar) : emp.aadhaar_enc,
      pan !== undefined ? encryptField(pan) : emp.pan_enc,
      salary !== undefined ? encryptField(salary) : emp.salary_enc,
      (bloodGroup ?? emp.blood_group).trim(),
      JSON.stringify(socialLinks || JSON.parse(emp.social_links || "{}")),
      joiningDate || emp.joining_date,
      designation.trim(),
      department.trim(),
      emp.id
    );
    db.prepare(`UPDATE users SET full_name = ?, email = ? WHERE id = ?`).run(
      fullName.trim(),
      email.trim().toLowerCase(),
      emp.user_id
    );

    recordAudit(req.user, "EMPLOYEE_UPDATED", "employee", emp.id, `${fullName} (${emp.emp_id})`);
    broadcastEvent("employee_updated", { employeeId: emp.id });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete("/employees/:id", (req, res) => {
  const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(Number(req.params.id));
  if (!emp) return res.status(404).json({ error: "Employee not found." });

  db.prepare(`DELETE FROM users WHERE id = ?`).run(emp.user_id);
  recordAudit(req.user, "EMPLOYEE_DELETED", "employee", emp.id, `${emp.full_name} (${emp.emp_id})`);
  broadcastEvent("employee_updated", { employeeId: emp.id });
  res.json({ ok: true });
});

// Admin Employee Activity & Active/Inactive Capsule Timeline
router.get("/employees/:id/activity", (req, res) => {
  const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(Number(req.params.id));
  if (!emp) return res.status(404).json({ error: "Employee not found." });

  const attendance = db
    .prepare(`SELECT * FROM attendance WHERE employee_id = ? ORDER BY id DESC LIMIT 30`)
    .all(emp.id);

  const incidents = db
    .prepare(`SELECT * FROM attendance_incidents WHERE employee_id = ? ORDER BY id DESC LIMIT 50`)
    .all(emp.id);

  const activeMinutes = attendance.reduce((sum, a) => sum + Number(a.total_minutes || 0), 0);
  const inactiveMinutes = incidents.reduce((sum, i) => sum + Number(i.inactive_minutes || 0), 0);

  res.json({
    employee: {
      id: emp.id,
      emp_id: emp.emp_id,
      full_name: emp.full_name,
      designation: emp.designation,
      department: emp.department,
      photo_url: emp.photo_url
    },
    summary: {
      activeMinutes,
      inactiveMinutes,
      hasLockedIncident: incidents.some((i) => i.status === "LOCKED")
    },
    attendance,
    incidents
  });
});

// Projects
router.get("/projects", (req, res) => {
  const projects = db
    .prepare(
      `SELECT p.*, c.company_name, c.client_name, c.client_code, e.full_name AS assigned_employee_name, e.emp_id
       FROM projects p
       JOIN clients c ON p.client_id = c.id
       LEFT JOIN employees e ON p.assigned_employee_id = e.id
       ORDER BY p.id DESC`
    )
    .all();

  const logsStmt = db.prepare(
    `SELECT cl.*, e.full_name AS employee_name
     FROM completion_logs cl
     LEFT JOIN employees e ON cl.employee_id = e.id
     WHERE cl.project_id = ? ORDER BY cl.id DESC`
  );

  res.json({
    projects: projects.map((p) => ({ ...p, completion_logs: logsStmt.all(p.id) }))
  });
});

router.post("/projects", (req, res) => {
  const {
    clientId,
    assignedEmployeeId,
    projectName,
    category,
    description,
    liveLink,
    status,
    startDate,
    expectedCompletionDate
  } = req.body || {};

  if (!clientId || !projectName || !startDate || !expectedCompletionDate) {
    return res.status(400).json({ error: "Client, project name, start date, and expected completion date are required." });
  }

  const pRes = db
    .prepare(
      `INSERT INTO projects (
        client_id, assigned_employee_id, project_name, category, description,
        live_link, status, progress_percent, start_date, expected_completion_date
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      Number(clientId),
      assignedEmployeeId ? Number(assignedEmployeeId) : null,
      projectName.trim(),
      (category || "Web Development").trim(),
      (description || "").trim(),
      (liveLink || "").trim(),
      status || (assignedEmployeeId ? "Assigned" : "Not Started"),
      0,
      startDate,
      expectedCompletionDate
    );

  const client = db.prepare(`SELECT user_id FROM clients WHERE id = ?`).get(Number(clientId));
  if (client) {
    createNotification(
      client.user_id,
      "New Project Created",
      `Project "${projectName}" has been added to your portal.`,
      "project"
    );
  }
  if (assignedEmployeeId) {
    const emp = db.prepare(`SELECT user_id FROM employees WHERE id = ?`).get(Number(assignedEmployeeId));
    if (emp) {
      createNotification(emp.user_id, "Project Assigned", `You have been assigned to "${projectName}".`, "project");
    }
  }

  recordAudit(req.user, "PROJECT_CREATED", "project", pRes.lastInsertRowid, projectName);
  broadcastEvent("project_updated", { projectId: pRes.lastInsertRowid });
  res.status(201).json({ ok: true, id: pRes.lastInsertRowid });
});

router.put("/projects/:id", (req, res) => {
  const project = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(Number(req.params.id));
  if (!project) return res.status(404).json({ error: "Project not found." });

  const {
    clientId,
    assignedEmployeeId,
    projectName,
    category,
    description,
    liveLink,
    status,
    progressPercent,
    startDate,
    expectedCompletionDate
  } = req.body || {};

  if (!projectName) return res.status(400).json({ error: "Project name is required." });

  const nextStatus = status || project.status;
  const nextProgress =
    nextStatus === "Completed"
      ? 100
      : progressPercent !== undefined
        ? Math.max(0, Math.min(100, Number(progressPercent)))
        : project.progress_percent;

  db.prepare(
    `UPDATE projects
     SET client_id = ?, assigned_employee_id = ?, project_name = ?, category = ?, description = ?,
         live_link = ?, status = ?, progress_percent = ?, start_date = ?, expected_completion_date = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    clientId ? Number(clientId) : project.client_id,
    assignedEmployeeId !== undefined ? (assignedEmployeeId ? Number(assignedEmployeeId) : null) : project.assigned_employee_id,
    projectName.trim(),
    (category ?? project.category).trim(),
    (description ?? project.description).trim(),
    (liveLink ?? project.live_link).trim(),
    nextStatus,
    nextProgress,
    startDate || project.start_date,
    expectedCompletionDate || project.expected_completion_date,
    project.id
  );

  recordAudit(req.user, "PROJECT_UPDATED", "project", project.id, `${projectName} (${nextStatus})`);
  broadcastEvent("project_updated", { projectId: project.id });
  res.json({ ok: true });
});

router.delete("/projects/:id", (req, res) => {
  const project = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(Number(req.params.id));
  if (!project) return res.status(404).json({ error: "Project not found." });

  db.prepare(`DELETE FROM projects WHERE id = ?`).run(project.id);
  recordAudit(req.user, "PROJECT_DELETED", "project", project.id, project.project_name);
  broadcastEvent("project_updated", { projectId: project.id });
  res.json({ ok: true });
});

// Admin CRUD for Completion Logs
router.post("/projects/:id/logs", (req, res) => {
  const project = db
    .prepare(`SELECT p.*, c.user_id AS client_user_id FROM projects p JOIN clients c ON p.client_id = c.id WHERE p.id = ?`)
    .get(Number(req.params.id));
  if (!project) return res.status(404).json({ error: "Project not found." });

  const { workCompleted, workDescription, projectLink, completionDate, status, progressPercent, additionalNotes } = req.body || {};
  if (!workCompleted || !workDescription || !status) {
    return res.status(400).json({ error: "Work completed, description, and status are required." });
  }

  const nextLink = projectLink !== undefined && projectLink !== "" ? projectLink.trim() : project.live_link;
  const nextProgress =
    status === "Completed" ? 100 : progressPercent !== undefined ? Math.max(0, Math.min(100, Number(progressPercent))) : project.progress_percent;

  const logRes = db
    .prepare(
      `INSERT INTO completion_logs (project_id, employee_id, work_completed, work_description, project_link, completion_date, status, additional_notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      project.id,
      project.assigned_employee_id,
      workCompleted.trim(),
      workDescription.trim(),
      nextLink,
      completionDate || new Date().toISOString().slice(0, 10),
      status,
      (additionalNotes || "").trim()
    );

  db.prepare(`UPDATE projects SET status = ?, live_link = ?, progress_percent = ?, updated_at = datetime('now') WHERE id = ?`).run(
    status,
    nextLink,
    nextProgress,
    project.id
  );

  createNotification(project.client_user_id, "Project Completion Log Added", `${project.project_name}: ${workCompleted} (${status})`, "project");
  recordAudit(req.user, "COMPLETION_LOG_ADDED", "completion_log", logRes.lastInsertRowid, `${project.project_name}: ${workCompleted}`);
  broadcastEvent("project_updated", { projectId: project.id, logId: logRes.lastInsertRowid });
  res.status(201).json({ ok: true, id: logRes.lastInsertRowid });
});

router.put("/completion-logs/:logId", (req, res) => {
  const log = db.prepare(`SELECT * FROM completion_logs WHERE id = ?`).get(Number(req.params.logId));
  if (!log) return res.status(404).json({ error: "Completion log not found." });

  const { workCompleted, workDescription, projectLink, completionDate, status, additionalNotes } = req.body || {};
  db.prepare(
    `UPDATE completion_logs
     SET work_completed = ?, work_description = ?, project_link = ?, completion_date = ?, status = ?, additional_notes = ?
     WHERE id = ?`
  ).run(
    (workCompleted ?? log.work_completed).trim(),
    (workDescription ?? log.work_description).trim(),
    (projectLink ?? log.project_link).trim(),
    completionDate || log.completion_date,
    status || log.status,
    (additionalNotes ?? log.additional_notes).trim(),
    log.id
  );

  recordAudit(req.user, "COMPLETION_LOG_UPDATED", "completion_log", log.id, workCompleted || log.work_completed);
  broadcastEvent("project_updated", { projectId: log.project_id, logId: log.id });
  res.json({ ok: true });
});

router.delete("/completion-logs/:logId", (req, res) => {
  const log = db.prepare(`SELECT * FROM completion_logs WHERE id = ?`).get(Number(req.params.logId));
  if (!log) return res.status(404).json({ error: "Completion log not found." });

  db.prepare(`DELETE FROM completion_logs WHERE id = ?`).run(log.id);
  recordAudit(req.user, "COMPLETION_LOG_DELETED", "completion_log", log.id, log.work_completed);
  broadcastEvent("project_updated", { projectId: log.project_id, logId: log.id });
  res.json({ ok: true });
});

// Tasks (List, Create, Update/Cancel, Transfer)
router.get("/tasks", (req, res) => {
  const tasks = db
    .prepare(
      `SELECT t.*, p.project_name, c.company_name, e.full_name AS assigned_employee_name, e.emp_id
       FROM tasks t
       JOIN projects p ON t.project_id = p.id
       JOIN clients c ON p.client_id = c.id
       LEFT JOIN employees e ON t.assigned_to_employee_id = e.id
       ORDER BY t.id DESC`
    )
    .all();

  const histStmt = db.prepare(
    `SELECT h.*, ef.full_name AS from_name, et.full_name AS to_name
     FROM task_history h
     LEFT JOIN employees ef ON h.from_employee_id = ef.id
     LEFT JOIN employees et ON h.to_employee_id = et.id
     WHERE h.task_id = ? ORDER BY h.id DESC`
  );

  res.json({ tasks: tasks.map((t) => ({ ...t, history: histStmt.all(t.id) })) });
});

router.post("/tasks", (req, res) => {
  const { projectId, assignedToEmployeeId, title, description, priority, dueDate } = req.body || {};
  if (!projectId || !assignedToEmployeeId || !title) {
    return res.status(400).json({ error: "Project, employee, and task title are required." });
  }

  const tRes = db
    .prepare(
      `INSERT INTO tasks (
        project_id, assigned_to_employee_id, assigned_by_user_id, title, description, priority, due_date
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      Number(projectId),
      Number(assignedToEmployeeId),
      req.user.id,
      title.trim(),
      (description || "").trim(),
      priority || "Medium",
      dueDate || ""
    );

  db.prepare(
    `INSERT INTO task_history (task_id, action, to_employee_id, performed_by_user_id, note)
     VALUES (?, 'ASSIGNED', ?, ?, 'Assigned by Admin')`
  ).run(tRes.lastInsertRowid, Number(assignedToEmployeeId), req.user.id);

  const emp = db.prepare(`SELECT user_id FROM employees WHERE id = ?`).get(Number(assignedToEmployeeId));
  if (emp) {
    createNotification(emp.user_id, "New Task Assigned", `Task "${title}" has been assigned to you.`, "task");
  }

  recordAudit(req.user, "TASK_ASSIGNED", "task", tRes.lastInsertRowid, title);
  broadcastEvent("task_updated", { taskId: tRes.lastInsertRowid });
  res.status(201).json({ ok: true, id: tRes.lastInsertRowid });
});

router.post("/tasks/:id/transfer", (req, res) => {
  const { newEmployeeId, note } = req.body || {};
  if (!newEmployeeId) return res.status(400).json({ error: "Target employee is required." });

  const task = db.prepare(`SELECT * FROM tasks WHERE id = ?`).get(Number(req.params.id));
  if (!task) return res.status(404).json({ error: "Task not found." });

  const prevEmpId = task.assigned_to_employee_id;
  const nextEmpId = Number(newEmployeeId);

  db.prepare(
    `UPDATE tasks SET assigned_to_employee_id = ?, status = 'Pending', updated_at = datetime('now') WHERE id = ?`
  ).run(nextEmpId, task.id);

  db.prepare(
    `INSERT INTO task_history (task_id, action, from_employee_id, to_employee_id, performed_by_user_id, note)
     VALUES (?, 'TRANSFERRED', ?, ?, ?, ?)`
  ).run(task.id, prevEmpId, nextEmpId, req.user.id, note || "Transferred by Admin");

  if (prevEmpId) {
    const prevEmp = db.prepare(`SELECT user_id FROM employees WHERE id = ?`).get(prevEmpId);
    if (prevEmp) {
      createNotification(prevEmp.user_id, "Task Transferred", `Task "${task.title}" was reassigned to another team member.`, "task");
    }
  }
  const nextEmp = db.prepare(`SELECT user_id FROM employees WHERE id = ?`).get(nextEmpId);
  if (nextEmp) {
    createNotification(nextEmp.user_id, "Task Transferred to You", `Task "${task.title}" has been transferred to you.`, "task");
  }

  recordAudit(req.user, "TASK_TRANSFERRED", "task", task.id, `${task.title} -> EMP#${nextEmpId}`);
  broadcastEvent("task_updated", { taskId: task.id });
  res.json({ ok: true });
});

router.patch("/tasks/:id/cancel", (req, res) => {
  const task = db.prepare(`SELECT * FROM tasks WHERE id = ?`).get(Number(req.params.id));
  if (!task) return res.status(404).json({ error: "Task not found." });

  db.prepare(`UPDATE tasks SET status = 'Cancelled', updated_at = datetime('now') WHERE id = ?`).run(task.id);
  db.prepare(
    `INSERT INTO task_history (task_id, action, from_employee_id, performed_by_user_id, note)
     VALUES (?, 'CANCELLED', ?, ?, 'Cancelled by Admin')`
  ).run(task.id, task.assigned_to_employee_id, req.user.id);

  recordAudit(req.user, "TASK_CANCELLED", "task", task.id, task.title);
  broadcastEvent("task_updated", { taskId: task.id });
  res.json({ ok: true });
});

router.put("/tasks/:id", (req, res) => {
  const task = db.prepare(`SELECT * FROM tasks WHERE id = ?`).get(Number(req.params.id));
  if (!task) return res.status(404).json({ error: "Task not found." });

  const { title, description, priority, status, progressPercent, dueDate, projectId } = req.body || {};
  if (!title) return res.status(400).json({ error: "Task title is required." });

  db.prepare(
    `UPDATE tasks
     SET project_id = ?, title = ?, description = ?, priority = ?, status = ?, progress_percent = ?, due_date = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    projectId ? Number(projectId) : task.project_id,
    title.trim(),
    (description ?? task.description).trim(),
    priority || task.priority,
    status || task.status,
    progressPercent !== undefined ? Math.max(0, Math.min(100, Number(progressPercent))) : task.progress_percent,
    dueDate !== undefined ? dueDate : task.due_date,
    task.id
  );

  recordAudit(req.user, "TASK_UPDATED", "task", task.id, title);
  broadcastEvent("task_updated", { taskId: task.id });
  res.json({ ok: true });
});

router.delete("/tasks/:id", (req, res) => {
  const task = db.prepare(`SELECT * FROM tasks WHERE id = ?`).get(Number(req.params.id));
  if (!task) return res.status(404).json({ error: "Task not found." });

  db.prepare(`DELETE FROM tasks WHERE id = ?`).run(task.id);
  recordAudit(req.user, "TASK_DELETED", "task", task.id, task.title);
  broadcastEvent("task_updated", { taskId: task.id });
  res.json({ ok: true });
});

// Attendance Monitoring & Geofence Config
router.get("/attendance", (req, res) => {
  const records = db
    .prepare(
      `SELECT a.*, e.full_name, e.emp_id, e.designation
       FROM attendance a
       JOIN employees e ON a.employee_id = e.id
       ORDER BY a.id DESC LIMIT 100`
    )
    .all();
  const bufferRules = db.prepare(`SELECT * FROM buffer_rules ORDER BY id DESC`).all();
  res.json({ records, officeGeofence: getOfficeSettings(), bufferSettings: getBufferSettings(), bufferRules });
});

// Multiple Buffer Time & Salary Deduction Rules CRUD
router.post("/buffer-rules", (req, res) => {
  const { ruleName, bufferType, bufferMinutes, deductionType, deductionAmount, isActive } = req.body || {};
  if (!ruleName || !String(ruleName).trim()) {
    return res.status(400).json({ error: "Rule name is required." });
  }
  const dType = deductionType === "PERCENT" ? "PERCENT" : "FIXED";
  const result = db
    .prepare(
      `INSERT INTO buffer_rules (rule_name, buffer_type, buffer_minutes, deduction_type, deduction_amount, is_active)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      String(ruleName).trim(),
      String(bufferType || "Punch-In Late").trim(),
      Math.max(0, Number(bufferMinutes || 0)),
      dType,
      Math.max(0, Number(deductionAmount || 0)),
      isActive === false ? 0 : 1
    );

  recordAudit(req.user, "BUFFER_RULE_CREATED", "buffer_rule", result.lastInsertRowid, ruleName.trim());
  broadcastEvent("attendance_updated", { summary: `Buffer rule added: ${ruleName.trim()}` });
  res.status(201).json({ ok: true, id: result.lastInsertRowid });
});

router.put("/buffer-rules/:id", (req, res) => {
  const rule = db.prepare(`SELECT * FROM buffer_rules WHERE id = ?`).get(Number(req.params.id));
  if (!rule) return res.status(404).json({ error: "Buffer rule not found." });

  const { ruleName, bufferType, bufferMinutes, deductionType, deductionAmount, isActive } = req.body || {};
  if (!ruleName || !String(ruleName).trim()) {
    return res.status(400).json({ error: "Rule name is required." });
  }

  db.prepare(
    `UPDATE buffer_rules
     SET rule_name = ?, buffer_type = ?, buffer_minutes = ?, deduction_type = ?, deduction_amount = ?, is_active = ?
     WHERE id = ?`
  ).run(
    String(ruleName).trim(),
    String(bufferType ?? rule.buffer_type).trim(),
    bufferMinutes !== undefined ? Math.max(0, Number(bufferMinutes)) : rule.buffer_minutes,
    deductionType === "PERCENT" ? "PERCENT" : deductionType === "FIXED" ? "FIXED" : rule.deduction_type,
    deductionAmount !== undefined ? Math.max(0, Number(deductionAmount)) : rule.deduction_amount,
    isActive !== undefined ? (isActive ? 1 : 0) : rule.is_active,
    rule.id
  );

  recordAudit(req.user, "BUFFER_RULE_UPDATED", "buffer_rule", rule.id, ruleName.trim());
  broadcastEvent("attendance_updated", { summary: `Buffer rule updated: ${ruleName.trim()}` });
  res.json({ ok: true });
});

router.delete("/buffer-rules/:id", (req, res) => {
  const rule = db.prepare(`SELECT * FROM buffer_rules WHERE id = ?`).get(Number(req.params.id));
  if (!rule) return res.status(404).json({ error: "Buffer rule not found." });

  db.prepare(`DELETE FROM buffer_rules WHERE id = ?`).run(rule.id);
  recordAudit(req.user, "BUFFER_RULE_DELETED", "buffer_rule", rule.id, rule.rule_name);
  broadcastEvent("attendance_updated", { summary: `Buffer rule removed: ${rule.rule_name}` });
  res.json({ ok: true });
});

router.put("/settings/buffer", (req, res) => {
  const {
    shiftStartTime,
    shiftEndTime,
    punchInBufferMinutes,
    punchOutBufferMinutes,
    breakBufferMinutes
  } = req.body || {};

  const updated = {
    shiftStartTime: String(shiftStartTime || "09:30"),
    shiftEndTime: String(shiftEndTime || "18:30"),
    punchInBufferMinutes: Math.max(0, Math.min(180, Number(punchInBufferMinutes ?? 15))),
    punchOutBufferMinutes: Math.max(0, Math.min(180, Number(punchOutBufferMinutes ?? 15))),
    breakBufferMinutes: Math.max(0, Math.min(240, Number(breakBufferMinutes ?? 45)))
  };

  db.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('attendance_buffer', ?)`).run(
    JSON.stringify(updated)
  );
  recordAudit(
    req.user,
    "BUFFER_TIMINGS_UPDATED",
    "settings",
    "attendance_buffer",
    `Shift ${updated.shiftStartTime}-${updated.shiftEndTime}, InBuffer ${updated.punchInBufferMinutes}m, OutBuffer ${updated.punchOutBufferMinutes}m, Break ${updated.breakBufferMinutes}m`
  );
  broadcastEvent("attendance_updated", { summary: "Buffer timings updated" });
  res.json({ ok: true, bufferSettings: updated });
});

router.put("/settings/geofence", (req, res) => {
  const { name, address, latitude, longitude, radiusMeters } = req.body || {};
  if (typeof latitude !== "number" || typeof longitude !== "number" || typeof radiusMeters !== "number") {
    return res.status(400).json({ error: "Latitude, longitude, and radiusMeters must be numbers." });
  }
  const updated = {
    name: name || "Techkey Monk HQ",
    address: address || "",
    latitude,
    longitude,
    radiusMeters: Math.max(25, Math.min(5000, radiusMeters))
  };
  db.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('office_geofence', ?)`).run(
    JSON.stringify(updated)
  );
  recordAudit(req.user, "GEOFENCE_UPDATED", "settings", "office_geofence", `${latitude}, ${longitude} (${updated.radiusMeters}m)`);
  broadcastEvent("attendance_updated", { summary: "Office geofence configuration updated" });
  res.json({ ok: true, officeGeofence: updated });
});

// Services CRUD
router.get("/services", (req, res) => {
  const services = db.prepare(`SELECT * FROM services ORDER BY id DESC`).all();
  res.json({ services });
});

router.post("/services", (req, res) => {
  const { name, category, description, basePrice, isActive } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: "Service name is required." });
  }
  try {
    const result = db
      .prepare(
        `INSERT INTO services (name, category, description, base_price, is_active) VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        String(name).trim(),
        String(category || "General").trim(),
        String(description || "").trim(),
        Number(basePrice || 0),
        isActive === false ? 0 : 1
      );
    recordAudit(req.user, "SERVICE_CREATED", "service", result.lastInsertRowid, name.trim());
    broadcastEvent("service_updated", { serviceId: result.lastInsertRowid });
    res.status(201).json({ ok: true, id: result.lastInsertRowid });
  } catch (err) {
    res.status(400).json({ error: err.message.includes("UNIQUE") ? "Service name already exists." : err.message });
  }
});

router.put("/services/:id", (req, res) => {
  const service = db.prepare(`SELECT * FROM services WHERE id = ?`).get(Number(req.params.id));
  if (!service) return res.status(404).json({ error: "Service not found." });

  const { name, category, description, basePrice, isActive } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: "Service name is required." });
  }
  try {
    db.prepare(
      `UPDATE services SET name = ?, category = ?, description = ?, base_price = ?, is_active = ? WHERE id = ?`
    ).run(
      String(name).trim(),
      String(category ?? service.category).trim(),
      String(description ?? service.description).trim(),
      basePrice !== undefined ? Number(basePrice) : service.base_price,
      isActive !== undefined ? (isActive ? 1 : 0) : service.is_active,
      service.id
    );
    recordAudit(req.user, "SERVICE_UPDATED", "service", service.id, name.trim());
    broadcastEvent("service_updated", { serviceId: service.id });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message.includes("UNIQUE") ? "Service name already exists." : err.message });
  }
});

router.delete("/services/:id", (req, res) => {
  const service = db.prepare(`SELECT * FROM services WHERE id = ?`).get(Number(req.params.id));
  if (!service) return res.status(404).json({ error: "Service not found." });

  db.prepare(`DELETE FROM services WHERE id = ?`).run(service.id);
  recordAudit(req.user, "SERVICE_DELETED", "service", service.id, service.name);
  broadcastEvent("service_updated", { serviceId: service.id });
  res.json({ ok: true });
});

module.exports = router;
