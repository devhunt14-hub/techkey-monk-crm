const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const config = require("./config");
const { hashPassword, encryptField } = require("./security");

fs.mkdirSync(path.dirname(config.DB_PATH), { recursive: true });
fs.mkdirSync(config.BACKUP_DIR, { recursive: true });

const db = new DatabaseSync(config.DB_PATH);
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('ADMIN', 'EMPLOYEE', 'CLIENT')),
    full_name TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS clients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    client_code TEXT NOT NULL UNIQUE,
    client_name TEXT NOT NULL,
    company_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    email TEXT NOT NULL,
    address TEXT DEFAULT '',
    services TEXT DEFAULT '',
    assigned_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS employees (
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
    social_links TEXT DEFAULT '{}',
    photo_url TEXT DEFAULT '',
    joining_date TEXT NOT NULL,
    designation TEXT NOT NULL,
    department TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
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
  );

  CREATE TABLE IF NOT EXISTS completion_logs (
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
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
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
  );

  CREATE TABLE IF NOT EXISTS task_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    action TEXT NOT NULL,
    from_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
    to_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
    performed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    note TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS attendance (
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
  );

  CREATE TABLE IF NOT EXISTS attendance_incidents (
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
  );

  CREATE TABLE IF NOT EXISTS quotations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    quotation_number TEXT NOT NULL UNIQUE,
    client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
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
  );

  CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_number TEXT NOT NULL UNIQUE,
    quotation_id INTEGER REFERENCES quotations(id) ON DELETE SET NULL,
    client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    invoice_type TEXT NOT NULL CHECK(invoice_type IN ('PROFORMA', 'FINAL')),
    invoice_date TEXT NOT NULL,
    due_date TEXT NOT NULL,
    items_json TEXT NOT NULL,
    subtotal REAL NOT NULL,
    tax_rate REAL NOT NULL DEFAULT 18,
    tax_amount REAL NOT NULL,
    discount REAL NOT NULL DEFAULT 0,
    grand_total REAL NOT NULL,
    paid_amount REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'Pending Payment'
      CHECK(status IN ('Draft', 'Pending Payment', 'Partially Paid', 'Paid', 'Overdue', 'Cancelled')),
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recipient_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'general',
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    actor_name TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT DEFAULT '',
    details TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    category TEXT DEFAULT 'General',
    description TEXT DEFAULT '',
    base_price REAL NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS buffer_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rule_name TEXT NOT NULL,
    buffer_type TEXT NOT NULL DEFAULT 'Punch-In Late',
    buffer_minutes INTEGER NOT NULL DEFAULT 15,
    deduction_type TEXT NOT NULL DEFAULT 'FIXED' CHECK(deduction_type IN ('FIXED', 'PERCENT')),
    deduction_amount REAL NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Safe migrations for existing databases
const clientCols = db.prepare(`PRAGMA table_info(clients)`).all().map((c) => c.name);
if (!clientCols.includes("services")) {
  db.exec(`ALTER TABLE clients ADD COLUMN services TEXT DEFAULT '';`);
}
if (!clientCols.includes("assigned_employee_id")) {
  db.exec(`ALTER TABLE clients ADD COLUMN assigned_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL;`);
}
const attCols = db.prepare(`PRAGMA table_info(attendance)`).all().map((c) => c.name);
if (!attCols.includes("punch_in_geo_enc")) {
  db.exec(`ALTER TABLE attendance ADD COLUMN punch_in_geo_enc TEXT DEFAULT '';`);
}
if (!attCols.includes("last_heartbeat_at")) {
  db.exec(`ALTER TABLE attendance ADD COLUMN last_heartbeat_at TEXT DEFAULT '';`);
}

function createNotification(recipientUserId, title, message, category = "general") {
  if (!recipientUserId) return;
  db.prepare(
    `INSERT INTO notifications (recipient_user_id, title, message, category) VALUES (?, ?, ?, ?)`
  ).run(recipientUserId, title, message, category);
}

