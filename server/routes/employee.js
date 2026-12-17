const express = require("express");
const { db, createNotification, recordAudit, getOfficeSettings, getBufferSettings, getCompanyLeaves } = require("../db");
const { getIstParts, parseTimeMinutes } = require("../attendancePolicy");
const { requireAuth, requireRole, decryptField, encryptField, haversineMeters, getClientIp, isIpInOfficeWifi } = require("../security");
const { broadcastEvent } = require("../events");
const {
  recordTaskSubmission,
  buildEmployeeDetailReport,
  buildPerformanceReport,
  getPerformanceConfig
} = require("../performance");
const { syncDirtyToTurso } = require("../turso");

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

function getEmployeeAuthorizedProjectIds(employeeId) {
  const empId = Number(employeeId);
  const empClientIds = new Set(
    db.all("clients", (c) => Number(c.assigned_employee_id) === empId).map((c) => Number(c.id))
  );
  const empTaskProjectIds = new Set(
    db
      .all("tasks", (t) => Number(t.assigned_to_employee_id) === empId && t.project_id)
      .map((t) => Number(t.project_id))
  );

  return new Set(
    db
      .all("projects", (p) => {
        if (p.assigned_employee_id !== null && p.assigned_employee_id !== undefined && p.assigned_employee_id !== "") {
          return Number(p.assigned_employee_id) === empId;
        }
        return empTaskProjectIds.has(Number(p.id)) || (p.client_id && empClientIds.has(Number(p.client_id)));
      })
      .map((p) => Number(p.id))
  );
}

