const crypto = require("node:crypto");
const express = require("express");
const { db, TABLE_NAMES, createNotification, recordAudit, getOfficeSettings, getBufferSettings, getCompanyLeaves, setCompanyLeaves, getClientAssignedEmployeeIds, setClientAssignedEmployeeIds, ALLOWED_UI_FONTS, nextCode } = require("../db");
const { evaluateEmployeeDeductions, getIstParts } = require("../attendancePolicy");
const { requireAuth, requireRole, hashPassword, signToken, bumpUserTokenVersion, encryptField, decryptField, getClientIp } = require("../security");
const config = require("../config");
const { broadcastEvent } = require("../events");
const { syncDirtyToTurso } = require("../turso");
const { getVapidKeys, saveAdminSubscription, removeAdminSubscription, sendAdminPushNotification } = require("../push");
const {
  getPerformanceConfig,
  setPerformanceConfig,
  approveTaskCompletion,
  rejectTaskCompletion,
  awardProjectCompletion,
  buildPerformanceReport,
  buildEmployeeDetailReport
} = require("../performance");

const router = express.Router();
router.use(requireAuth, requireRole("ADMIN"));

router.patch("/account", (req, res) => {
  const adminUser = db.getById("users", Number(req.user.id));
  if (!adminUser || adminUser.role !== "ADMIN") {
    return res.status(404).json({ error: "Admin account not found." });
  }

  const { username, newPassword } = req.body || {};
  const nextUsername = username !== undefined ? String(username).trim().toLowerCase() : "";
  const hasPassword = Boolean(newPassword && String(newPassword).length > 0);

  if (!nextUsername && !hasPassword) {
    return res.status(400).json({ error: "Please provide a new username or password." });
  }
  if (hasPassword && String(newPassword).length < 6) {
    return res.status(400).json({ error: "New password must be at least 6 characters." });
  }

  const patch = {};
  if (nextUsername && nextUsername !== String(adminUser.username || "").toLowerCase()) {
    const conflict = db.find(
      "users",
      (u) => u.id !== adminUser.id && String(u.username || "").toLowerCase() === nextUsername
    );
    if (conflict) {
      return res.status(400).json({ error: "Username is already in use." });
    }
    patch.username = nextUsername;
  }
  if (hasPassword) {
    patch.password_hash = hashPassword(String(newPassword));
  }

  if (Object.keys(patch).length > 0) {
    db.updateById("users", adminUser.id, patch);
  }

  if (hasPassword) {
    bumpUserTokenVersion(adminUser.id);
  }
  const updated = db.getById("users", adminUser.id);
  const context = {
    id: updated.id,
    username: updated.username,
    email: updated.email,
    role: updated.role,
    full_name: updated.full_name
  };
  const token = signToken(context);
  const isHttps = Boolean(config.IS_VERCEL || req.secure || req.headers["x-forwarded-proto"] === "https");
  res.cookie("tkm_token", token, {
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax",
    path: "/",
    sameSite: "lax",
    maxAge: 1000 * 60 * 60 * 12
  });

  recordAudit(
    req.user,
    "ADMIN_CREDENTIALS_RESET",
    "user",
    adminUser.id,
    `${patch.username ? `Username -> ${patch.username}` : ""}${patch.username && hasPassword ? ", " : ""}${hasPassword ? "Password updated" : ""}`
  );
  res.json({ ok: true, user: context });
});

router.get("/dashboard", (req, res) => {
  const employees = db.all("employees");
  const clients = db.all("clients");
  const projects = db.all("projects");
  const tasks = db.all("tasks");
  const attendance = db.all("attendance");
  const invoices = db.all("invoices");
  const quotations = db.all("quotations");

  const todayStr = new Date().toISOString().slice(0, 10);
  const todayEmployeeIds = new Set(
    attendance.filter((a) => a.work_date === todayStr).map((a) => a.employee_id)
  );
  const totalMinutes = attendance.reduce((sum, a) => sum + Number(a.total_minutes || 0), 0);

  let collectedRevenue = 0;
  let outstandingRevenue = 0;
  let invoiceTotalAmount = 0;
  let invoiceTotalPayments = 0;
  let invoicePendingPayments = 0;
  const linkedInvoicesByQuotation = new Map();

  for (const inv of invoices) {
    if (inv.status === "Cancelled") continue;
    const grand = Number(inv.grand_total || 0);
    const paid = Number(inv.paid_amount || 0);
    const effectivePaid = inv.status === "Paid" ? grand : paid;
    collectedRevenue += effectivePaid;
    if (["Pending Payment", "Partially Paid", "Overdue"].includes(inv.status)) {
      outstandingRevenue += grand - paid;
    }

    if (inv.invoice_type !== "PROFORMA") {
      invoiceTotalAmount += grand;
      invoiceTotalPayments += effectivePaid;
      invoicePendingPayments += Math.max(0, +(grand - effectivePaid).toFixed(2));
    }

    if (inv.quotation_id !== null && inv.quotation_id !== undefined && inv.quotation_id !== "") {
      const qid = Number(inv.quotation_id);
      if (!linkedInvoicesByQuotation.has(qid)) linkedInvoicesByQuotation.set(qid, []);
      linkedInvoicesByQuotation.get(qid).push(inv);
    }
  }

  let proformaTotalAmount = 0;
  let proformaTotalPayments = 0;
  let proformaPendingPayments = 0;
  const paidOn = (inv) => (inv.status === "Paid" ? Number(inv.grand_total || 0) : Number(inv.paid_amount || 0));
  for (const inv of invoices) {
    if (inv.invoice_type !== "PROFORMA" || inv.status === "Cancelled") continue;
    const grand = Number(inv.grand_total || 0);
    // Payments recorded later on the tax invoice also settle the pro forma it came from.
    const finals = (linkedInvoicesByQuotation.get(Number(inv.quotation_id)) || []).filter(
      (i) => i.invoice_type !== "PROFORMA"
    );
    const paid = Math.max(paidOn(inv), ...finals.map(paidOn));
    proformaTotalAmount += grand;
    proformaTotalPayments += paid;
    proformaPendingPayments += Math.max(0, +(grand - paid).toFixed(2));
  }

  let quotationTotalAmount = 0;
  let quotationTotalPayments = 0;
  let quotationPendingPayments = 0;
  for (const q of quotations) {
    if (["Rejected", "Expired", "Cancelled"].includes(q.status)) continue;
    const qGrand = Number(q.grand_total || 0);
    const linked = linkedInvoicesByQuotation.get(Number(q.id)) || [];
    const linkedFinal = linked.filter((inv) => inv.invoice_type !== "PROFORMA");
    const linkedProforma = linked.filter((inv) => inv.invoice_type === "PROFORMA");
    // Prefer FINAL invoices over PROFORMA so payments mirrored during conversion are not double-counted.
    const paySource = linkedFinal.length > 0 ? linkedFinal : linkedProforma;
    const qPaid = paySource.reduce((sum, inv) => {
      const g = Number(inv.grand_total || 0);
      const p = Number(inv.paid_amount || 0);
      return sum + (inv.status === "Paid" ? g : p);
    }, 0);
    quotationTotalAmount += qGrand;
    quotationTotalPayments += qPaid;
    quotationPendingPayments += Math.max(0, +(qGrand - qPaid).toFixed(2));
  }

  const pendingQuotations = quotations.filter(
    (q) => ["Draft", "Sent", "Viewed", "Accepted"].includes(q.status) && Number(q.admin_verified || 0) === 0
  ).length;

  res.json({
    kpis: {
      totalEmployees: employees.length,
      totalClients: clients.length,
      activeProjects: projects.filter((p) => !["Completed", "On Hold"].includes(p.status)).length,
      completedProjects: projects.filter((p) => p.status === "Completed").length,
      pendingTasks: tasks.filter((t) => ["Pending", "Accepted", "In Progress"].includes(t.status)).length,
      todayAttendanceCount: todayEmployeeIds.size,
      totalWorkingHours: +(totalMinutes / 60).toFixed(1),
      collectedRevenue: +collectedRevenue.toFixed(2),
      outstandingRevenue: +outstandingRevenue.toFixed(2),
      quotationTotalAmount: +quotationTotalAmount.toFixed(2),
      quotationTotalPayments: +quotationTotalPayments.toFixed(2),
      quotationPendingPayments: +quotationPendingPayments.toFixed(2),
      invoiceTotalAmount: +invoiceTotalAmount.toFixed(2),
      invoiceTotalPayments: +invoiceTotalPayments.toFixed(2),
      invoicePendingPayments: +invoicePendingPayments.toFixed(2),
      proformaTotalAmount: +proformaTotalAmount.toFixed(2),
      proformaTotalPayments: +proformaTotalPayments.toFixed(2),
      proformaPendingPayments: +proformaPendingPayments.toFixed(2),
      generatedProformas: invoices.filter((i) => i.invoice_type === "PROFORMA").length,
      pendingQuotations,
      totalQuotations: quotations.length,
      generatedInvoices: invoices.filter((i) => i.invoice_type !== "PROFORMA").length
    },
    officeGeofence: getOfficeSettings(),
    currentClientIp: getClientIp(req)
  });
});

