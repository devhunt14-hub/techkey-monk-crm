const express = require("express");
const { db, createNotification, recordAudit, nextCode } = require("../db");
const { requireAuth, requireRole } = require("../security");
const { buildPdfBuffer, buildDocxBuffer } = require("../documents");
const { broadcastEvent } = require("../events");

const router = express.Router();
router.use(requireAuth);

function computeTotals(items, taxRate, discount) {
  const subtotal = items.reduce(
    (sum, item) => sum + Number(item.qty || 1) * Number(item.unitPrice || 0),
    0
  );
  const rate = Number(taxRate ?? 18);
  const taxAmount = +(subtotal * (rate / 100)).toFixed(2);
  const disc = Number(discount || 0);
  const grandTotal = Math.max(0, +(subtotal + taxAmount - disc).toFixed(2));
  return { subtotal, taxRate: rate, taxAmount, discount: disc, grandTotal };
}

// List Quotations & Invoices (Admin / Employee see all; Client sees own)
router.get("/quotations", (req, res) => {
  const sql =
    req.user.role === "CLIENT"
      ? `SELECT q.*, c.client_name, c.company_name, c.client_code
         FROM quotations q JOIN clients c ON q.client_id = c.id
         WHERE q.client_id = ? ORDER BY q.id DESC`
      : `SELECT q.*, c.client_name, c.company_name, c.client_code
         FROM quotations q JOIN clients c ON q.client_id = c.id
         ORDER BY q.id DESC`;
  const rows = req.user.role === "CLIENT" ? db.prepare(sql).all(req.user.clientId) : db.prepare(sql).all();
  res.json({ quotations: rows });
});

router.get("/invoices", (req, res) => {
  const sql =
    req.user.role === "CLIENT"
      ? `SELECT i.*, c.client_name, c.company_name, c.client_code
         FROM invoices i JOIN clients c ON i.client_id = c.id
         WHERE i.client_id = ? ORDER BY i.id DESC`
      : `SELECT i.*, c.client_name, c.company_name, c.client_code
         FROM invoices i JOIN clients c ON i.client_id = c.id
         ORDER BY i.id DESC`;
  const rows = req.user.role === "CLIENT" ? db.prepare(sql).all(req.user.clientId) : db.prepare(sql).all();
  res.json({ invoices: rows });
});

// Create Quotation (Admin or Employee)
router.post("/quotations", requireRole("ADMIN", "EMPLOYEE"), (req, res) => {
  const { clientId, quotationDate, validityDate, items, taxRate, discount, terms, status } = req.body || {};
  if (!clientId || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: "Client and at least one line item are required." });
  }
  const client = db.prepare(`SELECT * FROM clients WHERE id = ?`).get(Number(clientId));
  if (!client) return res.status(404).json({ error: "Client not found." });

  const totals = computeTotals(items, taxRate, discount);
  const qNum = nextCode("TKM-QT-2026", "quotations", "quotation_number");
  const qDate = quotationDate || new Date().toISOString().slice(0, 10);
  const vDate = validityDate || new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString().slice(0, 10);
  const initialStatus = status === "Sent" ? "Sent" : "Draft";

  const result = db
    .prepare(
      `INSERT INTO quotations (
        quotation_number, client_id, created_by_user_id, quotation_date, validity_date,
        items_json, subtotal, tax_rate, tax_amount, discount, grand_total, terms, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      qNum,
      client.id,
      req.user.id,
      qDate,
      vDate,
      JSON.stringify(items),
      totals.subtotal,
      totals.taxRate,
      totals.taxAmount,
      totals.discount,
      totals.grandTotal,
      terms || "50% advance, 50% upon final delivery.",
      initialStatus
    );

  if (initialStatus === "Sent") {
    createNotification(
      client.user_id,
      "New Quotation Received",
      `Quotation ${qNum} for INR ${totals.grandTotal.toLocaleString("en-IN")} is ready for review.`,
      "billing"
    );
  }
  recordAudit(req.user, "QUOTATION_CREATED", "quotation", result.lastInsertRowid, qNum);
  broadcastEvent("billing_updated", { quotationId: result.lastInsertRowid });

  res.status(201).json({ ok: true, id: result.lastInsertRowid, quotationNumber: qNum });
});

// Edit / Send Quotation
router.put("/quotations/:id", requireRole("ADMIN", "EMPLOYEE"), (req, res) => {
  const quotation = db.prepare(`SELECT * FROM quotations WHERE id = ?`).get(Number(req.params.id));
  if (!quotation) return res.status(404).json({ error: "Quotation not found" });
  if (quotation.status === "Accepted" && req.user.role !== "ADMIN") {
    return res.status(400).json({ error: "Accepted quotations cannot be edited by employees." });
  }

  const { clientId, items, taxRate, discount, terms, status, validityDate } = req.body || {};
  const nextItems = Array.isArray(items) && items.length > 0 ? items : JSON.parse(quotation.items_json);
  const totals = computeTotals(nextItems, taxRate ?? quotation.tax_rate, discount ?? quotation.discount);
  const nextStatus = status || quotation.status;

  db.prepare(
    `UPDATE quotations
     SET client_id = ?, items_json = ?, subtotal = ?, tax_rate = ?, tax_amount = ?, discount = ?,
         grand_total = ?, terms = ?, status = ?, validity_date = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    clientId ? Number(clientId) : quotation.client_id,
    JSON.stringify(nextItems),
    totals.subtotal,
    totals.taxRate,
    totals.taxAmount,
    totals.discount,
    totals.grandTotal,
    terms ?? quotation.terms,
    nextStatus,
    validityDate ?? quotation.validity_date,
    quotation.id
  );

  if (nextStatus === "Sent" && quotation.status !== "Sent") {
    const client = db.prepare(`SELECT user_id FROM clients WHERE id = ?`).get(quotation.client_id);
    if (client) {
      createNotification(
        client.user_id,
        "Quotation Sent",
        `Quotation ${quotation.quotation_number} has been sent to your portal.`,
        "billing"
      );
    }
  }

  recordAudit(req.user, "QUOTATION_UPDATED", "quotation", quotation.id, `${quotation.quotation_number} -> ${nextStatus}`);
  broadcastEvent("billing_updated", { quotationId: quotation.id });
  res.json({ ok: true });
});

