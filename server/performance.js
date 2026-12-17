const { db, createNotification, recordAudit } = require("./db");
const { getIstParts } = require("./attendancePolicy");

const CONFIG_KEY = "performance_config";
const TRANSACTIONS_KEY = "performance_transactions";
const SUBMISSIONS_KEY = "task_submissions";

const DEFAULT_CONFIG = {
  taskScoring: {
    early4Plus: 120,
    early3: 115,
    early2: 110,
    early1: 105,
    onTime: 100,
    late1: 80,
    late2: 60,
    late3: 40,
    late4Plus: 20
  },
  projectScoring: {
    early5Plus: 250,
    early3to4: 225,
    early1to2: 200,
    onTime: 175,
    late1to2: 125,
    late3to5: 75,
    late6Plus: 25
  },
  showLeaderboardToEmployees: true
};

function readJsonSetting(key, fallback) {
  try {
    const raw = db.getSetting(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function getPerformanceConfig() {
  const saved = readJsonSetting(CONFIG_KEY, {});
  return {
    taskScoring: { ...DEFAULT_CONFIG.taskScoring, ...(saved.taskScoring || {}) },
    projectScoring: { ...DEFAULT_CONFIG.projectScoring, ...(saved.projectScoring || {}) },
    showLeaderboardToEmployees:
      saved.showLeaderboardToEmployees !== undefined ? Boolean(saved.showLeaderboardToEmployees) : true
  };
}

function setPerformanceConfig(nextConfig) {
  const current = getPerformanceConfig();
  const sanitizeMap = (incoming, defaults) => {
    const out = {};
    for (const [k, defVal] of Object.entries(defaults)) {
      const val = incoming && incoming[k] !== undefined ? Number(incoming[k]) : defVal;
      out[k] = Number.isFinite(val) && val >= 0 ? Math.round(val) : defVal;
    }
    return out;
  };
  const merged = {
    taskScoring: sanitizeMap(nextConfig?.taskScoring || current.taskScoring, DEFAULT_CONFIG.taskScoring),
    projectScoring: sanitizeMap(nextConfig?.projectScoring || current.projectScoring, DEFAULT_CONFIG.projectScoring),
    showLeaderboardToEmployees:
      nextConfig?.showLeaderboardToEmployees !== undefined
        ? Boolean(nextConfig.showLeaderboardToEmployees)
        : current.showLeaderboardToEmployees
  };
  db.setSetting(CONFIG_KEY, JSON.stringify(merged));
  return merged;
}

function getPerformanceTransactions() {
  const list = readJsonSetting(TRANSACTIONS_KEY, []);
  return Array.isArray(list) ? list : [];
}

function savePerformanceTransactions(list) {
  const clean = Array.isArray(list) ? list : [];
  db.setSetting(TRANSACTIONS_KEY, JSON.stringify(clean));
  return clean;
}

function getTaskSubmissionsMap() {
  const map = readJsonSetting(SUBMISSIONS_KEY, {});
  return map && typeof map === "object" && !Array.isArray(map) ? map : {};
}

function saveTaskSubmissionsMap(map) {
  db.setSetting(SUBMISSIONS_KEY, JSON.stringify(map || {}));
}

function toIstDateStr(input) {
  if (!input) return "";
  const str = String(input).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  let dateObj;
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}$/.test(str)) {
    dateObj = new Date(`${str.replace(" ", "T")}Z`);
  } else {
    dateObj = new Date(str);
  }
  if (Number.isNaN(dateObj.getTime())) return "";
  return getIstParts(dateObj).dateStr;
}

function parseUtcDateMs(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || "").trim());
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function diffCalendarDays(laterDateStr, earlierDateStr) {
  const laterMs = parseUtcDateMs(laterDateStr);
  const earlierMs = parseUtcDateMs(earlierDateStr);
  if (!Number.isFinite(laterMs) || !Number.isFinite(earlierMs)) return 0;
  return Math.round((laterMs - earlierMs) / 86400000);
}

