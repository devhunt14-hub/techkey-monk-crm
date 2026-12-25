/**
 * Turso (libSQL) Primary Database Layer for Techkey Monk
 */

const { createClient } = require("@libsql/client");
const config = require("./config");

const TABLES = [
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

let client = null;
let schemaInitialized = false;
let initPromise = null;
let refreshPromise = null;
let localRevision = null;
let lastCheckedAt = 0;
let lastSyncedAuditId = 0;

let lastTursoStatus = {
  connected: false,
  lastAttemptAt: null,
  error: null
};

function getClient() {
  if (!client) {
    if (!config.TURSO_DATABASE_URL) {
      throw new Error("TURSO_DATABASE_URL is not configured.");
    }
    client = createClient({
      url: config.TURSO_DATABASE_URL,
      authToken: config.TURSO_AUTH_TOKEN || undefined
    });
  }
  return client;
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('ADMIN', 'EMPLOYEE', 'CLIENT')),
    full_name TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS employees (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    emp_id TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    email TEXT NOT NULL,
    aadhaar_enc TEXT DEFAULT '',
    pan_enc TEXT DEFAULT '',
    salary_enc TEXT DEFAULT '',
    blood_group TEXT DEFAULT '',
    emergency_contact TEXT DEFAULT '',
    address TEXT DEFAULT '',
    social_links TEXT DEFAULT '{}',
    photo_url TEXT DEFAULT '',
    joining_date TEXT NOT NULL,
    designation TEXT NOT NULL,
    department TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS clients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    client_code TEXT NOT NULL UNIQUE,
    client_name TEXT NOT NULL,
    company_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    phone_2 TEXT DEFAULT '',
    email TEXT NOT NULL,
    address TEXT DEFAULT '',
    services TEXT DEFAULT '',
    photo_url TEXT DEFAULT '',
    assigned_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contact_name TEXT NOT NULL,
    organisation TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    email TEXT DEFAULT '',
    source TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'New Lead',
    pipeline TEXT DEFAULT '',
    service TEXT DEFAULT '',
    requirements TEXT DEFAULT '',
    lead_date TEXT NOT NULL,
    next_action TEXT DEFAULT '',
    assignee TEXT DEFAULT '',
    assignee_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    notes TEXT DEFAULT '',
    address TEXT DEFAULT '',
    state TEXT DEFAULT '',
    gstin TEXT DEFAULT '',
    client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    category TEXT DEFAULT 'General',
    description TEXT DEFAULT '',
    base_price REAL NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
    assigned_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
    project_name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Web Development',
    description TEXT DEFAULT '',
    live_link TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'Not Started'
      CHECK(status IN ('Not Started', 'Assigned', 'In Progress', 'Under Review', 'Client Review', 'Completed', 'On Hold')),
    progress_percent INTEGER NOT NULL DEFAULT 0,
    start_date TEXT NOT NULL,
    expected_completion_date TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS completion_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
    work_completed TEXT NOT NULL,
    work_description TEXT NOT NULL,
    project_link TEXT DEFAULT '',
    completion_date TEXT NOT NULL,
    status TEXT NOT NULL
      CHECK(status IN ('Not Started', 'Assigned', 'In Progress', 'Under Review', 'Client Review', 'Completed', 'On Hold')),
    additional_notes TEXT DEFAULT '',
    asset_video_link TEXT DEFAULT '',
    asset_photo_url TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS project_feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    completion_log_id INTEGER REFERENCES completion_logs(id) ON DELETE CASCADE,
    client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    comment_text TEXT DEFAULT '',
    voice_data TEXT DEFAULT '',
    seen_by_employee INTEGER NOT NULL DEFAULT 0,
    seen_at TEXT DEFAULT '',
    employee_reply TEXT DEFAULT '',
    replied_at TEXT DEFAULT '',
    replied_by_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    assigned_to_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
    assigned_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    description TEXT DEFAULT '',
    priority TEXT NOT NULL DEFAULT 'Medium' CHECK(priority IN ('Low', 'Medium', 'High', 'Urgent')),
    status TEXT NOT NULL DEFAULT 'Pending'
      CHECK(status IN ('Pending', 'Accepted', 'Rejected', 'In Progress', 'Completed', 'Cancelled')),
    progress_percent INTEGER NOT NULL DEFAULT 0,
    submission_link TEXT DEFAULT '',
    asset_video_link TEXT DEFAULT '',
    asset_photo_url TEXT DEFAULT '',
    completion_notes TEXT DEFAULT '',
    due_date TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS task_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    action TEXT NOT NULL,
    from_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
    to_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
    performed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    note TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS attendance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    work_date TEXT NOT NULL,
    punch_in_at TEXT NOT NULL,
    punch_out_at TEXT DEFAULT '',
    punch_in_lat REAL NOT NULL,
    punch_in_lng REAL NOT NULL,
    punch_out_lat REAL,
    punch_out_lng REAL,
    distance_meters REAL NOT NULL,
    total_minutes INTEGER NOT NULL DEFAULT 0,
    punch_in_geo_enc TEXT DEFAULT '',
    last_heartbeat_at TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active', 'Completed'))
  )`,
  `CREATE TABLE IF NOT EXISTS attendance_incidents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    attendance_id INTEGER REFERENCES attendance(id) ON DELETE SET NULL,
    incident_type TEXT NOT NULL,
    detected_at TEXT NOT NULL,
    resumed_at TEXT DEFAULT '',
    employee_reason TEXT DEFAULT '',
    inactive_minutes INTEGER NOT NULL DEFAULT 0,
    geo_enc TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'LOCKED' CHECK(status IN ('LOCKED', 'RESOLVED', 'LOGGED'))
  )`,
  `CREATE TABLE IF NOT EXISTS buffer_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rule_name TEXT NOT NULL,
    buffer_type TEXT NOT NULL DEFAULT 'Punch-In Late',
    buffer_minutes INTEGER NOT NULL DEFAULT 15,
    deduction_type TEXT NOT NULL DEFAULT 'FIXED' CHECK(deduction_type IN ('FIXED', 'PERCENT')),
    deduction_amount REAL NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS quotations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    quotation_number TEXT NOT NULL UNIQUE,
    client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    quotation_date TEXT NOT NULL,
    validity_date TEXT NOT NULL,
    from_address_json TEXT DEFAULT '{}',
    bill_to_json TEXT DEFAULT '{}',
    items_json TEXT NOT NULL,
    plan_b_json TEXT DEFAULT '{}',
    subtotal REAL NOT NULL,
    tax_rate REAL NOT NULL DEFAULT 18,
    cgst_rate REAL NOT NULL DEFAULT 0,
    sgst_rate REAL NOT NULL DEFAULT 0,
    gst_rate REAL NOT NULL DEFAULT 0,
    cgst_amount REAL NOT NULL DEFAULT 0,
    sgst_amount REAL NOT NULL DEFAULT 0,
    gst_amount REAL NOT NULL DEFAULT 0,
    tax_amount REAL NOT NULL,
    discount REAL NOT NULL DEFAULT 0,
    grand_total REAL NOT NULL,
    terms TEXT DEFAULT '',
    terms_json TEXT DEFAULT '[]',
    bank_details_json TEXT DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'Draft'
      CHECK(status IN ('Draft', 'Sent', 'Viewed', 'Accepted', 'Rejected', 'Expired')),
    admin_verified INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_number TEXT NOT NULL UNIQUE,
    quotation_id INTEGER REFERENCES quotations(id) ON DELETE SET NULL,
    client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
    invoice_type TEXT NOT NULL CHECK(invoice_type IN ('PROFORMA', 'FINAL')),
    invoice_date TEXT NOT NULL,
    due_date TEXT NOT NULL,
    hsn_code TEXT DEFAULT '',
    from_address_json TEXT DEFAULT '{}',
    bill_to_json TEXT DEFAULT '{}',
    items_json TEXT NOT NULL,
    plan_b_json TEXT DEFAULT '{}',
    subtotal REAL NOT NULL,
    tax_rate REAL NOT NULL DEFAULT 18,
    cgst_rate REAL NOT NULL DEFAULT 0,
    sgst_rate REAL NOT NULL DEFAULT 0,
    gst_rate REAL NOT NULL DEFAULT 0,
    cgst_amount REAL NOT NULL DEFAULT 0,
    sgst_amount REAL NOT NULL DEFAULT 0,
    gst_amount REAL NOT NULL DEFAULT 0,
    tax_amount REAL NOT NULL,
    discount REAL NOT NULL DEFAULT 0,
    grand_total REAL NOT NULL,
    paid_amount REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'Pending Payment'
      CHECK(status IN ('Draft', 'Pending Payment', 'Partially Paid', 'Paid', 'Overdue', 'Cancelled')),
    notes TEXT DEFAULT '',
    terms_json TEXT DEFAULT '[]',
    bank_details_json TEXT DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recipient_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'general',
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    actor_name TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT DEFAULT '',
    details TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_emp ON tasks(assigned_to_employee_id)`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_proj ON tasks(project_id)`,
  `CREATE INDEX IF NOT EXISTS idx_attendance_emp_date ON attendance(employee_id, work_date)`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(recipient_user_id, is_read)`
];

async function ensureSchema() {
  if (schemaInitialized) return;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const c = getClient();
    await c.batch(SCHEMA_STATEMENTS, "write");
    const empCols = await c.execute("PRAGMA table_info(employees)");
    const colNames = empCols.rows.map((r) => r.name);
    if (!colNames.includes("emergency_contact")) {
      await c.execute("ALTER TABLE employees ADD COLUMN emergency_contact TEXT DEFAULT ''");
    }
    if (!colNames.includes("address")) {
      await c.execute("ALTER TABLE employees ADD COLUMN address TEXT DEFAULT ''");
    }

    const clientCols = await c.execute("PRAGMA table_info(clients)");
    const clientColNames = clientCols.rows.map((r) => r.name);
    if (!clientColNames.includes("phone_2")) {
      await c.execute("ALTER TABLE clients ADD COLUMN phone_2 TEXT DEFAULT ''");
    }
    if (!clientColNames.includes("photo_url")) {
      await c.execute("ALTER TABLE clients ADD COLUMN photo_url TEXT DEFAULT ''");
    }

    for (const col of ["state", "gstin"]) {
      if (!clientColNames.includes(col)) {
        await c.execute(`ALTER TABLE clients ADD COLUMN ${col} TEXT DEFAULT ''`);
      }
    }

    // Migrate projects.client_id and tasks.project_id to nullable if previously NOT NULL
    const projCols = await c.execute("PRAGMA table_info(projects)");
    const clientCol = projCols.rows.find((r) => r.name === "client_id");
    if (clientCol && Number(clientCol.notnull) === 1) {
      await c.batch(
        [
          "PRAGMA foreign_keys = OFF",
          `CREATE TABLE projects_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
            assigned_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
            project_name TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'Web Development',
            description TEXT DEFAULT '',
            live_link TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'Not Started'
              CHECK(status IN ('Not Started', 'Assigned', 'In Progress', 'Under Review', 'Client Review', 'Completed', 'On Hold')),
            progress_percent INTEGER NOT NULL DEFAULT 0,
            start_date TEXT NOT NULL,
            expected_completion_date TEXT NOT NULL,
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
          )`,
          "INSERT INTO projects_new SELECT * FROM projects",
          "DROP TABLE projects",
          "ALTER TABLE projects_new RENAME TO projects",
          "PRAGMA foreign_keys = ON"
        ],
        "write"
      );
    }

    const taskCols = await c.execute("PRAGMA table_info(tasks)");
    const taskColNames = taskCols.rows.map((r) => r.name);
    if (!taskColNames.includes("asset_video_link")) {
      await c.execute("ALTER TABLE tasks ADD COLUMN asset_video_link TEXT DEFAULT ''");
    }
    if (!taskColNames.includes("asset_photo_url")) {
      await c.execute("ALTER TABLE tasks ADD COLUMN asset_photo_url TEXT DEFAULT ''");
    }

    const logCols = await c.execute("PRAGMA table_info(completion_logs)");
    const logColNames = logCols.rows.map((r) => r.name);
    if (!logColNames.includes("asset_video_link")) {
      await c.execute("ALTER TABLE completion_logs ADD COLUMN asset_video_link TEXT DEFAULT ''");
    }
    if (!logColNames.includes("asset_photo_url")) {
      await c.execute("ALTER TABLE completion_logs ADD COLUMN asset_photo_url TEXT DEFAULT ''");
    }

    const fbCols = await c.execute("PRAGMA table_info(project_feedback)");
    const fbColNames = fbCols.rows.map((r) => r.name);
    const fbAdditions = [
      ["seen_by_employee", "INTEGER NOT NULL DEFAULT 0"],
      ["seen_at", "TEXT DEFAULT ''"],
      ["employee_reply", "TEXT DEFAULT ''"],
      ["replied_at", "TEXT DEFAULT ''"],
      ["replied_by_employee_id", "INTEGER REFERENCES employees(id) ON DELETE SET NULL"]
    ];
    for (const [col, def] of fbAdditions) {
      if (!fbColNames.includes(col)) {
        await c.execute(`ALTER TABLE project_feedback ADD COLUMN ${col} ${def}`);
      }
    }

    const projIdCol = taskCols.rows.find((r) => r.name === "project_id");
    if (projIdCol && Number(projIdCol.notnull) === 1) {
      await c.batch(
        [
          "PRAGMA foreign_keys = OFF",
          `CREATE TABLE tasks_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
            assigned_to_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
            assigned_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
            title TEXT NOT NULL,
            description TEXT DEFAULT '',
            priority TEXT NOT NULL DEFAULT 'Medium' CHECK(priority IN ('Low', 'Medium', 'High', 'Urgent')),
            status TEXT NOT NULL DEFAULT 'Pending'
              CHECK(status IN ('Pending', 'Accepted', 'Rejected', 'In Progress', 'Completed', 'Cancelled')),
            progress_percent INTEGER NOT NULL DEFAULT 0,
            submission_link TEXT DEFAULT '',
            completion_notes TEXT DEFAULT '',
            due_date TEXT DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
          )`,
          "INSERT INTO tasks_new SELECT * FROM tasks",
          "DROP TABLE tasks",
          "ALTER TABLE tasks_new RENAME TO tasks",
          "PRAGMA foreign_keys = ON"
        ],
        "write"
      );
    }

    const quoteCols = await c.execute("PRAGMA table_info(quotations)");
    const quoteClientCol = quoteCols.rows.find((r) => r.name === "client_id");
    if (quoteClientCol && Number(quoteClientCol.notnull) === 1) {
      await c.batch(
        [
          "PRAGMA foreign_keys = OFF",
          `CREATE TABLE quotations_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            quotation_number TEXT NOT NULL UNIQUE,
            client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
            created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
            quotation_date TEXT NOT NULL,
            validity_date TEXT NOT NULL,
            items_json TEXT NOT NULL,
            subtotal REAL NOT NULL,
            tax_rate REAL NOT NULL DEFAULT 18,
            tax_amount REAL NOT NULL,
            discount REAL NOT NULL DEFAULT 0,
            grand_total REAL NOT NULL,
            terms TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'Draft'
              CHECK(status IN ('Draft', 'Sent', 'Viewed', 'Accepted', 'Rejected', 'Expired')),
            admin_verified INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
          )`,
          "INSERT INTO quotations_new SELECT * FROM quotations",
          "DROP TABLE quotations",
          "ALTER TABLE quotations_new RENAME TO quotations",
          "PRAGMA foreign_keys = ON"
        ],
        "write"
      );
    }

    const quoteColsAfter = await c.execute("PRAGMA table_info(quotations)");
    const quoteColNames = quoteColsAfter.rows.map((r) => r.name);
    const quoteAdditions = [
      ["from_address_json", "TEXT DEFAULT '{}'"],
      ["bill_to_json", "TEXT DEFAULT '{}'"],
      ["plan_b_json", "TEXT DEFAULT '{}'"],
      ["cgst_rate", "REAL NOT NULL DEFAULT 0"],
      ["sgst_rate", "REAL NOT NULL DEFAULT 0"],
      ["gst_rate", "REAL NOT NULL DEFAULT 0"],
      ["cgst_amount", "REAL NOT NULL DEFAULT 0"],
      ["sgst_amount", "REAL NOT NULL DEFAULT 0"],
      ["gst_amount", "REAL NOT NULL DEFAULT 0"],
      ["lead_id", "INTEGER"],
      ["terms_json", "TEXT DEFAULT '[]'"],
      ["bank_details_json", "TEXT DEFAULT '{}'"]
    ];
    for (const [col, def] of quoteAdditions) {
      if (!quoteColNames.includes(col)) {
        await c.execute(`ALTER TABLE quotations ADD COLUMN ${col} ${def}`);
      }
    }

    const invCols = await c.execute("PRAGMA table_info(invoices)");
    const invColNames = invCols.rows.map((r) => r.name);
    const invAdditions = [
      ["hsn_code", "TEXT DEFAULT ''"],
      ["source_invoice_id", "INTEGER"],
      ["payments_json", "TEXT DEFAULT '[]'"],
      ...quoteAdditions
    ];
    for (const [col, def] of invAdditions) {
      if (!invColNames.includes(col)) {
        await c.execute(`ALTER TABLE invoices ADD COLUMN ${col} ${def}`);
      }
    }

    const invClientCol = invCols.rows.find((r) => r.name === "client_id");
    if (invClientCol && Number(invClientCol.notnull) === 1) {
      await c.batch(
        [
          "PRAGMA foreign_keys = OFF",
          `CREATE TABLE invoices_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            invoice_number TEXT NOT NULL UNIQUE,
            quotation_id INTEGER REFERENCES quotations(id) ON DELETE SET NULL,
            client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
            invoice_type TEXT NOT NULL CHECK(invoice_type IN ('PROFORMA', 'FINAL')),
            invoice_date TEXT NOT NULL,
            due_date TEXT NOT NULL,
            hsn_code TEXT DEFAULT '',
            from_address_json TEXT DEFAULT '{}',
            bill_to_json TEXT DEFAULT '{}',
            items_json TEXT NOT NULL,
            subtotal REAL NOT NULL,
            tax_rate REAL NOT NULL DEFAULT 18,
            cgst_rate REAL NOT NULL DEFAULT 0,
            sgst_rate REAL NOT NULL DEFAULT 0,
            gst_rate REAL NOT NULL DEFAULT 0,
            cgst_amount REAL NOT NULL DEFAULT 0,
            sgst_amount REAL NOT NULL DEFAULT 0,
            gst_amount REAL NOT NULL DEFAULT 0,
            tax_amount REAL NOT NULL,
            discount REAL NOT NULL DEFAULT 0,
            grand_total REAL NOT NULL,
            paid_amount REAL NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'Pending Payment'
              CHECK(status IN ('Draft', 'Pending Payment', 'Partially Paid', 'Paid', 'Overdue', 'Cancelled')),
            notes TEXT DEFAULT '',
            terms_json TEXT DEFAULT '[]',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
          )`,
          "INSERT INTO invoices_new (id, invoice_number, quotation_id, client_id, invoice_type, invoice_date, due_date, hsn_code, from_address_json, bill_to_json, items_json, subtotal, tax_rate, cgst_rate, sgst_rate, gst_rate, cgst_amount, sgst_amount, gst_amount, tax_amount, discount, grand_total, paid_amount, status, notes, terms_json, created_at, updated_at) SELECT id, invoice_number, quotation_id, client_id, invoice_type, invoice_date, due_date, hsn_code, from_address_json, bill_to_json, items_json, subtotal, tax_rate, cgst_rate, sgst_rate, gst_rate, cgst_amount, sgst_amount, gst_amount, tax_amount, discount, grand_total, paid_amount, status, notes, terms_json, created_at, updated_at FROM invoices",
          "DROP TABLE invoices",
          "ALTER TABLE invoices_new RENAME TO invoices",
          "PRAGMA foreign_keys = ON"
        ],
        "write"
      );
    }

    schemaInitialized = true;
  })().finally(() => {
    initPromise = null;
  });
  return initPromise;
}

function normalizeRows(rows) {
  return rows.map((r) => ({ ...r }));
}

async function hydrateFromTurso(db) {
  await ensureSchema();
  const c = getClient();
  const results = await c.batch(
    TABLES.map((t) => `SELECT * FROM ${t}`),
    "read"
  );
  const snapshot = {};
  TABLES.forEach((t, idx) => {
    snapshot[t] = normalizeRows(results[idx].rows);
  });

  if (snapshot.users.length === 0) {
    // Empty Turso DB: seed initial admin user & office geofence, then persist
    db.seedIfEmpty();
    await syncTablesToTurso(db, TABLES);
  } else {
    db.replaceAllTables(snapshot, TABLES);
    const revRow = snapshot.settings.find((s) => s.key === "workspace_rev");
    localRevision = revRow ? revRow.value : "init";
    lastSyncedAuditId = snapshot.audit_logs.reduce((m, r) => (r.id > m ? r.id : m), 0);
  }

  lastCheckedAt = Date.now();
  lastTursoStatus = {
    connected: true,
    lastAttemptAt: new Date().toISOString(),
    error: null
  };
  return true;
}

const REV_KEY = "workspace_rev";

function conflictError() {
  localRevision = null;
  const err = new Error("Concurrent database update detected. Please retry your action.");
  err.statusCode = 409;
  return err;
}

// One save at a time, so each starts from the revision the previous one wrote.
let syncQueue = Promise.resolve();
function syncTablesToTurso(db, tableNames) {
  const run = syncQueue.then(() => writeTablesToTurso(db, tableNames));
  syncQueue = run.catch(() => {});
  return run;
}

async function writeTablesToTurso(db, tableNames) {
  await ensureSchema();
  const c = getClient();
  const dirty = new Set(tableNames && tableNames.length > 0 ? tableNames : TABLES);
  dirty.add("settings");

  // Optimistic concurrency check: prevent stale snapshot from overwriting newer remote writes
  if (localRevision) {
    const revRes = await c.execute({
      sql: "SELECT value FROM settings WHERE key = ?",
      args: ["workspace_rev"]
    });
    const remoteRev = revRes.rows[0] ? String(revRes.rows[0].value) : null;
    if (remoteRev && remoteRev !== localRevision) {
      throw conflictError();
    }
  }

  const nextRev = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  db.setSetting("workspace_rev", nextRev);

  const exported = db.exportTables();
  const orderedDirty = TABLES.filter((t) => dirty.has(t));
  const stmts = [];

  // The check above can be overtaken by another server. This guard runs inside the write
  // itself: if the revision moved, value becomes NULL, which fails and undoes the batch.
  if (localRevision) {
    stmts.push({
      sql: `INSERT INTO settings (key, value) SELECT ?, NULL
            WHERE EXISTS (SELECT 1 FROM settings WHERE key = ? AND value <> ?)`,
      args: [REV_KEY, REV_KEY, localRevision]
    });
  }

  // 1. Upsert in forward dependency order (parents before children) without triggering ON DELETE CASCADE
  for (const table of orderedDirty) {
    const rows = exported[table] || [];
    if (table === "audit_logs") {
      const newLogs = rows.filter((r) => Number(r.id) > lastSyncedAuditId);
      for (const row of newLogs) {
        const cols = Object.keys(row);
        const placeholders = cols.map(() => "?").join(", ");
        stmts.push({
          sql: `INSERT OR IGNORE INTO audit_logs (${cols.join(", ")}) VALUES (${placeholders})`,
          args: cols.map((col) => (row[col] === undefined ? null : row[col]))
        });
      }
      continue;
    }

    const pk = table === "settings" ? "key" : "id";
    for (const row of rows) {
      const cols = Object.keys(row);
      const placeholders = cols.map(() => "?").join(", ");
      const updateCols = cols.filter((col) => col !== pk);
      const updateClause =
        updateCols.length > 0
          ? `ON CONFLICT(${pk}) DO UPDATE SET ${updateCols.map((c) => `${c} = excluded.${c}`).join(", ")}`
          : `ON CONFLICT(${pk}) DO NOTHING`;
      stmts.push({
        sql: `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders}) ${updateClause}`,
        args: cols.map((col) => (row[col] === undefined ? null : row[col]))
      });
    }
  }

  // 2. Delete only explicitly removed rows in reverse dependency order (avoids SQLite bind-parameter limits)
  for (const table of [...orderedDirty].reverse()) {
    if (table === "audit_logs") continue;
    const rows = exported[table] || [];
    const pk = table === "settings" ? "key" : "id";
    if (rows.length === 0) {
      stmts.push(`DELETE FROM ${table}`);
    } else {
      const keepSet = new Set(rows.map((r) => String(r[pk])));
      const existingRes = await c.execute(`SELECT ${pk} AS pk FROM ${table}`);
      for (const r of existingRes.rows) {
        if (!keepSet.has(String(r.pk))) {
          stmts.push({
            sql: `DELETE FROM ${table} WHERE ${pk} = ?`,
            args: [r.pk]
          });
        }
      }
    }
  }

  try {
    await c.batch(stmts, "write");
  } catch (err) {
    if (/NOT NULL constraint failed: settings\.value/i.test(err.message)) throw conflictError();
    throw err;
  }

  if (dirty.has("audit_logs")) {
    const logs = exported.audit_logs || [];
    lastSyncedAuditId = logs.reduce((m, r) => (r.id > m ? r.id : m), lastSyncedAuditId);
  }
  localRevision = nextRev;
  lastCheckedAt = Date.now();
  db.clearDirtyTables();
  lastTursoStatus = {
    connected: true,
    lastAttemptAt: new Date().toISOString(),
    error: null
  };
  return true;
}

async function syncDirtyToTurso(db) {
  const dirty = db.consumeDirtyTables();
  if (dirty.length === 0) return true;
  return syncTablesToTurso(db, dirty);
}

async function ensureFreshFromTurso(db, forceCheck = false) {
  if (refreshPromise) return refreshPromise;
  if (!forceCheck && localRevision && Date.now() - lastCheckedAt < 1000) {
    return false;
  }
  refreshPromise = (async () => {
    try {
      await ensureSchema();
      if (!localRevision) {
        return await hydrateFromTurso(db);
      }
      const c = getClient();
      const res = await c.execute({
        sql: "SELECT value FROM settings WHERE key = ?",
        args: ["workspace_rev"]
      });
      lastCheckedAt = Date.now();
      const remoteRev = res.rows[0] ? String(res.rows[0].value) : null;
      if (!remoteRev || remoteRev !== localRevision) {
        return await hydrateFromTurso(db);
      }
      lastTursoStatus = {
        connected: true,
        lastAttemptAt: new Date().toISOString(),
        error: null
      };
      return false;
    } catch (err) {
      lastTursoStatus = {
        connected: false,
        lastAttemptAt: new Date().toISOString(),
        error: err.message
      };
      throw err;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

// Applies `mutate` and saves it, starting again from fresh data if another server saved first.
async function saveWithRetry(db, mutate, attempts = 4) {
  for (let attempt = 1; ; attempt += 1) {
    const result = mutate();
    if (!config.TURSO_DATABASE_URL) return result;
    try {
      await syncDirtyToTurso(db);
      return result;
    } catch (err) {
      db.clearDirtyTables();
      invalidateLocalRevision();
      // Neither case saved anything, so trying again cannot store a record twice
      const busy = /SQLITE_BUSY/.test(err.message);
      if ((err.statusCode !== 409 && !busy) || attempt >= attempts) throw err;
      if (busy) await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
      await ensureFreshFromTurso(db, true);
    }
  }
}

function getTursoStatus() {
  return {
    provider: "Turso (libSQL)",
    databaseUrl: config.TURSO_DATABASE_URL ? config.TURSO_DATABASE_URL.replace(/\/\/.*@/, "//***@") : "",
    ...lastTursoStatus
  };
}

function invalidateLocalRevision() {
  localRevision = null;
  lastCheckedAt = 0;
}

module.exports = {
  TABLES,
  ensureFreshFromTurso,
  syncDirtyToTurso,
  saveWithRetry,
  hydrateFromTurso,
  invalidateLocalRevision,
  getTursoStatus
};
