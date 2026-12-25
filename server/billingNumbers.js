const { db, nextCode } = require("./db");
const { parseJson } = require("./customers");

const proformaFinalKey = (proformaId) => `proforma_final:${proformaId}`;

// Billing numbers: quotations continue from the last number issued or edited, and
// pro forma / tax invoices reuse the quotation number with only the label changed.
const LAST_NUMBER_KEY = "quotation_last_number";
// Set from the Settings page; replaces the running sequence until a number is issued.
const NEXT_NUMBER_KEY = "quotation_next_number";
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

function recordQuotationNumber(number) {
  db.setSetting(LAST_NUMBER_KEY, number);
  db.deleteSetting(NEXT_NUMBER_KEY);
}

function setNextQuotationNumber(number) {
  if (number.length > 80 || /[\r\n]/.test(number) || !/\d/.test(number)) {
    return "The next quotation number must contain a digit and be at most 80 characters.";
  }
  if (db.find("quotations", (q) => sameNumber(q.quotation_number, number))) {
    return `Quotation number "${number}" already exists.`;
  }
  db.setSetting(NEXT_NUMBER_KEY, number);
  return null;
}

function invoiceNumberTaken(number, exceptId = null) {
  return Boolean(db.find("invoices", (i) => i.id !== exceptId && sameNumber(i.invoice_number, number)));
}

function getNextQuotationNumber(isTaken = () => false) {
  let next = db.getSetting(NEXT_NUMBER_KEY);
  const latest = db.all("quotations").reduce((a, b) => (!a || b.id > a.id ? b : a), null);
  if (!next) next = incrementNumber(db.getSetting(LAST_NUMBER_KEY) || (latest && latest.quotation_number) || "");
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
  const number = getNextQuotationNumber((n) =>
    ["PFI", "INV"].some((l) => invoiceNumberTaken(withDocLabel(n, l)))
  );
  recordQuotationNumber(number);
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
  "leadId",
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
  return parseJson(db.getSetting(QUOTATION_FORM_KEY), {});
}

function saveQuotationForm(values) {
  const saved = { ...getSavedQuotationForm(), ...pickFields(values, QUOTATION_FORM_FIELDS) };
  db.setSetting(QUOTATION_FORM_KEY, JSON.stringify(saved));
  return saved;
}

function keepReusableFormFields() {
  const saved = getSavedQuotationForm();
  if (Object.keys(saved).length > 0) {
    db.setSetting(QUOTATION_FORM_KEY, JSON.stringify(pickFields(saved, REUSABLE_FORM_FIELDS)));
  }
}

// New company settings take over from details remembered by the quotation form.
function resetSavedFormDefaults() {
  const saved = getSavedQuotationForm();
  if (Object.keys(saved).length === 0) return;
  for (const field of REUSABLE_FORM_FIELDS) delete saved[field];
  db.setSetting(QUOTATION_FORM_KEY, JSON.stringify(saved));
}

module.exports = {
  proformaFinalKey,
  getNextQuotationNumber,
  setNextQuotationNumber,
  recordQuotationNumber,
  invoiceNumberFrom,
  standaloneInvoiceNumber,
  renumberLinkedInvoices,
  getSavedQuotationForm,
  saveQuotationForm,
  keepReusableFormFields,
  resetSavedFormDefaults
};
