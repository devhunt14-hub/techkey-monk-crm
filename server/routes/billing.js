const express = require("express");
const crypto = require("crypto");
const { db, createNotification, recordAudit, nextCode } = require("../db");
const { requireAuth, requireRole, hashPassword } = require("../security");
const { buildPdfBuffer, buildDocxBuffer } = require("../documents");
const { broadcastEvent } = require("../events");

const router = express.Router();
router.use(requireAuth);

function validateBillingNumbers(items, taxRate, discount, cgstRate, sgstRate, gstRate) {
  const list = Array.isArray(items) ? items : [];
  for (const item of list) {
    const qty = Number(item.qty ?? 1);
    const price = Number(item.unitPrice ?? 0);
    if (!Number.isFinite(qty) || qty <= 0) {
      return "Item quantity must be greater than 0.";
    }
    if (!Number.isFinite(price) || price < 0) {
      return "Item unit price cannot be negative.";
    }
  }
  for (const [label, val] of [
    ["Discount", discount ?? 0],
    ["Tax rate", taxRate ?? 0],
    ["CGST rate", cgstRate ?? 0],
    ["SGST rate", sgstRate ?? 0],
    ["GST rate", gstRate ?? 0]
  ]) {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) {
      return `${label} cannot be negative.`;
    }
  }
  return null;
}

function computeTotals(items, taxRate, discount, cgstRate, sgstRate, gstRate) {
  const subtotal = +items
    .reduce((sum, item) => sum + Number(item.qty || 1) * Number(item.unitPrice || 0), 0)
    .toFixed(2);
  const hasSplitTax = cgstRate !== undefined || sgstRate !== undefined || gstRate !== undefined;
  const cgstRateVal = hasSplitTax ? Number(cgstRate || 0) : 0;
  const sgstRateVal = hasSplitTax ? Number(sgstRate || 0) : 0;
  const gstRateVal = hasSplitTax ? Number(gstRate || 0) : Number(taxRate ?? 8);

  const disc = Math.max(0, +Number(discount || 0).toFixed(2));
  const taxableAmount = Math.max(0, +(subtotal - disc).toFixed(2));

  const cgstAmount = +(taxableAmount * (cgstRateVal / 100)).toFixed(2);
  const sgstAmount = +(taxableAmount * (sgstRateVal / 100)).toFixed(2);
  const gstAmount = +(taxableAmount * (gstRateVal / 100)).toFixed(2);
  const rate = +(cgstRateVal + sgstRateVal + gstRateVal).toFixed(2);
  const taxAmount = +(cgstAmount + sgstAmount + gstAmount).toFixed(2);
  const grandTotal = +(taxableAmount + taxAmount).toFixed(2);
  return {
    subtotal,
    taxRate: rate,
    cgstRate: cgstRateVal,
    sgstRate: sgstRateVal,
    gstRate: gstRateVal,
    cgstAmount,
    sgstAmount,
    gstAmount,
    taxAmount,
    discount: disc,
    grandTotal
  };
}

function normalizeTerms(termsList, termsText) {
  if (Array.isArray(termsList)) {
    const cleaned = termsList.map((t) => String(t || "").trim()).filter(Boolean);
    return cleaned;
  }
  if (typeof termsText === "string" && termsText.trim()) {
    return termsText
      .split(/\r?\n/)
      .map((t) => t.trim())
      .filter(Boolean);
  }
  return [];
}

function safeJsonParse(str, fallback) {
  try {
    return str ? JSON.parse(str) : fallback;
  } catch {
    return fallback;
  }
}

// Billing numbers: quotations continue from the last number issued or edited, and
// pro forma / tax invoices reuse the quotation number with only the label changed.
const LAST_NUMBER_KEY = "quotation_last_number";
const DOC_LABEL_RE = /(^|[^A-Za-z])(?:QT|PFI|INV)(?![A-Za-z])/i;
const sameNumber = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();

function withDocLabel(number, label) {
  const text = String(number || "").trim();
  return DOC_LABEL_RE.test(text) ? text.replace(DOC_LABEL_RE, `$1${label}`) : `${label}-${text}`;
}

function incrementNumber(number) {
  const m = String(number).match(/^(.*?)(\d+)(\D*)$/);
  if (!m) return null;
  return `${m[1]}${String(BigInt(m[2]) + 1n).padStart(m[2].length, "0")}${m[3]}`;
}

function invoiceNumberTaken(number, exceptId = null) {
  return Boolean(db.find("invoices", (i) => i.id !== exceptId && sameNumber(i.invoice_number, number)));
}

function nextQuotationNumber(isTaken = () => false) {
  const latest = db.all("quotations").reduce((a, b) => (!a || b.id > a.id ? b : a), null);
  let next = incrementNumber(db.getSetting(LAST_NUMBER_KEY) || (latest && latest.quotation_number) || "");
  if (!next) next = nextCode("TKM-QT-2026", "quotations");
  while (db.find("quotations", (q) => sameNumber(q.quotation_number, next)) || isTaken(next)) {
    next = incrementNumber(next);
  }
  return next;
}