// Clients
router.get("/clients", (req, res) => {
  const userMap = new Map(db.all("users").map((u) => [u.id, u]));
  const empMap = new Map(db.all("employees").map((e) => [e.id, e]));
  const projectCounts = new Map();
  for (const p of db.all("projects")) {
    projectCounts.set(p.client_id, (projectCounts.get(p.client_id) || 0) + 1);
  }

  const clients = db
    .all("clients")
    .sort((a, b) => b.id - a.id)
    .map((c) => {
      const u = userMap.get(c.user_id);
      if (!u) return null;
      const assignedIds = getClientAssignedEmployeeIds(c);
      const assignedEmps = assignedIds
        .map((eid) => empMap.get(eid))
        .filter(Boolean)
        .map((emp) => ({
          id: emp.id,
          emp_id: emp.emp_id,
          full_name: emp.full_name,
          designation: emp.designation,
          department: emp.department,
          photo_url: emp.photo_url || ""
        }));
      const primaryEmp = assignedEmps[0] || null;
      return {
        ...c,
        username: u.username,
        is_active: u.is_active,
        assigned_employee_ids: assignedEmps.map((e) => e.id),
        assigned_employees: assignedEmps,
        assigned_employee_name: assignedEmps.length > 0 ? assignedEmps.map((e) => e.full_name).join(", ") : null,
        assigned_emp_id: primaryEmp ? primaryEmp.emp_id : null,
        project_count: projectCounts.get(c.id) || 0
      };
    })
    .filter(Boolean);

  res.json({ clients });
});

function resolveClientServices(services, otherService) {
  const list = Array.isArray(services)
    ? services.map((s) => String(s).trim()).filter((s) => s && s !== "Other")
    : String(services || "")
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s && s !== "Other");

  if (otherService && String(otherService).trim()) {
    const customList = String(otherService)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const existingNames = new Set(db.all("services").map((srv) => srv.name.toLowerCase()));
    for (const custom of customList) {
      if (!list.some((x) => x.toLowerCase() === custom.toLowerCase())) {
        list.push(custom);
      }
      if (!existingNames.has(custom.toLowerCase())) {
        try {
          db.insert("services", {
            name: custom,
            category: "General",
            description: "Added during client onboarding",
            base_price: 0,
            is_active: 1
          });
          existingNames.add(custom.toLowerCase());
        } catch {
          // Ignore duplicate race
        }
      }
    }
  }
  return list.join(", ");
}

router.post("/clients", (req, res) => {
  const { clientName, companyName, phone, phone2, email, address, services, otherService, assignedEmployeeId, assignedEmployeeIds, username, password, photoUrl } = req.body || {};
  const servicesStr = resolveClientServices(services, otherService);
  const clientCode = nextCode("TKM-CL", "clients");
  const cleanClientName = String(clientName || "").trim();
  const cleanCompanyName = String(companyName || "").trim();
  const cleanPhone = String(phone || "").trim();
  const cleanEmailRaw = String(email || "").trim().toLowerCase();
  const cleanUsernameRaw = String(username || "").trim().toLowerCase();
  const cleanPassword = String(password || "");
  const fallbackSlug = `${clientCode.toLowerCase().replace(/[^a-z0-9]/g, "")}_${crypto.randomBytes(2).toString("hex")}`;
  const finalUsername = cleanUsernameRaw || `client_${fallbackSlug}`;
  const finalEmail = cleanEmailRaw || `${finalUsername}@no-email.local`;
  const finalPassword = cleanPassword || crypto.randomBytes(16).toString("hex");

  let createdUserId = null;
  try {
    const userRes = db.insert("users", {
      username: finalUsername,
      email: finalEmail,
      password_hash: hashPassword(finalPassword),
      role: "CLIENT",
      full_name: cleanClientName || cleanCompanyName || clientCode,
      is_active: 1
    });
    createdUserId = userRes.lastInsertRowid;

    const empIdsList = Array.isArray(assignedEmployeeIds)
      ? assignedEmployeeIds.map((x) => Number(x)).filter((n) => n > 0)
      : assignedEmployeeId
        ? [Number(assignedEmployeeId)]
        : [];
    const empIdNum = empIdsList[0] || null;

    const cRes = db.insert("clients", {
      user_id: createdUserId,
      client_code: clientCode,
      client_name: cleanClientName,
      company_name: cleanCompanyName,
      phone: cleanPhone,
      phone_2: (phone2 || "").trim(),
      email: cleanEmailRaw,
      address: (address || "").trim(),
      services: servicesStr,
      photo_url: typeof photoUrl === "string" ? photoUrl.trim() : "",
      assigned_employee_id: empIdNum
    });
    const savedEmpIds = setClientAssignedEmployeeIds(cRes.lastInsertRowid, empIdsList);

    for (const eid of savedEmpIds) {
      const emp = db.getById("employees", eid);
      if (emp) {
        createNotification(
          emp.user_id,
          "New Client Assigned",
          `Client "${cleanCompanyName || cleanClientName || clientCode}" (${clientCode}) has been assigned to you.`,
          "client"
        );
      }
    }

    recordAudit(req.user, "CLIENT_ONBOARDED", "client", cRes.lastInsertRowid, `${cleanCompanyName || cleanClientName || clientCode} (${clientCode})`);
    broadcastEvent("client_updated", { clientId: cRes.lastInsertRowid, summary: `New client onboarded: ${cleanCompanyName || cleanClientName || clientCode}` });
    res.status(201).json({ ok: true, id: cRes.lastInsertRowid, clientCode });
  } catch (err) {
    if (createdUserId) db.removeById("users", createdUserId);
    let msg = err.message;
    if (msg.includes("users.username")) msg = "Username is already in use.";
    else if (msg.includes("users.email")) msg = "Email is already used by another user account.";
    else if (msg.includes("clients.client_code")) msg = "Client code already exists.";
    else if (msg.includes("UNIQUE")) msg = "Client details already exist.";
    res.status(400).json({ error: msg });
  }
});

router.patch("/clients/:id/assign", (req, res) => {
  const { assignedEmployeeId, assignedEmployeeIds } = req.body || {};
  const client = db.getById("clients", Number(req.params.id));
  if (!client) return res.status(404).json({ error: "Client not found." });

  const prevIds = new Set(getClientAssignedEmployeeIds(client));
  const nextIds = Array.isArray(assignedEmployeeIds)
    ? assignedEmployeeIds.map((x) => Number(x)).filter((n) => n > 0)
    : assignedEmployeeId
      ? [Number(assignedEmployeeId)]
      : [];
  const savedIds = setClientAssignedEmployeeIds(client.id, nextIds);

  if (savedIds.length > 0) {
    const names = [];
    for (const eid of savedIds) {
      const emp = db.getById("employees", eid);
      if (emp) {
        names.push(emp.full_name);
        if (!prevIds.has(eid)) {
          createNotification(
            emp.user_id,
            "Client Assigned to You",
            `Client "${client.company_name}" (${client.client_code}) is now assigned to you.`,
            "client"
          );
        }
      }
    }
    recordAudit(req.user, "CLIENT_ASSIGNED", "client", client.id, `${client.company_name} -> ${names.join(", ")}`);
  } else {
    recordAudit(req.user, "CLIENT_UNASSIGNED", "client", client.id, `${client.company_name} unassigned`);
  }

  broadcastEvent("client_updated", { clientId: client.id });
  res.json({ ok: true, assignedEmployeeIds: savedIds });
});

