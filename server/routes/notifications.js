const express = require("express");
const { db } = require("../db");
const { requireAuth } = require("../security");
const { syncDirtyToTurso } = require("../turso");
const {
  getVapidKeys,
  saveUserSubscription,
  removeUserSubscription,
  sendUserPushNotification
} = require("../push");

const router = express.Router();
router.use(requireAuth);

const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

function pruneExpiredNotifications() {
  const cutoffMs = Date.now() - THREE_DAYS_MS;
  const expired = db.all("notifications", (n) => {
    if (!n.created_at) return false;
    const raw = String(n.created_at).trim();
    const iso = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
    const ts = Date.parse(iso);
    return Number.isFinite(ts) && ts < cutoffMs;
  });
  expired.forEach((n) => db.removeById("notifications", n.id));
  return expired.length;
}

router.get("/", async (req, res) => {
  const pruned = pruneExpiredNotifications();
  if (pruned > 0) {
    await syncDirtyToTurso(db).catch(() => {});
  }
  const userId = Number(req.user.id);
  const allRows = db
    .all("notifications", (n) => Number(n.recipient_user_id) === userId)
    .sort((a, b) => b.id - a.id);
  const rows = allRows.slice(0, 40);
  const unreadCount = allRows.filter((r) => Number(r.is_read) === 0).length;
  res.json({ notifications: rows, unreadCount });
});

router.post("/:id/read", (req, res) => {
  const id = Number(req.params.id);
  const userId = Number(req.user.id);
  db.updateWhere(
    "notifications",
    (n) => Number(n.id) === id && Number(n.recipient_user_id) === userId,
    { is_read: 1 }
  );
  res.json({ ok: true });
});

router.post("/read-all", (req, res) => {
  const userId = Number(req.user.id);
  const result = db.updateWhere(
    "notifications",
    (n) => Number(n.recipient_user_id) === userId && Number(n.is_read) === 0,
    { is_read: 1 }
  );
  res.json({ ok: true, updated: result.changes });
});

router.delete("/:id", (req, res) => {
  const id = Number(req.params.id);
  const userId = Number(req.user.id);
  const row = db.getById("notifications", id);
  if (!row || Number(row.recipient_user_id) !== userId) {
    return res.status(404).json({ error: "Notification not found." });
  }
  db.removeById("notifications", id);
  res.json({ ok: true });
});

router.get("/push/vapid-public-key", async (req, res) => {
  const keys = await getVapidKeys();
  if (db.consumeDirtyTables().length > 0) {
    db.setSetting("web_push_vapid", JSON.stringify(keys));
    await syncDirtyToTurso(db).catch(() => {});
  }
  res.json({ publicKey: keys.publicKey });
});

router.post("/push/subscribe", (req, res) => {
  const { subscription } = req.body || {};
  if (!subscription || !subscription.endpoint) {
    return res.status(400).json({ error: "Valid push subscription is required." });
  }
  saveUserSubscription(req.user.id, req.user.role, subscription);
  res.json({ ok: true });
});

router.post("/push/unsubscribe", (req, res) => {
  const { endpoint } = req.body || {};
  if (endpoint) {
    removeUserSubscription(endpoint);
  }
  res.json({ ok: true });
});

router.post("/push/test", async (req, res) => {
  const roleUrl =
    req.user.role === "EMPLOYEE" ? "/employee" : req.user.role === "CLIENT" ? "/client" : "/admin";
  const result = await sendUserPushNotification(
    req.user.id,
    "Techkey Monk CRM",
    "Background push notifications are active on this device.",
    { tag: "test", url: roleUrl }
  );
  res.json({ ok: true, ...result });
});

module.exports = router;
