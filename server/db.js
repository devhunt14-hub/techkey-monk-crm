const config = require("./config");
const { hashPassword } = require("./security");

const TABLE_NAMES = [
  "settings",
  "users",
  "employees",
  "clients",
  "leads",
  "services",
  "projects",
  "completion_logs",
  "project_feedback",
  "tasks",
  "task_history",
  "attendance",
  "attendance_incidents",
  "buffer_rules",
  "quotations",
  "invoices",
  "notifications",
  "audit_logs"
];

const UNIQUE_FIELDS = {
  users: ["username", "email"],
  clients: ["user_id", "client_code"],
  employees: ["user_id", "emp_id"],
  services: ["name"],
  quotations: ["quotation_number"],
  invoices: ["invoice_number"]
};

const tables = Object.fromEntries(TABLE_NAMES.map((t) => [t, []]));
const nextIds = Object.fromEntries(TABLE_NAMES.map((t) => [t, 1]));
const dirtyTables = new Set();

function markDirty(table) {
  if (table) dirtyTables.add(table);
}

function nowSql() {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

function cloneRow(row) {
  return row ? { ...row } : null;
}

function recomputeNextId(table) {
  const maxId = tables[table].reduce((max, r) => (typeof r.id === "number" && r.id > max ? r.id : max), 0);
  nextIds[table] = maxId + 1;
}

function checkUnique(table, data, excludeId = null) {
  const fields = UNIQUE_FIELDS[table];
  if (!fields) return;
  for (const field of fields) {
    if (data[field] === undefined) continue;
    const val = typeof data[field] === "string" ? data[field].toLowerCase() : data[field];
    const conflict = tables[table].find((r) => {
      if (excludeId !== null && r.id === excludeId) return false;
      const rVal = typeof r[field] === "string" ? r[field].toLowerCase() : r[field];
      return rVal === val;
    });
    if (conflict) {
      throw new Error(`UNIQUE constraint failed: ${table}.${field}`);
    }
  }
}

const CASCADE_RULES = {
  users: {
    cascade: [
      { table: "clients", field: "user_id" },
      { table: "employees", field: "user_id" },
      { table: "notifications", field: "recipient_user_id" }
    ],
    setNull: [
      { table: "tasks", field: "assigned_by_user_id" },
      { table: "task_history", field: "performed_by_user_id" },
      { table: "quotations", field: "created_by_user_id" },
      { table: "audit_logs", field: "actor_user_id" },
      { table: "leads", field: "assignee_user_id" }
    ]
  },
  clients: {
    cascade: [
      { table: "quotations", field: "client_id" },
      { table: "invoices", field: "client_id" },
      { table: "project_feedback", field: "client_id" }
    ],
    setNull: [
      { table: "projects", field: "client_id" },
      { table: "leads", field: "client_id" }
    ]
  },
  leads: {
    cascade: [],
    setNull: [
      { table: "quotations", field: "lead_id" },
      { table: "invoices", field: "lead_id" }
    ]
  },
  invoices: {
    cascade: [],
    setNull: [{ table: "invoices", field: "source_invoice_id" }]
  },
  employees: {
    cascade: [
      { table: "attendance", field: "employee_id" },
      { table: "attendance_incidents", field: "employee_id" }
    ],
    setNull: [
      { table: "clients", field: "assigned_employee_id" },
      { table: "projects", field: "assigned_employee_id" },
      { table: "completion_logs", field: "employee_id" },
      { table: "tasks", field: "assigned_to_employee_id" },
      { table: "task_history", field: "from_employee_id" },
      { table: "task_history", field: "to_employee_id" }
    ]
  },
  projects: {
    cascade: [
      { table: "completion_logs", field: "project_id" },
      { table: "project_feedback", field: "project_id" }
    ],
    setNull: [{ table: "tasks", field: "project_id" }]
  },
  tasks: {
    cascade: [{ table: "task_history", field: "task_id" }],
    setNull: []
  },
  attendance: {
    cascade: [],
    setNull: [{ table: "attendance_incidents", field: "attendance_id" }]
  },
  quotations: {
    cascade: [],
    setNull: [{ table: "invoices", field: "quotation_id" }]
  }
};

const NO_CREATED_AT_TABLES = new Set(["settings", "projects", "attendance", "attendance_incidents"]);

const db = {
  nowSql,

  all(table, predicate) {
    const list = tables[table] || [];
    const filtered = predicate ? list.filter(predicate) : list;
    return filtered.map(cloneRow);
  },

  find(table, predicate) {
    const row = (tables[table] || []).find(predicate);
    return cloneRow(row);
  },

  getById(table, id) {
    const numId = Number(id);
    const row = (tables[table] || []).find((r) => r.id === numId);
    return cloneRow(row);
  },

  insert(table, data) {
    checkUnique(table, data);
    const id = nextIds[table]++;
    const row = NO_CREATED_AT_TABLES.has(table)
      ? { id, ...data }
      : { id, created_at: nowSql(), ...data };
    tables[table].push(row);
    markDirty(table);
    return { lastInsertRowid: id, row: cloneRow(row) };
  },

  updateById(table, id, patch) {
    const numId = Number(id);
    const idx = tables[table].findIndex((r) => r.id === numId);
    if (idx === -1) return { changes: 0, row: null };
    const nextRow = { ...tables[table][idx], ...patch };
    checkUnique(table, nextRow, numId);
    tables[table][idx] = nextRow;
    markDirty(table);
    return { changes: 1, row: cloneRow(nextRow) };
  },

  updateWhere(table, predicate, patchOrFn) {
    let changes = 0;
    tables[table] = tables[table].map((row) => {
      if (!predicate(row)) return row;
      changes += 1;
      const patch = typeof patchOrFn === "function" ? patchOrFn(row) : patchOrFn;
      return { ...row, ...patch };
    });
    if (changes > 0) markDirty(table);
    return { changes };
  },

  removeById(table, id) {
    const numId = Number(id);
    const idx = tables[table].findIndex((r) => r.id === numId);
    if (idx === -1) return { changes: 0 };

    tables[table].splice(idx, 1);
    markDirty(table);

    const rules = CASCADE_RULES[table];
    if (rules) {
      for (const ref of rules.setNull) {
        for (const row of tables[ref.table]) {
          if (row[ref.field] === numId) {
            row[ref.field] = null;
            markDirty(ref.table);
          }
        }
      }
      for (const ref of rules.cascade) {
        const childIds = tables[ref.table]
          .filter((r) => r[ref.field] === numId)
          .map((r) => r.id);
        for (const childId of childIds) {
          db.removeById(ref.table, childId);
        }
      }
    }
    return { changes: 1 };
  },

  getSetting(key) {
    const row = tables.settings.find((r) => r.key === key);
    return row ? row.value : null;
  },

  setSetting(key, value) {
    const strVal = String(value);
    const existing = tables.settings.find((r) => r.key === key);
    if (existing) {
      existing.value = strVal;
    } else {
      tables.settings.push({ key, value: strVal });
    }
    markDirty("settings");
  },

  deleteSetting(key) {
    const idx = tables.settings.findIndex((r) => r.key === key);
    if (idx === -1) return { changes: 0 };
    tables.settings.splice(idx, 1);
    markDirty("settings");
    return { changes: 1 };
  },

  consumeDirtyTables() {
    const list = Array.from(dirtyTables);
    dirtyTables.clear();
    return list;
  },

  clearDirtyTables() {
    dirtyTables.clear();
  },

  seedIfEmpty() {
    seedIfEmpty();
  },

  exportTables() {
    const out = {};
    for (const t of TABLE_NAMES) {
      out[t] = tables[t].map(cloneRow);
    }
    return out;
  },

  replaceAllTables(backup, tableList = TABLE_NAMES) {
    for (const t of tableList) {
      const rows = Array.isArray(backup[t]) ? backup[t] : [];
      tables[t] = rows.map(cloneRow);
      recomputeNextId(t);
    }
    dirtyTables.clear();
  }
};

let notificationHook = null;
function setNotificationHook(fn) {
  notificationHook = typeof fn === "function" ? fn : null;
}

function createNotification(recipientUserId, title, message, category = "general") {
  if (!recipientUserId) return;
  db.insert("notifications", {
    recipient_user_id: Number(recipientUserId),
    title,
    message,
    category,
    is_read: 0
  });
  if (notificationHook) {
    try {
      notificationHook(Number(recipientUserId), title, message, category);
    } catch {
      // Ignore push hook errors
    }
  }
}

function recordAudit(user, action, entityType, entityId = "", details = "") {
  db.insert("audit_logs", {
    actor_user_id: user ? user.id : null,
    actor_name: user ? user.full_name : "System",
    actor_role: user ? user.role : "SYSTEM",
    action,
    entity_type: entityType,
    entity_id: String(entityId),
    details
  });
}

function getOfficeSettings() {
  const val = db.getSetting("office_geofence");
  if (!val) return { ...config.DEFAULT_OFFICE };
  try {
    return { ...config.DEFAULT_OFFICE, ...JSON.parse(val) };
  } catch {
    return { ...config.DEFAULT_OFFICE };
  }
}

const DEFAULT_BUFFER = {
  shiftStartTime: "09:30",
  shiftEndTime: "18:30",
  punchInBufferMinutes: 15,
  punchOutBufferMinutes: 0,
  morningBreakMinutes: 15,
  lunchBreakMinutes: 45,
  eveningBreakMinutes: 15,
  breakBufferMinutes: 75,
  workingDaysPerWeek: 6,
  consecutiveLatePenaltyDays: 3,
  blockPunchAfterShiftEnd: true
};

function getBufferSettings() {
  const val = db.getSetting("attendance_buffer");
  if (!val) return { ...DEFAULT_BUFFER };
  try {
    return { ...DEFAULT_BUFFER, ...JSON.parse(val) };
  } catch {
    return { ...DEFAULT_BUFFER };
  }
}

function getCompanyLeaves() {
  const val = db.getSetting("company_leaves");
  if (!val) return [];
  try {
    const arr = JSON.parse(val);
    return Array.isArray(arr) ? arr.sort((a, b) => String(b.date).localeCompare(String(a.date))) : [];
  } catch {
    return [];
  }
}

function setCompanyLeaves(leaves) {
  const clean = (Array.isArray(leaves) ? leaves : [])
    .filter((l) => l && /^\d{4}-\d{2}-\d{2}$/.test(String(l.date || "")))
    .map((l) => ({ date: String(l.date), reason: String(l.reason || "Company Holiday").trim() }))
    .sort((a, b) => b.date.localeCompare(a.date));
  db.setSetting("company_leaves", JSON.stringify(clean));
  return clean;
}

const ALLOWED_UI_FONTS = ["Figtree", "Poppins", "Inter"];

function getUiSettings() {
  const val = db.getSetting("ui_font");
  const fontFamily = ALLOWED_UI_FONTS.includes(val) ? val : "Figtree";
  return { fontFamily };
}

function nextCode(prefix, table, column) {
  const rows = tables[table] || [];
  const codeField =
    column ||
    (table === "clients"
      ? "client_code"
      : table === "employees"
        ? "emp_id"
        : table === "quotations"
          ? "quotation_number"
          : table === "invoices"
            ? "invoice_number"
            : null);

  const existing = new Set();
  let maxNum = 0;
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${escaped}-(\\d+)$`);

  for (const r of rows) {
    const val = codeField ? String(r[codeField] || "") : "";
    if (!val) continue;
    existing.add(val);
    const m = val.match(re);
    if (m) {
      const n = Number(m[1]);
      if (n > maxNum) maxNum = n;
    }
  }

  let num = Math.max(maxNum, rows.length) + 1;
  let code = `${prefix}-${String(num).padStart(4, "0")}`;
  while (existing.has(code)) {
    num += 1;
    code = `${prefix}-${String(num).padStart(4, "0")}`;
  }
  return code;
}

function seedIfEmpty() {
  if (tables.users.length > 0) return;

  db.setSetting("office_geofence", JSON.stringify(config.DEFAULT_OFFICE));

  const adminRes = db.insert("users", {
    username: "admin",
    email: "admin@techkeymonk.com",
    password_hash: hashPassword("admin@123"),
    role: "ADMIN",
    full_name: "Admin",
    is_active: 1
  });

  recordAudit(
    { id: adminRes.lastInsertRowid, full_name: "Admin", role: "ADMIN" },
    "SYSTEM_INIT",
    "database",
    "init",
    "Initialized clean Techkey Monk workspace database"
  );
}

seedIfEmpty();

function getClientAssignedEmployeeIds(client) {
  if (!client || !client.id) return [];
  const raw = db.getSetting(`client_assigned_emps:${client.id}`);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return Array.from(new Set(parsed.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0)));
      }
    } catch {
      // fall through
    }
  }
  return client.assigned_employee_id ? [Number(client.assigned_employee_id)] : [];
}

function setClientAssignedEmployeeIds(clientId, empIds) {
  const cleanIds = Array.from(
    new Set((Array.isArray(empIds) ? empIds : []).map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0))
  );
  db.setSetting(`client_assigned_emps:${clientId}`, JSON.stringify(cleanIds));
  db.updateById("clients", Number(clientId), { assigned_employee_id: cleanIds[0] || null });
  return cleanIds;
}

module.exports = {
  db,
  TABLE_NAMES,
  setNotificationHook,
  createNotification,
  recordAudit,
  getOfficeSettings,
  getBufferSettings,
  getCompanyLeaves,
  setCompanyLeaves,
  getClientAssignedEmployeeIds,
  setClientAssignedEmployeeIds,
  getUiSettings,
  ALLOWED_UI_FONTS,
  nextCode
};
