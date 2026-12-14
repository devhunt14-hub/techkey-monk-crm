const express = require("express");
const { db, createNotification, recordAudit, getOfficeSettings, getBufferSettings } = require("../db");
const { requireAuth, requireRole, decryptField, encryptField, haversineMeters } = require("../security");
const { broadcastEvent } = require("../events");

const router = express.Router();
router.use(requireAuth, requireRole("EMPLOYEE"));

function isMobileRequest(req) {
  const ua = String(req.headers["user-agent"] || "");
  const bodyMobile = Boolean(req.body && req.body.isMobile);
  return (
    bodyMobile ||
    /Mobile|Android|iPhone|iPad|iPod|Opera Mini|IEMobile|WPDesktop/i.test(ua)
  );
}

function checkStaleActiveSession(employeeId) {
  const active = db
    .prepare(`SELECT * FROM attendance WHERE employee_id = ? AND status = 'Active' ORDER BY id DESC LIMIT 1`)
    .get(employeeId);
  if (!active) return;

  const refTime = active.last_heartbeat_at || active.punch_in_at;
  const elapsedMs = Date.now() - new Date(refTime).getTime();
  if (elapsedMs > 90000) {
    const existingLock = db
      .prepare(`SELECT id FROM attendance_incidents WHERE employee_id = ? AND status = 'LOCKED'`)
      .get(employeeId);
    if (!existingLock) {
      const nowIso = new Date().toISOString();
      const workedMins = Math.max(
        1,
        Math.round((new Date(refTime).getTime() - new Date(active.punch_in_at).getTime()) / 60000)
      );
      db.prepare(`UPDATE attendance SET punch_out_at = ?, total_minutes = ?, status = 'Completed' WHERE id = ?`).run(
        refTime,
        workedMins,
        active.id
      );
      db.prepare(
        `INSERT INTO attendance_incidents (employee_id, attendance_id, incident_type, detected_at, status)
         VALUES (?, ?, 'SYSTEM_OFF', ?, 'LOCKED')`
      ).run(employeeId, active.id, nowIso);
      broadcastEvent("attendance_updated", { employeeId, action: "system-off" });
    }
  }
}
function maskValue(val, visibleTail = 4) {
  if (!val) return "Not set";
  const clean = String(val).trim();
  if (clean.length <= visibleTail) return clean;
  return `${"*".repeat(Math.max(4, clean.length - visibleTail))}${clean.slice(-visibleTail)}`;
}

router.get("/dashboard", (req, res) => {
  checkStaleActiveSession(req.user.employeeId);
  const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(req.user.employeeId);
  if (!emp) return res.status(404).json({ error: "Employee profile not found" });

  const profile = {
    id: emp.id,
    emp_id: emp.emp_id,
    full_name: emp.full_name,
    phone: emp.phone,
    email: emp.email,
    aadhaar_masked: maskValue(decryptField(emp.aadhaar_enc), 4),
    pan_masked: maskValue(decryptField(emp.pan_enc), 4),
    salary: decryptField(emp.salary_enc),
    blood_group: emp.blood_group,
    social_links: JSON.parse(emp.social_links || "{}"),
    photo_url: emp.photo_url,
    joining_date: emp.joining_date,
    designation: emp.designation,
    department: emp.department
  };

  const tasks = db
    .prepare(
      `SELECT t.*, p.project_name, c.company_name
       FROM tasks t
       JOIN projects p ON t.project_id = p.id
       JOIN clients c ON p.client_id = c.id
       WHERE t.assigned_to_employee_id = ?
       ORDER BY t.updated_at DESC, t.id DESC`
    )
    .all(emp.id);

  const projects = db
    .prepare(
      `SELECT p.*, c.company_name, c.client_name, c.client_code
       FROM projects p
       JOIN clients c ON p.client_id = c.id
       WHERE p.assigned_employee_id = ?
       ORDER BY p.updated_at DESC, p.id DESC`
    )
    .all(emp.id);

  const assignedClients = db
    .prepare(
      `SELECT id, client_code, client_name, company_name, phone, email, address, services
       FROM clients
       WHERE assigned_employee_id = ?
       ORDER BY id DESC`
    )
    .all(emp.id);

  const todayStr = new Date().toISOString().slice(0, 10);
  const monthPrefix = todayStr.slice(0, 7);

  const todayAttendance = db
    .prepare(
      `SELECT * FROM attendance WHERE employee_id = ? AND work_date = ? ORDER BY id DESC LIMIT 1`
    )
    .get(emp.id, todayStr);

  const attendanceHistory = db
    .prepare(
      `SELECT * FROM attendance WHERE employee_id = ? ORDER BY id DESC LIMIT 30`
    )
    .all(emp.id);

  const monthlyMinutes = db
    .prepare(
      `SELECT COALESCE(SUM(total_minutes), 0) AS mins, COUNT(*) AS days
       FROM attendance WHERE employee_id = ? AND work_date LIKE ?`
    )
    .get(emp.id, `${monthPrefix}%`);

  const recentLogs = db
    .prepare(
      `SELECT cl.*, p.project_name
       FROM completion_logs cl
       JOIN projects p ON cl.project_id = p.id
       WHERE cl.employee_id = ?
       ORDER BY cl.id DESC LIMIT 15`
    )
    .all(emp.id);

  const office = getOfficeSettings();
  const bufferSettings = getBufferSettings();
  const bufferRules = db.prepare(`SELECT * FROM buffer_rules WHERE is_active = 1 ORDER BY id DESC`).all();
  const lockedIncident = db
    .prepare(`SELECT * FROM attendance_incidents WHERE employee_id = ? AND status = 'LOCKED' ORDER BY id DESC LIMIT 1`)
    .get(emp.id);

  res.json({
    profile,
    tasks,
    projects,
    assignedClients,
    todayAttendance: todayAttendance || null,
    attendanceHistory,
    monthlySummary: {
      month: monthPrefix,
      totalMinutes: monthlyMinutes.mins,
      daysPresent: monthlyMinutes.days
    },
    recentLogs,
    officeGeofence: office,
    bufferSettings,
    bufferRules,
    lockedIncident: lockedIncident || null
  });
});