router.delete("/quotations/:id", requireRole("ADMIN"), (req, res) => {
  const quotation = db.prepare(`SELECT * FROM quotations WHERE id = ?`).get(Number(req.params.id));
  if (!quotation) return res.status(404).json({ error: "Quotation not found" });

  db.prepare(`DELETE FROM quotations WHERE id = ?`).run(quotation.id);
  recordAudit(req.user, "QUOTATION_DELETED", "quotation", quotation.id, quotation.quotation_number);
  broadcastEvent("billing_updated", { quotationId: quotation.id });
  res.json({ ok: true });
});

// STEP 2 & 3: Admin Verifies Acceptance & Automatically Converts to Pro Forma Invoice
router.post("/quotations/:id/convert-proforma", requireRole("ADMIN"), (req, res) => {
  const quotation = db.prepare(`SELECT * FROM quotations WHERE id = ?`).get(Number(req.params.id));
  if (!quotation) return res.status(404).json({ error: "Quotation not found" });
  if (quotation.status !== "Accepted") {
    return res.status(400).json({ error: "Quotation must be accepted by the client before Pro Forma conversion." });
  }

  const existing = db
    .prepare(`SELECT * FROM invoices WHERE quotation_id = ? AND invoice_type = 'PROFORMA'`)
    .get(quotation.id);
  if (existing) {
    return res.status(400).json({ error: `Pro Forma Invoice ${existing.invoice_number} already exists.` });
  }

  db.prepare(`UPDATE quotations SET admin_verified = 1, updated_at = datetime('now') WHERE id = ?`).run(
    quotation.id
  );

  const invNum = nextCode("TKM-PFI-2026", "invoices", "invoice_number");
  const today = new Date().toISOString().slice(0, 10);
  const due = new Date(Date.now() + 1000 * 60 * 60 * 24 * 14).toISOString().slice(0, 10);

  const invRes = db
    .prepare(
      `INSERT INTO invoices (
        invoice_number, quotation_id, client_id, invoice_type, invoice_date, due_date,
        items_json, subtotal, tax_rate, tax_amount, discount, grand_total, paid_amount, status, notes
      ) VALUES (?, ?, ?, 'PROFORMA', ?, ?, ?, ?, ?, ?, ?, ?, 0, 'Pending Payment', ?)`
    )
    .run(
      invNum,
      quotation.id,
      quotation.client_id,
      today,
      due,
      quotation.items_json,
      quotation.subtotal,
      quotation.tax_rate,
      quotation.tax_amount,
      quotation.discount,
      quotation.grand_total,
      `Generated from Quotation ${quotation.quotation_number}`
    );

  const client = db.prepare(`SELECT user_id FROM clients WHERE id = ?`).get(quotation.client_id);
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

// STEP 4: Convert Pro Forma Invoice -> Final Tax Invoice
router.post("/invoices/:id/convert-final", requireRole("ADMIN"), (req, res) => {
  const proforma = db.prepare(`SELECT * FROM invoices WHERE id = ?`).get(Number(req.params.id));
  if (!proforma) return res.status(404).json({ error: "Invoice not found" });
  if (proforma.invoice_type !== "PROFORMA") {
    return res.status(400).json({ error: "Only Pro Forma Invoices can be converted to Final Tax Invoices." });
  }

  const { paidAmount, paymentNotes } = req.body || {};
  const finalNum = nextCode("TKM-INV-2026", "invoices", "invoice_number");
  const today = new Date().toISOString().slice(0, 10);
  const paid = paidAmount !== undefined ? Number(paidAmount) : proforma.grand_total;
  const finalStatus = paid >= proforma.grand_total ? "Paid" : paid > 0 ? "Partially Paid" : "Pending Payment";

  const finalRes = db
    .prepare(
      `INSERT INTO invoices (
        invoice_number, quotation_id, client_id, invoice_type, invoice_date, due_date,
        items_json, subtotal, tax_rate, tax_amount, discount, grand_total, paid_amount, status, notes
      ) VALUES (?, ?, ?, 'FINAL', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      finalNum,
      proforma.quotation_id,
      proforma.client_id,
      today,
      today,
      proforma.items_json,
      proforma.subtotal,
      proforma.tax_rate,
      proforma.tax_amount,
      proforma.discount,
      proforma.grand_total,
      paid,
      finalStatus,
      paymentNotes || `Final Tax Invoice converted from ${proforma.invoice_number}`
    );

  db.prepare(`UPDATE invoices SET status = 'Paid', paid_amount = grand_total, updated_at = datetime('now') WHERE id = ?`).run(
    proforma.id
  );

  const client = db.prepare(`SELECT user_id FROM clients WHERE id = ?`).get(proforma.client_id);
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

// Create Direct Invoice (Admin)
router.post("/invoices", requireRole("ADMIN"), (req, res) => {
  const { clientId, invoiceType, invoiceDate, dueDate, items, taxRate, discount, paidAmount, status, notes } = req.body || {};
  if (!clientId || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: "Client and at least one line item are required." });
  }
  const client = db.prepare(`SELECT * FROM clients WHERE id = ?`).get(Number(clientId));
  if (!client) return res.status(404).json({ error: "Client not found." });

  const type = invoiceType === "PROFORMA" ? "PROFORMA" : "FINAL";
  const prefix = type === "PROFORMA" ? "TKM-PFI-2026" : "TKM-INV-2026";
  const invNum = nextCode(prefix, "invoices", "invoice_number");
  const totals = computeTotals(items, taxRate, discount);
  const today = invoiceDate || new Date().toISOString().slice(0, 10);
  const due = dueDate || new Date(Date.now() + 1000 * 60 * 60 * 24 * 14).toISOString().slice(0, 10);
  const paid = Number(paidAmount || 0);
  const invStatus = status || (paid >= totals.grandTotal ? "Paid" : "Pending Payment");

  const result = db
    .prepare(
      `INSERT INTO invoices (
        invoice_number, client_id, invoice_type, invoice_date, due_date,
        items_json, subtotal, tax_rate, tax_amount, discount, grand_total, paid_amount, status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      invNum,
      client.id,
      type,
      today,
      due,
      JSON.stringify(items),
      totals.subtotal,
      totals.taxRate,
      totals.taxAmount,
      totals.discount,
      totals.grandTotal,
      paid,
      invStatus,
      notes || ""
    );

  createNotification(client.user_id, "New Invoice Issued", `Invoice ${invNum} (${invStatus}) is available in your portal.`, "billing");
  recordAudit(req.user, "INVOICE_CREATED", "invoice", result.lastInsertRowid, invNum);
  broadcastEvent("billing_updated", { invoiceId: result.lastInsertRowid });
  res.status(201).json({ ok: true, id: result.lastInsertRowid, invoiceNumber: invNum });
});

// Edit Invoice (Admin)
router.put("/invoices/:id", requireRole("ADMIN"), (req, res) => {
  const inv = db.prepare(`SELECT * FROM invoices WHERE id = ?`).get(Number(req.params.id));
  if (!inv) return res.status(404).json({ error: "Invoice not found." });

  const { items, taxRate, discount, paidAmount, status, dueDate, notes } = req.body || {};
  const nextItems = Array.isArray(items) && items.length > 0 ? items : JSON.parse(inv.items_json);
  const totals = computeTotals(nextItems, taxRate ?? inv.tax_rate, discount ?? inv.discount);
  const nextStatus = status || inv.status;
  const nextPaid = paidAmount !== undefined ? Number(paidAmount) : nextStatus === "Paid" ? totals.grandTotal : inv.paid_amount;

  db.prepare(
    `UPDATE invoices
     SET items_json = ?, subtotal = ?, tax_rate = ?, tax_amount = ?, discount = ?, grand_total = ?,
         paid_amount = ?, status = ?, due_date = ?, notes = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    JSON.stringify(nextItems),
    totals.subtotal,
    totals.taxRate,
    totals.taxAmount,
    totals.discount,
    totals.grandTotal,
    nextPaid,
    nextStatus,
    dueDate ?? inv.due_date,
    notes ?? inv.notes,
    inv.id
  );

  recordAudit(req.user, "INVOICE_UPDATED", "invoice", inv.id, `${inv.invoice_number} -> ${nextStatus}`);
  broadcastEvent("billing_updated", { invoiceId: inv.id });
  res.json({ ok: true });
});

// Delete Invoice (Admin)
router.delete("/invoices/:id", requireRole("ADMIN"), (req, res) => {
  const inv = db.prepare(`SELECT * FROM invoices WHERE id = ?`).get(Number(req.params.id));
  if (!inv) return res.status(404).json({ error: "Invoice not found." });

  db.prepare(`DELETE FROM invoices WHERE id = ?`).run(inv.id);
  recordAudit(req.user, "INVOICE_DELETED", "invoice", inv.id, inv.invoice_number);
  broadcastEvent("billing_updated", { invoiceId: inv.id });
  res.json({ ok: true });
});

// Update Invoice Payment Status
router.patch("/invoices/:id/status", requireRole("ADMIN"), (req, res) => {
  const { status, paidAmount } = req.body || {};
  const valid = ["Draft", "Pending Payment", "Partially Paid", "Paid", "Overdue", "Cancelled"];
  if (!valid.includes(status)) return res.status(400).json({ error: "Invalid invoice status" });

  const inv = db.prepare(`SELECT * FROM invoices WHERE id = ?`).get(Number(req.params.id));
  if (!inv) return res.status(404).json({ error: "Invoice not found" });

  const nextPaid = paidAmount !== undefined ? Number(paidAmount) : status === "Paid" ? inv.grand_total : inv.paid_amount;

  db.prepare(
    `UPDATE invoices SET status = ?, paid_amount = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(status, nextPaid, inv.id);

  recordAudit(req.user, "INVOICE_STATUS_UPDATED", "invoice", inv.id, `${inv.invoice_number} -> ${status}`);
  broadcastEvent("billing_updated", { invoiceId: inv.id });
  res.json({ ok: true });
});

// Download Quotation PDF or DOCX
router.get("/quotations/:id/download/:format", async (req, res) => {
  const format = String(req.params.format).toLowerCase();
  if (!["pdf", "docx"].includes(format)) {
    return res.status(400).json({ error: "Format must be pdf or docx" });
  }

  const quotation = db.prepare(`SELECT * FROM quotations WHERE id = ?`).get(Number(req.params.id));
  if (!quotation) return res.status(404).json({ error: "Quotation not found" });
  if (req.user.role === "CLIENT" && quotation.client_id !== req.user.clientId) {
    return res.status(403).json({ error: "Access denied" });
  }

  const client = db.prepare(`SELECT * FROM clients WHERE id = ?`).get(quotation.client_id);

  if (format === "pdf") {
    const buf = await buildPdfBuffer("Quotation", quotation, client);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${quotation.quotation_number}.pdf"`);
    return res.send(buf);
  }

  const buf = await buildDocxBuffer("Quotation", quotation, client);
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  );
  res.setHeader("Content-Disposition", `attachment; filename="${quotation.quotation_number}.docx"`);
  res.send(buf);
});

// Download Invoice PDF or DOCX
router.get("/invoices/:id/download/:format", async (req, res) => {
  const format = String(req.params.format).toLowerCase();
  if (!["pdf", "docx"].includes(format)) {
    return res.status(400).json({ error: "Format must be pdf or docx" });
  }

  const invoice = db.prepare(`SELECT * FROM invoices WHERE id = ?`).get(Number(req.params.id));
  if (!invoice) return res.status(404).json({ error: "Invoice not found" });
  if (req.user.role === "CLIENT" && invoice.client_id !== req.user.clientId) {
    return res.status(403).json({ error: "Access denied" });
  }

  const client = db.prepare(`SELECT * FROM clients WHERE id = ?`).get(invoice.client_id);
  const label = invoice.invoice_type === "PROFORMA" ? "Pro Forma Invoice" : "Tax Invoice";

  if (format === "pdf") {
    const buf = await buildPdfBuffer(label, invoice, client);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${invoice.invoice_number}.pdf"`);
    return res.send(buf);
  }

  const buf = await buildDocxBuffer(label, invoice, client);
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  );
  res.setHeader("Content-Disposition", `attachment; filename="${invoice.invoice_number}.docx"`);
  res.send(buf);
});

module.exports = router;
