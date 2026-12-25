const express = require("express");
const { db, createNotification, recordAudit } = require("../db");
const { requireAuth, requireRole } = require("../security");
const { buildPdfBuffer, buildDocxBuffer } = require("../documents");
const { broadcastEvent } = require("../events");
const { text, parseJson, getCompanySettings, createClientRecord, ensureClientForLead, billToSnapshot } = require("../customers");
const {
  proformaFinalKey,
  getNextQuotationNumber,
  recordQuotationNumber,
  invoiceNumberFrom,
  standaloneInvoiceNumber,
  renumberLinkedInvoices,
  getSavedQuotationForm,
  saveQuotationForm,
  keepReusableFormFields
} = require("../billingNumbers");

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

// Same state: CGST + SGST. Another state: IGST, stored as the combined rate.
function ratesForState(rates, billToState, fromState) {
  const customer = text(billToState).toLowerCase();
  const company = text(fromState).toLowerCase();
  if (!customer || !company) return rates;
  const split = [rates.cgstRate, rates.sgstRate, rates.gstRate];
  const hasSplit = split.some((r) => r !== undefined);
  const total = hasSplit ? split.reduce((sum, r) => sum + Number(r || 0), 0) : Number(rates.taxRate ?? 0);
  if (customer !== company) return { cgstRate: 0, sgstRate: 0, gstRate: +total.toFixed(2) };
  if (hasSplit && Number(rates.gstRate || 0) === 0) return rates;
  const half = +(total / 2).toFixed(2);
  return { cgstRate: half, sgstRate: +(total - half).toFixed(2), gstRate: 0 };
}

function fromSnapshot(fromAddress) {
  const company = getCompanySettings();
  const base = fromAddress && typeof fromAddress === "object" ? fromAddress : {
    name: company.name,
    phone: company.phone,
    email: company.email,
    gst: company.gstin,
    address: company.address
  };
  return { ...base, state: text(base.state) || company.state };
}

const cleanItems = (items) =>
  (Array.isArray(items) ? items : []).filter((it) => it && typeof it === "object");

// Finds the lead and client a new document belongs to. A lead that is not a client yet becomes one.
function resolveParty(user, { leadId, clientId }) {
  const lead = leadId ? db.getById("leads", Number(leadId)) : null;
  if (leadId && !lead) return { error: "Lead not found." };
  if (clientId) {
    const client = db.getById("clients", Number(clientId));
    return client ? { lead, client } : { error: "Client not found." };
  }
  if (!lead) return { lead: null, client: null };
  const { client, created } = ensureClientForLead(user, lead);
  return { lead, client, created };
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

function findFinalForProforma(proforma) {
  const linkedNumber = db.getSetting(proformaFinalKey(proforma.id));
  return db.find(
    "invoices",
    (i) =>
      i.invoice_type === "FINAL" &&
      (i.source_invoice_id === proforma.id ||
        (proforma.quotation_id && i.quotation_id === proforma.quotation_id) ||
        (linkedNumber && i.invoice_number === linkedNumber) ||
        i.notes === `Final Tax Invoice converted from ${proforma.invoice_number}`)
  );
}

router.put("/quotation-form", requireRole("ADMIN"), (req, res) => {
  const body = { ...(req.body || {}) };
  if (body.termsList !== undefined) body.termsList = normalizeTerms(body.termsList);
  res.json({ ok: true, savedQuotationForm: saveQuotationForm(body) });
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
        ...(billTo.fixed ? { client_name: billTo.clientName || "—", company_name: billTo.companyName || billTo.clientName || "—" } : {
        client_name: c ? c.client_name || billTo.clientName || c.company_name || "General / No Client" : billTo.clientName || "General / No Client",
        company_name: c ? c.company_name || billTo.companyName || c.client_name || "Standalone Quotation" : billTo.companyName || billTo.clientName || "Standalone Quotation"
        }),
        client_code: c ? c.client_code : "STANDALONE",
        client_address: (billTo.address || (!billTo.fixed && c && c.address) || "").trim()
      };
    });
  res.json({
    quotations: rows,
    nextQuotationNumber: req.user.role === "ADMIN" ? getNextQuotationNumber() : undefined,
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
        ...(billTo.fixed ? { client_name: billTo.clientName || "—", company_name: billTo.companyName || billTo.clientName || "—" } : {
        client_name: c ? c.client_name : billTo.clientName || "General / No Client",
        company_name: c ? c.company_name : billTo.companyName || billTo.clientName || "Standalone Invoice"
        }),
        client_code: c ? c.client_code : "STANDALONE"
      };
    });
  res.json({ invoices: rows });
});

