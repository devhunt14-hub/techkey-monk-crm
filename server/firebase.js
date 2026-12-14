/**
 * Firebase Realtime Database Integration for Techkey Monk
 * Syncs live workspace state (projects, completion_logs, tasks, clients, employees, attendance, billing)
 * to https://techkey-monk-default-rtdb.asia-southeast1.firebasedatabase.app
 */

const firebaseConfig = {
  apiKey: "AIzaSyCzx4FPcA6SopZZ0DinNGoYfZo0_0wRPrM",
  authDomain: "techkey-monk.firebaseapp.com",
  databaseURL: "https://techkey-monk-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "techkey-monk",
  storageBucket: "techkey-monk.firebasestorage.app",
  messagingSenderId: "951522641302",
  appId: "1:951522641302:web:bddbde8f701778d38089b7",
  measurementId: "G-4560EWWH62"
};

let lastSyncStatus = {
  connected: false,
  lastAttemptAt: null,
  lastStatus: null,
  error: null
};

function buildUrl(pathKey) {
  const clean = String(pathKey || "").replace(/^\/+/, "");
  const authToken = process.env.FIREBASE_DATABASE_SECRET || process.env.FIREBASE_AUTH_TOKEN || "";
  const query = authToken ? `?auth=${encodeURIComponent(authToken)}` : "";
  return `${firebaseConfig.databaseURL}/tkm_workspace/${clean}.json${query}`;
}

async function writeToRtdb(pathKey, data) {
  try {
    const res = await fetch(buildUrl(pathKey), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    });
    const text = await res.text();
    lastSyncStatus = {
      connected: res.ok,
      lastAttemptAt: new Date().toISOString(),
      lastStatus: res.status,
      error: res.ok ? null : text
    };
    return res.ok;
  } catch (err) {
    lastSyncStatus = {
      connected: false,
      lastAttemptAt: new Date().toISOString(),
      lastStatus: 0,
      error: err.message
    };
    return false;
  }
}

async function syncWorkspaceSnapshot(db) {
  try {
    const snapshot = {
      updatedAt: new Date().toISOString(),
      clients: db.prepare(`SELECT id, client_code, client_name, company_name, phone, email, address, services, assigned_employee_id FROM clients`).all(),
      employees: db.prepare(`SELECT id, emp_id, full_name, phone, email, blood_group, social_links, joining_date, designation, department FROM employees`).all(),
      projects: db.prepare(`SELECT * FROM projects`).all(),
      services: db.prepare(`SELECT * FROM services`).all(),
      buffer_rules: db.prepare(`SELECT * FROM buffer_rules`).all(),
      completion_logs: db.prepare(`SELECT * FROM completion_logs`).all(),
      tasks: db.prepare(`SELECT * FROM tasks`).all(),
      attendance: db.prepare(`SELECT * FROM attendance`).all(),
      quotations: db.prepare(`SELECT * FROM quotations`).all(),
      invoices: db.prepare(`SELECT * FROM invoices`).all()
    };
    return await writeToRtdb("snapshot", snapshot);
  } catch (err) {
    lastSyncStatus.error = err.message;
    return false;
  }
}

function getFirebaseStatus() {
  return {
    projectId: firebaseConfig.projectId,
    databaseURL: firebaseConfig.databaseURL,
    ...lastSyncStatus
  };
}

module.exports = {
  firebaseConfig,
  writeToRtdb,
  syncWorkspaceSnapshot,
  getFirebaseStatus
};