function calculateTaskMetrics(assignedDateStr, dueDateStr, completedDateStr, config = getPerformanceConfig()) {
  const assigned = toIstDateStr(assignedDateStr) || toIstDateStr(new Date());
  const completed = toIstDateStr(completedDateStr) || toIstDateStr(new Date());
  const due = toIstDateStr(dueDateStr);

  const allottedDays = due ? diffCalendarDays(due, assigned) : 0;
  const actualDays = Math.max(0, diffCalendarDays(completed, assigned));
  const timeSavedDays = due ? diffCalendarDays(due, completed) : 0;

  const s = config.taskScoring;
  let points = s.onTime;
  let tierLabel = "On the deadline";
  let timeliness = "ON_TIME";

  if (timeSavedDays >= 4) {
    points = s.early4Plus;
    tierLabel = "4+ days before deadline";
    timeliness = "EARLY";
  } else if (timeSavedDays === 3) {
    points = s.early3;
    tierLabel = "3 days before deadline";
    timeliness = "EARLY";
  } else if (timeSavedDays === 2) {
    points = s.early2;
    tierLabel = "2 days before deadline";
    timeliness = "EARLY";
  } else if (timeSavedDays === 1) {
    points = s.early1;
    tierLabel = "1 day before deadline";
    timeliness = "EARLY";
  } else if (timeSavedDays === 0) {
    points = s.onTime;
    tierLabel = "On the deadline";
    timeliness = "ON_TIME";
  } else if (timeSavedDays === -1) {
    points = s.late1;
    tierLabel = "1 day late";
    timeliness = "LATE";
  } else if (timeSavedDays === -2) {
    points = s.late2;
    tierLabel = "2 days late";
    timeliness = "LATE";
  } else if (timeSavedDays === -3) {
    points = s.late3;
    tierLabel = "3 days late";
    timeliness = "LATE";
  } else {
    points = s.late4Plus;
    tierLabel = "4+ days late";
    timeliness = "LATE";
  }

  return {
    assignedDate: assigned,
    dueDate: due || completed,
    completedDate: completed,
    allottedDays,
    actualDays,
    timeSavedDays,
    points: Number(points),
    tierLabel,
    timeliness
  };
}

function calculateProjectMetrics(startDateStr, expectedDateStr, completedDateStr, config = getPerformanceConfig()) {
  const assigned = toIstDateStr(startDateStr) || toIstDateStr(new Date());
  const completed = toIstDateStr(completedDateStr) || toIstDateStr(new Date());
  const due = toIstDateStr(expectedDateStr);

  const allottedDays = due ? diffCalendarDays(due, assigned) : 0;
  const actualDays = Math.max(0, diffCalendarDays(completed, assigned));
  const timeSavedDays = due ? diffCalendarDays(due, completed) : 0;

  const s = config.projectScoring;
  let points = s.onTime;
  let tierLabel = "On deadline";
  let timeliness = "ON_TIME";

  if (timeSavedDays >= 5) {
    points = s.early5Plus;
    tierLabel = "5+ days early";
    timeliness = "EARLY";
  } else if (timeSavedDays >= 3) {
    points = s.early3to4;
    tierLabel = "3–4 days early";
    timeliness = "EARLY";
  } else if (timeSavedDays >= 1) {
    points = s.early1to2;
    tierLabel = "1–2 days early";
    timeliness = "EARLY";
  } else if (timeSavedDays === 0) {
    points = s.onTime;
    tierLabel = "On deadline";
    timeliness = "ON_TIME";
  } else if (timeSavedDays >= -2) {
    points = s.late1to2;
    tierLabel = "1–2 days late";
    timeliness = "LATE";
  } else if (timeSavedDays >= -5) {
    points = s.late3to5;
    tierLabel = "3–5 days late";
    timeliness = "LATE";
  } else {
    points = s.late6Plus;
    tierLabel = "More than 5 days late";
    timeliness = "LATE";
  }

  return {
    assignedDate: assigned,
    dueDate: due || completed,
    completedDate: completed,
    allottedDays,
    actualDays,
    timeSavedDays,
    points: Number(points),
    tierLabel,
    timeliness
  };
}

