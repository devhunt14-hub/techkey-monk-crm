const express = require("express");
const { db } = require("../db");
const { requireAuth } = require("../security");
const { syncDirtyToTurso } = require("../turso");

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

module.exports = router;