// Older documents may already hold the matching number; then "-2", "-3"... is added.
function invoiceNumberFrom(sourceNumber, label, exceptId = null) {
  const base = withDocLabel(sourceNumber, label);
  let number = base;
  for (let i = 2; invoiceNumberTaken(number, exceptId); i += 1) number = `${base}-${i}`;
  return number;
}

// An invoice without a quotation uses up a number, so no later quotation can clash with it.
function standaloneInvoiceNumber(label) {
  const number = nextQuotationNumber((n) =>
    ["PFI", "INV"].some((l) => invoiceNumberTaken(withDocLabel(n, l)))
  );
  db.setSetting(LAST_NUMBER_KEY, number);
  return withDocLabel(number, label);
}

function renumberLinkedInvoices(quotationId, quotationNumber) {
  for (const inv of db.all("invoices", (i) => i.quotation_id === quotationId)) {
    const label = inv.invoice_type === "PROFORMA" ? "PFI" : "INV";
    const number = invoiceNumberFrom(quotationNumber, label, inv.id);
    if (number === inv.invoice_number) continue;
    db.updateById("invoices", inv.id, { invoice_number: number, updated_at: db.nowSql() });
    for (const pf of db.all("invoices", (i) => i.quotation_id === quotationId && i.invoice_type === "PROFORMA")) {
      if (db.getSetting(proformaFinalKey(pf.id)) === inv.invoice_number) {
        db.setSetting(proformaFinalKey(pf.id), number);
      }
    }
  }
}

// Quotation form details the admin saved without issuing a quotation yet.
const QUOTATION_FORM_KEY = "quotation_form_saved";
const QUOTATION_FORM_FIELDS = [
  "quotationNumber",
  "clientId",
  "quotationDate",
  "validityDate",
  "fromAddress",
  "billTo",
  "items",
  "planB",
  "cgstRate",
  "sgstRate",
  "gstRate",
  "discount",
  "termsList",
  "bankDetails"
];
// Kept after a quotation is generated, so they need not be typed again.
const REUSABLE_FORM_FIELDS = ["fromAddress", "termsList", "bankDetails", "cgstRate", "sgstRate", "gstRate"];

function pickFields(source, fields) {
  return Object.fromEntries(fields.filter((k) => source[k] !== undefined).map((k) => [k, source[k]]));
}

function getSavedQuotationForm() {
  const saved = safeJsonParse(db.getSetting(QUOTATION_FORM_KEY), {});
  return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
}

// Pro forma and tax invoices made from a quotation always show that quotation's terms.
function syncTermsToInvoices(quotationId, terms) {
  const termsJson = JSON.stringify(terms);
  const outdated = db.all(
    "invoices",
    (i) => i.quotation_id === quotationId && (i.terms_json || "[]") !== termsJson
  );
  for (const inv of outdated) {
    db.updateById("invoices", inv.id, { terms_json: termsJson, updated_at: db.nowSql() });
  }
  return outdated.length;
}

const proformaFinalKey = (proformaId) => `proforma_final:${proformaId}`;

function findFinalForProforma(proforma) {
  const linkedNumber = db.getSetting(proformaFinalKey(proforma.id));
  return db.find(
    "invoices",
    (i) =>
      i.invoice_type === "FINAL" &&
      ((proforma.quotation_id && i.quotation_id === proforma.quotation_id) ||
        (linkedNumber && i.invoice_number === linkedNumber) ||
        i.notes === `Final Tax Invoice converted from ${proforma.invoice_number}`)
  );
}

router.put("/quotation-form", requireRole("ADMIN"), (req, res) => {
  const incoming = pickFields(req.body || {}, QUOTATION_FORM_FIELDS);
  if (incoming.termsList !== undefined) incoming.termsList = normalizeTerms(incoming.termsList);
  const saved = { ...getSavedQuotationForm(), ...incoming };
  db.setSetting(QUOTATION_FORM_KEY, JSON.stringify(saved));
  res.json({ ok: true, savedQuotationForm: saved });
});

router.put("/quotations/:id/terms", requireRole("ADMIN"), (req, res) => {
  const quotation = db.getById("quotations", Number(req.params.id));
  if (!quotation) return res.status(404).json({ error: "Quotation not found" });
  const terms = normalizeTerms((req.body || {}).termsList);
  db.updateById("quotations", quotation.id, {
    terms: terms.join("\n"),
    terms_json: JSON.stringify(terms),
    updated_at: db.nowSql()
  });
  const updatedInvoices = syncTermsToInvoices(quotation.id, terms);
  recordAudit(req.user, "QUOTATION_UPDATED", "quotation", quotation.id, `${quotation.quotation_number} terms`);
  broadcastEvent("billing_updated", { quotationId: quotation.id });
  res.json({ ok: true, updatedInvoices });
});