function recordTaskSubmission(taskId, employeeId, submittedAtIso = new Date().toISOString()) {
  const map = getTaskSubmissionsMap();
  const key = String(taskId);
  const existing = map[key];
  if (existing && existing.reviewStatus === "APPROVED") {
    return existing;
  }
  const entry = {
    taskId: Number(taskId),
    employeeId: Number(employeeId),
    submittedAt: submittedAtIso,
    submittedDate: toIstDateStr(submittedAtIso),
    reviewStatus: "PENDING_APPROVAL",
    reviewedAt: "",
    reviewedBy: "",
    rejectionReason: ""
  };
  map[key] = entry;
  saveTaskSubmissionsMap(map);
  return entry;
}

function approveTaskCompletion(taskId, adminUser) {
  const task = db.getById("tasks", Number(taskId));
  if (!task) return { error: "Task not found.", statusCode: 404 };
  if (task.status === "Cancelled") {
    return { error: "Cancelled tasks cannot receive performance points.", statusCode: 400 };
  }
  if (task.status === "Rejected") {
    return { error: "Rejected tasks cannot receive performance points.", statusCode: 400 };
  }
  if (!task.assigned_to_employee_id) {
    return { error: "Task is not assigned to an employee.", statusCode: 400 };
  }

  const transactions = getPerformanceTransactions();
  const duplicate = transactions.find(
    (t) => t.type === "TASK" && Number(t.entityId) === Number(task.id) && t.status === "APPROVED"
  );
  if (duplicate) {
    return { error: "Performance points have already been awarded for this task.", statusCode: 409, duplicate };
  }

  const emp = db.getById("employees", Number(task.assigned_to_employee_id));
  if (!emp) return { error: "Assigned employee not found.", statusCode: 404 };

  const submissions = getTaskSubmissionsMap();
  const sub = submissions[String(task.id)];
  const completedAtIso = (sub && sub.submittedAt) || new Date().toISOString();
  const config = getPerformanceConfig();
  const metrics = calculateTaskMetrics(task.created_at, task.due_date, completedAtIso, config);

  const nowIso = new Date().toISOString();
  const tx = {
    id: Date.now() + Math.floor(Math.random() * 1000),
    type: "TASK",
    entityId: Number(task.id),
    title: task.title,
    employeeId: emp.id,
    empId: emp.emp_id,
    employeeName: emp.full_name,
    department: emp.department || "General",
    assignedDate: metrics.assignedDate,
    dueDate: metrics.dueDate,
    completedAt: completedAtIso,
    completedDate: metrics.completedDate,
    allottedDays: metrics.allottedDays,
    actualDays: metrics.actualDays,
    timeSavedDays: metrics.timeSavedDays,
    timeliness: metrics.timeliness,
    tierLabel: metrics.tierLabel,
    points: metrics.points,
    status: "APPROVED",
    approvedBy: adminUser.full_name || adminUser.username || "Admin",
    approvedByUserId: adminUser.id,
    approvedAt: nowIso,
    createdAt: nowIso
  };

  savePerformanceTransactions([tx, ...transactions]);

  submissions[String(task.id)] = {
    taskId: Number(task.id),
    employeeId: emp.id,
    submittedAt: completedAtIso,
    submittedDate: metrics.completedDate,
    reviewStatus: "APPROVED",
    reviewedAt: nowIso,
    reviewedBy: tx.approvedBy,
    rejectionReason: ""
  };
  saveTaskSubmissionsMap(submissions);

  db.updateById("tasks", task.id, {
    status: "Completed",
    progress_percent: 100,
    updated_at: db.nowSql()
  });

  db.insert("task_history", {
    task_id: task.id,
    action: "PERFORMANCE_APPROVED",
    from_employee_id: null,
    to_employee_id: emp.id,
    performed_by_user_id: adminUser.id,
    note: `Completion approved (${metrics.tierLabel}: +${metrics.points} pts)`
  });

  createNotification(
    emp.user_id,
    "Task Completion Approved",
    `Your task "${task.title}" was approved! You earned +${metrics.points} performance points (${metrics.tierLabel}).`,
    "task"
  );
  recordAudit(
    adminUser,
    "TASK_PERFORMANCE_APPROVED",
    "task",
    task.id,
    `${task.title} -> ${emp.full_name} (+${metrics.points} pts)`
  );

  return { ok: true, transaction: tx };
}