router.put("/clients/:id", (req, res) => {
  const client = db.getById("clients", Number(req.params.id));
  if (!client) return res.status(404).json({ error: "Client not found." });

  const { clientName, companyName, phone, phone2, email, address, services, otherService, assignedEmployeeId, assignedEmployeeIds, username, password, photoUrl } = req.body || {};
  const nextClientName = clientName !== undefined ? String(clientName || "").trim() : (client.client_name || "");
  const nextCompanyName = companyName !== undefined ? String(companyName || "").trim() : (client.company_name || "");
  const nextPhone = phone !== undefined ? String(phone || "").trim() : (client.phone || "");
  const nextEmail = email !== undefined ? String(email || "").trim().toLowerCase() : (client.email || "");
  const nextAddress = (address ?? client.address ?? "").trim();

  const servicesStr = resolveClientServices(services ?? client.services, otherService);
  const empIdsList = Array.isArray(assignedEmployeeIds)
    ? assignedEmployeeIds.map((x) => Number(x)).filter((n) => n > 0)
    : assignedEmployeeId
      ? [Number(assignedEmployeeId)]
      : [];
  const empIdNum = empIdsList[0] || null;

  try {
    const userPatch = {
      full_name: nextClientName || nextCompanyName || client.client_code
    };
    if (nextEmail) {
      userPatch.email = nextEmail;
    }
    if (username && String(username).trim()) {
      userPatch.username = String(username).trim().toLowerCase();
    }
    if (password && String(password).length > 0) {
      userPatch.password_hash = hashPassword(String(password));
    }
    db.updateById("users", client.user_id, userPatch);

    db.updateById("clients", client.id, {
      client_name: nextClientName,
      company_name: nextCompanyName,
      phone: nextPhone,
      phone_2: (phone2 ?? client.phone_2 ?? "").trim(),
      email: nextEmail,
      address: nextAddress,
      services: servicesStr,
      photo_url: photoUrl !== undefined ? String(photoUrl || "").trim() : client.photo_url || "",
      assigned_employee_id: empIdNum
    });
    setClientAssignedEmployeeIds(client.id, empIdsList);

    // Sync updated client/company name & contact into linked quotations and invoices (including Pro Forma)
    const syncBillTo = (table) => {
      db.updateWhere(
        table,
        (row) => Number(row.client_id) === client.id,
        (row) => {
          let billTo = {};
          try {
            billTo = row.bill_to_json ? JSON.parse(row.bill_to_json) : {};
          } catch {
            billTo = {};
          }
          billTo.clientName = `${nextClientName}${client.client_code ? ` (${client.client_code})` : ""}`;
          billTo.companyName = nextCompanyName;
          billTo.phone = nextPhone;
          billTo.email = nextEmail;
          billTo.address = nextAddress;
          return { bill_to_json: JSON.stringify(billTo) };
        }
      );
    };
    syncBillTo("quotations");
    syncBillTo("invoices");

    recordAudit(req.user, "CLIENT_UPDATED", "client", client.id, `${nextCompanyName} (${client.client_code})`);
    broadcastEvent("client_updated", { clientId: client.id });
    broadcastEvent("billing_updated", { clientId: client.id });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.patch("/clients/:id/reset-password", (req, res) => {
  const client = db.getById("clients", Number(req.params.id));
  if (!client) return res.status(404).json({ error: "Client not found." });

  const { newPassword } = req.body || {};
  if (!newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: "New password must be at least 6 characters." });
  }

  db.updateById("users", client.user_id, { password_hash: hashPassword(String(newPassword)) });
  createNotification(
    client.user_id,
    "Password Reset",
    "Your portal password was reset by Admin.",
    "security"
  );
  recordAudit(req.user, "CLIENT_PASSWORD_RESET", "client", client.id, `${client.company_name} (${client.client_code})`);
  res.json({ ok: true });
});

router.delete("/clients/:id", (req, res) => {
  const client = db.getById("clients", Number(req.params.id));
  if (!client) return res.status(404).json({ error: "Client not found." });

  db.deleteSetting(`client_assigned_emps:${client.id}`);
  db.removeById("users", client.user_id);
  recordAudit(req.user, "CLIENT_DELETED", "client", client.id, `${client.company_name} (${client.client_code})`);
  broadcastEvent("client_updated", { clientId: client.id });
  broadcastEvent("project_updated", {});
  res.json({ ok: true });
});

// Employees
router.get("/employees", (req, res) => {
  const userMap = new Map(db.all("users").map((u) => [u.id, u]));
  const tasks = db.all("tasks");
  const attendance = db.all("attendance");

  const employees = db
    .all("employees")
    .sort((a, b) =>
      String(a.emp_id || "").localeCompare(String(b.emp_id || ""), undefined, {
        numeric: true,
        sensitivity: "base"
      })
    )
    .map((e) => {
      const u = userMap.get(e.user_id);
      if (!u) return null;
      const completed_tasks = tasks.filter(
        (t) => t.assigned_to_employee_id === e.id && t.status === "Completed"
      ).length;
      const active_tasks = tasks.filter(
        (t) => t.assigned_to_employee_id === e.id && ["Pending", "Accepted", "In Progress"].includes(t.status)
      ).length;
      const total_minutes = attendance
        .filter((a) => a.employee_id === e.id)
        .reduce((sum, a) => sum + Number(a.total_minutes || 0), 0);

      return {
        ...e,
        username: u.username,
        password: decryptField(db.getSetting(`emp_pw:${e.id}`) || ""),
        is_active: u.is_active,
        completed_tasks,
        active_tasks,
        total_minutes,
        aadhaar: decryptField(e.aadhaar_enc),
        pan: decryptField(e.pan_enc),
        salary: decryptField(e.salary_enc),
        emergency_contact: e.emergency_contact || "",
        address: e.address || "",
        social_links: JSON.parse(e.social_links || "{}")
      };
    })
    .filter(Boolean);

  res.json({ employees });
});

function sanitizePhotoUrl(photoUrl) {
  if (photoUrl === undefined || photoUrl === null) return undefined;
  const clean = String(photoUrl).trim();
  if (!clean) return "";
  if (!clean.startsWith("https://") && !clean.startsWith("http://") && !clean.startsWith("data:image/")) {
    throw new Error("Photo must be an image URL or uploaded image.");
  }
  if (clean.length > 1500000) {
    throw new Error("Image is too large (max ~1MB).");
  }
  return clean;
}

router.post("/employees", (req, res) => {
  const {
    empId: rawEmpId,
    fullName,
    phone,
    email,
    username,
    password,
    aadhaar,
    pan,
    salary,
    bloodGroup,
    emergencyContact,
    address,
    photoUrl,
    socialLinks,
    joiningDate,
    designation,
    department
  } = req.body || {};

  const empId = String(rawEmpId || "").trim() || nextCode("TKM-EMP", "employees");
  const cleanFullName = String(fullName || "").trim();
  const cleanPhone = String(phone || "").trim();
  const cleanEmailRaw = String(email || "").trim().toLowerCase();
  const cleanUsernameRaw = String(username || "").trim().toLowerCase();
  const cleanPassword = String(password || "");
  const fallbackSlug = `${empId.toLowerCase().replace(/[^a-z0-9]/g, "")}_${crypto.randomBytes(2).toString("hex")}`;
  const finalUsername = cleanUsernameRaw || `emp_${fallbackSlug}`;
  const finalEmail = cleanEmailRaw || `${finalUsername}@no-email.local`;
  const finalPassword = cleanPassword || crypto.randomBytes(16).toString("hex");

  let createdUserId = null;
  try {
    const cleanPhoto = sanitizePhotoUrl(photoUrl) ?? "";
    const userRes = db.insert("users", {
      username: finalUsername,
      email: finalEmail,
      password_hash: hashPassword(finalPassword),
      role: "EMPLOYEE",
      full_name: cleanFullName || empId,
      is_active: 1
    });
    createdUserId = userRes.lastInsertRowid;

    const eRes = db.insert("employees", {
      user_id: createdUserId,
      emp_id: empId,
      full_name: cleanFullName,
      phone: cleanPhone,
      email: cleanEmailRaw,
      aadhaar_enc: encryptField(aadhaar || ""),
      pan_enc: encryptField(pan || ""),
      salary_enc: encryptField(salary === undefined || salary === "" ? "0" : String(salary)),
      blood_group: (bloodGroup || "").trim(),
      emergency_contact: String(emergencyContact || "").trim(),
      address: String(address || "").trim(),
      social_links: JSON.stringify(socialLinks || {}),
      photo_url: cleanPhoto,
      joining_date: joiningDate || new Date().toISOString().slice(0, 10),
      designation: String(designation || "").trim(),
      department: String(department || "").trim()
    });
    if (cleanPassword) {
      db.setSetting(`emp_pw:${eRes.lastInsertRowid}`, encryptField(cleanPassword));
    }

    recordAudit(req.user, "EMPLOYEE_CREATED", "employee", eRes.lastInsertRowid, `${cleanFullName || empId} (${empId})`);
    broadcastEvent("employee_updated", { employeeId: eRes.lastInsertRowid, summary: `New employee added: ${cleanFullName || empId}` });
    res.status(201).json({ ok: true, id: eRes.lastInsertRowid, empId });
  } catch (err) {
    if (createdUserId) db.removeById("users", createdUserId);
    let msg = err.message;
    if (msg.includes("employees.emp_id")) msg = "Employee ID already exists.";
    else if (msg.includes("users.username")) msg = "Username is already in use.";
    else if (msg.includes("users.email")) msg = "Email is already used by another user account.";
    else if (msg.includes("UNIQUE")) msg = "Employee ID, username, or email already exists.";
    res.status(400).json({ error: msg });
  }
});

router.put("/employees/:id", (req, res) => {
  const emp = db.getById("employees", Number(req.params.id));
  if (!emp) return res.status(404).json({ error: "Employee not found." });

  const {
    empId: rawEmpId,
    fullName,
    phone,
    email,
    username,
    password,
    aadhaar,
    pan,
    salary,
    bloodGroup,
    emergencyContact,
    address,
    photoUrl,
    socialLinks,
    joiningDate,
    designation,
    department
  } = req.body || {};

  const nextEmpId = rawEmpId !== undefined && String(rawEmpId).trim() ? String(rawEmpId).trim() : emp.emp_id;
  const nextFullName = fullName !== undefined ? String(fullName || "").trim() : (emp.full_name || "");
  const nextPhone = phone !== undefined ? String(phone || "").trim() : (emp.phone || "");
  const nextEmail = email !== undefined ? String(email || "").trim().toLowerCase() : (emp.email || "");
  const nextDesignation = designation !== undefined ? String(designation || "").trim() : (emp.designation || "");
  const nextDepartment = department !== undefined ? String(department || "").trim() : (emp.department || "");

  try {
    const cleanUsername = username !== undefined ? String(username).trim().toLowerCase() : "";
    if (cleanUsername) {
      const conflict = db.find(
        "users",
        (u) => u.id !== emp.user_id && String(u.username || "").toLowerCase() === cleanUsername
      );
      if (conflict) {
        return res.status(400).json({ error: "Username is already in use." });
      }
    }

    const cleanPhoto = sanitizePhotoUrl(photoUrl);
    db.updateById("employees", emp.id, {
      emp_id: nextEmpId,
      full_name: nextFullName,
      phone: nextPhone,
      email: nextEmail,
      aadhaar_enc: aadhaar !== undefined ? encryptField(aadhaar) : emp.aadhaar_enc,
      pan_enc: pan !== undefined ? encryptField(pan) : emp.pan_enc,
      salary_enc: salary !== undefined ? encryptField(salary === "" ? "0" : String(salary)) : emp.salary_enc,
      blood_group: (bloodGroup ?? emp.blood_group ?? "").trim(),
      emergency_contact:
        emergencyContact !== undefined ? String(emergencyContact).trim() : (emp.emergency_contact || ""),
      address:
        address !== undefined ? String(address).trim() : (emp.address || ""),
      photo_url: cleanPhoto !== undefined ? cleanPhoto : (emp.photo_url || ""),
      social_links: JSON.stringify(socialLinks || JSON.parse(emp.social_links || "{}")),
      joining_date: joiningDate || emp.joining_date || "",
      designation: nextDesignation,
      department: nextDepartment
    });
    const userPatch = {
      full_name: nextFullName || nextEmpId
    };
    if (nextEmail) {
      userPatch.email = nextEmail;
    }
    if (cleanUsername) {
      userPatch.username = cleanUsername;
    }
    if (password && String(password).length > 0) {
      userPatch.password_hash = hashPassword(String(password));
      db.setSetting(`emp_pw:${emp.id}`, encryptField(String(password)));
    }
    db.updateById("users", emp.user_id, userPatch);

    recordAudit(req.user, "EMPLOYEE_UPDATED", "employee", emp.id, `${nextFullName || nextEmpId} (${nextEmpId})`);
    broadcastEvent("employee_updated", { employeeId: emp.id });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({
      error: err.message.includes("UNIQUE") ? "Employee ID or email already exists." : err.message
    });
  }
});

router.patch("/employees/:id/reset-password", (req, res) => {
  const emp = db.getById("employees", Number(req.params.id));
  if (!emp) return res.status(404).json({ error: "Employee not found." });

  const { newPassword, username } = req.body || {};
  const nextUsername = username !== undefined ? String(username).trim().toLowerCase() : "";
  const hasPassword = Boolean(newPassword && String(newPassword).length > 0);

  if (!nextUsername && !hasPassword) {
    return res.status(400).json({ error: "Please enter a username or new password." });
  }
  if (hasPassword && String(newPassword).length < 6) {
    return res.status(400).json({ error: "New password must be at least 6 characters." });
  }

  const userPatch = {};
  if (nextUsername) {
    const conflict = db.find(
      "users",
      (u) => u.id !== emp.user_id && String(u.username || "").toLowerCase() === nextUsername
    );
    if (conflict) {
      return res.status(400).json({ error: "Username is already in use." });
    }
    userPatch.username = nextUsername;
  }
  if (hasPassword) {
    userPatch.password_hash = hashPassword(String(newPassword));
    db.setSetting(`emp_pw:${emp.id}`, encryptField(String(newPassword)));
  }

  db.updateById("users", emp.user_id, userPatch);
  createNotification(
    emp.user_id,
    "Credentials Updated",
    userPatch.username && hasPassword
      ? `Your workspace username (${userPatch.username}) and password were reset by Admin.`
      : userPatch.username
        ? `Your workspace username was updated to "${userPatch.username}" by Admin.`
        : "Your workspace password was reset by Admin.",
    "security"
  );
  recordAudit(
    req.user,
    "EMPLOYEE_CREDENTIALS_RESET",
    "employee",
    emp.id,
    `${emp.full_name} (${emp.emp_id})${userPatch.username ? ` -> ${userPatch.username}` : ""}`
  );
  broadcastEvent("employee_updated", { employeeId: emp.id });
  res.json({ ok: true });
});

router.delete("/employees/:id", (req, res) => {
  const emp = db.getById("employees", Number(req.params.id));
  if (!emp) return res.status(404).json({ error: "Employee not found." });

  // Clean up employee-specific settings caches (breaks, heartbeat, leaves, password)
  const breakPrefix = `emp_break:${emp.id}:`;
  const hbKey = `emp_heartbeat:${emp.id}`;
  const pwKey = `emp_pw:${emp.id}`;
  db.all("settings", (s) => String(s.key || "").startsWith(breakPrefix) || s.key === hbKey || s.key === pwKey)
    .forEach((s) => db.deleteSetting(s.key));
  db.all("settings", (s) => String(s.key || "").startsWith("client_assigned_emps:")).forEach((s) => {
    try {
      const list = JSON.parse(s.value);
      if (Array.isArray(list) && list.includes(emp.id)) {
        const cid = Number(String(s.key).split(":")[1]);
        setClientAssignedEmployeeIds(cid, list.filter((id) => Number(id) !== emp.id));
      }
    } catch {}
  });
  const remainingLeaves = getEmployeeLeaves().filter((l) => Number(l.employeeId) !== emp.id);
  setEmployeeLeaves(remainingLeaves);

  db.removeById("users", emp.user_id);
  recordAudit(req.user, "EMPLOYEE_DELETED", "employee", emp.id, `${emp.full_name} (${emp.emp_id})`);
  broadcastEvent("employee_updated", { employeeId: emp.id });
  res.json({ ok: true });
});

router.get("/employees/:id/activity", (req, res) => {
  const emp = db.getById("employees", Number(req.params.id));
  if (!emp) return res.status(404).json({ error: "Employee not found." });

  const todayIst = getIstParts().dateStr;
  const todayUtc = new Date().toISOString().slice(0, 10);
  const isTodayDate = (d) => d === todayIst || d === todayUtc;
  const toIstDate = (iso) => (iso ? getIstParts(new Date(iso)).dateStr : "");

  const allAttendance = db
    .all("attendance", (a) => a.employee_id === emp.id)
    .sort((a, b) => b.id - a.id)
    .map((a) => {
      const liveMins =
        a.status === "Active" && a.punch_in_at
          ? Math.max(1, Math.round((Date.now() - new Date(a.punch_in_at).getTime()) / 60000))
          : Number(a.total_minutes || 0);
      return {
        ...a,
        total_minutes: liveMins
      };
    });

  const todayAttendance = allAttendance.filter(
    (a) => isTodayDate(a.work_date) || isTodayDate(toIstDate(a.punch_in_at))
  );
  const previousAttendance = allAttendance.filter(
    (a) => !isTodayDate(a.work_date) && !isTodayDate(toIstDate(a.punch_in_at))
  );

  const allIncidents = db
    .all("attendance_incidents", (i) => i.employee_id === emp.id)
    .sort((a, b) => b.id - a.id);

  const todayIncidents = allIncidents.filter(
    (i) => isTodayDate(String(i.detected_at || "").slice(0, 10)) || isTodayDate(toIstDate(i.detected_at))
  );
  const previousIncidents = allIncidents.filter(
    (i) => !isTodayDate(String(i.detected_at || "").slice(0, 10)) && !isTodayDate(toIstDate(i.detected_at))
  );

  const breakPrefix = `emp_break:${emp.id}:`;
  const breakRows = db.all("settings", (r) => String(r.key || "").startsWith(breakPrefix));
  const allBreaks = [];

  for (const row of breakRows) {
    const dateFromKey = String(row.key || "").slice(breakPrefix.length);
    let parsed = null;
    try {
      parsed = JSON.parse(row.value);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object") continue;
    const breakDate = parsed.date || dateFromKey;
    const logs = Array.isArray(parsed.breakLogs) ? parsed.breakLogs : [];

    if (logs.length > 0) {
      for (const item of logs) {
        allBreaks.push({
          date: breakDate,
          type: item.type || "break",
          startAt: item.startAt || null,
          endAt: item.endAt || null,
          minutes: Number(item.minutes || 0),
          active: false
        });
      }
    } else {
      if (Number(parsed.morningMinutesUsed || 0) > 0) {
        allBreaks.push({ date: breakDate, type: "morning", startAt: null, endAt: null, minutes: Number(parsed.morningMinutesUsed), active: false });
      }
      if (Number(parsed.lunchMinutesUsed || 0) > 0) {
        allBreaks.push({ date: breakDate, type: "lunch", startAt: null, endAt: null, minutes: Number(parsed.lunchMinutesUsed), active: false });
      }
      if (Number(parsed.eveningMinutesUsed || 0) > 0) {
        allBreaks.push({ date: breakDate, type: "evening", startAt: null, endAt: null, minutes: Number(parsed.eveningMinutesUsed), active: false });
      }
    }

    if (parsed.activeBreakType && parsed.activeBreakStart) {
      const allowedMins =
        parsed.activeBreakType === "morning"
          ? Number(parsed.morningAllowedMinutes ?? 15)
          : parsed.activeBreakType === "lunch"
            ? Number(parsed.lunchAllowedMinutes ?? 45)
            : Number(parsed.eveningAllowedMinutes ?? 15);
      const startMs = new Date(parsed.activeBreakStart).getTime();
      const elapsedMs = Math.max(0, Date.now() - startMs);
      const allowedMs = allowedMins * 60000;
      if (elapsedMs >= allowedMs) {
        allBreaks.push({
          date: breakDate,
          type: parsed.activeBreakType,
          startAt: parsed.activeBreakStart,
          endAt: new Date(startMs + allowedMs).toISOString(),
          minutes: allowedMins,
          active: false
        });
      } else {
        allBreaks.push({
          date: breakDate,
          type: parsed.activeBreakType,
          startAt: parsed.activeBreakStart,
          endAt: null,
          minutes: Math.max(1, Math.round(elapsedMs / 60000)),
          active: true
        });
      }
    }
  }

  allBreaks.sort((a, b) => {
    const cmpDate = String(b.date || "").localeCompare(String(a.date || ""));
    if (cmpDate !== 0) return cmpDate;
    return String(b.startAt || "").localeCompare(String(a.startAt || ""));
  });

  const todayBreaks = allBreaks.filter((b) => isTodayDate(b.date));
  const previousBreaks = allBreaks.filter((b) => !isTodayDate(b.date));

  const todayActiveMinutes = todayAttendance.reduce((sum, a) => sum + Number(a.total_minutes || 0), 0);
  const todayIncidentInactiveMinutes = todayIncidents.reduce((sum, i) => sum + Number(i.inactive_minutes || 0), 0);
  const todayBreakMinutes = todayBreaks.reduce((sum, b) => sum + Number(b.minutes || 0), 0);
  const todayInactiveMinutes = todayIncidentInactiveMinutes + todayBreakMinutes;

  const activeMinutes = allAttendance.reduce((sum, a) => sum + Number(a.total_minutes || 0), 0);
  const incidentInactiveMinutes = allIncidents.reduce((sum, i) => sum + Number(i.inactive_minutes || 0), 0);
  const breakMinutes = allBreaks.reduce((sum, b) => sum + Number(b.minutes || 0), 0);
  const inactiveMinutes = incidentInactiveMinutes + breakMinutes;

  res.json({
    employee: {
      id: emp.id,
      emp_id: emp.emp_id,
      full_name: emp.full_name,
      designation: emp.designation,
      department: emp.department,
      photo_url: emp.photo_url
    },
    todayDate: todayIst,
    todaySummary: {
      activeMinutes: todayActiveMinutes,
      inactiveMinutes: todayInactiveMinutes,
      incidentInactiveMinutes: todayIncidentInactiveMinutes,
      breakMinutes: todayBreakMinutes
    },
    summary: {
      activeMinutes,
      inactiveMinutes,
      incidentInactiveMinutes,
      breakMinutes,
      hasLockedIncident: allIncidents.some((i) => i.status === "LOCKED")
    },
    todayAttendance,
    previousAttendance,
    todayBreaks,
    previousBreaks,
    todayIncidents,
    previousIncidents,
    attendance: allAttendance,
    incidents: allIncidents
  });
});

// Projects
router.get("/projects", (req, res) => {
  const clientMap = new Map(db.all("clients").map((c) => [c.id, c]));
  const empMap = new Map(db.all("employees").map((e) => [e.id, e]));
  const allLogs = db.all("completion_logs").sort((a, b) => b.id - a.id);

  const projects = db
    .all("projects")
    .sort((a, b) => b.id - a.id)
    .map((p) => {
      const c = p.client_id ? clientMap.get(p.client_id) : null;
      const e = p.assigned_employee_id ? empMap.get(p.assigned_employee_id) : null;
      const completion_logs = allLogs
        .filter((cl) => Number(cl.project_id) === Number(p.id))
        .map((cl) => {
          const logEmp = cl.employee_id ? empMap.get(Number(cl.employee_id)) : null;
          return { ...cl, employee_name: logEmp ? logEmp.full_name : null };
        });
      return {
        ...p,
        company_name: c ? c.company_name : "Internal Project",
        client_name: c ? c.client_name : "—",
        client_code: c ? c.client_code : "INTERNAL",
        assigned_employee_name: e ? e.full_name : null,
        emp_id: e ? e.emp_id : null,
        completion_logs
      };
    });

  res.json({ projects });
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

  const cleanProjectName = String(projectName || "").trim();
  const clientIdNum = clientId ? Number(clientId) : null;
  const pRes = db.insert("projects", {
    client_id: clientIdNum,
    assigned_employee_id: assignedEmployeeId ? Number(assignedEmployeeId) : null,
    project_name: cleanProjectName,
    category: (category || "").trim(),
    description: (description || "").trim(),
    live_link: (liveLink || "").trim(),
    status: status || (assignedEmployeeId ? "Assigned" : "Not Started"),
    progress_percent: 0,
    start_date: startDate || "",
    expected_completion_date: expectedCompletionDate || "",
    updated_at: db.nowSql()
  });

  if (clientIdNum) {
    const client = db.getById("clients", clientIdNum);
    if (client) {
      createNotification(
        client.user_id,
        "New Project Created",
        `Project "${cleanProjectName || "New Project"}" has been added to your portal.`,
        "project"
      );
    }
  }
  if (assignedEmployeeId) {
    const emp = db.getById("employees", Number(assignedEmployeeId));
    if (emp) {
      createNotification(emp.user_id, "Project Assigned", `You have been assigned to "${cleanProjectName || "New Project"}".`, "project");
    }
  }

  recordAudit(req.user, "PROJECT_CREATED", "project", pRes.lastInsertRowid, cleanProjectName || "Project");
  broadcastEvent("project_updated", { projectId: pRes.lastInsertRowid });
  res.status(201).json({ ok: true, id: pRes.lastInsertRowid });
});

router.put("/projects/:id", (req, res) => {
  const project = db.getById("projects", Number(req.params.id));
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

  const nextProjectName = projectName !== undefined ? String(projectName || "").trim() : (project.project_name || "");
  const nextStatus = status || project.status;
  const nextProgress =
    nextStatus === "Completed"
      ? 100
      : progressPercent !== undefined
        ? Math.max(0, Math.min(100, Number(progressPercent)))
        : project.progress_percent;

  db.updateById("projects", project.id, {
    client_id: clientId !== undefined ? (clientId ? Number(clientId) : null) : project.client_id,
    assigned_employee_id:
      assignedEmployeeId !== undefined ? (assignedEmployeeId ? Number(assignedEmployeeId) : null) : project.assigned_employee_id,
    project_name: nextProjectName,
    category: (category ?? project.category).trim(),
    description: (description ?? project.description).trim(),
    live_link: (liveLink ?? project.live_link).trim(),
    status: nextStatus,
    progress_percent: nextProgress,
    start_date: startDate || project.start_date,
    expected_completion_date: expectedCompletionDate || project.expected_completion_date,
    updated_at: db.nowSql()
  });

  if (nextStatus === "Completed") {
    awardProjectCompletion(project.id, req.user);
  }

  recordAudit(req.user, "PROJECT_UPDATED", "project", project.id, `${projectName} (${nextStatus})`);
  broadcastEvent("project_updated", { projectId: project.id });
  res.json({ ok: true });
});

router.delete("/projects/:id", (req, res) => {
  const project = db.getById("projects", Number(req.params.id));
  if (!project) return res.status(404).json({ error: "Project not found." });

  db.removeById("projects", project.id);
  recordAudit(req.user, "PROJECT_DELETED", "project", project.id, project.project_name);
  broadcastEvent("project_updated", { projectId: project.id });
  res.json({ ok: true });
});

// Admin CRUD for Completion Logs
router.post("/projects/:id/logs", (req, res) => {
  const project = db.getById("projects", Number(req.params.id));
  if (!project) return res.status(404).json({ error: "Project not found." });
  const client = project.client_id ? db.getById("clients", project.client_id) : null;

  const { workCompleted, workDescription, projectLink, completionDate, status, progressPercent, additionalNotes } = req.body || {};
  const cleanWork = String(workCompleted || "").trim();
  const cleanDesc = String(workDescription || "").trim();
  const nextStatus = status || project.status || "In Progress";

  const rawLink = String(projectLink ?? "").trim();
  const normalizedLink = rawLink && !/^https?:\/\//i.test(rawLink) ? `https://${rawLink}` : rawLink;
  const nextLink = normalizedLink ? normalizedLink : (project.live_link || "");
  const nextProgress =
    nextStatus === "Completed" ? 100 : progressPercent !== undefined ? Math.max(0, Math.min(100, Number(progressPercent))) : project.progress_percent;

  const logRes = db.insert("completion_logs", {
    project_id: project.id,
    employee_id: project.assigned_employee_id,
    work_completed: cleanWork,
    work_description: cleanDesc,
    project_link: nextLink,
    completion_date: completionDate || new Date().toISOString().slice(0, 10),
    status: nextStatus,
    additional_notes: String(additionalNotes ?? "").trim()
  });

  db.updateById("projects", project.id, {
    status: nextStatus,
    live_link: nextLink,
    progress_percent: nextProgress,
    updated_at: db.nowSql()
  });

  if (nextStatus === "Completed") {
    awardProjectCompletion(project.id, req.user, completionDate || null);
  }

  if (client) {
    createNotification(client.user_id, "Project Completion Log Added", `${project.project_name}: ${cleanWork || "Update"} (${nextStatus})`, "project");
  }
  recordAudit(req.user, "COMPLETION_LOG_ADDED", "completion_log", logRes.lastInsertRowid, `${project.project_name}: ${cleanWork || "Update"}`);
  broadcastEvent("project_updated", { projectId: project.id, logId: logRes.lastInsertRowid });
  res.status(201).json({ ok: true, id: logRes.lastInsertRowid });
});

router.put("/completion-logs/:logId", (req, res) => {
  const log = db.getById("completion_logs", Number(req.params.logId));
  if (!log) return res.status(404).json({ error: "Completion log not found." });

  const { workCompleted, workDescription, projectLink, completionDate, status, additionalNotes } = req.body || {};
  const nextWork = String(workCompleted ?? log.work_completed ?? "").trim();
  const nextDesc = String(workDescription ?? log.work_description ?? "").trim();

  const rawLink = String(projectLink ?? log.project_link ?? "").trim();
  const nextLink = rawLink && !/^https?:\/\//i.test(rawLink) ? `https://${rawLink}` : rawLink;
  const nextStatus = status || log.status;
  const nextDate = completionDate || log.completion_date;
  const nextNotes = String(additionalNotes ?? log.additional_notes ?? "").trim();

  db.updateById("completion_logs", log.id, {
    work_completed: nextWork,
    work_description: nextDesc,
    project_link: nextLink,
    completion_date: nextDate,
    status: nextStatus,
    additional_notes: nextNotes
  });

  const project = db.getById("projects", log.project_id);
  if (project) {
    const projectLogs = db
      .all("completion_logs", (cl) => cl.project_id === project.id)
      .sort((a, b) => b.id - a.id);
    if (projectLogs[0] && projectLogs[0].id === log.id) {
      db.updateById("projects", project.id, {
        status: nextStatus,
        live_link: nextLink || project.live_link || "",
        progress_percent: nextStatus === "Completed" ? 100 : project.progress_percent,
        updated_at: db.nowSql()
      });
    }
  }

  recordAudit(req.user, "COMPLETION_LOG_UPDATED", "completion_log", log.id, nextWork);
  broadcastEvent("project_updated", { projectId: log.project_id, logId: log.id });
  res.json({ ok: true });
});

router.delete("/completion-logs/:logId", (req, res) => {
  const log = db.getById("completion_logs", Number(req.params.logId));
  if (!log) return res.status(404).json({ error: "Completion log not found." });

  db.removeById("completion_logs", log.id);
  recordAudit(req.user, "COMPLETION_LOG_DELETED", "completion_log", log.id, log.work_completed);
  broadcastEvent("project_updated", { projectId: log.project_id, logId: log.id });
  res.json({ ok: true });
});

// Tasks (List, Create, Update/Cancel, Transfer)
router.get("/tasks", (req, res) => {
  const projectMap = new Map(db.all("projects").map((p) => [p.id, p]));
  const clientMap = new Map(db.all("clients").map((c) => [c.id, c]));
  const empMap = new Map(db.all("employees").map((e) => [e.id, e]));
  const allHistory = db.all("task_history").sort((a, b) => b.id - a.id);

  const tasks = db
    .all("tasks")
    .sort((a, b) => b.id - a.id)
    .map((t) => {
      const p = t.project_id ? projectMap.get(t.project_id) : null;
      const c = p && p.client_id ? clientMap.get(p.client_id) : null;
      const e = t.assigned_to_employee_id ? empMap.get(t.assigned_to_employee_id) : null;
      const history = allHistory
        .filter((h) => h.task_id === t.id)
        .map((h) => ({
          ...h,
          from_name: h.from_employee_id && empMap.get(h.from_employee_id) ? empMap.get(h.from_employee_id).full_name : null,
          to_name: h.to_employee_id && empMap.get(h.to_employee_id) ? empMap.get(h.to_employee_id).full_name : null
        }));
      return {
        ...t,
        project_name: p ? p.project_name : "General / Standalone",
        company_name: c ? c.company_name : p ? "Internal Project" : "Internal",
        assigned_employee_name: e ? e.full_name : null,
        emp_id: e ? e.emp_id : null,
        history
      };
    });

  res.json({ tasks });
});

router.post("/tasks", (req, res) => {
  const { projectId, assignedToEmployeeId, title, description, priority, dueDate } = req.body || {};
  const cleanTitle = String(title || "").trim();
  const empIdNum = assignedToEmployeeId ? Number(assignedToEmployeeId) : null;

  const tRes = db.insert("tasks", {
    project_id: projectId ? Number(projectId) : null,
    assigned_to_employee_id: empIdNum,
    assigned_by_user_id: req.user.id,
    title: cleanTitle,
    description: (description || "").trim(),
    priority: priority || "Medium",
    status: "Pending",
    progress_percent: 0,
    submission_link: "",
    completion_notes: "",
    due_date: dueDate || "",
    updated_at: db.nowSql()
  });

  db.insert("task_history", {
    task_id: tRes.lastInsertRowid,
    action: "ASSIGNED",
    from_employee_id: null,
    to_employee_id: empIdNum,
    performed_by_user_id: req.user.id,
    note: "Assigned by Admin"
  });

  if (empIdNum) {
    const emp = db.getById("employees", empIdNum);
    if (emp) {
      createNotification(emp.user_id, "New Task Assigned", `Task "${cleanTitle || "Task"}" has been assigned to you.`, "task");
    }
  }

  recordAudit(req.user, "TASK_ASSIGNED", "task", tRes.lastInsertRowid, cleanTitle || "Task");
  broadcastEvent("task_updated", { taskId: tRes.lastInsertRowid });
  res.status(201).json({ ok: true, id: tRes.lastInsertRowid });
});

router.post("/tasks/:id/transfer", (req, res) => {
  const { newEmployeeId, note } = req.body || {};
  if (!newEmployeeId) return res.status(400).json({ error: "Target employee is required." });

  const task = db.getById("tasks", Number(req.params.id));
  if (!task) return res.status(404).json({ error: "Task not found." });

  const prevEmpId = task.assigned_to_employee_id;
  const nextEmpId = Number(newEmployeeId);

  db.updateById("tasks", task.id, {
    assigned_to_employee_id: nextEmpId,
    status: "Pending",
    updated_at: db.nowSql()
  });

  db.insert("task_history", {
    task_id: task.id,
    action: "TRANSFERRED",
    from_employee_id: prevEmpId,
    to_employee_id: nextEmpId,
    performed_by_user_id: req.user.id,
    note: note || "Transferred by Admin"
  });

  if (prevEmpId) {
    const prevEmp = db.getById("employees", prevEmpId);
    if (prevEmp) {
      createNotification(prevEmp.user_id, "Task Transferred", `Task "${task.title}" was reassigned to another team member.`, "task");
    }
  }
  const nextEmp = db.getById("employees", nextEmpId);
  if (nextEmp) {
    createNotification(nextEmp.user_id, "Task Transferred to You", `Task "${task.title}" has been transferred to you.`, "task");
  }

  recordAudit(req.user, "TASK_TRANSFERRED", "task", task.id, `${task.title} -> EMP#${nextEmpId}`);
  broadcastEvent("task_updated", { taskId: task.id });
  res.json({ ok: true });
});

router.patch("/tasks/:id/cancel", (req, res) => {
  const task = db.getById("tasks", Number(req.params.id));
  if (!task) return res.status(404).json({ error: "Task not found." });

  db.updateById("tasks", task.id, {
    status: "Cancelled",
    updated_at: db.nowSql()
  });
  db.insert("task_history", {
    task_id: task.id,
    action: "CANCELLED",
    from_employee_id: task.assigned_to_employee_id,
    to_employee_id: null,
    performed_by_user_id: req.user.id,
    note: "Cancelled by Admin"
  });

  recordAudit(req.user, "TASK_CANCELLED", "task", task.id, task.title);
  broadcastEvent("task_updated", { taskId: task.id });
  res.json({ ok: true });
});

router.put("/tasks/:id", (req, res) => {
  const task = db.getById("tasks", Number(req.params.id));
  if (!task) return res.status(404).json({ error: "Task not found." });

  const { title, description, priority, status, progressPercent, dueDate, projectId } = req.body || {};
  const nextTitle = title !== undefined ? String(title || "").trim() : (task.title || "");

  db.updateById("tasks", task.id, {
    project_id: projectId !== undefined ? (projectId ? Number(projectId) : null) : task.project_id,
    title: nextTitle,
    description: (description ?? task.description).trim(),
    priority: priority || task.priority,
    status: status || task.status,
    progress_percent: progressPercent !== undefined ? Math.max(0, Math.min(100, Number(progressPercent))) : task.progress_percent,
    due_date: dueDate !== undefined ? dueDate : task.due_date,
    updated_at: db.nowSql()
  });

  recordAudit(req.user, "TASK_UPDATED", "task", task.id, nextTitle || "Task");
  broadcastEvent("task_updated", { taskId: task.id });
  res.json({ ok: true });
});

router.delete("/tasks/:id", (req, res) => {
  const task = db.getById("tasks", Number(req.params.id));
  if (!task) return res.status(404).json({ error: "Task not found." });

  db.removeById("tasks", task.id);
  recordAudit(req.user, "TASK_DELETED", "task", task.id, task.title);
  broadcastEvent("task_updated", { taskId: task.id });
  res.json({ ok: true });
});

// Attendance Monitoring & Geofence Config
function getEmployeeLeaves() {
  try {
    const raw = db.getSetting("employee_leaves");
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function setEmployeeLeaves(list) {
  const clean = Array.isArray(list) ? list : [];
  db.setSetting("employee_leaves", JSON.stringify(clean));
  return clean;
}

router.get("/attendance", (req, res) => {
  const allEmployees = db.all("employees");
  const empMap = new Map(allEmployees.map((e) => [e.id, e]));
  const allAttendance = db.all("attendance");
  const records = allAttendance
    .slice()
    .sort((a, b) => b.id - a.id)
    .slice(0, 100)
    .map((a) => {
      const e = empMap.get(a.employee_id);
      return e ? { ...a, full_name: e.full_name, emp_id: e.emp_id, designation: e.designation } : null;
    })
    .filter(Boolean);
  const bufferSettings = getBufferSettings();
  const companyLeaves = getCompanyLeaves();
  const rawEmployeeLeaves = getEmployeeLeaves();
  const employeeLeaves = rawEmployeeLeaves
    .slice()
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || Number(b.id || 0) - Number(a.id || 0))
    .map((l) => {
      const e = empMap.get(Number(l.employeeId));
      return {
        ...l,
        full_name: e ? e.full_name : "Unknown Employee",
        emp_id: e ? e.emp_id : "—"
      };
    });
  const bufferRules = db.all("buffer_rules").sort((a, b) => b.id - a.id);

  const monthPrefix = new Date().toISOString().slice(0, 7);
  const deductionSummary = allEmployees.map((e) => {
    const empWithSalary = { ...e, salary: Number(decryptField(e.salary_enc) || 0) };
    const monthRecords = allAttendance.filter(
      (a) => Number(a.employee_id) === Number(e.id) && String(a.work_date || "").startsWith(monthPrefix)
    );
    const empLeaves = rawEmployeeLeaves
      .filter((l) => Number(l.employeeId) === Number(e.id))
      .map((l) => ({ date: l.date, reason: `${l.leaveType || "Leave"}${l.reason ? `: ${l.reason}` : ""}` }));
    return evaluateEmployeeDeductions(empWithSalary, monthRecords, bufferSettings, [...companyLeaves, ...empLeaves]);
  });

  res.json({
    records,
    officeGeofence: getOfficeSettings(),
    currentClientIp: getClientIp(req),
    bufferSettings,
    companyLeaves,
    employeeLeaves,
    deductionSummary,
    bufferRules
  });
});

router.post("/employee-leaves", (req, res) => {
  const { employeeId, date, leaveType, reason } = req.body || {};
  const emp = employeeId ? db.getById("employees", Number(employeeId)) : null;
  const rawDate = String(date || "").trim();
  const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : new Date().toISOString().slice(0, 10);
  const cleanType = String(leaveType || "Leave").trim() || "Leave";
  const cleanReason = String(reason || "").trim();
  const empIdNum = emp ? emp.id : null;

  const existing = getEmployeeLeaves().filter(
    (l) => !(empIdNum !== null && Number(l.employeeId) === empIdNum && l.date === cleanDate)
  );
  const entry = {
    id: Date.now(),
    employeeId: empIdNum,
    date: cleanDate,
    leaveType: cleanType,
    reason: cleanReason,
    markedBy: req.user.full_name || req.user.username || "Admin",
    createdAt: new Date().toISOString()
  };
  const updated = setEmployeeLeaves([entry, ...existing]);

  if (emp) {
    createNotification(
      emp.user_id,
      "Leave Marked by Admin",
      `You have been marked on ${cleanType} for ${cleanDate}${cleanReason ? ` (${cleanReason})` : ""}.`,
      "attendance"
    );
    recordAudit(
      req.user,
      "EMPLOYEE_LEAVE_MARKED",
      "employee",
      emp.id,
      `${emp.full_name} (${emp.emp_id}) — ${cleanDate} [${cleanType}]${cleanReason ? ` (${cleanReason})` : ""}`
    );
  }
  broadcastEvent("attendance_updated", { employeeId: empIdNum, summary: `Leave marked on ${cleanDate}` });
  res.status(201).json({ ok: true, employeeLeaves: updated });
});

router.delete("/employee-leaves/:id", (req, res) => {
  const targetId = Number(req.params.id);
  const current = getEmployeeLeaves();
  const found = current.find((l) => Number(l.id) === targetId);
  if (!found) {
    return res.status(404).json({ error: "Employee leave record not found." });
  }
  const updated = setEmployeeLeaves(current.filter((l) => Number(l.id) !== targetId));
  recordAudit(req.user, "EMPLOYEE_LEAVE_REMOVED", "employee", Number(found.employeeId), `Removed leave on ${found.date}`);
  broadcastEvent("attendance_updated", { employeeId: Number(found.employeeId), summary: `Leave removed for ${found.date}` });
  res.json({ ok: true, employeeLeaves: updated });
});

router.post("/company-leaves", (req, res) => {
  const { date, reason } = req.body || {};
  const rawDate = String(date || "").trim();
  const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : new Date().toISOString().slice(0, 10);
  const existing = getCompanyLeaves().filter((l) => l.date !== cleanDate);
  const updated = setCompanyLeaves([...existing, { date: cleanDate, reason: String(reason || "Company Holiday").trim() }]);
  recordAudit(req.user, "COMPANY_LEAVE_ADDED", "settings", "company_leaves", `${cleanDate} (${reason || "Company Holiday"})`);
  broadcastEvent("attendance_updated", { summary: `Company leave added: ${cleanDate}` });
  res.status(201).json({ ok: true, companyLeaves: updated });
});

router.delete("/company-leaves/:date", (req, res) => {
  const targetDate = String(req.params.date || "").trim();
  const updated = setCompanyLeaves(getCompanyLeaves().filter((l) => l.date !== targetDate));
  recordAudit(req.user, "COMPANY_LEAVE_REMOVED", "settings", "company_leaves", targetDate);
  broadcastEvent("attendance_updated", { summary: `Company leave removed: ${targetDate}` });
  res.json({ ok: true, companyLeaves: updated });
});

// Multiple Buffer Time & Salary Deduction Rules CRUD
router.post("/buffer-rules", (req, res) => {
  const { ruleName, bufferType, bufferMinutes, deductionType, deductionAmount, isActive } = req.body || {};
  const cleanRuleName = String(ruleName || "").trim();
  const dType = deductionType === "PERCENT" ? "PERCENT" : "FIXED";
  const result = db.insert("buffer_rules", {
    rule_name: cleanRuleName,
    buffer_type: String(bufferType || "Punch-In Late").trim(),
    buffer_minutes: Math.max(0, Number(bufferMinutes || 0)),
    deduction_type: dType,
    deduction_amount: Math.max(0, Number(deductionAmount || 0)),
    is_active: isActive === false ? 0 : 1
  });

  recordAudit(req.user, "BUFFER_RULE_CREATED", "buffer_rule", result.lastInsertRowid, cleanRuleName || "Rule");
  broadcastEvent("attendance_updated", { summary: `Buffer rule added: ${cleanRuleName || "Rule"}` });
  res.status(201).json({ ok: true, id: result.lastInsertRowid });
});

router.put("/buffer-rules/:id", (req, res) => {
  const rule = db.getById("buffer_rules", Number(req.params.id));
  if (!rule) return res.status(404).json({ error: "Buffer rule not found." });

  const { ruleName, bufferType, bufferMinutes, deductionType, deductionAmount, isActive } = req.body || {};
  const cleanRuleName = ruleName !== undefined ? String(ruleName || "").trim() : (rule.rule_name || "");

  db.updateById("buffer_rules", rule.id, {
    rule_name: cleanRuleName,
    buffer_type: String(bufferType ?? rule.buffer_type).trim(),
    buffer_minutes: bufferMinutes !== undefined ? Math.max(0, Number(bufferMinutes)) : rule.buffer_minutes,
    deduction_type: deductionType === "PERCENT" ? "PERCENT" : deductionType === "FIXED" ? "FIXED" : rule.deduction_type,
    deduction_amount: deductionAmount !== undefined ? Math.max(0, Number(deductionAmount)) : rule.deduction_amount,
    is_active: isActive !== undefined ? (isActive ? 1 : 0) : rule.is_active
  });

  recordAudit(req.user, "BUFFER_RULE_UPDATED", "buffer_rule", rule.id, cleanRuleName || "Rule");
  broadcastEvent("attendance_updated", { summary: `Buffer rule updated: ${cleanRuleName || "Rule"}` });
  res.json({ ok: true });
});

router.delete("/buffer-rules/:id", (req, res) => {
  const rule = db.getById("buffer_rules", Number(req.params.id));
  if (!rule) return res.status(404).json({ error: "Buffer rule not found." });

  db.removeById("buffer_rules", rule.id);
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
    morningBreakMinutes,
    lunchBreakMinutes,
    eveningBreakMinutes,
    breakBufferMinutes,
    workingDaysPerWeek,
    consecutiveLatePenaltyDays,
    blockPunchAfterShiftEnd
  } = req.body || {};

  const mBreak = Math.max(0, Math.min(120, Number(morningBreakMinutes ?? 15)));
  const lBreak = Math.max(0, Math.min(180, Number(lunchBreakMinutes ?? 45)));
  const eBreak = Math.max(0, Math.min(120, Number(eveningBreakMinutes ?? 15)));
  const updated = {
    shiftStartTime: String(shiftStartTime || "09:30"),
    shiftEndTime: String(shiftEndTime || "18:30"),
    punchInBufferMinutes: Math.max(0, Math.min(180, Number(punchInBufferMinutes ?? 15))),
    punchOutBufferMinutes: Math.max(0, Math.min(180, Number(punchOutBufferMinutes ?? 0))),
    morningBreakMinutes: mBreak,
    lunchBreakMinutes: lBreak,
    eveningBreakMinutes: eBreak,
    breakBufferMinutes: Number(breakBufferMinutes ?? mBreak + lBreak + eBreak),
    workingDaysPerWeek: Math.max(1, Math.min(7, Number(workingDaysPerWeek ?? 6))),
    consecutiveLatePenaltyDays: Math.max(1, Math.min(31, Number(consecutiveLatePenaltyDays ?? 3))),
    blockPunchAfterShiftEnd: blockPunchAfterShiftEnd !== false
  };

  db.setSetting("attendance_buffer", JSON.stringify(updated));
  recordAudit(
    req.user,
    "BUFFER_TIMINGS_UPDATED",
    "settings",
    "attendance_buffer",
    `Shift ${updated.shiftStartTime}-${updated.shiftEndTime}, InBuffer ${updated.punchInBufferMinutes}m, Breaks ${updated.morningBreakMinutes}m+${updated.lunchBreakMinutes}m+${updated.eveningBreakMinutes}m`
  );
  broadcastEvent("attendance_updated", { summary: "Buffer timings updated" });
  res.json({ ok: true, bufferSettings: updated });
});

router.put("/settings/geofence", (req, res) => {
  const {
    name,
    address,
    officeWifiIps,
    punchInCode
  } = req.body || {};

  const cleanCode = String(punchInCode ?? "").trim();
  const rawIps = Array.isArray(officeWifiIps)
    ? officeWifiIps
    : String(officeWifiIps || "").split(/[\n,;]+/);
  const normalizedWifiIps = Array.from(
    new Set(rawIps.map((ip) => String(ip || "").trim()).filter(Boolean))
  );

  const existing = getOfficeSettings();
  const updated = {
    ...existing,
    name: String(name ?? existing.name ?? "").trim(),
    address: String(address ?? existing.address ?? "").trim(),
    officeWifiIps: normalizedWifiIps,
    punchInCode: cleanCode
  };
  db.setSetting("office_geofence", JSON.stringify(updated));
  recordAudit(
    req.user,
    "GEOFENCE_UPDATED",
    "settings",
    "office_geofence",
    `${updated.name} | WiFi IPs: ${normalizedWifiIps.join(", ") || "None"} | Code: ${cleanCode ? "Configured" : "None"}`
  );
  broadcastEvent("attendance_updated", { summary: "Office Wi-Fi & Punch-In Code updated" });
  res.json({ ok: true, officeGeofence: updated });
});

router.put("/settings/font", (req, res) => {
  const { fontFamily } = req.body || {};
  if (!ALLOWED_UI_FONTS.includes(fontFamily)) {
    return res.status(400).json({ error: `Font must be one of: ${ALLOWED_UI_FONTS.join(", ")}` });
  }
  db.setSetting("ui_font", fontFamily);
  recordAudit(req.user, "FONT_UPDATED", "settings", "ui_font", fontFamily);
  broadcastEvent("ui_settings_updated", { fontFamily, summary: `Workspace font changed to ${fontFamily}` });
  res.json({ ok: true, fontFamily });
});

// Services CRUD
router.get("/services", (req, res) => {
  const services = db.all("services").sort((a, b) => b.id - a.id);
  res.json({ services });
});

router.post("/services", (req, res) => {
  const { name, category, description, basePrice, isActive } = req.body || {};
  const cleanName = String(name || "").trim() || `Service ${db.all("services").length + 1}`;
  try {
    const result = db.insert("services", {
      name: cleanName,
      category: String(category || "General").trim(),
      description: String(description || "").trim(),
      base_price: Number(basePrice || 0),
      is_active: isActive === false ? 0 : 1
    });
    recordAudit(req.user, "SERVICE_CREATED", "service", result.lastInsertRowid, cleanName);
    broadcastEvent("service_updated", { serviceId: result.lastInsertRowid });
    res.status(201).json({ ok: true, id: result.lastInsertRowid });
  } catch (err) {
    res.status(400).json({ error: err.message.includes("UNIQUE") ? "Service name already exists." : err.message });
  }
});

router.put("/services/:id", (req, res) => {
  const service = db.getById("services", Number(req.params.id));
  if (!service) return res.status(404).json({ error: "Service not found." });

  const { name, category, description, basePrice, isActive } = req.body || {};
  const cleanName = name !== undefined && String(name || "").trim() ? String(name).trim() : service.name;
  try {
    db.updateById("services", service.id, {
      name: cleanName,
      category: String(category ?? service.category).trim(),
      description: String(description ?? service.description).trim(),
      base_price: basePrice !== undefined ? Number(basePrice) : service.base_price,
      is_active: isActive !== undefined ? (isActive ? 1 : 0) : service.is_active
    });
    recordAudit(req.user, "SERVICE_UPDATED", "service", service.id, cleanName);
    broadcastEvent("service_updated", { serviceId: service.id });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message.includes("UNIQUE") ? "Service name already exists." : err.message });
  }
});