router.get("/quotations", requireRole("ADMIN", "CLIENT"), (req, res) => {
  const clientMap = new Map(db.all("clients").map((c) => [c.id, c]));
  const rows = db
    .all("quotations", (q) =>
      req.user.role === "CLIENT"
        ? q.client_id === req.user.clientId && q.status !== "Draft"
        : true
    )
    .sort((a, b) => b.id - a.id)
    .map((q) => {
      const c = q.client_id ? clientMap.get(q.client_id) : null;
      const billTo = safeJsonParse(q.bill_to_json, {});
      return {
        ...q,
        client_name: c ? c.client_name || billTo.clientName || c.company_name || "General / No Client" : billTo.clientName || "General / No Client",
        company_name: c ? c.company_name || billTo.companyName || c.client_name || "Standalone Quotation" : billTo.companyName || billTo.clientName || "Standalone Quotation",
        client_code: c ? c.client_code : "STANDALONE",
        client_address: (billTo.address || (c && c.address) || "").trim()
      };
    });
  res.json({
    quotations: rows,
    nextQuotationNumber: req.user.role === "ADMIN" ? nextQuotationNumber() : undefined,
    savedQuotationForm: req.user.role === "ADMIN" ? getSavedQuotationForm() : undefined
  });
});

router.get("/invoices", requireRole("ADMIN", "CLIENT"), (req, res) => {
  const clientMap = new Map(db.all("clients").map((c) => [c.id, c]));
  const rows = db
    .all("invoices", (i) => (req.user.role === "CLIENT" ? i.client_id === req.user.clientId : true))
    .sort((a, b) => b.id - a.id)
    .map((i) => {
      const c = i.client_id ? clientMap.get(i.client_id) : null;
      const billTo = safeJsonParse(i.bill_to_json, {});
      return {
        ...i,
        client_name: c ? c.client_name : billTo.clientName || "General / No Client",
        company_name: c ? c.company_name : billTo.companyName || billTo.clientName || "Standalone Invoice",
        client_code: c ? c.client_code : "STANDALONE"
      };
    });
  res.json({ invoices: rows });
});