function rejectTaskCompletion(taskId, adminUser, reason = "") {
  const task = db.getById("tasks", Number(taskId));
  if (!task) return { error: "Task not found.", statusCode: 404 };

  const transactions = getPerformanceTransactions();
  const alreadyApproved = transactions.find(
    (t) => t.type === "TASK" && Number(t.entityId) === Number(task.id) && t.status === "APPROVED"
  );
  if (alreadyApproved) {
    return { error: "Cannot reject a task that has already been approved and scored.", statusCode: 409 };
  }

  const cleanReason = String(reason || "").trim() || "Submission rejected by manager";
  const nowIso = new Date().toISOString();
  const submissions = getTaskSubmissionsMap();
  const prev = submissions[String(task.id)] || {};
  submissions[String(task.id)] = {
    taskId: Number(task.id),
    employeeId: Number(task.assigned_to_employee_id || 0),
    submittedAt: prev.submittedAt || nowIso,
    submittedDate: prev.submittedDate || toIstDateStr(nowIso),
    reviewStatus: "REJECTED",
    reviewedAt: nowIso,
    reviewedBy: adminUser.full_name || adminUser.username || "Admin",
    rejectionReason: cleanReason
  };
  saveTaskSubmissionsMap(submissions);

  db.updateById("tasks", task.id, {
    status: "In Progress",
    progress_percent: Math.min(90, Math.max(0, Number(task.progress_percent || 50))),
    updated_at: db.nowSql()
  });

  db.insert("task_history", {
    task_id: task.id,
    action: "SUBMISSION_REJECTED",
    from_employee_id: task.assigned_to_employee_id,
    to_employee_id: task.assigned_to_employee_id,
    performed_by_user_id: adminUser.id,
    note: cleanReason
  });

  if (task.assigned_to_employee_id) {
    const emp = db.getById("employees", Number(task.assigned_to_employee_id));
    if (emp) {
      createNotification(
        emp.user_id,
        "Task Submission Rejected",
        `Your submission for "${task.title}" was rejected: ${cleanReason}. No points awarded.`,
        "task"
      );
    }
  }
  recordAudit(adminUser, "TASK_SUBMISSION_REJECTED", "task", task.id, `${task.title}: ${cleanReason}`);

  return { ok: true };
}