router.delete("/services/:id", (req, res) => {
  const service = db.getById("services", Number(req.params.id));
  if (!service) return res.status(404).json({ error: "Service not found." });

  db.removeById("services", service.id);
  recordAudit(req.user, "SERVICE_DELETED", "service", service.id, service.name);
  broadcastEvent("service_updated", { serviceId: service.id });
  res.json({ ok: true });
});

// Employee Performance Ranking System
router.get("/performance", (req, res) => {
  const { period = "all", startDate = "", endDate = "", department = "All" } = req.query || {};
  res.json(buildPerformanceReport({ period, startDate, endDate, department }));
});

router.get("/performance/employee/:id", (req, res) => {
  const { period = "all", startDate = "", endDate = "" } = req.query || {};
  const detail = buildEmployeeDetailReport(Number(req.params.id), { period, startDate, endDate });
  if (!detail) return res.status(404).json({ error: "Employee not found." });
  res.json(detail);
});

router.put("/performance/config", (req, res) => {
  const updated = setPerformanceConfig(req.body || {});
  recordAudit(req.user, "PERFORMANCE_CONFIG_UPDATED", "settings", "performance_config", "Updated scoring & leaderboard rules");
  broadcastEvent("performance_updated", { action: "config-updated" });
  res.json({ ok: true, config: updated });
});

