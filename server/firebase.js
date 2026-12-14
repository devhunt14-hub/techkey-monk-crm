/**
 * Firebase Realtime Database Primary Store for Techkey Monk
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

let lastSyncedUpdatedAt = null;
let refreshPromise = null;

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
    const text = await res.text();
    lastSyncStatus = {
      connected: res.ok,
      lastAttemptAt: new Date().toISOString(),
      lastStatus: res.status,
      error: res.ok ? null : text
    };
    if (!res.ok) return null;
    return text ? JSON.parse(text) : null;
  } catch (err) {
    lastSyncStatus = {
      connected: false,
      lastAttemptAt: new Date().toISOString(),
      lastStatus: 0,
      error: err.message
    };
    return null;
  }
}

async function syncWorkspaceSnapshot(db) {
  try {
    const updatedAt = new Date().toISOString();
    const fullBackup = { updatedAt, ...db.exportTables() };
    const ok = await writeToRtdb("full_backup", fullBackup);
    if (ok) {
      lastSyncedUpdatedAt = updatedAt;
    }
    return ok;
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

  db.replaceAllTables(backup, TABLES);
  lastSyncedUpdatedAt = typeof backup.updatedAt === "string" ? backup.updatedAt : new Date().toISOString();
  lastSyncStatus = {
    connected: true,
    lastAttemptAt: new Date().toISOString(),
    lastStatus: 200,
    error: null
  };
  return true;
}

async function ensureFreshFromFirebase(db) {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const remoteUpdatedAt = await readFromRtdb("full_backup/updatedAt");
      if (typeof remoteUpdatedAt === "string" && remoteUpdatedAt !== lastSyncedUpdatedAt) {
        return await restoreWorkspaceFromFirebase(db);
      }
      if (!lastSyncedUpdatedAt && remoteUpdatedAt === null && lastSyncStatus.connected) {
        const restored = await restoreWorkspaceFromFirebase(db);
        if (!restored) {
          await syncWorkspaceSnapshot(db);
        }
        return restored;
      }
      return false;
    } catch {
      return false;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

function getFirebaseStatus() {
  return {
    projectId: firebaseConfig.projectId,
    databaseURL: firebaseConfig.databaseURL,
    ...lastSyncStatus
  };
}

module.exports = {
  TABLES,
  firebaseConfig,
  writeToRtdb,
  syncWorkspaceSnapshot,
  restoreWorkspaceFromFirebase,
  ensureFreshFromFirebase,
  getFirebaseStatus
};