function awardProjectCompletion(projectId, actorUser, completionDateOverride = null) {
  const project = db.getById("projects", Number(projectId));
  if (!project || project.status !== "Completed" || !project.assigned_employee_id) {
    return { skipped: true };
  }

  const transactions = getPerformanceTransactions();
  const duplicate = transactions.find(
    (t) => t.type === "PROJECT" && Number(t.entityId) === Number(project.id) && t.status === "APPROVED"
  );
  if (duplicate) {
    return { alreadyAwarded: true, transaction: duplicate };
  }

  const emp = db.getById("employees", Number(project.assigned_employee_id));
  if (!emp) return { skipped: true };

  const completedAtIso = completionDateOverride || new Date().toISOString();
  const config = getPerformanceConfig();
  const metrics = calculateProjectMetrics(
    project.start_date,
    project.expected_completion_date,
    completedAtIso,
    config
  );

  const nowIso = new Date().toISOString();
  const tx = {
    id: Date.now() + Math.floor(Math.random() * 1000),
    type: "PROJECT",
    entityId: Number(project.id),
    title: project.project_name,
    employeeId: emp.id,
    empId: emp.emp_id,
    employeeName: emp.full_name,
    department: emp.department || "General",
    assignedDate: metrics.assignedDate,
    dueDate: metrics.dueDate,
    completedAt: completedAtIso,
    completedDate: metrics.completedDate,
    allottedDays: metrics.allottedDays,
    actualDays: metrics.actualDays,
    timeSavedDays: metrics.timeSavedDays,
    timeliness: metrics.timeliness,
    tierLabel: metrics.tierLabel,
    points: metrics.points,
    status: "APPROVED",
    approvedBy: actorUser?.full_name || actorUser?.username || "Admin",
    approvedByUserId: actorUser?.id || null,
    approvedAt: nowIso,
    createdAt: nowIso
  };

  savePerformanceTransactions([tx, ...transactions]);

  createNotification(
    emp.user_id,
    "Project Completion Points Awarded",
    `Project "${project.project_name}" is completed! You earned +${metrics.points} performance points (${metrics.tierLabel}).`,
    "project"
  );
  if (actorUser) {
    recordAudit(
      actorUser,
      "PROJECT_PERFORMANCE_AWARDED",
      "project",
      project.id,
      `${project.project_name} -> ${emp.full_name} (+${metrics.points} pts)`
    );
  }

  return { ok: true, transaction: tx };
}