router.post("/performance/tasks/:id/approve", (req, res) => {
  const result = approveTaskCompletion(Number(req.params.id), req.user);
  if (result.error) {
    return res.status(result.statusCode || 400).json({ error: result.error });
  }
  broadcastEvent("task_updated", { taskId: Number(req.params.id) });
  broadcastEvent("performance_updated", { taskId: Number(req.params.id), employeeId: result.transaction.employeeId });
  res.json({ ok: true, transaction: result.transaction });
});

router.post("/performance/tasks/:id/reject", (req, res) => {
  const { reason } = req.body || {};
  const result = rejectTaskCompletion(Number(req.params.id), req.user, reason);
  if (result.error) {
    return res.status(result.statusCode || 400).json({ error: result.error });
  }
  broadcastEvent("task_updated", { taskId: Number(req.params.id) });
  broadcastEvent("performance_updated", { taskId: Number(req.params.id) });
  res.json({ ok: true });
});

router.get("/performance/export", (req, res) => {
  const { period = "all", startDate = "", endDate = "", department = "All" } = req.query || {};
  const report = buildPerformanceReport({ period, startDate, endDate, department });
  const headers = [
    "Rank",
    "Emp ID",
    "Employee Name",
    "Department",
    "Designation",
    "Assigned Tasks",
    "Completed Tasks",
    "Completed Projects",
    "Early Completions",
    "On-Time Completions",
    "Late Completions",
    "Avg Duration (Days)",
    "Avg Time Saved (Days)",
    "Deadline Adherence (%)",
    "Total Performance Points",
    "Badges"
  ];
  const csvEscape = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [
    headers.map(csvEscape).join(","),
    ...report.leaderboard.map((r) =>
      [
        r.rank,
        r.empId,
        r.fullName,
        r.department,
        r.designation,
        r.totalAssignedTasks,
        r.totalCompletedTasks,
        r.totalCompletedProjects,
        r.earlyCompletions,
        r.onTimeCompletions,
        r.lateCompletions,
        r.avgCompletionDurationDays,
        r.avgTimeSavedDays,
        r.deadlineAdherencePercent,
        r.totalPoints,
        r.badges.join(" | ")
      ]
        .map(csvEscape)
        .join(",")
    )
  ];
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="employee-performance-${period}.csv"`);
  res.send(lines.join("\n"));
});

router.get("/push/vapid-public-key", async (req, res) => {
  const keys = await getVapidKeys();
  if (db.consumeDirtyTables().length > 0) {
    db.setSetting("web_push_vapid", JSON.stringify(keys));
    await syncDirtyToTurso(db).catch(() => {});
  }
  res.json({ publicKey: keys.publicKey });
});

router.post("/push/test", async (req, res) => {
  const result = await sendAdminPushNotification(
    "Techkey Monk CRM",
    "Background push notifications are active on this device.",
    { tag: "test", url: "/admin" }
  );
  res.json({ ok: true, ...result });
});

router.post("/push/subscribe", (req, res) => {
  const { subscription } = req.body || {};
  if (!subscription || !subscription.endpoint) {
    return res.status(400).json({ error: "Valid push subscription is required." });
  }
  saveAdminSubscription(req.user.id, subscription);
  res.json({ ok: true });
});

router.post("/push/unsubscribe", (req, res) => {
  const { endpoint } = req.body || {};
  if (endpoint) {
    removeAdminSubscription(endpoint);
  }
  res.json({ ok: true });
});

router.get("/database/export", (req, res) => {
  const tablesData = {};
  for (const table of TABLE_NAMES) {
    const rows = db.all(table);
    tablesData[table] =
      table === "users"
        ? rows.map(({ password_hash, ...safeUser }) => safeUser)
        : rows;
  }
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const payload = {
    exportedAt: new Date().toISOString(),
    exportedBy: req.user.username,
    database: "techkeymonk",
    tables: tablesData
  };
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="techkeymonk-database-${stamp}.json"`);
  res.send(JSON.stringify(payload, null, 2));
});

module.exports = router;