function checkStaleActiveSession(employeeId) {
  const active = db
    .all("attendance", (a) => a.employee_id === employeeId && a.status === "Active")
    .sort((a, b) => b.id - a.id)[0];
  if (!active) return;

  const refTime = active.last_heartbeat_at || active.punch_in_at;
  const elapsedMs = Date.now() - new Date(refTime).getTime();
  if (elapsedMs > 15 * 60 * 1000) {
    const existingLock = db.find(
      "attendance_incidents",
      (i) => i.employee_id === employeeId && i.status === "LOCKED"
    );
    if (!existingLock) {
      const nowIso = new Date().toISOString();
      const workedMins = Math.max(
        1,
        Math.round((new Date(refTime).getTime() - new Date(active.punch_in_at).getTime()) / 60000)
      );
      db.updateById("attendance", active.id, {
        punch_out_at: refTime,
        total_minutes: workedMins,
        status: "Completed"
      });
      db.insert("attendance_incidents", {
        employee_id: employeeId,
        attendance_id: active.id,
        incident_type: "SYSTEM_OFF",
        detected_at: nowIso,
        resumed_at: "",
        employee_reason: "",
        inactive_minutes: 0,
        geo_enc: "",
        status: "LOCKED"
      });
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

function getBreakSettingKey(employeeId, dateStr) {
  return `emp_break:${employeeId}:${dateStr}`;
}

function getTodayBreakState(employeeId, bufferSettings) {
  const { dateStr } = getIstParts();
  const raw = db.getSetting(getBreakSettingKey(employeeId, dateStr));
  const morningLimit = Number(bufferSettings.morningBreakMinutes ?? 15);
  const lunchLimit = Number(bufferSettings.lunchBreakMinutes ?? 45);
  const eveningLimit = Number(bufferSettings.eveningBreakMinutes ?? 15);
  const defaults = {
    date: dateStr,
    morningTaken: false,
    morningMinutesUsed: 0,
    lunchTaken: false,
    lunchMinutesUsed: 0,
    eveningTaken: false,
    eveningMinutesUsed: 0,
    morningClaimedToEvening: false,
    eveningClaimedToMorning: false,
    morningAllowedMinutes: morningLimit,
    lunchAllowedMinutes: lunchLimit,
    eveningAllowedMinutes: eveningLimit,
    activeBreakType: null,
    activeBreakStart: null,
    breakLogs: []
  };
  if (!raw) return defaults;
  try {
    const parsed = { ...defaults, ...JSON.parse(raw) };
    if (parsed.morningClaimedToEvening) {
      parsed.morningAllowedMinutes = 0;
      parsed.eveningAllowedMinutes = morningLimit + eveningLimit;
    } else if (parsed.eveningClaimedToMorning) {
      parsed.morningAllowedMinutes = morningLimit + eveningLimit;
      parsed.eveningAllowedMinutes = 0;
    } else {
      parsed.morningAllowedMinutes = morningLimit;
      parsed.eveningAllowedMinutes = eveningLimit;
    }
    parsed.lunchAllowedMinutes = lunchLimit;
    return parsed;
  } catch {
    return defaults;
  }
}

function saveTodayBreakState(employeeId, state) {
  const { dateStr } = getIstParts();
  db.setSetting(getBreakSettingKey(employeeId, dateStr), JSON.stringify(state));
}

function completeBreakIfElapsed(employeeId, bufferSettings) {
  const state = getTodayBreakState(employeeId, bufferSettings);
  if (!state.activeBreakType || !state.activeBreakStart) {
    return { active: false, remainingSeconds: 0, state };
  }
  const allowedMins =
    state.activeBreakType === "morning"
      ? Number(state.morningAllowedMinutes ?? 15)
      : state.activeBreakType === "lunch"
        ? Number(state.lunchAllowedMinutes ?? 45)
        : Number(state.eveningAllowedMinutes ?? 15);
  const elapsedMs = Math.max(0, Date.now() - new Date(state.activeBreakStart).getTime());
  const allowedMs = allowedMins * 60000;
  if (elapsedMs >= allowedMs) {
    const mins = Math.max(allowedMins, Math.round(elapsedMs / 60000));
    if (!Array.isArray(state.breakLogs)) state.breakLogs = [];
    state.breakLogs.push({
      type: state.activeBreakType,
      startAt: state.activeBreakStart,
      endAt: new Date(new Date(state.activeBreakStart).getTime() + allowedMs).toISOString(),
      minutes: mins
    });
    if (state.activeBreakType === "morning") {
      state.morningTaken = true;
      state.morningMinutesUsed += mins;
    } else if (state.activeBreakType === "lunch") {
      state.lunchTaken = true;
      state.lunchMinutesUsed += mins;
    } else {
      state.eveningTaken = true;
      state.eveningMinutesUsed += mins;
    }
    state.activeBreakType = null;
    state.activeBreakStart = null;
    saveTodayBreakState(employeeId, state);
    return { active: false, remainingSeconds: 0, autoEnded: true, state };
  }
  return {
    active: true,
    remainingSeconds: Math.ceil((allowedMs - elapsedMs) / 1000),
    state
  };
}

function isAfterShiftEnd(bufferSettings) {
  if (bufferSettings.blockPunchAfterShiftEnd === false) return false;
  const { totalMinutes } = getIstParts();
  const shiftEndMins = parseTimeMinutes(bufferSettings.shiftEndTime, 18 * 60 + 30);
  return totalMinutes > shiftEndMins;
}

router.get("/dashboard", async (req, res) => {
  checkStaleActiveSession(req.user.employeeId);
  const emp = db.getById("employees", req.user.employeeId);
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
    emergency_contact: emp.emergency_contact || "",
    social_links: JSON.parse(emp.social_links || "{}"),
    photo_url: emp.photo_url,
    joining_date: emp.joining_date,
    designation: emp.designation,
    department: emp.department
  };

  const projectMap = new Map(db.all("projects").map((p) => [p.id, p]));
  const clientMap = new Map(db.all("clients").map((c) => [c.id, c]));

  const tasks = db
    .all("tasks", (t) => t.assigned_to_employee_id === emp.id)
    .sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")) || b.id - a.id)
    .map((t) => {
      const p = t.project_id ? projectMap.get(t.project_id) : null;
      const c = p && p.client_id ? clientMap.get(p.client_id) : null;
      return {
        ...t,
        project_name: p ? p.project_name : "General / Standalone",
        company_name: c ? c.company_name : p ? "Internal Project" : "Internal"
      };
    });

  const empClientIds = new Set(
    db.all("clients", (c) => Number(c.assigned_employee_id) === Number(emp.id)).map((c) => Number(c.id))
  );
  const empTaskProjectIds = new Set(
    tasks.filter((t) => t.project_id).map((t) => Number(t.project_id))
  );

  const projects = db
    .all(
      "projects",
      (p) =>
        Number(p.assigned_employee_id) === Number(emp.id) ||
        empTaskProjectIds.has(Number(p.id)) ||
        (p.client_id && empClientIds.has(Number(p.client_id)))
    )
    .sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")) || b.id - a.id)
    .map((p) => {
      const c = p.client_id ? clientMap.get(p.client_id) : null;
      return {
        ...p,
        company_name: c ? c.company_name : "Internal Project",
        client_name: c ? c.client_name : "—",
        client_code: c ? c.client_code : "INTERNAL"
      };
    });

  const assignedClients = db
    .all("clients", (c) => c.assigned_employee_id === emp.id)
    .sort((a, b) => b.id - a.id)
    .map((c) => ({
      id: c.id,
      client_code: c.client_code,
      client_name: c.client_name,
      company_name: c.company_name,
      phone: c.phone,
      email: c.email,
      address: c.address,
      services: c.services
    }));

  const todayStr = new Date().toISOString().slice(0, 10);
  const monthPrefix = todayStr.slice(0, 7);

  const empAttendance = db
    .all("attendance", (a) => a.employee_id === emp.id)
    .sort((a, b) => b.id - a.id);

  const todayAttendance = empAttendance.find((a) => a.work_date === todayStr) || null;
  const attendanceHistory = empAttendance.slice(0, 30);

  const monthlyRecords = empAttendance.filter((a) => String(a.work_date || "").startsWith(monthPrefix));
  const monthlyMinutes = {
    mins: monthlyRecords.reduce((sum, a) => sum + Number(a.total_minutes || 0), 0),
    days: monthlyRecords.length
  };

  const recentLogs = db
    .all("completion_logs", (cl) => Number(cl.employee_id) === Number(emp.id))
    .sort((a, b) => b.id - a.id)
    .slice(0, 15)
    .map((cl) => {
      const p = projectMap.get(Number(cl.project_id));
      return p ? { ...cl, project_name: p.project_name } : null;
    })
    .filter(Boolean);

  const office = getOfficeSettings();
  const officeWifiIps = Array.isArray(office.officeWifiIps) ? office.officeWifiIps : [];
  const wifiGeofenceEnabled = officeWifiIps.length > 0;
  const clientIp = getClientIp(req);
  const wifiConnected = wifiGeofenceEnabled ? isIpInOfficeWifi(clientIp, officeWifiIps) : false;
  const bufferSettings = getBufferSettings();
  const bufferRules = db
    .all("buffer_rules", (r) => r.is_active === 1)
    .sort((a, b) => b.id - a.id);
  const lockedIncident =
    db
      .all("attendance_incidents", (i) => i.employee_id === emp.id && i.status === "LOCKED")
      .sort((a, b) => b.id - a.id)[0] || null;

  const breakCheck = completeBreakIfElapsed(emp.id, bufferSettings);
  if (breakCheck.autoEnded) {
    try {
      await syncDirtyToTurso(db);
    } catch {
      // ignore transient sync error on read
    }
    broadcastEvent("attendance_updated", { employeeId: emp.id, action: "break-auto-ended" });
  }
  const authorizedProjectIds = getEmployeeAuthorizedProjectIds(emp.id);
  const projectFeedback = db
    .all("project_feedback", (fb) => authorizedProjectIds.has(Number(fb.project_id)))
    .sort((a, b) => b.id - a.id)
    .slice(0, 20)
    .map((fb) => {
      const p = projectMap.get(Number(fb.project_id));
      const c = clientMap.get(Number(fb.client_id));
      return {
        ...fb,
        project_name: p ? p.project_name : "Project",
        client_name: c ? c.company_name || c.client_name : "Client"
      };
    });

  let employeeLeaves = [];
  try {
    const rawLeaves = db.getSetting("employee_leaves");
    const parsedLeaves = rawLeaves ? JSON.parse(rawLeaves) : [];
    if (Array.isArray(parsedLeaves)) {
      employeeLeaves = parsedLeaves
        .filter((l) => Number(l.employeeId) === Number(emp.id))
        .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || Number(b.id || 0) - Number(a.id || 0));
    }
  } catch {
    employeeLeaves = [];
  }
  const companyLeaves = getCompanyLeaves();

  res.json({
    profile,
    tasks,
    projects,
    assignedClients,
    todayAttendance,
    attendanceHistory,
    monthlySummary: {
      month: monthPrefix,
      totalMinutes: monthlyMinutes.mins,
      daysPresent: monthlyMinutes.days
    },
    recentLogs,
    projectFeedback,
    officeGeofence: {
      ...office,
      wifiGeofenceEnabled,
      wifiConnected,
      clientIp
    },
    bufferSettings,
    bufferRules,
    lockedIncident,
    todayBreak: breakCheck.state,
    employeeLeaves,
    companyLeaves
  });
});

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

  db.updateById("employees", req.user.employeeId, { photo_url: clean });
  recordAudit(req.user, "PROFILE_PHOTO_UPDATED", "employee", req.user.employeeId, "Updated profile photo");
  broadcastEvent("employee_updated", { employeeId: req.user.employeeId });
  res.json({ ok: true, photoUrl: clean });
});

