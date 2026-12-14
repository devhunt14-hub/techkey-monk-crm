const express = require("express");
const { db } = require("../db");
const { requireAuth } = require("../security");

const router = express.Router();
router.use(requireAuth);

router.get("/", (req, res) => {
  const rows = db
    .prepare(
      `SELECT * FROM notifications WHERE recipient_user_id = ? ORDER BY id DESC LIMIT 40`
    )
    .all(req.user.id);
  const unreadCount = rows.filter((r) => r.is_read === 0).length;
  res.json({ notifications: rows, unreadCount });
});

router.post("/:id/read", (req, res) => {
  db.prepare(`UPDATE notifications SET is_read = 1 WHERE id = ? AND recipient_user_id = ?`).run(
    Number(req.params.id),
    req.user.id
  );
  res.json({ ok: true });
});

router.post("/read-all", (req, res) => {
  db.prepare(`UPDATE notifications SET is_read = 1 WHERE recipient_user_id = ?`).run(req.user.id);
  res.json({ ok: true });
});

module.exports = router;