router.post("/quotations", requireRole("ADMIN"), (req, res) => {
  const {
    quotationNumber,
    clientId,
    quotationDate,
    validityDate,
    fromAddress,
    billTo,
    items,
    taxRate,
    cgstRate,
    sgstRate,
    gstRate,
    discount,
    terms,
    termsList,
    bankDetails,
    planB
  } = req.body || {};

  const safeItems = Array.isArray(items) ? items : [];
  const numErr = validateBillingNumbers(safeItems, taxRate, discount, cgstRate, sgstRate, gstRate);
  if (numErr) return res.status(400).json({ error: numErr });
  const hasClient = clientId !== undefined && clientId !== null && clientId !== "";
  let client = hasClient ? db.getById("clients", Number(clientId)) : null;
  if (hasClient && !client) return res.status(404).json({ error: "Client not found." });

  let autoCreatedClient = null;
  if (!client) {
    const cleanBillClientName = String((billTo && billTo.clientName) || "").trim();
    const cleanBillCompanyName = String((billTo && billTo.companyName) || "").trim();
    const cleanBillPhone = String((billTo && billTo.phone) || "").trim();
    const cleanBillEmail = String((billTo && billTo.email) || "").trim().toLowerCase();
    const cleanBillAddress = String((billTo && billTo.address) || "").trim();
    const hasBillToInfo = Boolean(
      cleanBillClientName || cleanBillCompanyName || cleanBillPhone || cleanBillEmail || cleanBillAddress
    );

    if (hasBillToInfo) {
      const normalizePhone = (val) => String(val || "").replace(/\D+/g, "");
      const normPhone = normalizePhone(cleanBillPhone);
      const existingClients = db.all("clients");
      client =
        (cleanBillEmail &&
          existingClients.find((c) => String(c.email || "").trim().toLowerCase() === cleanBillEmail)) ||
        (cleanBillCompanyName &&
          normPhone &&
          existingClients.find(
            (c) =>
              String(c.company_name || "").trim().toLowerCase() === cleanBillCompanyName.toLowerCase() &&
              normalizePhone(c.phone) === normPhone
          )) ||
        (cleanBillCompanyName &&
          !cleanBillPhone &&
          !cleanBillEmail &&
          existingClients.find(
            (c) => String(c.company_name || "").trim().toLowerCase() === cleanBillCompanyName.toLowerCase()
          )) ||
        null;

      if (!client) {
        const clientCode = nextCode("TKM-CL", "clients");
        const fallbackSlug = `${clientCode.toLowerCase().replace(/[^a-z0-9]/g, "")}_${crypto.randomBytes(2).toString("hex")}`;
        const finalUsername = `client_${fallbackSlug}`;
        const emailTaken =
          cleanBillEmail &&
          db.find("users", (u) => String(u.email || "").trim().toLowerCase() === cleanBillEmail);
        const userEmail = cleanBillEmail && !emailTaken ? cleanBillEmail : `${finalUsername}@no-email.local`;
        const finalPassword = crypto.randomBytes(16).toString("hex");
        const servicesStr = Array.from(
          new Set(safeItems.map((it) => String((it && it.name) || "").trim()).filter(Boolean))
        ).join(", ");

        let createdUserId = null;
        try {
          const userRes = db.insert("users", {
            username: finalUsername,
            email: userEmail,
            password_hash: hashPassword(finalPassword),
            role: "CLIENT",
            full_name: cleanBillClientName || cleanBillCompanyName || clientCode,
            is_active: 1
          });
          createdUserId = userRes.lastInsertRowid;

          const cRes = db.insert("clients", {
            user_id: createdUserId,
            client_code: clientCode,
            client_name: cleanBillClientName,
            company_name: cleanBillCompanyName || cleanBillClientName,
            phone: cleanBillPhone,
            phone_2: "",
            email: cleanBillEmail,
            address: cleanBillAddress,
            services: servicesStr,
            photo_url: "",
            assigned_employee_id: null
          });

          client = db.getById("clients", cRes.lastInsertRowid);
          autoCreatedClient = { id: client.id, clientCode: client.client_code };
          recordAudit(
            req.user,
            "CLIENT_ONBOARDED",
            "client",
            client.id,
            `${client.company_name || client.client_name || clientCode} (${clientCode}) [from quotation]`
          );
          broadcastEvent("client_updated", {
            clientId: client.id,
            summary: `New client added from quotation: ${client.company_name || client.client_name || clientCode}`
          });
        } catch (err) {
          if (createdUserId) db.removeById("users", createdUserId);
          return res.status(400).json({ error: `Failed to create client from quotation: ${err.message}` });
        }
      }
    }
  }

  const totals = computeTotals(safeItems, taxRate, discount, cgstRate, sgstRate, gstRate);
  const customQNum =
    quotationNumber !== undefined && quotationNumber !== null ? String(quotationNumber).trim() : "";
  if (customQNum) {
    if (customQNum.length > 80 || /[\r\n]/.test(customQNum)) {
      return res.status(400).json({ error: "Invalid quotation number." });
    }
    const dup = db.find(
      "quotations",
      (x) => String(x.quotation_number || "").trim().toLowerCase() === customQNum.toLowerCase()
    );
    if (dup) {
      return res.status(400).json({ error: `Quotation number "${customQNum}" already exists.` });
    }
  }
  const qNum = customQNum || nextQuotationNumber();
  const qDate = quotationDate || new Date().toISOString().slice(0, 10);
  const vDate = validityDate || new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString().slice(0, 10);
  const now = db.nowSql();
  const normalizedTerms = normalizeTerms(termsList, terms);

  let planBJson = JSON.stringify({ enabled: false, items: [] });
  if (planB && planB.enabled && Array.isArray(planB.items) && planB.items.length > 0) {
    const pbErr = validateBillingNumbers(planB.items, taxRate, planB.discount ?? discount, cgstRate, sgstRate, gstRate);
    if (pbErr) return res.status(400).json({ error: `Plan B: ${pbErr}` });
    const pbTotals = computeTotals(planB.items, taxRate, planB.discount ?? discount, cgstRate, sgstRate, gstRate);
    planBJson = JSON.stringify({
      enabled: true,
      items: planB.items,
      ...pbTotals
    });
  }

  const result = db.insert("quotations", {
    quotation_number: qNum,
    client_id: client ? client.id : null,
    created_by_user_id: req.user.id,
    quotation_date: qDate,
    validity_date: vDate,
    from_address_json: JSON.stringify(fromAddress || {}),
    bill_to_json: JSON.stringify(billTo || {}),
    items_json: JSON.stringify(safeItems),
    plan_b_json: planBJson,
    subtotal: totals.subtotal,
    tax_rate: totals.taxRate,
    cgst_rate: totals.cgstRate,
    sgst_rate: totals.sgstRate,
    gst_rate: totals.gstRate,
    cgst_amount: totals.cgstAmount,
    sgst_amount: totals.sgstAmount,
    gst_amount: totals.gstAmount,
    tax_amount: totals.taxAmount,
    discount: totals.discount,
    grand_total: totals.grandTotal,
    terms: normalizedTerms.join("\n"),
    terms_json: JSON.stringify(normalizedTerms),
    bank_details_json: JSON.stringify(bankDetails || {}),
    status: "Sent",
    admin_verified: 0,
    updated_at: now
  });

  if (client && !autoCreatedClient) {
    createNotification(
      client.user_id,
      "New Quotation Received",
      `Quotation ${qNum} for ₹${totals.grandTotal.toLocaleString("en-IN")} is ready for review.`,
      "billing"
    );
  }
  db.setSetting(LAST_NUMBER_KEY, qNum);
  const savedForm = getSavedQuotationForm();
  if (Object.keys(savedForm).length > 0) {
    db.setSetting(QUOTATION_FORM_KEY, JSON.stringify(pickFields(savedForm, REUSABLE_FORM_FIELDS)));
  }
  recordAudit(req.user, "QUOTATION_CREATED", "quotation", result.lastInsertRowid, qNum);
  broadcastEvent("billing_updated", { quotationId: result.lastInsertRowid });

  res.status(201).json({
    ok: true,
    id: result.lastInsertRowid,
    quotationNumber: qNum,
    ...(autoCreatedClient ? { autoCreatedClient } : {})
  });
});