router.post("/tasks", (req, res) => {
  const { projectId, title, description, priority, dueDate } = req.body || {};
  const cleanTitle = String(title || "").trim();
  if (!cleanTitle) {
    return res.status(400).json({ error: "Task title is required." });
  }

  let validProjectId = null;
  if (projectId !== undefined && projectId !== null && projectId !== "") {
    const proj = db.getById("projects", Number(projectId));
    if (!proj) return res.status(404).json({ error: "Project not found." });
    validProjectId = proj.id;
  }

  const validPriorities = ["Low", "Medium", "High", "Urgent"];
  const nextPriority = validPriorities.includes(priority) ? priority : "Medium";

  const tRes = db.insert("tasks", {
    project_id: validProjectId,
    assigned_to_employee_id: req.user.employeeId,
    assigned_by_user_id: req.user.id,
    title: cleanTitle,
    description: String(description || "").trim(),
    priority: nextPriority,
    status: "Accepted",
    progress_percent: 0,
    submission_link: "",
    completion_notes: "",
    due_date: String(dueDate || "").trim(),
    updated_at: db.nowSql()
  });

  db.insert("task_history", {
    task_id: tRes.lastInsertRowid,
    action: "EMPLOYEE_CREATED",
    from_employee_id: null,
    to_employee_id: req.user.employeeId,
    performed_by_user_id: req.user.id,
    note: "Task created by employee"
  });

  const admins = db.all("users", (u) => u.role === "ADMIN");
  admins.forEach((a) =>
    createNotification(
      a.id,
      "Employee Created Task",
      `${req.user.full_name} created task "${cleanTitle}".`,
      "task"
    )
  );

  recordAudit(req.user, "TASK_CREATED", "task", tRes.lastInsertRowid, cleanTitle);
  broadcastEvent("task_updated", { taskId: tRes.lastInsertRowid });
  res.status(201).json({ ok: true, id: tRes.lastInsertRowid });
});