function getPeriodBounds(period = "all", customStart = "", customEnd = "") {
  const todayStr = getIstParts(new Date()).dateStr;
  const [y, m, d] = todayStr.split("-").map(Number);

  if (period === "today") {
    return { startDate: todayStr, endDate: todayStr };
  }
  if (period === "week") {
    const dt = new Date(Date.UTC(y, m - 1, d));
    const day = dt.getUTCDay(); // 0=Sun..6=Sat
    const diffToMon = day === 0 ? -6 : 1 - day;
    const monday = new Date(dt.getTime() + diffToMon * 86400000);
    const startDate = monday.toISOString().slice(0, 10);
    return { startDate, endDate: todayStr };
  }
  if (period === "month") {
    const startDate = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-01`;
    return { startDate, endDate: todayStr };
  }
  if (period === "year") {
    const startDate = `${String(y).padStart(4, "0")}-01-01`;
    return { startDate, endDate: todayStr };
  }
  if (period === "custom" && customStart && customEnd) {
    return {
      startDate: toIstDateStr(customStart),
      endDate: toIstDateStr(customEnd)
    };
  }
  return { startDate: "", endDate: "" };
}

function isDateInBounds(dateStr, bounds) {
  if (!bounds.startDate && !bounds.endDate) return true;
  if (!dateStr) return false;
  if (bounds.startDate && dateStr < bounds.startDate) return false;
  if (bounds.endDate && dateStr > bounds.endDate) return false;
  return true;
}

function buildPerformanceReport({ period = "all", startDate = "", endDate = "", department = "All" } = {}) {
  const config = getPerformanceConfig();
  const bounds = getPeriodBounds(period, startDate, endDate);
  const allEmployees = db.all("employees");
  const activeUserIds = new Set(db.all("users", (u) => u.is_active === 1).map((u) => Number(u.id)));
  const activeEmployees = allEmployees.filter((e) => !e.user_id || activeUserIds.has(Number(e.user_id)));
  const allTasks = db.all("tasks");
  const allProjects = db.all("projects");
  const allTransactions = getPerformanceTransactions();
  const submissions = getTaskSubmissionsMap();
  const todayStr = getIstParts(new Date()).dateStr;

  const filteredTx = allTransactions.filter(
    (t) => t.status === "APPROVED" && isDateInBounds(t.completedDate, bounds)
  );

  const departments = Array.from(new Set(activeEmployees.map((e) => e.department).filter(Boolean))).sort();

  const rawRows = activeEmployees
    .filter((e) => department === "All" || !department || e.department === department)
    .map((emp) => {
      const empTasks = allTasks.filter((t) => Number(t.assigned_to_employee_id) === Number(emp.id));
      const empProjects = allProjects.filter((p) => Number(p.assigned_employee_id) === Number(emp.id));
      const empTx = filteredTx.filter((t) => Number(t.employeeId) === Number(emp.id));
      const taskTx = empTx.filter((t) => t.type === "TASK");
      const projTx = empTx.filter((t) => t.type === "PROJECT");

      const earlyCompletions = empTx.filter((t) => t.timeliness === "EARLY").length;
      const onTimeCompletions = empTx.filter((t) => t.timeliness === "ON_TIME").length;
      const lateCompletions = empTx.filter((t) => t.timeliness === "LATE").length;

      const totalCompletedTasks = taskTx.length;
      const totalCompletedProjects = projTx.length;
      const totalPoints = empTx.reduce((sum, t) => sum + Number(t.points || 0), 0);
      const taskPoints = taskTx.reduce((sum, t) => sum + Number(t.points || 0), 0);
      const projectPoints = projTx.reduce((sum, t) => sum + Number(t.points || 0), 0);

      const avgCompletionDurationDays =
        empTx.length > 0
          ? +(empTx.reduce((sum, t) => sum + Number(t.actualDays || 0), 0) / empTx.length).toFixed(1)
          : 0;
      const avgTimeSavedDays =
        empTx.length > 0
          ? +(empTx.reduce((sum, t) => sum + Number(t.timeSavedDays || 0), 0) / empTx.length).toFixed(1)
          : 0;
      const deadlineAdherencePercent =
        empTx.length > 0
          ? Math.round(((earlyCompletions + onTimeCompletions) / empTx.length) * 100)
          : 0;

      const pendingTasks = empTasks.filter((t) => !["Completed", "Cancelled", "Rejected"].includes(t.status)).length;
      const overdueTasks = empTasks.filter(
        (t) =>
          !["Completed", "Cancelled", "Rejected"].includes(t.status) &&
          t.due_date &&
          toIstDateStr(t.due_date) < todayStr
      ).length;

      const badges = [];
      if (earlyCompletions >= 2 && avgTimeSavedDays >= 1) badges.push("Fast Performer");
      if (totalCompletedTasks >= 5) badges.push("Task Master");
      if (totalCompletedProjects >= 1) badges.push("Project Champion");
      if (empTx.length >= 3 && deadlineAdherencePercent >= 80) badges.push("Consistent Performer");
      if (earlyCompletions + onTimeCompletions >= 3 && lateCompletions === 0) badges.push("Deadline Champion");

      return {
        employeeId: emp.id,
        empId: emp.emp_id,
        fullName: emp.full_name,
        photoUrl: emp.photo_url || "",
        department: emp.department || "General",
        designation: emp.designation || "Team Member",
        totalAssignedTasks: empTasks.length,
        totalCompletedTasks,
        pendingTasks,
        overdueTasks,
        totalAssignedProjects: empProjects.length,
        totalCompletedProjects,
        earlyCompletions,
        onTimeCompletions,
        lateCompletions,
        avgCompletionDurationDays,
        avgTimeSavedDays,
        deadlineAdherencePercent,
        taskPoints,
        projectPoints,
        totalPoints,
        badges,
        transactions: empTx
      };
    });

  rawRows.sort(
    (a, b) =>
      b.totalPoints - a.totalPoints ||
      b.earlyCompletions - a.earlyCompletions ||
      b.deadlineAdherencePercent - a.deadlineAdherencePercent ||
      a.fullName.localeCompare(b.fullName)
  );

  let currentRank = 0;
  let lastScoreKey = null;
  let rankedSeq = 0;
  const leaderboard = rawRows.map((row) => {
    if (row.totalPoints <= 0) {
      return { ...row, rank: null, badges: [...row.badges] };
    }
    rankedSeq += 1;
    const scoreKey = `${row.totalPoints}|${row.earlyCompletions}|${row.deadlineAdherencePercent}`;
    if (scoreKey !== lastScoreKey) {
      currentRank = rankedSeq;
      lastScoreKey = scoreKey;
    }
    const badges = [...row.badges];
    if (currentRank === 1) {
      badges.unshift("Employee of the Month");
    }
    return { ...row, rank: currentRank, badges };
  });

  // Pending task approvals (completed tasks not yet approved or rejected)
  const approvedTaskIds = new Set(
    allTransactions.filter((t) => t.type === "TASK" && t.status === "APPROVED").map((t) => Number(t.entityId))
  );
  const empMap = new Map(allEmployees.map((e) => [e.id, e]));
  const pendingApprovals = allTasks
    .filter((t) => t.status === "Completed" && !approvedTaskIds.has(Number(t.id)))
    .map((t) => {
      const emp = t.assigned_to_employee_id ? empMap.get(Number(t.assigned_to_employee_id)) : null;
      const sub = submissions[String(t.id)];
      const completedAt = (sub && sub.submittedAt) || t.updated_at || t.created_at;
      const preview = calculateTaskMetrics(t.created_at, t.due_date, completedAt, config);
      return {
        taskId: t.id,
        title: t.title,
        priority: t.priority,
        employeeId: t.assigned_to_employee_id,
        employeeName: emp ? emp.full_name : "Unassigned",
        empId: emp ? emp.emp_id : "—",
        department: emp ? emp.department : "—",
        assignedDate: preview.assignedDate,
        dueDate: preview.dueDate,
        completedDate: preview.completedDate,
        allottedDays: preview.allottedDays,
        actualDays: preview.actualDays,
        timeSavedDays: preview.timeSavedDays,
        previewPoints: preview.points,
        previewTier: preview.tierLabel,
        submissionLink: t.submission_link || "",
        completionNotes: t.completion_notes || ""
      };
    });

  return {
    period,
    bounds,
    department,
    departments,
    config,
    leaderboard,
    pendingApprovals,
    transactions: filteredTx
  };
}

function buildEmployeeDetailReport(employeeId, { period = "all", startDate = "", endDate = "" } = {}) {
  const report = buildPerformanceReport({ period, startDate, endDate, department: "All" });
  const row = report.leaderboard.find((r) => Number(r.employeeId) === Number(employeeId));
  if (!row) return null;

  const tx = row.transactions || [];
  const dailyMap = new Map();
  const weeklyMap = new Map();
  const monthlyMap = new Map();

  for (const item of tx) {
    const d = item.completedDate;
    if (!d) continue;
    dailyMap.set(d, (dailyMap.get(d) || 0) + Number(item.points || 0));

    const dt = new Date(parseUtcDateMs(d));
    const day = dt.getUTCDay();
    const monday = new Date(dt.getTime() + (day === 0 ? -6 : 1 - day) * 86400000);
    const weekKey = monday.toISOString().slice(0, 10);
    weeklyMap.set(weekKey, (weeklyMap.get(weekKey) || 0) + Number(item.points || 0));

    const monthKey = d.slice(0, 7);
    monthlyMap.set(monthKey, (monthlyMap.get(monthKey) || 0) + Number(item.points || 0));
  }

  const toSeries = (m) =>
    Array.from(m.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-12)
      .map(([label, points]) => ({ label, points }));

  return {
    ...row,
    totalEmployeesRanked: report.leaderboard.filter((r) => r.rank !== null).length,
    dailyPerformance: toSeries(dailyMap),
    weeklyPerformance: toSeries(weeklyMap),
    monthlyPerformance: toSeries(monthlyMap)
  };
}

module.exports = {
  DEFAULT_CONFIG,
  getPerformanceConfig,
  setPerformanceConfig,
  getPerformanceTransactions,
  getTaskSubmissionsMap,
  toIstDateStr,
  diffCalendarDays,
  calculateTaskMetrics,
  calculateProjectMetrics,
  recordTaskSubmission,
  approveTaskCompletion,
  rejectTaskCompletion,
  awardProjectCompletion,
  buildPerformanceReport,
  buildEmployeeDetailReport
};
