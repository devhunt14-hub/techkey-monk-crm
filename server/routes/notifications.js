const express = require("express");
const { db } = require("../db");
const { requireAuth } = require("../security");

const router = express.Router();
router.use(requireAuth);

router.get("/", (req, res) => {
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

module.exports = router;
