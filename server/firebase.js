/**
 * Firebase Realtime Database Persistence & Sync for Techkey Monk
 * Syncs & restores all SQLite tables to/from:
 * https://techkey-monk-default-rtdb.asia-southeast1.firebasedatabase.app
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

const TABLES = [
  "settings",
  "users",
  "employees",
  "clients",
  "services",
  "projects",
  "completion_logs",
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

async function readFromRtdb(pathKey) {
  try {
    const res = await fetch(buildUrl(pathKey));
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function syncWorkspaceSnapshot(db) {
  try {
    const fullBackup = { updatedAt: new Date().toISOString() };
    for (const table of TABLES) {
      fullBackup[table] = db.prepare(`SELECT * FROM ${table}`).all();
    }
    return await writeToRtdb("full_backup", fullBackup);
  } catch (err) {
    lastSyncStatus.error = err.message;
    return false;
  }
}

async function restoreWorkspaceFromFirebase(db) {
  const backup = await readFromRtdb("full_backup");
  if (!backup || !Array.isArray(backup.users) || backup.users.length === 0) {
    return false;
  }

  db.exec("PRAGMA foreign_keys = OFF;");
  try {
    for (const table of TABLES) {
      const rows = backup[table];
      if (!Array.isArray(rows)) continue;
      db.exec(`DELETE FROM ${table};`);
      if (rows.length === 0) continue;

      const cols = Object.keys(rows[0]);
      const placeholders = cols.map(() => "?").join(", ");
      const stmt = db.prepare(
        `INSERT OR REPLACE INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`
      );
      for (const row of rows) {
        stmt.run(...cols.map((c) => row[c] === undefined ? null : row[c]));
      }
    }
    lastSyncStatus = {
      connected: true,
      lastAttemptAt: new Date().toISOString(),
      lastStatus: 200,
      error: null
    };
    return true;
  } finally {
    db.exec("PRAGMA foreign_keys = ON;");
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
  restoreWorkspaceFromFirebase,
  getFirebaseStatus
};