router.put("/quotations/:id", requireRole("ADMIN"), (req, res) => {
  const quotation = db.getById("quotations", Number(req.params.id));
  if (!quotation) return res.status(404).json({ error: "Quotation not found" });
  if (quotation.status === "Accepted" && req.user.role !== "ADMIN") {
    return res.status(400).json({ error: "Accepted quotations cannot be edited by employees." });
  }

  const {
    quotationNumber,
    clientId,
    quotationDate,
    validityDate,
    fromAddress,
    billTo,
    items,
    taxRate,
    cgstRate,
    sgstRate,
    gstRate,
    discount,
    terms,
    termsList,
    bankDetails,
    status,
    planB
  } = req.body || {};
  const nextItems = Array.isArray(items) && items.length > 0 ? items : JSON.parse(quotation.items_json);
  const hasSplitTax = cgstRate !== undefined || sgstRate !== undefined || gstRate !== undefined;
  const totals = computeTotals(
    nextItems,
    taxRate ?? quotation.tax_rate,
    discount ?? quotation.discount,
    hasSplitTax ? cgstRate : quotation.cgst_rate,
    hasSplitTax ? sgstRate : quotation.sgst_rate,
    hasSplitTax ? gstRate : quotation.gst_rate
  );
  const nextStatus = status && status !== "Draft" ? status : quotation.status;
  let nextQNum = quotation.quotation_number;
  if (quotationNumber !== undefined && quotationNumber !== null) {
    const trimmedQNum = String(quotationNumber).trim();
    if (trimmedQNum) {
      if (trimmedQNum.length > 80 || /[\r\n]/.test(trimmedQNum)) {
        return res.status(400).json({ error: "Invalid quotation number." });
      }
      if (trimmedQNum.toLowerCase() !== String(quotation.quotation_number || "").trim().toLowerCase()) {
        const conflict = db.find(
          "quotations",
          (x) =>
            x.id !== quotation.id &&
            String(x.quotation_number || "").trim().toLowerCase() === trimmedQNum.toLowerCase()
        );
        if (conflict) {
          return res.status(400).json({ error: `Quotation number "${trimmedQNum}" already exists.` });
        }
      }
      nextQNum = trimmedQNum;
    }
  }
  const nextClientId =
    clientId === undefined ? quotation.client_id : clientId === "" || clientId === null ? null : Number(clientId);
  const normalizedTerms =
    termsList !== undefined || terms !== undefined
      ? normalizeTerms(termsList, terms)
      : safeJsonParse(quotation.terms_json, normalizeTerms(null, quotation.terms));

  let nextPlanBJson = quotation.plan_b_json || JSON.stringify({ enabled: false, items: [] });
  if (planB !== undefined) {
    if (planB && planB.enabled && Array.isArray(planB.items) && planB.items.length > 0) {
      const pbErr = validateBillingNumbers(
        planB.items,
        taxRate ?? quotation.tax_rate,
        planB.discount ?? discount ?? quotation.discount,
        hasSplitTax ? cgstRate : quotation.cgst_rate,
        hasSplitTax ? sgstRate : quotation.sgst_rate,
        hasSplitTax ? gstRate : quotation.gst_rate
      );
      if (pbErr) return res.status(400).json({ error: `Plan B: ${pbErr}` });
      const pbTotals = computeTotals(
        planB.items,
        taxRate ?? quotation.tax_rate,
        planB.discount ?? discount ?? quotation.discount,
        hasSplitTax ? cgstRate : quotation.cgst_rate,
        hasSplitTax ? sgstRate : quotation.sgst_rate,
        hasSplitTax ? gstRate : quotation.gst_rate
      );
      nextPlanBJson = JSON.stringify({
        enabled: true,
        items: planB.items,
        ...pbTotals
      });
    } else {
      nextPlanBJson = JSON.stringify({ enabled: false, items: [] });
    }
  }

  const previousStatus = quotation.status;
  db.updateById("quotations", quotation.id, {
    quotation_number: nextQNum,
    client_id: nextClientId,
    quotation_date: quotationDate ?? quotation.quotation_date,
    validity_date: validityDate ?? quotation.validity_date,
    from_address_json: fromAddress !== undefined ? JSON.stringify(fromAddress || {}) : quotation.from_address_json || "{}",
    bill_to_json: billTo !== undefined ? JSON.stringify(billTo || {}) : quotation.bill_to_json || "{}",
    items_json: JSON.stringify(nextItems),
    plan_b_json: nextPlanBJson,
    subtotal: totals.subtotal,
    tax_rate: totals.taxRate,
    cgst_rate: totals.cgstRate,
    sgst_rate: totals.sgstRate,
    gst_rate: totals.gstRate,
    cgst_amount: totals.cgstAmount,
    sgst_amount: totals.sgstAmount,
    gst_amount: totals.gstAmount,
    tax_amount: totals.taxAmount,
    discount: totals.discount,
    grand_total: totals.grandTotal,
    terms: normalizedTerms.join("\n"),
    terms_json: JSON.stringify(normalizedTerms),
    bank_details_json: bankDetails !== undefined ? JSON.stringify(bankDetails || {}) : quotation.bank_details_json || "{}",
    status: nextStatus,
    updated_at: db.nowSql()
  });

  if (nextQNum !== quotation.quotation_number) {
    db.setSetting(LAST_NUMBER_KEY, nextQNum);
    renumberLinkedInvoices(quotation.id, nextQNum);
  }
  if (termsList !== undefined || terms !== undefined) syncTermsToInvoices(quotation.id, normalizedTerms);

  if (nextStatus === "Sent" && previousStatus !== "Sent" && nextClientId) {
    const client = db.getById("clients", nextClientId);
    if (client) {
      createNotification(
        client.user_id,
        "Quotation Sent",
        `Quotation ${quotation.quotation_number} has been sent to your portal.`,
        "billing"
      );
    }
  }

  recordAudit(req.user, "QUOTATION_UPDATED", "quotation", quotation.id, `${nextQNum} -> ${nextStatus}`);
  broadcastEvent("billing_updated", { quotationId: quotation.id });
  res.json({ ok: true });
});

