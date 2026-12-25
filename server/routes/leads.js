// Leads and company settings for the admin portal (mounted under /api/admin).
const express = require("express");
const { db, recordAudit } = require("../db");
const { getIstParts } = require("../attendancePolicy");
const { broadcastEvent } = require("../events");
const {
  text,
  getCompanySettings,
  saveCompanySettings,
  findMatchingClients,
  linkLeadToClient,
  ensureClientForLead
} = require("../customers");
const { getNextQuotationNumber, setNextQuotationNumber, resetSavedFormDefaults } = require("../billingNumbers");

const router = express.Router();
const LEAD_STATUSES = ["New Lead", "Contacted", "Qualified", "Quotation Sent", "Won", "Lost"];
const LEAD_FIELDS = {
  contactName: "contact_name",
  organisation: "organisation",
  phone: "phone",
  email: "email",
  status: "status",
  service: "service",
  requirements: "requirements",
  nextAction: "next_action",
  notes: "notes",
  address: "address",
  state: "state",
  gstin: "gstin"
};

function leadPatch(body) {
  const patch = {};
  for (const [key, column] of Object.entries(LEAD_FIELDS)) {
    if (body[key] !== undefined) patch[column] = text(body[key]);
  }
  if (body.assigneeUserId !== undefined) {
    const user = body.assigneeUserId ? db.getById("users", Number(body.assigneeUserId)) : null;
    patch.assignee_user_id = user && user.role !== "CLIENT" ? user.id : null;
  }
  return patch;
}

function validateLead(lead) {
  if (!lead.contact_name) return "Lead name is required.";
  if (!lead.email && !lead.phone) return "Enter an email or a phone number.";
  return null;
}

const leadUpdated = (leadId) => broadcastEvent("lead_updated", { leadId }, (user) => user.role === "ADMIN");

function withLead(handler) {
  return (req, res) => {
    const lead = db.getById("leads", Number(req.params.id));
    if (!lead) return res.status(404).json({ error: "Lead not found." });
    return handler(req, res, lead);
  };
}

router.get("/leads", (req, res) => {
  const users = new Map(db.all("users").map((u) => [u.id, u]));
  res.json({
    leads: db
      .all("leads")
      .sort((a, b) => b.id - a.id)
      .map((l) => ({ ...l, assignee_name: users.get(l.assignee_user_id)?.full_name || "" })),
    statuses: LEAD_STATUSES,
    assignees: db
      .all("users", (u) => u.role !== "CLIENT" && Number(u.is_active) === 1)
      .map((u) => ({ id: u.id, name: u.full_name }))
  });
});

router.post("/leads", (req, res) => {
  const lead = {
    contact_name: "",
    organisation: "",
    phone: "",
    email: "",
    source: "Manual",
    status: "New Lead",
    pipeline: "Sales Pipeline",
    service: "",
    requirements: "",
    lead_date: getIstParts().dateStr,
    next_action: "Follow-up",
    assignee: "",
    assignee_user_id: null,
    notes: "",
    address: "",
    state: "",
    gstin: "",
    client_id: null,
    updated_at: db.nowSql(),
    ...leadPatch(req.body || {})
  };
  const error = validateLead(lead);
  if (error) return res.status(400).json({ error });
  const [client] = findMatchingClients(lead);
  if (client) lead.client_id = client.id;
  const { lastInsertRowid } = db.insert("leads", lead);
  recordAudit(req.user, "LEAD_CREATED", "lead", lastInsertRowid, lead.contact_name);
  leadUpdated(lastInsertRowid);
  res.status(201).json({ ok: true, id: lastInsertRowid });
});

router.put(
  "/leads/:id",
  withLead((req, res, lead) => {
    const patch = leadPatch(req.body || {});
    const error = validateLead({ ...lead, ...patch });
    if (error) return res.status(400).json({ error });
    db.updateById("leads", lead.id, { ...patch, updated_at: db.nowSql() });
    const updated = db.getById("leads", lead.id);
    const client = updated.client_id ? db.getById("clients", updated.client_id) : null;
    if (client) linkLeadToClient(updated, client);
    recordAudit(req.user, "LEAD_UPDATED", "lead", lead.id, updated.contact_name);
    leadUpdated(lead.id);
    res.json({ ok: true });
  })
);

router.delete(
  "/leads/:id",
  withLead((req, res, lead) => {
    db.removeById("leads", lead.id);
    recordAudit(req.user, "LEAD_DELETED", "lead", lead.id, lead.contact_name);
    leadUpdated(lead.id);
    res.json({ ok: true });
  })
);

// Without a choice, an existing match is reported instead of creating a duplicate client.
router.post(
  "/leads/:id/client",
  withLead((req, res, lead) => {
    const { clientId } = req.body || {};
    if (clientId) {
      const client = db.getById("clients", Number(clientId));
      if (!client) return res.status(404).json({ error: "Client not found." });
      linkLeadToClient(lead, client);
      recordAudit(req.user, "LEAD_LINKED", "lead", lead.id, `${lead.contact_name} -> ${client.client_code}`);
      leadUpdated(lead.id);
      return res.json({ ok: true, clientId: client.id, created: false });
    }
    if (!lead.client_id) {
      const matches = findMatchingClients(lead);
      if (matches.length > 0) {
        return res.json({
          ok: true,
          matches: matches.map((c) => ({
            id: c.id,
            client_code: c.client_code,
            client_name: c.client_name,
            company_name: c.company_name,
            phone: c.phone,
            email: c.email
          }))
        });
      }
    }
    const { client, created } = ensureClientForLead(req.user, lead);
    leadUpdated(lead.id);
    res.status(created ? 201 : 200).json({ ok: true, clientId: client.id, created });
  })
);

router.get("/company", (req, res) => {
  res.json({ company: { ...getCompanySettings(), nextQuotationNumber: getNextQuotationNumber() } });
});

const LOGO_RE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/;

router.put("/company", (req, res) => {
  const body = req.body || {};
  const gstRate = Number(body.gstRate);
  if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 100) {
    return res.status(400).json({ error: "Default GST rate must be between 0 and 100." });
  }
  const logo = text(body.logo);
  if (logo && (!LOGO_RE.test(logo) || logo.length > 700000)) {
    return res.status(400).json({ error: "The logo must be a PNG or JPG image under 500 KB." });
  }
  const nextNumber = text(body.nextQuotationNumber);
  if (nextNumber && nextNumber !== getNextQuotationNumber()) {
    const error = setNextQuotationNumber(nextNumber);
    if (error) return res.status(400).json({ error });
  }
  const bank = body.bank || {};
  saveCompanySettings({
    name: text(body.name),
    phone: text(body.phone),
    email: text(body.email),
    address: text(body.address),
    state: text(body.state),
    gstin: text(body.gstin).toUpperCase(),
    bank: {
      accountName: text(bank.accountName),
      accountNo: text(bank.accountNo),
      bankName: text(bank.bankName),
      ifsc: text(bank.ifsc)
    },
    gstRate,
    terms: (Array.isArray(body.terms) ? body.terms : []).map(text).filter(Boolean),
    logo
  });
  resetSavedFormDefaults();
  recordAudit(req.user, "COMPANY_SETTINGS_UPDATED", "settings", "company", text(body.name));
  res.json({ ok: true });
});

module.exports = router;