router.post("/tasks/:id/respond", (req, res) => {
  const { action, progressPercent, submissionLink, completionNotes, assetVideoLink, assetPhotoUrl } = req.body || {};
  const task = db.find(
    "tasks",
    (t) => t.id === Number(req.params.id) && t.assigned_to_employee_id === req.user.employeeId
  );

  if (!task) return res.status(404).json({ error: "Task not found" });

  let nextStatus = task.status;
  let nextProgress = task.progress_percent;

  if (action === "accept") {
    nextStatus = "Accepted";
  } else if (action === "reject") {
    nextStatus = "Rejected";
  } else if (action === "ask_transfer") {
    const cleanReason = String(completionNotes || "").trim();
    db.insert("task_history", {
      task_id: task.id,
      action: "EMPLOYEE_TRANSFER_REQUESTED",
      from_employee_id: req.user.employeeId,
      to_employee_id: null,
      performed_by_user_id: req.user.id,
      note: cleanReason || "Employee requested task transfer"
    });

    const admins = db.all("users", (u) => u.role === "ADMIN");
    admins.forEach((a) =>
      createNotification(
        a.id,
        "Task Transfer Requested",
        `${req.user.full_name} asked to transfer "${task.title}"${cleanReason ? `: ${cleanReason}` : "."}`,
        "task"
      )
    );

    recordAudit(req.user, "TASK_TRANSFER_REQUESTED", "task", task.id, `${task.title}${cleanReason ? ` (${cleanReason})` : ""}`);
    broadcastEvent("task_updated", { taskId: task.id, status: task.status, progressPercent: task.progress_percent });
    return res.json({ ok: true, status: task.status, progressPercent: task.progress_percent });
  } else if (action === "progress") {
    nextStatus = Number(progressPercent) >= 100 ? "Completed" : "In Progress";
    nextProgress = Math.max(0, Math.min(100, Number(progressPercent || 0)));
  } else if (action === "submit") {
    nextStatus = "Completed";
    nextProgress = 100;
  } else {
    return res.status(400).json({ error: "Invalid task action." });
  }

  db.updateById("tasks", task.id, {
    status: nextStatus,
    progress_percent: nextProgress,
    submission_link: submissionLink !== undefined ? submissionLink : task.submission_link,
    asset_video_link: assetVideoLink !== undefined ? String(assetVideoLink || "").trim() : task.asset_video_link || "",
    asset_photo_url: assetPhotoUrl !== undefined ? String(assetPhotoUrl || "").trim() : task.asset_photo_url || "",
    completion_notes: completionNotes !== undefined ? completionNotes : task.completion_notes,
    updated_at: db.nowSql()
  });

  if (nextStatus === "Completed") {
    recordTaskSubmission(task.id, req.user.employeeId, new Date().toISOString());
  }

  db.insert("task_history", {
    task_id: task.id,
    action: `EMPLOYEE_${action.toUpperCase()}`,
    from_employee_id: null,
    to_employee_id: req.user.employeeId,
    performed_by_user_id: req.user.id,
    note: completionNotes || `Status updated to ${nextStatus} (${nextProgress}%)`
  });

  const admins = db.all("users", (u) => u.role === "ADMIN");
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

router.post("/completion-logs", (req, res) => {
  const {
    projectId,
    workCompleted,
    workDescription,
    projectLink,
    completionDate,
    status,
    progressPercent,
    additionalNotes,
    assetVideoLink,
    assetPhotoUrl
  } = req.body || {};

  const cleanWork = String(workCompleted || "").trim();
  const cleanDesc = String(workDescription || "").trim();
  if (!projectId || !cleanWork || !cleanDesc || !status) {
    return res.status(400).json({ error: "Project, work completed, description, and status are required." });
  }

  const empId = Number(req.user.employeeId);
  const rawProject = db.getById("projects", Number(projectId));
  const client = rawProject && rawProject.client_id ? db.getById("clients", Number(rawProject.client_id)) : null;
  const hasTaskOnProject = rawProject
    ? Boolean(db.find("tasks", (t) => Number(t.project_id) === Number(rawProject.id) && Number(t.assigned_to_employee_id) === empId))
    : false;
  const isAllowedProject =
    rawProject &&
    (Number(rawProject.assigned_employee_id) === empId ||
      hasTaskOnProject ||
      (client && Number(client.assigned_employee_id) === empId));

  const project = isAllowedProject
    ? { ...rawProject, client_user_id: client ? client.user_id : null, company_name: client ? client.company_name : "Internal Project" }
    : null;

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
  const rawLink = String(projectLink ?? "").trim();
  const normalizedLink = rawLink && !/^https?:\/\//i.test(rawLink) ? `https://${rawLink}` : rawLink;
  const nextLink = normalizedLink ? normalizedLink : (project.live_link || "");
  const parsedProgress = Number(progressPercent);
  const nextProgress =
    status === "Completed"
      ? 100
      : progressPercent !== undefined && Number.isFinite(parsedProgress)
        ? Math.max(0, Math.min(100, parsedProgress))
        : Number(project.progress_percent || 0);

  const logRes = db.insert("completion_logs", {
    project_id: project.id,
    employee_id: empId,
    work_completed: cleanWork,
    work_description: cleanDesc,
    project_link: nextLink,
    completion_date: effectiveDate,
    status,
    additional_notes: String(additionalNotes ?? "").trim(),
    asset_video_link: String(assetVideoLink ?? "").trim(),
    asset_photo_url: String(assetPhotoUrl ?? "").trim()
  });

  db.updateById("projects", project.id, {
    status,
    live_link: nextLink,
    progress_percent: nextProgress,
    updated_at: db.nowSql()
  });

  const notifTitle = status === "Completed" ? "Project Completed" : "Project Completion Log Added";
  if (project.client_user_id) {
    createNotification(
      project.client_user_id,
      notifTitle,
      `${project.project_name}: ${cleanWork} (Status: ${status})`,
      "project"
    );
  }

  const admins = db.all("users", (u) => u.role === "ADMIN");
  admins.forEach((a) =>
    createNotification(
      a.id,
      "Employee Updated Completion Log",
      `${req.user.full_name} logged "${cleanWork}" for ${project.project_name}.`,
      "project"
    )
  );

  recordAudit(
    req.user,
    "COMPLETION_LOG_ADDED",
    "project",
    project.id,
    `${project.project_name}: ${cleanWork} (${status})`
  );

  broadcastEvent("project_updated", {
    projectId: project.id,
    clientId: project.client_id,
    status,
    progressPercent: nextProgress,
    logId: logRes.lastInsertRowid
  });

  res.status(201).json({ ok: true, logId: logRes.lastInsertRowid, log: { ...logRes.row, project_name: project.project_name } });
});

router.post("/feedback/mark-seen", (req, res) => {
  const empId = Number(req.user.employeeId);
  const empProjIds = getEmployeeAuthorizedProjectIds(empId);

  const nowIso = new Date().toISOString();
  let updatedCount = 0;
  const touchedProjects = new Set();
  const unseen = db.all(
    "project_feedback",
    (fb) => empProjIds.has(Number(fb.project_id)) && Number(fb.seen_by_employee || 0) === 0
  );
  for (const fb of unseen) {
    db.updateById("project_feedback", fb.id, {
      seen_by_employee: 1,
      seen_at: nowIso
    });
    updatedCount += 1;
    touchedProjects.add(Number(fb.project_id));
  }

  if (updatedCount > 0) {
    broadcastEvent("project_updated", { employeeId: empId, seenCount: updatedCount });
  }
  res.json({ ok: true, seenCount: updatedCount });
});

router.post("/feedback/:id/reply", (req, res) => {
  const fb = db.getById("project_feedback", Number(req.params.id));
  if (!fb) return res.status(404).json({ error: "Feedback not found." });

  const authorizedProjectIds = getEmployeeAuthorizedProjectIds(req.user.employeeId);
  if (!authorizedProjectIds.has(Number(fb.project_id))) {
    return res.status(403).json({ error: "Access denied. This feedback belongs to another employee's project." });
  }

  const { replyText, replyVoiceData } = req.body || {};
  const cleanReply = String(replyText || "").trim();
  const cleanVoice = String(replyVoiceData || "").trim();
  if (!cleanReply && !cleanVoice) {
    return res.status(400).json({ error: "Please enter a reply message or record a voice reply." });
  }
  if (cleanVoice && !cleanVoice.startsWith("data:audio/")) {
    return res.status(400).json({ error: "Invalid voice message format." });
  }

  const nowIso = new Date().toISOString();
  db.updateById("project_feedback", fb.id, {
    seen_by_employee: 1,
    seen_at: fb.seen_at || nowIso,
    employee_reply: cleanReply,
    employee_reply_voice: cleanVoice,
    replied_at: nowIso,
    replied_by_employee_id: Number(req.user.employeeId)
  });

  const project = db.getById("projects", Number(fb.project_id));
  const client = fb.client_id ? db.getById("clients", Number(fb.client_id)) : null;
  const summaryText = cleanReply || "Sent a voice message reply.";
  if (client) {
    createNotification(
      client.user_id,
      "Team Replied to Your Feedback",
      `${req.user.full_name} replied on "${project ? project.project_name : "Project"}": ${summaryText.slice(0, 120)}`,
      "project"
    );
  }

  recordAudit(req.user, "EMPLOYEE_FEEDBACK_REPLY", "project_feedback", fb.id, summaryText.slice(0, 120));
  broadcastEvent("project_updated", { projectId: fb.project_id });
  res.json({ ok: true });
});

const MAX_MOBILE_GPS_ACCURACY_METERS = 50;
const MAX_DESKTOP_GPS_ACCURACY_METERS = 500;

function validateAttendanceGps(req, office, employeeId) {
  const officeWifiIps = Array.isArray(office && office.officeWifiIps) ? office.officeWifiIps : [];
  if (officeWifiIps.length > 0) {
    const clientIp = getClientIp(req);
    const nowIso = new Date().toISOString();
    const wifiPayload = {
      mode: "OFFICE_WIFI",
      ip: clientIp,
      at: nowIso,
      ua: String(req.headers["user-agent"] || "").slice(0, 120)
    };
    const geoEnc = encryptField(JSON.stringify(wifiPayload));

    if (!isIpInOfficeWifi(clientIp, officeWifiIps)) {
      db.insert("attendance_incidents", {
        employee_id: employeeId,
        attendance_id: null,
        incident_type: "WIFI_OUTSIDE",
        detected_at: nowIso,
        resumed_at: "",
        employee_reason: `Blocked attendance: not connected to authorized Office Wi-Fi (IP: ${clientIp || "unknown"})`,
        inactive_minutes: 0,
        geo_enc: geoEnc,
        status: "LOGGED"
      });
      broadcastEvent("attendance_updated", { employeeId, action: "wifi-outside" });
      return {
        ok: false,
        status: 403,
        error: `Punch-in is only allowed when connected to the authorized Office Wi-Fi (your IP: ${clientIp || "unknown"}). Please connect to Office Wi-Fi and try again.`
      };
    }

    return {
      ok: true,
      latitude: Number(office.latitude ?? office.desktopLatitude ?? 0),
      longitude: Number(office.longitude ?? office.desktopLongitude ?? 0),
      accuracy: 0,
      distance: 0,
      geoEnc,
      nowIso,
      mode: "OFFICE_WIFI",
      clientIp
    };
  }

  const { latitude, longitude, accuracy, timestamp } = req.body || {};
  const lat = Number(latitude);
  const lng = Number(longitude);
  const acc = Number(accuracy);
  const isMobile = isMobileRequest(req);
  const maxAccuracy = isMobile ? MAX_MOBILE_GPS_ACCURACY_METERS : MAX_DESKTOP_GPS_ACCURACY_METERS;

  if (
    typeof latitude !== "number" ||
    typeof longitude !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return { ok: false, status: 400, error: "Valid GPS latitude and longitude are required." };
  }

  if (
    accuracy === undefined ||
    accuracy === null ||
    !Number.isFinite(acc) ||
    acc <= 0
  ) {
    return { ok: false, status: 400, error: "Valid GPS accuracy reading is required." };
  }

  if (acc > maxAccuracy) {
    return {
      ok: false,
      status: 400,
      error: `Insufficient location accuracy (${Math.round(acc)}m; must be within ${maxAccuracy}m). Enable high-accuracy location and try again.`
    };
  }

  const targetLat = isMobile
    ? Number(office.mobileLatitude ?? office.latitude)
    : Number(office.desktopLatitude ?? office.latitude);
  const targetLng = isMobile
    ? Number(office.mobileLongitude ?? office.longitude)
    : Number(office.desktopLongitude ?? office.longitude);

  const nowIso = new Date().toISOString();
  const distance = haversineMeters(lat, lng, targetLat, targetLng);
  const geoPayload = {
    latitude: lat,
    longitude: lng,
    accuracy: Math.round(acc),
    distanceMeters: Math.round(distance),
    clientTimestamp: timestamp || null,
    at: nowIso,
    ua: String(req.headers["user-agent"] || "").slice(0, 120)
  };
  const geoEnc = encryptField(JSON.stringify(geoPayload));

  // Basic suspicious location detection: (0,0) null-island or impossible travel speed (> 150 km/h from recent punch)
  let suspiciousReason = null;
  if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) {
    suspiciousReason = "Suspicious null-island (0,0) GPS coordinates detected.";
  } else {
    const recentAtt = db
      .all("attendance", (a) => a.employee_id === employeeId && typeof a.punch_in_lat === "number" && typeof a.punch_in_lng === "number")
      .sort((a, b) => b.id - a.id)[0];
    if (recentAtt) {
      const refIso = recentAtt.punch_out_at || recentAtt.punch_in_at;
      const refLat = recentAtt.punch_out_lat ?? recentAtt.punch_in_lat;
      const refLng = recentAtt.punch_out_lng ?? recentAtt.punch_in_lng;
      const elapsedHours = Math.max(1 / 3600, (Date.now() - new Date(refIso).getTime()) / 3600000);
      if (elapsedHours < 1 && typeof refLat === "number" && typeof refLng === "number") {
        const jumpMeters = haversineMeters(lat, lng, refLat, refLng);
        const speedKmh = (jumpMeters / 1000) / elapsedHours;
        if (jumpMeters > 5000 && speedKmh > 150) {
          suspiciousReason = `Suspicious location jump (${Math.round(jumpMeters)}m in ${Math.round(elapsedHours * 60)} min).`;
        }
      }
    }
  }

  if (suspiciousReason) {
    db.insert("attendance_incidents", {
      employee_id: employeeId,
      attendance_id: null,
      incident_type: "SUSPICIOUS_ACTIVITY",
      detected_at: nowIso,
      resumed_at: "",
      employee_reason: suspiciousReason,
      inactive_minutes: 0,
      geo_enc: geoEnc,
      status: "LOCKED"
    });
    broadcastEvent("attendance_updated", { employeeId, action: "suspicious-location" });
    return {
      ok: false,
      status: 403,
      error: `${suspiciousReason} Attendance blocked and flagged for review.`
    };
  }

  const permittedRadius = isMobile
    ? office.radiusMeters
    : Math.max(office.radiusMeters, office.radiusMeters + Math.min(acc, 350));

  if (distance > permittedRadius) {
    db.insert("attendance_incidents", {
      employee_id: employeeId,
      attendance_id: null,
      incident_type: "LOCATION_EXCESS",
      detected_at: nowIso,
      resumed_at: "",
      employee_reason: `Blocked attendance ${Math.round(distance)}m outside office radius (${Math.round(permittedRadius)}m, accuracy ${Math.round(acc)}m)`,
      inactive_minutes: 0,
      geo_enc: geoEnc,
      status: "LOGGED"
    });
    broadcastEvent("attendance_updated", { employeeId, action: "location-excess" });

    return {
      ok: false,
      status: 403,
      error: `Outside authorized office geofence (${Math.round(distance)}m away; permitted radius is ${Math.round(permittedRadius)}m).`,
      distanceMeters: Math.round(distance),
      permittedRadius: Math.round(permittedRadius)
    };
  }

  return { ok: true, latitude: lat, longitude: lng, accuracy: Math.round(acc), distance, geoEnc, nowIso };
}

router.post("/attendance/punch-in", (req, res) => {
  const bufferSettings = getBufferSettings();
  if (isAfterShiftEnd(bufferSettings)) {
    return res.status(403).json({
      error: `Shift ended at ${bufferSettings.shiftEndTime || "18:30"} (6:30 PM). Punch-in is closed for today.`
    });
  }

  const breakCheck = completeBreakIfElapsed(req.user.employeeId, bufferSettings);
  if (breakCheck.active) {
    const minsLeft = Math.ceil(breakCheck.remainingSeconds / 60);
    return res.status(423).json({
      error: `Break is active. Punch-In will activate in ${minsLeft} min(s).`
    });
  }

  const locked = db.find(
    "attendance_incidents",
    (i) => i.employee_id === req.user.employeeId && i.status === "LOCKED"
  );
  if (locked) {
    return res.status(423).json({
      error: "Punch-In is locked due to a previous System Off / Sleep / Signout event. Please submit a reason to re-punch in."
    });
  }

  const office = getOfficeSettings();
  const gps = validateAttendanceGps(req, office, req.user.employeeId);
  if (!gps.ok) {
    return res.status(gps.status).json({
      error: gps.error,
      ...(gps.distanceMeters !== undefined ? { distanceMeters: gps.distanceMeters, permittedRadius: gps.permittedRadius } : {})
    });
  }
  const { latitude, longitude, accuracy, distance, geoEnc, nowIso, mode, clientIp } = gps;

  const todayStr = new Date().toISOString().slice(0, 10);
  const active = db.find(
    "attendance",
    (a) => a.employee_id === req.user.employeeId && a.work_date === todayStr && a.status === "Active"
  );

  if (active) {
    return res.status(400).json({ error: "You are already punched in for today." });
  }

  const result = db.insert("attendance", {
    employee_id: req.user.employeeId,
    work_date: todayStr,
    punch_in_at: nowIso,
    punch_out_at: "",
    punch_in_lat: latitude,
    punch_in_lng: longitude,
    punch_out_lat: null,
    punch_out_lng: null,
    distance_meters: Math.round(distance),
    total_minutes: 0,
    punch_in_geo_enc: geoEnc,
    last_heartbeat_at: nowIso,
    status: "Active"
  });

  recordAudit(
    req.user,
    "ATTENDANCE_PUNCH_IN",
    "attendance",
    result.lastInsertRowid,
    mode === "OFFICE_WIFI"
      ? `Punched in via Office Wi-Fi (${clientIp})`
      : `Punched in (${Math.round(distance)}m from office, accuracy ${accuracy}m, encrypted)`
  );
  broadcastEvent("attendance_updated", { employeeId: req.user.employeeId, action: "punch-in" });

  res.status(201).json({
    ok: true,
    attendanceId: result.lastInsertRowid,
    punchInAt: nowIso,
    distanceMeters: Math.round(distance),
    mode: mode || "GPS"
  });
});

router.post("/attendance/heartbeat", (req, res) => {
  const nowIso = new Date().toISOString();
  db.updateWhere(
    "attendance",
    (a) => a.employee_id === req.user.employeeId && a.status === "Active",
    { last_heartbeat_at: nowIso }
  );
  res.json({ ok: true, at: nowIso });
});

router.post("/attendance/incident", (req, res) => {
  const { incidentType } = req.body || {};
  const allowed = ["SLEEP_OR_SUSPEND", "SYSTEM_OFF", "SIGNOUT", "SUSPICIOUS_ACTIVITY"];
  const type = allowed.includes(incidentType) ? incidentType : "SUSPICIOUS_ACTIVITY";

  const active = db
    .all("attendance", (a) => a.employee_id === req.user.employeeId && a.status === "Active")
    .sort((a, b) => b.id - a.id)[0];

  const nowIso = new Date().toISOString();
  if (active) {
    const mins = Math.max(1, Math.round((Date.now() - new Date(active.punch_in_at).getTime()) / 60000));
    db.updateById("attendance", active.id, {
      punch_out_at: nowIso,
      total_minutes: mins,
      status: "Completed"
    });
  }

  const existingLock = db.find(
    "attendance_incidents",
    (i) => i.employee_id === req.user.employeeId && i.status === "LOCKED"
  );

  if (!existingLock) {
    db.insert("attendance_incidents", {
      employee_id: req.user.employeeId,
      attendance_id: active ? active.id : null,
      incident_type: type,
      detected_at: nowIso,
      resumed_at: "",
      employee_reason: "",
      inactive_minutes: 0,
      geo_enc: "",
      status: "LOCKED"
    });
  }

  recordAudit(req.user, "ATTENDANCE_LOCKED", "attendance", req.user.employeeId, `Detected ${type}`);
  broadcastEvent("attendance_updated", { employeeId: req.user.employeeId, action: type });
  res.json({ ok: true, locked: true });
});

router.post("/attendance/unlock-repunch", (req, res) => {
  const bufferSettings = getBufferSettings();
  if (isAfterShiftEnd(bufferSettings)) {
    return res.status(403).json({
      error: `Shift ended at ${bufferSettings.shiftEndTime || "18:30"} (6:30 PM). Re-punch-in is closed for today.`
    });
  }

  const { reason } = req.body || {};
  if (!reason || String(reason).trim().length < 3) {
    return res.status(400).json({ error: "Please provide a clear reason before re-punching in." });
  }

  const office = getOfficeSettings();
  const gps = validateAttendanceGps(req, office, req.user.employeeId);
  if (!gps.ok) {
    return res.status(gps.status).json({ error: gps.error });
  }
  const { latitude, longitude, distance, geoEnc } = gps;

  const locked = db
    .all("attendance_incidents", (i) => i.employee_id === req.user.employeeId && i.status === "LOCKED")
    .sort((a, b) => b.id - a.id)[0];

  const nowIso = new Date().toISOString();
  if (locked) {
    const inactiveMins = Math.max(
      1,
      Math.round((Date.now() - new Date(locked.detected_at).getTime()) / 60000)
    );
    db.updateById("attendance_incidents", locked.id, {
      resumed_at: nowIso,
      employee_reason: String(reason).trim(),
      inactive_minutes: inactiveMins,
      status: "RESOLVED"
    });
  }

  const todayStr = nowIso.slice(0, 10);
  const attRes = db.insert("attendance", {
    employee_id: req.user.employeeId,
    work_date: todayStr,
    punch_in_at: nowIso,
    punch_out_at: "",
    punch_in_lat: latitude,
    punch_in_lng: longitude,
    punch_out_lat: null,
    punch_out_lng: null,
    distance_meters: Math.round(distance),
    total_minutes: 0,
    punch_in_geo_enc: geoEnc,
    last_heartbeat_at: nowIso,
    status: "Active"
  });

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

router.post("/attendance/punch-out", (req, res) => {
  const office = getOfficeSettings();
  const gps = validateAttendanceGps(req, office, req.user.employeeId);
  if (!gps.ok) {
    return res.status(gps.status).json({
      error: gps.error,
      ...(gps.distanceMeters !== undefined ? { distanceMeters: gps.distanceMeters, permittedRadius: gps.permittedRadius } : {})
    });
  }
  const { latitude, longitude, accuracy, distance } = gps;

  const active = db
    .all("attendance", (a) => a.employee_id === req.user.employeeId && a.status === "Active")
    .sort((a, b) => b.id - a.id)[0];

  if (!active) {
    return res.status(400).json({ error: "No active punch-in session found." });
  }

  const now = new Date();
  const inTime = new Date(active.punch_in_at);
  const totalMinutes = Math.max(1, Math.round((now.getTime() - inTime.getTime()) / 60000));

  db.updateById("attendance", active.id, {
    punch_out_at: now.toISOString(),
    punch_out_lat: latitude,
    punch_out_lng: longitude,
    total_minutes: totalMinutes,
    status: "Completed"
  });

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

router.post("/breaks/claim-evening", (req, res) => {
  const bufferSettings = getBufferSettings();
  const state = getTodayBreakState(req.user.employeeId, bufferSettings);
  if (state.activeBreakType) {
    return res.status(400).json({ error: "Cannot claim break while a break is active." });
  }
  if (state.eveningClaimedToMorning) {
    return res.status(400).json({ error: "Evening break was already claimed to morning today." });
  }
  if (state.morningTaken || state.morningMinutesUsed > 0) {
    return res.status(400).json({ error: "Morning break was already used today and cannot be claimed to evening." });
  }
  if (state.morningClaimedToEvening) {
    return res.json({ ok: true, todayBreak: state });
  }
  state.morningClaimedToEvening = true;
  state.morningAllowedMinutes = 0;
  state.eveningAllowedMinutes =
    Number(bufferSettings.morningBreakMinutes ?? 15) + Number(bufferSettings.eveningBreakMinutes ?? 15);
  saveTodayBreakState(req.user.employeeId, state);
  recordAudit(
    req.user,
    "BREAK_CLAIMED_TO_EVENING",
    "attendance",
    req.user.employeeId,
    `Claimed morning break to ${state.eveningAllowedMinutes}m evening break`
  );
  res.json({ ok: true, todayBreak: state });
});

router.post("/breaks/claim-morning", (req, res) => {
  const bufferSettings = getBufferSettings();
  const state = getTodayBreakState(req.user.employeeId, bufferSettings);
  if (state.activeBreakType) {
    return res.status(400).json({ error: "Cannot claim break while a break is active." });
  }
  if (state.morningClaimedToEvening) {
    return res.status(400).json({ error: "Morning break was already claimed to evening today." });
  }
  if (state.eveningTaken || state.eveningMinutesUsed > 0) {
    return res.status(400).json({ error: "Evening break was already used today and cannot be claimed to morning." });
  }
  if (state.eveningClaimedToMorning) {
    return res.json({ ok: true, todayBreak: state });
  }
  state.eveningClaimedToMorning = true;
  state.eveningAllowedMinutes = 0;
  state.morningAllowedMinutes =
    Number(bufferSettings.morningBreakMinutes ?? 15) + Number(bufferSettings.eveningBreakMinutes ?? 15);
  saveTodayBreakState(req.user.employeeId, state);
  recordAudit(
    req.user,
    "BREAK_CLAIMED_TO_MORNING",
    "attendance",
    req.user.employeeId,
    `Claimed evening break to ${state.morningAllowedMinutes}m morning break`
  );
  res.json({ ok: true, todayBreak: state });
});

router.post("/breaks/start", (req, res) => {
  const { type } = req.body || {};
  if (!["morning", "lunch", "evening"].includes(type)) {
    return res.status(400).json({ error: "Break type must be morning, lunch, or evening." });
  }
  const bufferSettings = getBufferSettings();
  const state = getTodayBreakState(req.user.employeeId, bufferSettings);
  if (state.activeBreakType) {
    return res.status(400).json({ error: `A ${state.activeBreakType} break is already running.` });
  }
  if (type === "morning" && state.morningClaimedToEvening) {
    return res.status(400).json({ error: "Morning break was claimed to evening today." });
  }
  if (type === "morning" && state.morningTaken) {
    return res.status(400).json({ error: "Morning break already completed today." });
  }
  if (type === "lunch" && state.lunchTaken) {
    return res.status(400).json({ error: "Lunch break already completed today." });
  }
  if (type === "evening" && state.eveningClaimedToMorning) {
    return res.status(400).json({ error: "Evening break was claimed to morning today." });
  }
  if (type === "evening" && state.eveningTaken) {
    return res.status(400).json({ error: "Evening break already completed today." });
  }

  // Auto punch-out active session when employee starts a break
  const activeAtt = db
    .all("attendance", (a) => a.employee_id === req.user.employeeId && a.status === "Active")
    .sort((a, b) => b.id - a.id)[0];
  const nowIso = new Date().toISOString();
  let autoPunchedOut = false;
  if (activeAtt) {
    const totalMinutes = Math.max(1, Math.round((Date.now() - new Date(activeAtt.punch_in_at).getTime()) / 60000));
    db.updateById("attendance", activeAtt.id, {
      punch_out_at: nowIso,
      total_minutes: totalMinutes,
      status: "Completed"
    });
    recordAudit(
      req.user,
      "ATTENDANCE_PUNCH_OUT",
      "attendance",
      activeAtt.id,
      `Auto punch-out for ${type} break (${totalMinutes} mins worked)`
    );
    broadcastEvent("attendance_updated", { employeeId: req.user.employeeId, action: "break-punch-out" });
    autoPunchedOut = true;
  }

  state.activeBreakType = type;
  state.activeBreakStart = nowIso;
  saveTodayBreakState(req.user.employeeId, state);
  recordAudit(req.user, "BREAK_STARTED", "attendance", req.user.employeeId, `Started ${type} break`);
  broadcastEvent("attendance_updated", { employeeId: req.user.employeeId, action: "break-start" });
  res.json({ ok: true, todayBreak: state, punchedOut: autoPunchedOut });
});

router.post("/breaks/end", (req, res) => {
  const bufferSettings = getBufferSettings();
  const state = getTodayBreakState(req.user.employeeId, bufferSettings);
  if (!state.activeBreakType || !state.activeBreakStart) {
    return res.status(400).json({ error: "No active break running." });
  }
  const mins = Math.max(1, Math.round((Date.now() - new Date(state.activeBreakStart).getTime()) / 60000));
  if (!Array.isArray(state.breakLogs)) state.breakLogs = [];
  state.breakLogs.push({
    type: state.activeBreakType,
    startAt: state.activeBreakStart,
    endAt: new Date().toISOString(),
    minutes: mins
  });
  if (state.activeBreakType === "morning") {
    state.morningTaken = true;
    state.morningMinutesUsed += mins;
  } else if (state.activeBreakType === "lunch") {
    state.lunchTaken = true;
    state.lunchMinutesUsed += mins;
  } else {
    state.eveningTaken = true;
    state.eveningMinutesUsed += mins;
  }
  const breakType = state.activeBreakType;
  state.activeBreakType = null;
  state.activeBreakStart = null;
  saveTodayBreakState(req.user.employeeId, state);
  recordAudit(req.user, "BREAK_ENDED", "attendance", req.user.employeeId, `Ended ${breakType} break (${mins}m)`);
  broadcastEvent("attendance_updated", { employeeId: req.user.employeeId, action: "break-end" });
  res.json({ ok: true, todayBreak: state });
});

// Read-only Employee Performance Ranking view
router.get("/performance", (req, res) => {
  const { period = "all", startDate = "", endDate = "" } = req.query || {};
  const config = getPerformanceConfig();
  const myReport = buildEmployeeDetailReport(req.user.employeeId, { period, startDate, endDate });
  if (!myReport) {
    return res.status(404).json({ error: "Employee performance profile not found." });
  }
  let leaderboard = [];
  if (config.showLeaderboardToEmployees) {
    const full = buildPerformanceReport({ period, startDate, endDate, department: "All" });
    leaderboard = full.leaderboard.map((r) => ({
      rank: r.rank,
      employeeId: r.employeeId,
      empId: r.empId,
      fullName: r.fullName,
      photoUrl: r.photoUrl,
      department: r.department,
      designation: r.designation,
      totalCompletedTasks: r.totalCompletedTasks,
      totalCompletedProjects: r.totalCompletedProjects,
      earlyCompletions: r.earlyCompletions,
      onTimeCompletions: r.onTimeCompletions,
      lateCompletions: r.lateCompletions,
      avgCompletionDurationDays: r.avgCompletionDurationDays,
      totalPoints: r.totalPoints,
      badges: r.badges
    }));
  }
  res.json({
    period,
    showLeaderboard: Boolean(config.showLeaderboardToEmployees),
    myReport,
    leaderboard
  });
});

module.exports = router;