router.delete("/quotations/:id", requireRole("ADMIN"), (req, res) => {
  const quotation = db.getById("quotations", Number(req.params.id));
  if (!quotation) return res.status(404).json({ error: "Quotation not found" });

  db.removeById("quotations", quotation.id);
  recordAudit(req.user, "QUOTATION_DELETED", "quotation", quotation.id, quotation.quotation_number);
  broadcastEvent("billing_updated", { quotationId: quotation.id });
  res.json({ ok: true });
});

router.post("/quotations/:id/convert-proforma", requireRole("ADMIN"), (req, res) => {
  const quotation = db.getById("quotations", Number(req.params.id));
  if (!quotation) return res.status(404).json({ error: "Quotation not found" });

  const existing = db.find(
    "invoices",
    (i) => i.invoice_type === "PROFORMA" && i.quotation_id === quotation.id
  );
  if (existing) {
    return res.status(409).json({
      error: `Pro Forma Invoice ${existing.invoice_number} already exists for ${quotation.quotation_number}.`
    });
  }

  const { hsnCode } = req.body || {};
  const trimmedHsn = String(hsnCode || "").trim();

  db.updateById("quotations", quotation.id, {
    admin_verified: 1,
    updated_at: db.nowSql()
  });

  const invNum = invoiceNumberFrom(quotation.quotation_number, "PFI");
  const today = new Date().toISOString().slice(0, 10);
  const due = new Date(Date.now() + 1000 * 60 * 60 * 24 * 14).toISOString().slice(0, 10);
  const now = db.nowSql();

  const invRes = db.insert("invoices", {
    invoice_number: invNum,
    quotation_id: quotation.id,
    client_id: quotation.client_id,
    invoice_type: "PROFORMA",
    invoice_date: today,
    due_date: due,
    hsn_code: trimmedHsn,
    from_address_json: quotation.from_address_json || "{}",
    bill_to_json: quotation.bill_to_json || "{}",
    items_json: quotation.items_json,
    subtotal: quotation.subtotal,
    tax_rate: quotation.tax_rate,
    cgst_rate: quotation.cgst_rate || 0,
    sgst_rate: quotation.sgst_rate || 0,
    gst_rate: quotation.gst_rate || 0,
    cgst_amount: quotation.cgst_amount || 0,
    sgst_amount: quotation.sgst_amount || 0,
    gst_amount: quotation.gst_amount || 0,
    tax_amount: quotation.tax_amount,
    discount: quotation.discount,
    grand_total: quotation.grand_total,
    paid_amount: 0,
    status: "Pending Payment",
    notes: quotation.terms || `Generated from Quotation ${quotation.quotation_number}`,
    terms_json: quotation.terms_json || "[]",
    bank_details_json: quotation.bank_details_json || "{}",
    updated_at: now
  });

  const client = quotation.client_id ? db.getById("clients", quotation.client_id) : null;
  if (client) {
    createNotification(
      client.user_id,
      "Pro Forma Invoice Generated",
      `Pro Forma Invoice ${invNum} is now available in your portal.`,
      "billing"
    );
  }

  recordAudit(req.user, "PROFORMA_GENERATED", "invoice", invRes.lastInsertRowid, `${invNum} from ${quotation.quotation_number}`);
  broadcastEvent("billing_updated", { invoiceId: invRes.lastInsertRowid });

  res.status(201).json({ ok: true, invoiceId: invRes.lastInsertRowid, invoiceNumber: invNum });
});

