const express = require("express");
const { db } = require("../db");
const { requireAuth } = require("../security");

const router = express.Router();
router.use(requireAuth);

router.get("/", (req, res) => {
  const rows = db
    .all("notifications", (n) => n.recipient_user_id === req.user.id)
    .sort((a, b) => b.id - a.id)
    .slice(0, 40);
  const unreadCount = rows.filter((r) => r.is_read === 0).length;
  res.json({ notifications: rows, unreadCount });
});

router.post("/:id/read", (req, res) => {
  const id = Number(req.params.id);
  db.updateWhere(
    "notifications",
    (n) => n.id === id && n.recipient_user_id === req.user.id,
    { is_read: 1 }
  );
  res.json({ ok: true });
});

router.post("/read-all", (req, res) => {
  db.updateWhere("notifications", (n) => n.recipient_user_id === req.user.id, { is_read: 1 });
  res.json({ ok: true });
});

module.exports = router;