router.post("/quotations", requireRole("ADMIN"), (req, res) => {
  const {
    quotationNumber,
    clientId,
    leadId,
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

  const safeItems = cleanItems(items);
  const numErr = validateBillingNumbers(safeItems, taxRate, discount, cgstRate, sgstRate, gstRate);
  if (numErr) return res.status(400).json({ error: numErr });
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
  const party = resolveParty(req.user, { leadId, clientId });
  if (party.error) return res.status(404).json({ error: party.error });
  const lead = party.lead;
  let client = party.client;
  let autoCreatedClient = party.created ? { id: client.id, clientCode: client.client_code } : null;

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
        try {
          client = createClientRecord(
            req.user,
            {
              clientName: cleanBillClientName,
              companyName: cleanBillCompanyName,
              phone: cleanBillPhone,
              email: cleanBillEmail,
              address: cleanBillAddress,
              state: billTo.state,
              gstin: billTo.gst,
              services: Array.from(new Set(safeItems.map((it) => text(it.name)).filter(Boolean))).join(", ")
            },
            "quotation"
          );
          autoCreatedClient = { id: client.id, clientCode: client.client_code };
        } catch (err) {
          return res.status(400).json({ error: `Failed to create client from quotation: ${err.message}` });
        }
      }
    }
  }

  const customer = billToSnapshot(billTo, client);
  const from = fromSnapshot(fromAddress);
  const rates = ratesForState({ taxRate, cgstRate, sgstRate, gstRate }, customer.state, from.state);
  const totalsFor = (list, disc) =>
    computeTotals(list, rates.taxRate, disc, rates.cgstRate, rates.sgstRate, rates.gstRate);
  const totals = totalsFor(safeItems, discount);
  const qNum = customQNum || getNextQuotationNumber();
  const qDate = quotationDate || new Date().toISOString().slice(0, 10);
  const vDate = validityDate || new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString().slice(0, 10);
  const now = db.nowSql();
  const normalizedTerms = normalizeTerms(
    termsList === undefined && terms === undefined ? getCompanySettings().terms : termsList,
    terms
  );

  let planBJson = JSON.stringify({ enabled: false, items: [] });
  if (planB && planB.enabled && Array.isArray(planB.items) && planB.items.length > 0) {
    const pbErr = validateBillingNumbers(planB.items, taxRate, planB.discount ?? discount, cgstRate, sgstRate, gstRate);
    if (pbErr) return res.status(400).json({ error: `Plan B: ${pbErr}` });
    const pbTotals = totalsFor(planB.items, planB.discount ?? discount);
    planBJson = JSON.stringify({
      enabled: true,
      items: planB.items,
      ...pbTotals
    });
  }

  const result = db.insert("quotations", {
    quotation_number: qNum,
    client_id: client ? client.id : null,
    lead_id: lead ? lead.id : null,
    created_by_user_id: req.user.id,
    quotation_date: qDate,
    validity_date: vDate,
    from_address_json: JSON.stringify(from),
    bill_to_json: JSON.stringify(customer),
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
    bank_details_json: JSON.stringify(bankDetails || getCompanySettings().bank),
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
  recordQuotationNumber(qNum);
  keepReusableFormFields();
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
  const nextClientId =
    clientId === undefined ? quotation.client_id : clientId === "" || clientId === null ? null : Number(clientId);
  const nextClient = nextClientId ? db.getById("clients", nextClientId) : null;
  if (nextClientId && !nextClient) return res.status(404).json({ error: "Client not found." });
  const nextBillTo = billTo !== undefined ? billToSnapshot(billTo, nextClient) : parseJson(quotation.bill_to_json, {});
  const nextFrom = fromAddress !== undefined ? fromSnapshot(fromAddress) : parseJson(quotation.from_address_json, {});
  const rates = ratesForState(
    {
      taxRate: taxRate ?? quotation.tax_rate,
      cgstRate: hasSplitTax ? cgstRate : quotation.cgst_rate,
      sgstRate: hasSplitTax ? sgstRate : quotation.sgst_rate,
      gstRate: hasSplitTax ? gstRate : quotation.gst_rate
    },
    nextBillTo.state,
    nextFrom.state
  );
  const nextDiscount = discount ?? quotation.discount;
  const numErr = validateBillingNumbers(nextItems, rates.taxRate, nextDiscount, rates.cgstRate, rates.sgstRate, rates.gstRate);
  if (numErr) return res.status(400).json({ error: numErr });
  const totalsFor = (list, disc) =>
    computeTotals(list, rates.taxRate, disc, rates.cgstRate, rates.sgstRate, rates.gstRate);
  const totals = totalsFor(nextItems, nextDiscount);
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
  const normalizedTerms =
    termsList !== undefined || terms !== undefined
      ? normalizeTerms(termsList, terms)
      : safeJsonParse(quotation.terms_json, normalizeTerms(null, quotation.terms));

  let nextPlanBJson = quotation.plan_b_json || JSON.stringify({ enabled: false, items: [] });
  if (planB !== undefined) {
    if (planB && planB.enabled && Array.isArray(planB.items) && planB.items.length > 0) {
      const pbDiscount = planB.discount ?? nextDiscount;
      const pbErr = validateBillingNumbers(planB.items, 0, pbDiscount);
      if (pbErr) return res.status(400).json({ error: `Plan B: ${pbErr}` });
      const pbTotals = totalsFor(planB.items, pbDiscount);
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
    from_address_json: fromAddress !== undefined ? JSON.stringify(nextFrom) : quotation.from_address_json || "{}",
    bill_to_json: billTo !== undefined ? JSON.stringify(nextBillTo) : quotation.bill_to_json || "{}",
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
    recordQuotationNumber(nextQNum);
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

const today = () => new Date().toISOString().slice(0, 10);
const daysFromNow = (days) => new Date(Date.now() + 86400000 * days).toISOString().slice(0, 10);
const validDate = (value, fallback) => (/^\d{4}-\d{2}-\d{2}$/.test(text(value)) ? text(value) : fallback);
const paidStatus = (paid, total) => (paid >= total ? "Paid" : paid > 0 ? "Partially Paid" : "Pending Payment");

// Copies customer, items, prices, terms and bank details from a quotation or pro forma.
function insertInvoiceFrom(source, values) {
  const client = source.client_id ? db.getById("clients", source.client_id) : null;
  const billTo = parseJson(source.bill_to_json, {});
  return db.insert("invoices", {
    quotation_id: null,
    source_invoice_id: null,
    client_id: source.client_id,
    lead_id: source.lead_id || null,
    invoice_date: today(),
    from_address_json: source.from_address_json || "{}",
    bill_to_json: JSON.stringify(billTo.fixed ? billTo : billToSnapshot(billTo, client)),
    items_json: source.items_json,
    subtotal: source.subtotal,
    tax_rate: source.tax_rate,
    cgst_rate: source.cgst_rate || 0,
    sgst_rate: source.sgst_rate || 0,
    gst_rate: source.gst_rate || 0,
    cgst_amount: source.cgst_amount || 0,
    sgst_amount: source.sgst_amount || 0,
    gst_amount: source.gst_amount || 0,
    tax_amount: source.tax_amount,
    discount: source.discount,
    grand_total: source.grand_total,
    terms_json: source.terms_json || "[]",
    bank_details_json: source.bank_details_json || "{}",
    payments_json: "[]",
    updated_at: db.nowSql(),
    ...values
  }).lastInsertRowid;
}

function notifyClient(clientId, title, message) {
  const client = clientId ? db.getById("clients", clientId) : null;
  if (client) createNotification(client.user_id, title, message, "billing");
}

function alreadyExists(res, existing, sourceNumber) {
  const label = existing.invoice_type === "PROFORMA" ? "Pro Forma Invoice" : "Invoice";
  return res.status(409).json({
    error: `${label} ${existing.invoice_number} already exists for ${sourceNumber}.`,
    existingId: existing.id
  });
}

function parsePaid(value) {
  const paid = value === undefined || value === null || value === "" ? 0 : Number(value);
  return Number.isFinite(paid) && paid >= 0 ? +paid.toFixed(2) : null;
}

const paymentEntry = (amount, { date, method, note }) => ({
  amount,
  date: validDate(date, today()),
  method: text(method),
  note: text(note)
});

// Keeps the payment list equal to the paid amount when that amount is typed in directly.
function paymentsAfterEdit(inv, nextPaid, note) {
  const payments = safeJsonParse(inv.payments_json, []) || [];
  const change = +(Number(nextPaid || 0) - Number(inv.paid_amount || 0)).toFixed(2);
  if (change !== 0 && inv.invoice_type !== "PROFORMA") payments.push(paymentEntry(change, { note }));
  return JSON.stringify(payments);
}

function issueFinalInvoice(req, res, source, links) {
  const { paidAmount, paymentNotes, dueDate, hsnCode } = req.body || {};
  const paid = parsePaid(paidAmount);
  if (paid === null) return res.status(400).json({ error: "Paid Amount must be 0 or greater." });
  const sourceNumber = source.quotation_number || source.invoice_number;
  const quotation = links.quotation_id ? db.getById("quotations", links.quotation_id) : null;
  const finalNum = invoiceNumberFrom(quotation ? quotation.quotation_number : sourceNumber, "INV");
  const finalStatus = paidStatus(paid, source.grand_total);
  const id = insertInvoiceFrom(source, {
    ...links,
    invoice_number: finalNum,
    invoice_type: "FINAL",
    due_date: validDate(dueDate, today()),
    hsn_code: text(hsnCode) || source.hsn_code || "",
    paid_amount: paid,
    payments_json: JSON.stringify(paid > 0 ? [paymentEntry(paid, { note: paymentNotes })] : []),
    status: finalStatus,
    notes: paymentNotes || `Final Tax Invoice converted from ${sourceNumber}`
  });
  notifyClient(source.client_id, "Final Tax Invoice Issued", `Final Tax Invoice ${finalNum} (${finalStatus}) has been issued.`);
  recordAudit(req.user, "FINAL_INVOICE_ISSUED", "invoice", id, finalNum);
  broadcastEvent("billing_updated", { invoiceId: id });
  return { id, finalNum, paid, finalStatus };
}

router.post("/quotations/:id/convert-proforma", requireRole("ADMIN"), (req, res) => {
  const quotation = db.getById("quotations", Number(req.params.id));
  if (!quotation) return res.status(404).json({ error: "Quotation not found" });
  const existing = db.find("invoices", (i) => i.invoice_type === "PROFORMA" && i.quotation_id === quotation.id);
  if (existing) return alreadyExists(res, existing, quotation.quotation_number);

  db.updateById("quotations", quotation.id, { admin_verified: 1, updated_at: db.nowSql() });
  const invNum = invoiceNumberFrom(quotation.quotation_number, "PFI");
  const id = insertInvoiceFrom(quotation, {
    quotation_id: quotation.id,
    invoice_number: invNum,
    invoice_type: "PROFORMA",
    due_date: daysFromNow(14),
    hsn_code: text((req.body || {}).hsnCode),
    paid_amount: 0,
    status: "Pending Payment",
    notes: quotation.terms || `Generated from Quotation ${quotation.quotation_number}`
  });
  notifyClient(quotation.client_id, "Pro Forma Invoice Generated", `Pro Forma Invoice ${invNum} is now available in your portal.`);
  recordAudit(req.user, "PROFORMA_GENERATED", "invoice", id, `${invNum} from ${quotation.quotation_number}`);
  broadcastEvent("billing_updated", { invoiceId: id });
  res.status(201).json({ ok: true, invoiceId: id, invoiceNumber: invNum });
});

router.post("/quotations/:id/convert-final", requireRole("ADMIN"), (req, res) => {
  const quotation = db.getById("quotations", Number(req.params.id));
  if (!quotation) return res.status(404).json({ error: "Quotation not found" });
  const existing = db.find("invoices", (i) => i.invoice_type === "FINAL" && i.quotation_id === quotation.id);
  if (existing) return alreadyExists(res, existing, quotation.quotation_number);

  const issued = issueFinalInvoice(req, res, quotation, { quotation_id: quotation.id });
  if (!issued.id) return undefined;
  db.updateById("quotations", quotation.id, { admin_verified: 1, updated_at: db.nowSql() });
  return res.status(201).json({ ok: true, invoiceId: issued.id, invoiceNumber: issued.finalNum });
});

router.post("/invoices/:id/convert-final", requireRole("ADMIN"), (req, res) => {
  const proforma = db.getById("invoices", Number(req.params.id));
  if (!proforma) return res.status(404).json({ error: "Invoice not found" });
  if (proforma.invoice_type !== "PROFORMA") {
    return res.status(400).json({ error: "Only Pro Forma Invoices can be converted to Final Tax Invoices." });
  }
  const existing = findFinalForProforma(proforma);
  if (existing) return alreadyExists(res, existing, proforma.invoice_number);

  const issued = issueFinalInvoice(req, res, proforma, {
    quotation_id: proforma.quotation_id,
    source_invoice_id: proforma.id
  });
  if (!issued.id) return undefined;
  db.setSetting(proformaFinalKey(proforma.id), issued.finalNum);
  db.updateById("invoices", proforma.id, {
    status: issued.finalStatus,
    paid_amount: issued.paid,
    updated_at: db.nowSql()
  });
  return res.status(201).json({ ok: true, invoiceId: issued.id, invoiceNumber: issued.finalNum });
});

router.post("/invoices/:id/payments", requireRole("ADMIN"), (req, res) => {
  const inv = db.getById("invoices", Number(req.params.id));
  if (!inv) return res.status(404).json({ error: "Invoice not found." });
  if (inv.invoice_type === "PROFORMA") {
    return res.status(400).json({ error: "Convert the proforma invoice to an invoice before recording payments." });
  }
  if (inv.status === "Cancelled") return res.status(400).json({ error: "This invoice is cancelled." });
  const paidBefore = inv.status === "Paid" ? Number(inv.grand_total) : Number(inv.paid_amount || 0);
  const balance = +(Number(inv.grand_total) - paidBefore).toFixed(2);
  const amount = parsePaid((req.body || {}).amount);
  if (!amount) return res.status(400).json({ error: "Enter a payment amount greater than 0." });
  if (amount > balance) {
    return res.status(400).json({ error: `The payment is more than the balance of ₹${balance.toFixed(2)}.` });
  }
  const paid = +(paidBefore + amount).toFixed(2);
  const status = paidStatus(paid, Number(inv.grand_total));
  const payments = safeJsonParse(inv.payments_json, []) || [];
  db.updateById("invoices", inv.id, {
    payments_json: JSON.stringify([...payments, paymentEntry(amount, req.body)]),
    paid_amount: paid,
    status,
    updated_at: db.nowSql()
  });
  recordAudit(req.user, "PAYMENT_RECORDED", "invoice", inv.id, `${inv.invoice_number}: ${amount.toFixed(2)}`);
  broadcastEvent("billing_updated", { invoiceId: inv.id });
  return res.status(201).json({ ok: true, paidAmount: paid, balance: +(Number(inv.grand_total) - paid).toFixed(2), status });
});

router.post("/invoices", requireRole("ADMIN"), (req, res) => {
  const body = req.body || {};
  const { taxRate, cgstRate, sgstRate, gstRate, discount } = body;
  const items = cleanItems(body.items);
  const numErr = validateBillingNumbers(items, taxRate, discount, cgstRate, sgstRate, gstRate);
  if (numErr) return res.status(400).json({ error: numErr });
  const paid = parsePaid(body.paidAmount);
  if (paid === null) return res.status(400).json({ error: "Paid Amount must be 0 or greater." });
  const party = resolveParty(req.user, body);
  if (party.error) return res.status(404).json({ error: party.error });
  const { client, lead } = party;

  const type = body.invoiceType === "PROFORMA" ? "PROFORMA" : "FINAL";
  const customer = billToSnapshot(body.billTo, client);
  const from = fromSnapshot(body.fromAddress);
  const rates = ratesForState({ taxRate, cgstRate, sgstRate, gstRate }, customer.state, from.state);
  const totals = computeTotals(items, rates.taxRate, discount, rates.cgstRate, rates.sgstRate, rates.gstRate);
  const invNum = standaloneInvoiceNumber(type === "PROFORMA" ? "PFI" : "INV");
  const status = body.status && body.status !== "Draft" ? body.status : paidStatus(paid, totals.grandTotal);
  const terms = body.termsList !== undefined
    ? normalizeTerms(body.termsList)
    : normalizeTerms(getSavedQuotationForm().termsList || getCompanySettings().terms);

  const { lastInsertRowid: id } = db.insert("invoices", {
    invoice_number: invNum,
    quotation_id: null,
    source_invoice_id: null,
    client_id: client ? client.id : null,
    lead_id: lead ? lead.id : null,
    invoice_type: type,
    invoice_date: validDate(body.invoiceDate, today()),
    due_date: validDate(body.dueDate, daysFromNow(14)),
    from_address_json: JSON.stringify(from),
    bill_to_json: JSON.stringify(customer),
    items_json: JSON.stringify(items),
    plan_b_json: JSON.stringify({ enabled: false, items: [] }),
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
    paid_amount: paid,
    payments_json: JSON.stringify(paid > 0 ? [paymentEntry(paid, {})] : []),
    status,
    notes: text(body.notes),
    terms_json: JSON.stringify(terms),
    bank_details_json: JSON.stringify(body.bankDetails || getCompanySettings().bank),
    updated_at: db.nowSql()
  });
  notifyClient(client && client.id, "New Invoice Issued", `Invoice ${invNum} (${status}) is available in your portal.`);
  recordAudit(req.user, "INVOICE_CREATED", "invoice", id, invNum);
  broadcastEvent("billing_updated", { invoiceId: id });
  res.status(201).json({ ok: true, id, invoiceNumber: invNum });
});

router.put("/invoices/:id", requireRole("ADMIN"), (req, res) => {
  const inv = db.getById("invoices", Number(req.params.id));
  if (!inv) return res.status(404).json({ error: "Invoice not found." });

  const { items, taxRate, discount, paidAmount, status, dueDate, notes } = req.body || {};
  const nextItems = Array.isArray(items) && items.length > 0 ? items : JSON.parse(inv.items_json);
  const hasSplit = taxRate === undefined && Number(inv.cgst_rate) + Number(inv.sgst_rate) + Number(inv.gst_rate) > 0;
  const totals = computeTotals(
    nextItems,
    taxRate ?? inv.tax_rate,
    discount ?? inv.discount,
    ...(hasSplit ? [inv.cgst_rate, inv.sgst_rate, inv.gst_rate] : [])
  );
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
    payments_json: paymentsAfterEdit(inv, nextPaid, "Paid amount edited"),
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
    payments_json: paymentsAfterEdit(inv, nextPaid, `Marked as ${status}`),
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
    const buf = await buildPdfBuffer("Quotation", quotation, client, getCompanySettings().logo);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${safeDownloadName}.pdf"`);
    return res.send(buf);
  }

  const buf = await buildDocxBuffer("Quotation", quotation, client, getCompanySettings().logo);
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
  const label =
    invoice.invoice_type === "PROFORMA"
      ? "Proforma Invoice"
      : Number(invoice.tax_amount || 0) > 0
        ? "Tax Invoice"
        : "Invoice";

  if (format === "pdf") {
    const buf = await buildPdfBuffer(label, invoice, client, getCompanySettings().logo);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${safeFileName(invoice.invoice_number, "invoice")}.pdf"`);
    return res.send(buf);
  }

  const buf = await buildDocxBuffer(label, invoice, client, getCompanySettings().logo);
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  );
  res.setHeader("Content-Disposition", `attachment; filename="${safeFileName(invoice.invoice_number, "invoice")}.docx"`);
  res.send(buf);
});

module.exports = router;