// Employee can edit their Profile Photo ONLY
router.patch("/profile/photo", (req, res) => {
  const { photoUrl } = req.body || {};
  if (!photoUrl || typeof photoUrl !== "string") {
    return res.status(400).json({ error: "A valid photo URL or image file is required." });
  }
  const clean = photoUrl.trim();
  if (!clean.startsWith("https://") && !clean.startsWith("http://") && !clean.startsWith("data:image/")) {
    return res.status(400).json({ error: "Photo must be an image URL or uploaded image." });
  }
  if (clean.length > 1500000) {
    return res.status(400).json({ error: "Image is too large (max ~1MB)." });
  }

  db.prepare(`UPDATE employees SET photo_url = ? WHERE id = ?`).run(clean, req.user.employeeId);
  recordAudit(req.user, "PROFILE_PHOTO_UPDATED", "employee", req.user.employeeId, "Updated profile photo");
  broadcastEvent("employee_updated", { employeeId: req.user.employeeId });
  res.json({ ok: true, photoUrl: clean });
});

// Accept / Reject / Update Task Progress / Submit Completed Work
router.post("/tasks/:id/respond", (req, res) => {
  const { action, progressPercent, submissionLink, completionNotes } = req.body || {};
  const task = db
    .prepare(`SELECT * FROM tasks WHERE id = ? AND assigned_to_employee_id = ?`)
    .get(Number(req.params.id), req.user.employeeId);

  if (!task) return res.status(404).json({ error: "Task not found" });

  let nextStatus = task.status;
  let nextProgress = task.progress_percent;

  if (action === "accept") {
    nextStatus = "Accepted";
  } else if (action === "reject") {
    nextStatus = "Rejected";
  } else if (action === "progress") {
    nextStatus = Number(progressPercent) >= 100 ? "Completed" : "In Progress";
    nextProgress = Math.max(0, Math.min(100, Number(progressPercent || 0)));
  } else if (action === "submit") {
    nextStatus = "Completed";
    nextProgress = 100;
  } else {
    return res.status(400).json({ error: "Invalid task action." });
  }

  db.prepare(
    `UPDATE tasks
     SET status = ?, progress_percent = ?, submission_link = ?, completion_notes = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    nextStatus,
    nextProgress,
    submissionLink !== undefined ? submissionLink : task.submission_link,
    completionNotes !== undefined ? completionNotes : task.completion_notes,
    task.id
  );

  db.prepare(
    `INSERT INTO task_history (task_id, action, to_employee_id, performed_by_user_id, note)
     VALUES (?, ?, ?, ?, ?)`
  ).run(
    task.id,
    `EMPLOYEE_${action.toUpperCase()}`,
    req.user.employeeId,
    req.user.id,
    completionNotes || `Status updated to ${nextStatus} (${nextProgress}%)`
  );

  const admins = db.prepare(`SELECT id FROM users WHERE role = 'ADMIN'`).all();
  admins.forEach((a) =>
    createNotification(
      a.id,
      "Task Updated",
      `${req.user.full_name} updated "${task.title}" to ${nextStatus} (${nextProgress}%).`,
      "task"
    )
  );

  recordAudit(req.user, `TASK_${action.toUpperCase()}`, "task", task.id, `${task.title} -> ${nextStatus}`);
  broadcastEvent("task_updated", { taskId: task.id, status: nextStatus, progressPercent: nextProgress });

  res.json({ ok: true, status: nextStatus, progressPercent: nextProgress });
});

// Submit Project Completion Log (immediately syncs to Client Portal)
router.post("/completion-logs", (req, res) => {
  const {
    projectId,
    workCompleted,
    workDescription,
    projectLink,
    completionDate,
    status,
    progressPercent,
    additionalNotes
  } = req.body || {};

  if (!projectId || !workCompleted || !workDescription || !status) {
    return res.status(400).json({ error: "Project, work completed, description, and status are required." });
  }

  const project = db
    .prepare(
      `SELECT p.*, c.user_id AS client_user_id, c.company_name
       FROM projects p
       JOIN clients c ON p.client_id = c.id
       WHERE p.id = ? AND p.assigned_employee_id = ?`
    )
    .get(Number(projectId), req.user.employeeId);

  if (!project) {
    return res.status(404).json({ error: "Assigned project not found." });
  }

  const validStatuses = [
    "Not Started",
    "Assigned",
    "In Progress",
    "Under Review",
    "Client Review",
    "Completed",
    "On Hold"
  ];
  if (!validStatuses.includes(status)) {
    return res.status(400).json({ error: "Invalid project status." });
  }

  const effectiveDate = completionDate || new Date().toISOString().slice(0, 10);
  const nextLink = projectLink !== undefined && projectLink !== "" ? projectLink.trim() : project.live_link;
  const nextProgress =
    status === "Completed"
      ? 100
      : progressPercent !== undefined
        ? Math.max(0, Math.min(100, Number(progressPercent)))
        : project.progress_percent;

  const logRes = db
    .prepare(
      `INSERT INTO completion_logs (
        project_id, employee_id, work_completed, work_description, project_link,
        completion_date, status, additional_notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      project.id,
      req.user.employeeId,
      workCompleted.trim(),
      workDescription.trim(),
      nextLink,
      effectiveDate,
      status,
      (additionalNotes || "").trim()
    );

  db.prepare(
    `UPDATE projects
     SET status = ?, live_link = ?, progress_percent = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(status, nextLink, nextProgress, project.id);

  // Notify Client & Admins
  const notifTitle = status === "Completed" ? "Project Completed" : "Project Completion Log Added";
  createNotification(
    project.client_user_id,
    notifTitle,
    `${project.project_name}: ${workCompleted} (Status: ${status})`,
    "project"
  );

  const admins = db.prepare(`SELECT id FROM users WHERE role = 'ADMIN'`).all();
  admins.forEach((a) =>
    createNotification(
      a.id,
      "Employee Updated Completion Log",
      `${req.user.full_name} logged "${workCompleted}" for ${project.project_name}.`,
      "project"
    )
  );

  recordAudit(
    req.user,
    "COMPLETION_LOG_ADDED",
    "project",
    project.id,
    `${project.project_name}: ${workCompleted} (${status})`
  );

  broadcastEvent("project_updated", {
    projectId: project.id,
    clientId: project.client_id,
    status,
    progressPercent: nextProgress,
    logId: logRes.lastInsertRowid
  });

  res.status(201).json({ ok: true, logId: logRes.lastInsertRowid });
});

// GPS Geofenced Punch-In (Desktop/Laptop only + Encrypted location + Lock check)
router.post("/attendance/punch-in", (req, res) => {
  if (isMobileRequest(req)) {
    return res.status(403).json({
      error: "Mobile attendance is disabled. Please punch in from your office laptop/desktop."
    });
  }

  const locked = db
    .prepare(`SELECT id FROM attendance_incidents WHERE employee_id = ? AND status = 'LOCKED'`)
    .get(req.user.employeeId);
  if (locked) {
    return res.status(423).json({
      error: "Punch-In is locked due to a previous System Off / Sleep / Signout event. Please submit a reason to re-punch in."
    });
  }

  const { latitude, longitude } = req.body || {};
  if (typeof latitude !== "number" || typeof longitude !== "number") {
    return res.status(400).json({ error: "Valid GPS latitude and longitude are required." });
  }

  const office = getOfficeSettings();
  const distance = haversineMeters(latitude, longitude, office.latitude, office.longitude);
  const geoEnc = encryptField(
    JSON.stringify({
      latitude,
      longitude,
      distanceMeters: Math.round(distance),
      at: new Date().toISOString(),
      ua: String(req.headers["user-agent"] || "").slice(0, 120)
    })
  );

  if (distance > office.radiusMeters) {
    db.prepare(
      `INSERT INTO attendance_incidents (employee_id, incident_type, detected_at, employee_reason, geo_enc, status)
       VALUES (?, 'LOCATION_EXCESS', ?, ?, ?, 'LOGGED')`
    ).run(
      req.user.employeeId,
      new Date().toISOString(),
      `Blocked punch-in ${Math.round(distance)}m outside office radius (${office.radiusMeters}m)`,
      geoEnc
    );
    broadcastEvent("attendance_updated", { employeeId: req.user.employeeId, action: "location-excess" });

    return res.status(403).json({
      error: `Outside authorized office geofence (${Math.round(distance)}m away; permitted radius is ${office.radiusMeters}m). Encrypted location attempt logged.`,
      distanceMeters: Math.round(distance),
      permittedRadius: office.radiusMeters
    });
  }

  const todayStr = new Date().toISOString().slice(0, 10);
  const active = db
    .prepare(
      `SELECT * FROM attendance WHERE employee_id = ? AND work_date = ? AND status = 'Active'`
    )
    .get(req.user.employeeId, todayStr);

  if (active) {
    return res.status(400).json({ error: "You are already punched in for today." });
  }

  const nowIso = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO attendance (
        employee_id, work_date, punch_in_at, punch_in_lat, punch_in_lng, distance_meters,
        punch_in_geo_enc, last_heartbeat_at, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Active')`
    )
    .run(req.user.employeeId, todayStr, nowIso, latitude, longitude, Math.round(distance), geoEnc, nowIso);

  recordAudit(
    req.user,
    "ATTENDANCE_PUNCH_IN",
    "attendance",
    result.lastInsertRowid,
    `Punched in (${Math.round(distance)}m from office, encrypted)`
  );
  broadcastEvent("attendance_updated", { employeeId: req.user.employeeId, action: "punch-in" });

  res.status(201).json({
    ok: true,
    attendanceId: result.lastInsertRowid,
    punchInAt: nowIso,
    distanceMeters: Math.round(distance)
  });
});

// Active Session Heartbeat
router.post("/attendance/heartbeat", (req, res) => {
  const nowIso = new Date().toISOString();
  db.prepare(`UPDATE attendance SET last_heartbeat_at = ? WHERE employee_id = ? AND status = 'Active'`).run(
    nowIso,
    req.user.employeeId
  );
  res.json({ ok: true, at: nowIso });
});

// Report Sleep / System Off / Suspicious Activity (locks punch-in)
router.post("/attendance/incident", (req, res) => {
  const { incidentType } = req.body || {};
  const allowed = ["SLEEP_OR_SUSPEND", "SYSTEM_OFF", "SIGNOUT", "SUSPICIOUS_ACTIVITY"];
  const type = allowed.includes(incidentType) ? incidentType : "SUSPICIOUS_ACTIVITY";

  const active = db
    .prepare(`SELECT * FROM attendance WHERE employee_id = ? AND status = 'Active' ORDER BY id DESC LIMIT 1`)
    .get(req.user.employeeId);

  const nowIso = new Date().toISOString();
  if (active) {
    const mins = Math.max(1, Math.round((Date.now() - new Date(active.punch_in_at).getTime()) / 60000));
    db.prepare(`UPDATE attendance SET punch_out_at = ?, total_minutes = ?, status = 'Completed' WHERE id = ?`).run(
      nowIso,
      mins,
      active.id
    );
  }

  const existingLock = db
    .prepare(`SELECT id FROM attendance_incidents WHERE employee_id = ? AND status = 'LOCKED'`)
    .get(req.user.employeeId);

  if (!existingLock) {
    db.prepare(
      `INSERT INTO attendance_incidents (employee_id, attendance_id, incident_type, detected_at, status)
       VALUES (?, ?, ?, ?, 'LOCKED')`
    ).run(req.user.employeeId, active ? active.id : null, type, nowIso);
  }

  recordAudit(req.user, "ATTENDANCE_LOCKED", "attendance", req.user.employeeId, `Detected ${type}`);
  broadcastEvent("attendance_updated", { employeeId: req.user.employeeId, action: type });
  res.json({ ok: true, locked: true });
});

// Submit Reason & Re-Punch In (Unlocks punch-in and resumes tracking)
router.post("/attendance/unlock-repunch", (req, res) => {
  if (isMobileRequest(req)) {
    return res.status(403).json({
      error: "Mobile attendance is disabled. Please re-punch in from your laptop/desktop."
    });
  }

  const { reason, latitude, longitude } = req.body || {};
  if (!reason || String(reason).trim().length < 3) {
    return res.status(400).json({ error: "Please provide a clear reason before re-punching in." });
  }
  if (typeof latitude !== "number" || typeof longitude !== "number") {
    return res.status(400).json({ error: "Valid GPS latitude and longitude are required." });
  }

  const office = getOfficeSettings();
  const distance = haversineMeters(latitude, longitude, office.latitude, office.longitude);
  const geoEnc = encryptField(
    JSON.stringify({ latitude, longitude, distanceMeters: Math.round(distance), at: new Date().toISOString() })
  );

  if (distance > office.radiusMeters) {
    return res.status(403).json({
      error: `Outside authorized office geofence (${Math.round(distance)}m away; permitted radius is ${office.radiusMeters}m).`
    });
  }

  const locked = db
    .prepare(`SELECT * FROM attendance_incidents WHERE employee_id = ? AND status = 'LOCKED' ORDER BY id DESC LIMIT 1`)
    .get(req.user.employeeId);

  const nowIso = new Date().toISOString();
  if (locked) {
    const inactiveMins = Math.max(
      1,
      Math.round((Date.now() - new Date(locked.detected_at).getTime()) / 60000)
    );
    db.prepare(
      `UPDATE attendance_incidents
       SET resumed_at = ?, employee_reason = ?, inactive_minutes = ?, status = 'RESOLVED'
       WHERE id = ?`
    ).run(nowIso, String(reason).trim(), inactiveMins, locked.id);
  }

  const todayStr = nowIso.slice(0, 10);
  const attRes = db
    .prepare(
      `INSERT INTO attendance (
        employee_id, work_date, punch_in_at, punch_in_lat, punch_in_lng, distance_meters,
        punch_in_geo_enc, last_heartbeat_at, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Active')`
    )
    .run(req.user.employeeId, todayStr, nowIso, latitude, longitude, Math.round(distance), geoEnc, nowIso);

  recordAudit(
    req.user,
    "ATTENDANCE_REPUNCH",
    "attendance",
    attRes.lastInsertRowid,
    `Unlocked & re-punched in: ${String(reason).trim()}`
  );
  broadcastEvent("attendance_updated", { employeeId: req.user.employeeId, action: "repunch" });

  res.status(201).json({ ok: true, attendanceId: attRes.lastInsertRowid, punchInAt: nowIso });
});

// GPS Geofenced Punch-Out (Desktop/Laptop only)
router.post("/attendance/punch-out", (req, res) => {
  if (isMobileRequest(req)) {
    return res.status(403).json({
      error: "Mobile attendance is disabled. Please punch out from your office laptop/desktop."
    });
  }
  const { latitude, longitude } = req.body || {};
  if (typeof latitude !== "number" || typeof longitude !== "number") {
    return res.status(400).json({ error: "Valid GPS latitude and longitude are required." });
  }

  const office = getOfficeSettings();
  const distance = haversineMeters(latitude, longitude, office.latitude, office.longitude);
  if (distance > office.radiusMeters) {
    return res.status(403).json({
      error: `Outside authorized office geofence (${Math.round(distance)}m away; permitted radius is ${office.radiusMeters}m).`,
      distanceMeters: Math.round(distance)
    });
  }

  const active = db
    .prepare(
      `SELECT * FROM attendance WHERE employee_id = ? AND status = 'Active' ORDER BY id DESC LIMIT 1`
    )
    .get(req.user.employeeId);

  if (!active) {
    return res.status(400).json({ error: "No active punch-in session found." });
  }

  const now = new Date();
  const inTime = new Date(active.punch_in_at);
  const totalMinutes = Math.max(1, Math.round((now.getTime() - inTime.getTime()) / 60000));

  db.prepare(
    `UPDATE attendance
     SET punch_out_at = ?, punch_out_lat = ?, punch_out_lng = ?, total_minutes = ?, status = 'Completed'
     WHERE id = ?`
  ).run(now.toISOString(), latitude, longitude, totalMinutes, active.id);

  recordAudit(
    req.user,
    "ATTENDANCE_PUNCH_OUT",
    "attendance",
    active.id,
    `Punched out (${totalMinutes} mins worked)`
  );
  broadcastEvent("attendance_updated", { employeeId: req.user.employeeId, action: "punch-out" });

  res.json({ ok: true, totalMinutes, punchOutAt: now.toISOString() });
});

module.exports = router;
