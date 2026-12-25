const crypto = require("node:crypto");
const { db, nextCode, recordAudit } = require("./db");
const { hashPassword } = require("./security");
const { broadcastEvent } = require("./events");

const COMPANY_SETTINGS_KEY = "company_settings";

// What the CRM already printed before the Settings page existed. Used until settings are saved.
const INITIAL_COMPANY = {
  name: "TECHKEYMONK",
  phone: "9384757474",
  email: "techkeymonk@gmail.com",
  address: "",
  state: "Tamil Nadu",
  gstin: "",
  bank: {
    accountName: "TECH KEY MONK",
    accountNo: "0277073000002388",
    bankName: "South Indian Bank",
    ifsc: "SIBL0000277"
  },
  gstRate: 18,
  terms: [],
  logo: ""
};

const text = (v) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");

function parseJson(raw, fallback) {
  try {
    const val = raw ? JSON.parse(raw) : fallback;
    return val && typeof val === "object" ? val : fallback;
  } catch {
    return fallback;
  }
}

function getCompanySettings() {
  const saved = parseJson(db.getSetting(COMPANY_SETTINGS_KEY), {});
  return { ...INITIAL_COMPANY, ...saved, bank: { ...INITIAL_COMPANY.bank, ...(saved.bank || {}) } };
}

function saveCompanySettings(settings) {
  db.setSetting(COMPANY_SETTINGS_KEY, JSON.stringify(settings));
}

function phoneKey(phone) {
  const digits = text(phone).replace(/\D+/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

const emailKey = (email) => text(email).toLowerCase();

function samePerson(a, b) {
  const email = emailKey(a.email);
  if (email && email === emailKey(b.email)) return true;
  const phones = [phoneKey(a.phone), phoneKey(a.phone_2)].filter(Boolean);
  return phones.some((p) => p === phoneKey(b.phone) || p === phoneKey(b.phone_2));
}

function findMatchingClients(person) {
  return db.all("clients", (c) => samePerson(c, person));
}

// Creates the client record and its portal user, like onboarding from the Clients page.
function createClientRecord(user, person, origin) {
  const clientCode = nextCode("TKM-CL", "clients");
  const slug = clientCode.toLowerCase().replace(/[^a-z0-9]/g, "");
  const username = `client_${slug}_${crypto.randomBytes(2).toString("hex")}`;
  const email = emailKey(person.email);
  const emailTaken = email && db.find("users", (u) => emailKey(u.email) === email);
  const clientName = text(person.clientName);
  const companyName = text(person.companyName) || clientName;
  let userId = null;
  try {
    userId = db.insert("users", {
      username,
      email: email && !emailTaken ? email : `${username}@no-email.local`,
      password_hash: hashPassword(crypto.randomBytes(16).toString("hex")),
      role: "CLIENT",
      full_name: clientName || companyName || clientCode,
      is_active: 1
    }).lastInsertRowid;
    const { lastInsertRowid } = db.insert("clients", {
      user_id: userId,
      client_code: clientCode,
      client_name: clientName,
      company_name: companyName,
      phone: text(person.phone),
      phone_2: "",
      email,
      address: text(person.address),
      state: text(person.state),
      gstin: text(person.gstin),
      services: text(person.services),
      photo_url: "",
      assigned_employee_id: null
    });
    const label = companyName || clientCode;
    recordAudit(user, "CLIENT_ONBOARDED", "client", lastInsertRowid, `${label} (${clientCode}) [from ${origin}]`);
    broadcastEvent("client_updated", { clientId: lastInsertRowid, summary: `New client added from ${origin}: ${label}` });
    return db.getById("clients", lastInsertRowid);
  } catch (err) {
    if (userId) db.removeById("users", userId);
    throw err;
  }
}

// Linking fills billing details that are blank on the client; it never overwrites them.
function linkLeadToClient(lead, client) {
  db.updateById("leads", lead.id, { client_id: client.id, updated_at: db.nowSql() });
  const patch = {};
  for (const field of ["address", "state", "gstin"]) {
    if (!client[field] && lead[field]) patch[field] = lead[field];
  }
  if (Object.keys(patch).length > 0) {
    freezeClientDocuments(client);
    db.updateById("clients", client.id, patch);
  }
  return db.getById("clients", client.id);
}

function ensureClientForLead(user, lead) {
  const linked = lead.client_id ? db.getById("clients", lead.client_id) : null;
  if (linked) return { client: linked, created: false };
  const [match] = findMatchingClients(lead);
  const client =
    match ||
    createClientRecord(
      user,
      {
        clientName: lead.contact_name,
        companyName: lead.organisation,
        phone: lead.phone,
        email: lead.email,
        address: lead.address,
        state: lead.state,
        gstin: lead.gstin,
        services: lead.service
      },
      "lead"
    );
  return { client: linkLeadToClient(lead, client), created: !match };
}

// The customer copy stored on a document. `fixed` marks it complete, so later client
// edits are never read into it.
function billToSnapshot(billTo, client) {
  const given = billTo && typeof billTo === "object" ? billTo : {};
  const c = client || {};
  const pick = (value, fallback) => text(value !== undefined && value !== null ? value : fallback);
  return {
    clientName: pick(given.clientName, c.client_name).replace(/\s*\(TKM-CL-\d+\)$/, ""),
    companyName: pick(given.companyName, c.company_name),
    phone: pick(given.phone, c.phone),
    email: pick(given.email, c.email),
    gst: pick(given.gst, c.gstin),
    state: pick(given.state, c.state),
    address: pick(given.address, c.address),
    fixed: true
  };
}

// Older documents read missing details from the client. Store them before the client changes.
function freezeClientDocuments(client) {
  for (const table of ["quotations", "invoices"]) {
    db.updateWhere(
      table,
      (row) => row.client_id === client.id && !parseJson(row.bill_to_json, {}).fixed,
      (row) => {
        const raw = parseJson(row.bill_to_json, {});
        const filled = Object.fromEntries(Object.entries(raw).filter(([, v]) => text(v)));
        // These documents printed the client's current names, so keep exactly that.
        if (client.client_name) filled.clientName = client.client_name;
        if (client.company_name) filled.companyName = client.company_name;
        const snapshot = billToSnapshot(filled, { ...client, state: "", gstin: "" });
        return { bill_to_json: JSON.stringify(snapshot) };
      }
    );
  }
}

module.exports = {
  text,
  parseJson,
  getCompanySettings,
  saveCompanySettings,
  samePerson,
  findMatchingClients,
  createClientRecord,
  linkLeadToClient,
  ensureClientForLead,
  billToSnapshot,
  freezeClientDocuments
};
