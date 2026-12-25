// API used by the TechKeyMonk website's server. The key opens only these two endpoints.
const crypto = require("node:crypto");
const express = require("express");
const { db, createNotification, recordAudit } = require("../db");
const { getIstParts } = require("../attendancePolicy");
const { broadcastEvent } = require("../events");
const { saveWithRetry } = require("../turso");
const { text, findMatchingClients } = require("../customers");

const router = express.Router();
const digest = (value) => crypto.createHash("sha256").update(value).digest();

function requireWebsiteKey(req, res, next) {
  const expected = String(process.env.WEBSITE_LEADS_API_KEY || "").trim();
  const match = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ""));
  const given = match ? match[1].trim() : "";
  if (!expected || !given || !crypto.timingSafeEqual(digest(given), digest(expected))) {
    return res.status(401).json({ error: "Invalid API key." });
  }
  next();
}

function findAssignee(name) {
  const wanted = text(name).toLowerCase();
  if (!wanted) return null;
  const staff = db.all("users", (u) => u.role !== "CLIENT" && Number(u.is_active) === 1);
  const byName = staff.find((u) => String(u.full_name || "").trim().toLowerCase() === wanted);
  if (byName) return byName.id;
  const emp = db.find("employees", (e) => String(e.designation || "").trim().toLowerCase() === wanted);
  return emp && staff.some((u) => u.id === emp.user_id) ? emp.user_id : null;
}

router.post("/leads", async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const contactName = text(body.contactName);
  const email = text(body.email);
  if (!contactName || !email) {
    return res.status(400).json({ error: `${contactName ? "email" : "contactName"} is required.` });
  }
  const organisation = text(body.organisation);
  const leadDate = text(body.leadDate);

  const save = () => {
    const [client] = findMatchingClients({ email, phone: body.phone });
    const now = db.nowSql();
    const { lastInsertRowid } = db.insert("leads", {
      contact_name: contactName,
      organisation: organisation === "-" ? "" : organisation,
      phone: text(body.phone),
      email,
      source: text(body.source) || "Website",
      status: text(body.status) || "New Lead",
      pipeline: text(body.pipeline),
      service: text(body.service),
      requirements: text(body.requirements),
      lead_date: /^\d{4}-\d{2}-\d{2}$/.test(leadDate) ? leadDate : getIstParts().dateStr,
      next_action: text(body.nextAction),
      assignee: text(body.assignee),
      assignee_user_id: findAssignee(body.assignee),
      notes: "",
      address: "",
      state: "",
      gstin: "",
      client_id: client ? client.id : null,
      updated_at: now
    });
    recordAudit(null, "LEAD_RECEIVED", "lead", lastInsertRowid, contactName);
    return lastInsertRowid;
  };

  try {
    const id = await saveWithRetry(db, save);
    broadcastEvent("lead_updated", { leadId: id }, (user) => user.role === "ADMIN");
    res.status(201).json({ success: true, id: String(id) });
  } catch (err) {
    console.error("Website lead could not be saved:", err.message);
    res.status(503).json({ error: "The lead could not be saved. Please try again." });
  }
});

router.post("/notifications", async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const title = text(body.title);
  if (!title) return res.status(400).json({ error: "title is required." });
  try {
    await saveWithRetry(db, () => {
      for (const admin of db.all("users", (u) => u.role === "ADMIN" && Number(u.is_active) === 1)) {
        // The "lead" category opens the Leads page when clicked; the sent link is not trusted.
        createNotification(admin.id, title, text(body.body), "lead");
      }
    });
    broadcastEvent("notification_added", {}, (user) => user.role === "ADMIN");
    res.status(201).json({ success: true });
  } catch (err) {
    console.error("Website notification could not be saved:", err.message);
    res.status(503).json({ error: "The notification could not be saved." });
  }
});

router.use((req, res) => res.status(404).json({ error: "Not found." }));

module.exports = { router, requireWebsiteKey };