router.post("/invoices/:id/convert-final", requireRole("ADMIN"), (req, res) => {
  const proforma = db.getById("invoices", Number(req.params.id));
  if (!proforma) return res.status(404).json({ error: "Invoice not found" });
  if (proforma.invoice_type !== "PROFORMA") {
    return res.status(400).json({ error: "Only Pro Forma Invoices can be converted to Final Tax Invoices." });
  }

  const existing = findFinalForProforma(proforma);
  if (existing) {
    return res.status(409).json({
      error: `Invoice ${existing.invoice_number} already exists for ${proforma.invoice_number}.`
    });
  }

  const { paidAmount, paymentNotes } = req.body || {};
  const parsedPaid =
    paidAmount === undefined || paidAmount === null || paidAmount === "" ? 0 : Number(paidAmount);
  if (Number.isNaN(parsedPaid) || parsedPaid < 0) {
    return res.status(400).json({ error: "Paid Amount must be 0 or greater." });
  }
  const sourceQuotation = proforma.quotation_id ? db.getById("quotations", proforma.quotation_id) : null;
  const finalNum = invoiceNumberFrom(
    sourceQuotation ? sourceQuotation.quotation_number : proforma.invoice_number,
    "INV"
  );
  const today = new Date().toISOString().slice(0, 10);
  const paid = parsedPaid;
  const finalStatus = paid >= proforma.grand_total ? "Paid" : paid > 0 ? "Partially Paid" : "Pending Payment";
  const now = db.nowSql();

  const finalRes = db.insert("invoices", {
    invoice_number: finalNum,
    quotation_id: proforma.quotation_id,
    client_id: proforma.client_id,
    invoice_type: "FINAL",
    invoice_date: today,
    due_date: today,
    hsn_code: proforma.hsn_code || "",
    from_address_json: proforma.from_address_json || "{}",
    bill_to_json: proforma.bill_to_json || "{}",
    items_json: proforma.items_json,
    subtotal: proforma.subtotal,
    tax_rate: proforma.tax_rate,
    cgst_rate: proforma.cgst_rate || 0,
    sgst_rate: proforma.sgst_rate || 0,
    gst_rate: proforma.gst_rate || 0,
    cgst_amount: proforma.cgst_amount || 0,
    sgst_amount: proforma.sgst_amount || 0,
    gst_amount: proforma.gst_amount || 0,
    tax_amount: proforma.tax_amount,
    discount: proforma.discount,
    grand_total: proforma.grand_total,
    paid_amount: paid,
    status: finalStatus,
    notes: paymentNotes || `Final Tax Invoice converted from ${proforma.invoice_number}`,
    terms_json: proforma.terms_json || "[]",
    bank_details_json: proforma.bank_details_json || "{}",
    updated_at: now
  });

  db.setSetting(proformaFinalKey(proforma.id), finalNum);
  db.updateById("invoices", proforma.id, {
    status: finalStatus,
    paid_amount: paid,
    updated_at: now
  });

  const client = proforma.client_id ? db.getById("clients", proforma.client_id) : null;
  if (client) {
    createNotification(
      client.user_id,
      "Final Tax Invoice Issued",
      `Final Tax Invoice ${finalNum} (${finalStatus}) has been issued.`,
      "billing"
    );
  }

  recordAudit(req.user, "FINAL_INVOICE_ISSUED", "invoice", finalRes.lastInsertRowid, finalNum);
  broadcastEvent("billing_updated", { invoiceId: finalRes.lastInsertRowid });

  res.status(201).json({ ok: true, invoiceId: finalRes.lastInsertRowid, invoiceNumber: finalNum });
});

router.post("/invoices", requireRole("ADMIN"), (req, res) => {
  const { clientId, invoiceType, invoiceDate, dueDate, items, taxRate, discount, paidAmount, status, notes } = req.body || {};
  const safeItems = Array.isArray(items) ? items : [];
  const hasClient = clientId !== undefined && clientId !== null && clientId !== "";
  const client = hasClient ? db.getById("clients", Number(clientId)) : null;
  if (hasClient && !client) return res.status(404).json({ error: "Client not found." });

  const type = invoiceType === "PROFORMA" ? "PROFORMA" : "FINAL";
  const invNum = standaloneInvoiceNumber(type === "PROFORMA" ? "PFI" : "INV");
  const totals = computeTotals(safeItems, taxRate, discount);
  const today = invoiceDate || new Date().toISOString().slice(0, 10);
  const due = dueDate || new Date(Date.now() + 1000 * 60 * 60 * 24 * 14).toISOString().slice(0, 10);
  const paid = Number(paidAmount || 0);
  const invStatus = status && status !== "Draft" ? status : (paid >= totals.grandTotal ? "Paid" : "Pending Payment");
  const now = db.nowSql();

  const result = db.insert("invoices", {
    invoice_number: invNum,
    quotation_id: null,
    client_id: client ? client.id : null,
    invoice_type: type,
    invoice_date: today,
    due_date: due,
    items_json: JSON.stringify(safeItems),
    plan_b_json: JSON.stringify({ enabled: false, items: [] }),
    subtotal: totals.subtotal,
    tax_rate: totals.taxRate,
    tax_amount: totals.taxAmount,
    discount: totals.discount,
    grand_total: totals.grandTotal,
    paid_amount: paid,
    status: invStatus,
    notes: notes || "",
    terms_json: JSON.stringify(normalizeTerms(getSavedQuotationForm().termsList)),
    updated_at: now
  });

  if (client) {
    createNotification(client.user_id, "New Invoice Issued", `Invoice ${invNum} (${invStatus}) is available in your portal.`, "billing");
  }
  recordAudit(req.user, "INVOICE_CREATED", "invoice", result.lastInsertRowid, invNum);
  broadcastEvent("billing_updated", { invoiceId: result.lastInsertRowid });
  res.status(201).json({ ok: true, id: result.lastInsertRowid, invoiceNumber: invNum });
});

router.put("/invoices/:id", requireRole("ADMIN"), (req, res) => {
  const inv = db.getById("invoices", Number(req.params.id));
  if (!inv) return res.status(404).json({ error: "Invoice not found." });

  const { items, taxRate, discount, paidAmount, status, dueDate, notes } = req.body || {};
  const nextItems = Array.isArray(items) && items.length > 0 ? items : JSON.parse(inv.items_json);
  const totals = computeTotals(nextItems, taxRate ?? inv.tax_rate, discount ?? inv.discount);
  const nextStatus = status && status !== "Draft" ? status : inv.status;
  const nextPaid = paidAmount !== undefined ? Number(paidAmount) : nextStatus === "Paid" ? totals.grandTotal : inv.paid_amount;

  db.updateById("invoices", inv.id, {
    items_json: JSON.stringify(nextItems),
    subtotal: totals.subtotal,
    tax_rate: totals.taxRate,
    tax_amount: totals.taxAmount,
    discount: totals.discount,
    grand_total: totals.grandTotal,
    paid_amount: nextPaid,
    status: nextStatus,
    due_date: dueDate ?? inv.due_date,
    notes: notes ?? inv.notes,
    updated_at: db.nowSql()
  });

  recordAudit(req.user, "INVOICE_UPDATED", "invoice", inv.id, `${inv.invoice_number} -> ${nextStatus}`);
  broadcastEvent("billing_updated", { invoiceId: inv.id });
  res.json({ ok: true });
});