function recordAudit(user, action, entityType, entityId = "", details = "") {
  db.prepare(
    `INSERT INTO audit_logs (actor_user_id, actor_name, actor_role, action, entity_type, entity_id, details)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    user ? user.id : null,
    user ? user.full_name : "System",
    user ? user.role : "SYSTEM",
    action,
    entityType,
    String(entityId),
    details
  );
}

function getOfficeSettings() {
  const row = db.prepare(`SELECT value FROM settings WHERE key = 'office_geofence'`).get();
  if (!row) return { ...config.DEFAULT_OFFICE };
  try {
    return { ...config.DEFAULT_OFFICE, ...JSON.parse(row.value) };
  } catch {
    return { ...config.DEFAULT_OFFICE };
  }
}

const DEFAULT_BUFFER = {
  shiftStartTime: "09:30",
  shiftEndTime: "18:30",
  punchInBufferMinutes: 15,
  punchOutBufferMinutes: 15,
  breakBufferMinutes: 45
};

function getBufferSettings() {
  const row = db.prepare(`SELECT value FROM settings WHERE key = 'attendance_buffer'`).get();
  if (!row) return { ...DEFAULT_BUFFER };
  try {
    return { ...DEFAULT_BUFFER, ...JSON.parse(row.value) };
  } catch {
    return { ...DEFAULT_BUFFER };
  }
}

function nextCode(prefix, table, column) {
  const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get();
  const num = (row ? row.cnt : 0) + 1;
  return `${prefix}-${String(num).padStart(4, "0")}`;
}

function seedIfEmpty() {
  const userCount = db.prepare(`SELECT COUNT(*) AS cnt FROM users`).get().cnt;
  if (userCount > 0) return;

  db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('office_geofence', ?)`).run(
    JSON.stringify(config.DEFAULT_OFFICE)
  );

  // Create default Admin account only (no demo clients, employees, projects, or billing data)
  const adminRes = db
    .prepare(
      `INSERT INTO users (username, email, password_hash, role, full_name) VALUES (?, ?, ?, ?, ?)`
    )
    .run("admin", "admin@techkeymonk.com", hashPassword("admin@123"), "ADMIN", "Admin");

  recordAudit(
    { id: adminRes.lastInsertRowid, full_name: "Admin", role: "ADMIN" },
    "SYSTEM_INIT",
    "database",
    "init",
    "Initialized clean Techkey Monk workspace database"
  );
}

function seedProvidedServicesIfEmpty() {
  const alreadySeeded = db.prepare(`SELECT value FROM settings WHERE key = 'services_seeded'`).get();
  if (alreadySeeded) return;

  const srvCount = db.prepare(`SELECT COUNT(*) AS cnt FROM services`).get().cnt;
  if (srvCount === 0) {
    const defaults = [
      ["Web Development", "Engineering", "Custom websites, web apps, and e-commerce platforms", 45000],
      ["Branding", "Design", "Logo identity, brand guidelines, and visual systems", 25000],
      ["SEO", "Marketing", "Technical SEO, local search, and organic ranking growth", 18000],
      ["Performance Ads", "Marketing", "Meta, Google, and lead-generation ad campaigns", 20000],
      ["AI Automation", "AI & Workflows", "AI chatbots, CRM automation, and custom agent workflows", 30000],
      ["Video Production", "Media", "Brand reels, product promos, and motion graphics", 22000]
    ];
    const stmt = db.prepare(
      `INSERT OR IGNORE INTO services (name, category, description, base_price, is_active) VALUES (?, ?, ?, ?, 1)`
    );
    defaults.forEach(([name, category, desc, price]) => stmt.run(name, category, desc, price));
  }
  db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('services_seeded', '1')`).run();
}

seedIfEmpty();
seedProvidedServicesIfEmpty();

module.exports = {
  db,
  createNotification,
  recordAudit,
  getOfficeSettings,
  getBufferSettings,
  nextCode
};