router.delete("/invoices/:id", requireRole("ADMIN"), (req, res) => {
  const inv = db.getById("invoices", Number(req.params.id));
  if (!inv) return res.status(404).json({ error: "Invoice not found." });

  db.removeById("invoices", inv.id);
  if (db.getSetting(proformaFinalKey(inv.id))) db.setSetting(proformaFinalKey(inv.id), "");
  recordAudit(req.user, "INVOICE_DELETED", "invoice", inv.id, inv.invoice_number);
  broadcastEvent("billing_updated", { invoiceId: inv.id });
  res.json({ ok: true });
});

router.patch("/invoices/:id/status", requireRole("ADMIN"), (req, res) => {
  const { status, paidAmount } = req.body || {};
  const valid = ["Pending Payment", "Partially Paid", "Paid", "Overdue", "Cancelled"];
  if (!valid.includes(status)) return res.status(400).json({ error: "Invalid invoice status" });

  const inv = db.getById("invoices", Number(req.params.id));
  if (!inv) return res.status(404).json({ error: "Invoice not found" });

  const nextPaid = paidAmount !== undefined ? Number(paidAmount) : status === "Paid" ? inv.grand_total : inv.paid_amount;

  db.updateById("invoices", inv.id, {
    status,
    paid_amount: nextPaid,
    updated_at: db.nowSql()
  });

  recordAudit(req.user, "INVOICE_STATUS_UPDATED", "invoice", inv.id, `${inv.invoice_number} -> ${status}`);
  broadcastEvent("billing_updated", { invoiceId: inv.id });
  res.json({ ok: true });
});

function safeFileName(number, fallback) {
  return (
    String(number || "")
      .replace(/[/\\?%*:|"<>]/g, "-")
      .replace(/[^\x20-\x7e]/g, "")
      .trim() || fallback
  );
}

router.get("/quotations/:id/download/:format", requireRole("ADMIN", "CLIENT"), async (req, res) => {
  const format = String(req.params.format).toLowerCase();
  if (!["pdf", "docx"].includes(format)) {
    return res.status(400).json({ error: "Format must be pdf or docx" });
  }

  const quotation = db.getById("quotations", Number(req.params.id));
  if (!quotation) return res.status(404).json({ error: "Quotation not found" });
  if (
    req.user.role === "CLIENT" &&
    (quotation.client_id !== req.user.clientId || quotation.status === "Draft")
  ) {
    return res.status(403).json({ error: "Access denied" });
  }

  const client =
    (quotation.client_id ? db.getById("clients", quotation.client_id) : null) || {
      client_name: "General / Prospective Client",
      client_code: "STANDALONE",
      company_name: "Standalone Quotation",
      address: "",
      phone: "—",
      email: "—"
    };

  const safeDownloadName = safeFileName(quotation.quotation_number, "quotation");

  if (format === "pdf") {
    const buf = await buildPdfBuffer("Quotation", quotation, client);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${safeDownloadName}.pdf"`);
    return res.send(buf);
  }

  const buf = await buildDocxBuffer("Quotation", quotation, client);
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  );
  res.setHeader("Content-Disposition", `attachment; filename="${safeDownloadName}.docx"`);
  res.send(buf);
});

router.get("/invoices/:id/download/:format", requireRole("ADMIN", "CLIENT"), async (req, res) => {
  const format = String(req.params.format).toLowerCase();
  if (!["pdf", "docx"].includes(format)) {
    return res.status(400).json({ error: "Format must be pdf or docx" });
  }

  const invoice = db.getById("invoices", Number(req.params.id));
  if (!invoice) return res.status(404).json({ error: "Invoice not found" });
  if (req.user.role === "CLIENT" && invoice.client_id !== req.user.clientId) {
    return res.status(403).json({ error: "Access denied" });
  }

  const client =
    (invoice.client_id ? db.getById("clients", invoice.client_id) : null) || {
      client_name: "General / Prospective Client",
      client_code: "STANDALONE",
      company_name: "Standalone Invoice",
      address: "",
      phone: "—",
      email: "—"
    };
  const label = invoice.invoice_type === "PROFORMA" ? "Pro Forma Invoice" : "Invoice";

  if (format === "pdf") {
    const buf = await buildPdfBuffer(label, invoice, client);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${safeFileName(invoice.invoice_number, "invoice")}.pdf"`);
    return res.send(buf);
  }

  const buf = await buildDocxBuffer(label, invoice, client);
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  );
  res.setHeader("Content-Disposition", `attachment; filename="${safeFileName(invoice.invoice_number, "invoice")}.docx"`);
  res.send(buf);
});

module.exports = router;
