const fs = require("fs");
const path = require("path");
const PDFDocument = require("pdfkit");
const {
  Document,
  Packer,
  Paragraph,
  TextRun,
  Table,
  TableRow,
  TableCell,
  WidthType,
  AlignmentType,
  BorderStyle,
  Header,
  ImageRun,
  ShadingType,
  TableLayoutType,
  VerticalAlign,
  HorizontalPositionRelativeFrom,
  VerticalPositionRelativeFrom
} = require("docx");

const QUOTATION_BG_PATH = path.join(__dirname, "assets", "quotation-bg.png");
const POPPINS_REGULAR_PATH = path.join(__dirname, "assets", "fonts", "Poppins-Regular.ttf");
const POPPINS_BOLD_PATH = path.join(__dirname, "assets", "fonts", "Poppins-Bold.ttf");

const COMPANY = {
  name: "Techkey Monk",
  tagline: "Web Development, Branding, SEO, Ads & AI Automation",
  address: "No-59/1, Second Floor, RKR Complex, BKR Road, New Siddhapudur, Coimbatore, TN 641044",
  phone: "+91 93847 57474",
  email: "techkeymonk@gmail.com",
  website: "https://www.techkeymonk.com/"
};

function formatAmount(amount) {
  return Number(amount || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function safeJson(str, fallback) {
  try {
    return str ? JSON.parse(str) : fallback;
  } catch {
    return fallback;
  }
}

function resolveFromAddress(record) {
  const raw = safeJson(record.from_address_json, null);
  if (!raw || Object.keys(raw).length === 0) {
    return {
      name: COMPANY.name,
      address: COMPANY.address,
      phone: COMPANY.phone,
      email: COMPANY.email,
      gst: ""
    };
  }
  return {
    name: (raw.name || "").trim(),
    phone: (raw.phone || "").trim(),
    email: (raw.email || "").trim(),
    gst: (raw.gst || "").trim(),
    address: (raw.address || "").trim()
  };
}

function resolveBillTo(record, client) {
  const raw = safeJson(record.bill_to_json, null) || {};
  // A fixed copy is complete; older documents fall back to the client for missing details.
  const c = (!raw.fixed && client) || {};
  const get = (value) => String(value || "").trim();
  return {
    clientName: raw.fixed ? get(raw.clientName) : get(c.client_name || raw.clientName),
    companyName: raw.fixed ? get(raw.companyName) : get(c.company_name || raw.companyName),
    phone: get(raw.phone || c.phone),
    email: get(raw.email || c.email),
    gst: get(raw.gst),
    address: [get(raw.address || c.address), get(raw.state)].filter(Boolean).join(", ")
  };
}

// Between two states the combined GST is IGST.
function combinedGstLabel(record) {
  const from = String((safeJson(record.from_address_json, null) || {}).state || "").trim().toLowerCase();
  const to = String((safeJson(record.bill_to_json, null) || {}).state || "").trim().toLowerCase();
  return from && to && from !== to ? "IGST" : "GST";
}

function decodeLogo(logo) {
  const match = /^data:image\/(png|jpeg);base64,(.+)$/.exec(String(logo || ""));
  if (!match) return null;
  try {
    const data = Buffer.from(match[2], "base64");
    const { width, height } = new PDFDocument({ autoFirstPage: false }).openImage(data);
    const scale = Math.min(240 / width, 84 / height);
    return { data, type: match[1] === "png" ? "png" : "jpg", width: width * scale, height: height * scale };
  } catch {
    return null;
  }
}

function resolveTermsList(record) {
  const arr = safeJson(record.terms_json, null);
  if (Array.isArray(arr) && arr.length > 0) {
    return arr.map((t) => String(t || "").trim()).filter(Boolean);
  }
  // Documents converted from a quotation carry auto-generated notes, which are not terms.
  const text = record.terms || (record.quotation_id ? "" : record.notes) || "";
  return text
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter(Boolean);
}

function resolveBankDetails(record) {
  const raw = safeJson(record.bank_details_json, null);
  if (!raw || typeof raw !== "object") return null;
  const bankName = (raw.bankName || "").trim();
  const accountNo = (raw.accountNo || "").trim();
  const ifsc = (raw.ifsc || "").trim();
  const accountName = (raw.accountName || "").trim();
  if (!bankName && !accountNo && !ifsc && !accountName) return null;
  return { bankName, accountNo, ifsc, accountName };
}

function buildTaxRows(record) {
  const rows = [];
  const cgstRate = Number(record.cgst_rate || 0);
  const sgstRate = Number(record.sgst_rate || 0);
  const gstRate = Number(record.gst_rate || 0);
  const cgstAmt = Number(record.cgst_amount || 0);
  const sgstAmt = Number(record.sgst_amount || 0);
  const gstAmt = Number(record.gst_amount || 0);

  if (cgstRate > 0 || cgstAmt > 0) rows.push({ label: `CGST (${cgstRate}%)`, amount: cgstAmt });
  if (sgstRate > 0 || sgstAmt > 0) rows.push({ label: `SGST (${sgstRate}%)`, amount: sgstAmt });
  if (gstRate > 0 || gstAmt > 0) rows.push({ label: `${combinedGstLabel(record)} (${gstRate}%)`, amount: gstAmt });

  if (rows.length === 0 && (Number(record.tax_rate || 0) > 0 || Number(record.tax_amount || 0) > 0)) {
    rows.push({ label: `${combinedGstLabel(record)} (${record.tax_rate}%)`, amount: Number(record.tax_amount || 0) });
  }
  return rows;
}

function buildSummaryRows(record, hasPlanB) {
  const rows = [{ label: "Subtotal", amount: record.subtotal }];
  if (Number(record.discount) > 0) rows.push({ label: "Discount", amount: record.discount, negative: true });
  rows.push(...buildTaxRows(record));
  rows.push({
    label: hasPlanB ? "Plan A Total Price" : "Total Price",
    amount: record.grand_total,
    bold: true,
    color: "#F33A3A"
  });
  if (record.paid_amount !== undefined && record.paid_amount !== null) {
    const paid = Number(record.paid_amount || 0);
    const remaining = Math.max(0, +(Number(record.grand_total || 0) - paid).toFixed(2));
    rows.push(
      { label: "Paid Amount", amount: paid, color: "#067647" },
      { label: "Remaining Amount", amount: remaining, bold: true, color: remaining > 0 ? "#F33A3A" : "#067647" }
    );
  }
  return rows;
}

function buildPlanBSummaryRows(record, planB) {
  const rows = [{ label: "Plan B Subtotal", amount: planB.subtotal || 0 }];
  if (Number(planB.discount || 0) > 0) rows.push({ label: "Discount", amount: planB.discount, negative: true });
  if (Number(planB.cgstAmount || 0) > 0) rows.push({ label: `CGST (${record.cgst_rate || 0}%)`, amount: planB.cgstAmount });
  if (Number(planB.sgstAmount || 0) > 0) rows.push({ label: `SGST (${record.sgst_rate || 0}%)`, amount: planB.sgstAmount });
  if (Number(planB.gstAmount || 0) > 0) rows.push({ label: `${combinedGstLabel(record)} (${record.gst_rate || 0}%)`, amount: planB.gstAmount });
  rows.push({ label: "Plan B Total Price", amount: planB.grandTotal || 0, bold: true, color: "#2563EB" });
  return rows;
}

function buildPdfBuffer(docType, record, client, logo = "") {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margins: { top: 48, left: 48, right: 48, bottom: 24 }, size: "A4" });
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const items = safeJson(record.items_json, []);
    const planB = safeJson(record.plan_b_json, null);
    const docNumber = record.quotation_number || record.invoice_number;
    const docDate = record.quotation_date || record.invoice_date;
    const secondaryDateLabel = record.validity_date ? "Valid Date" : "Due Date";
    const secondaryDate = record.validity_date || record.due_date || "-";
    const isQuotation = docType.toLowerCase() === "quotation";
    const hasPlanB = Boolean(isQuotation && planB && planB.enabled && Array.isArray(planB.items) && planB.items.length > 0);
    const isProforma = docType.toLowerCase() === "proforma invoice" || record.invoice_type === "PROFORMA";
    const isFinalInvoice =
      docType.toLowerCase() === "invoice" ||
      docType.toLowerCase() === "tax invoice" ||
      record.invoice_type === "FINAL";

    const fromInfo = resolveFromAddress(record);
    const billTo = resolveBillTo(record, client);
    const useQuotationBg = (isQuotation || isProforma || isFinalInvoice) && fs.existsSync(QUOTATION_BG_PATH);

    const hasPoppins = fs.existsSync(POPPINS_REGULAR_PATH) && fs.existsSync(POPPINS_BOLD_PATH);
    if (hasPoppins) {
      doc.registerFont("Poppins", POPPINS_REGULAR_PATH);
      doc.registerFont("Poppins-Bold", POPPINS_BOLD_PATH);
    }
    const fontRegular = hasPoppins ? "Poppins" : "Helvetica";
    const fontBold = hasPoppins ? "Poppins-Bold" : "Helvetica-Bold";

    const customLogo = decodeLogo(logo);
    const drawQuotationBg = () => {
      if (customLogo) {
        doc.image(customLogo.data, (doc.page.width - customLogo.width) / 2, 34, { width: customLogo.width });
        doc.moveTo(48, 132).lineTo(547, 132).lineWidth(1.5).strokeColor("#F33A3A").stroke().lineWidth(1);
      } else if (useQuotationBg) {
        doc.image(QUOTATION_BG_PATH, 0, 0, { width: doc.page.width, height: doc.page.height });
      }
    };

    let startY = 120;
    if (useQuotationBg) {
      drawQuotationBg();
      doc.on("pageAdded", drawQuotationBg);

      // Place QUOTATION / PRO FORMA INVOICE title and Issued Date / Valid Date cleanly below letterhead logo & divider
      doc.fillColor("#F33A3A").fontSize(16).font(fontBold).text(docType.toUpperCase(), 48, 152, {
        align: "center",
        width: 499
      });
      doc
        .fillColor("#121620")
        .fontSize(9)
        .font(fontBold)
        .text(`#${docNumber}`, 48, 173, { align: "center", width: 499 });
      const metaParts = [`Issued Date: ${docDate}`, `${secondaryDateLabel}: ${secondaryDate}`];
      if (!isProforma && !isFinalInvoice) {
        metaParts.push(`Status: ${record.status}`);
      }
      doc
        .fillColor("#555B68")
        .fontSize(8.5)
        .font(fontRegular)
        .text(metaParts.join("   |   "), 48, 186, {
          align: "center",
          width: 499
        });
      startY = 207;
    } else {
      // Top Header Banner (Invoices / fallback)
      const headerH = isQuotation ? 112 : 96;
      doc.rect(0, 0, doc.page.width, headerH).fill("#121620");
      doc.fillColor("#FFFFFF").fontSize(20).font(fontBold).text(fromInfo.name || COMPANY.name, 48, 26);
      doc.fillColor("#EAEECB").fontSize(9.5).font(fontRegular).text(COMPANY.tagline, 48, 52);
      doc.fillColor("#F33A3A").fontSize(14).font(fontBold).text(docType.toUpperCase(), 330, 22, {
        align: "right",
        width: 215
      });
      doc.fillColor("#FFFFFF").fontSize(10).font(fontRegular).text(`#${docNumber}`, 330, 42, {
        align: "right",
        width: 215
      });
      if (isQuotation) {
        doc
          .fillColor("#E5E7EB")
          .fontSize(8.5)
          .font(fontRegular)
          .text(`Issued Date: ${docDate}`, 330, 60, { align: "right", width: 215 })
          .text(`${secondaryDateLabel}: ${secondaryDate}`, 330, 74, { align: "right", width: 215 });
      }
      startY = headerH + 20;
    }

    // FROM ADDRESS
    const fromLines = [];
    if (fromInfo.name) fromLines.push(fromInfo.name);
    if (fromInfo.phone) fromLines.push(`Phone: ${fromInfo.phone}`);
    if (fromInfo.email) fromLines.push(`E-mail: ${fromInfo.email}`);
    if (fromInfo.gst) fromLines.push(`GSTIN: ${fromInfo.gst}`);
    if (fromInfo.address) fromLines.push(`Address: ${fromInfo.address}`);

    doc.fillColor("#121620").fontSize(10).font(fontBold).text("FROM ADDRESS", 48, startY);
    doc.fillColor("#555B68").fontSize(9).font(fontRegular);
    let fromY = startY + 15;
    if (fromLines.length === 0) {
      doc.text("—", 48, fromY, { width: 230 });
      fromY += 14;
    } else {
      for (const line of fromLines) {
        doc.text(line, 48, fromY, { width: 230 });
        fromY = doc.y + 2;
      }
    }

    // BILL TO
    const billLines = [];
    if (billTo.clientName) billLines.push(billTo.clientName);
    if (billTo.companyName) billLines.push(billTo.companyName);
    if (billTo.phone) billLines.push(`Phone: ${billTo.phone}`);
    if (billTo.email) billLines.push(`Email: ${billTo.email}`);
    if (record.hsn_code) billLines.push(`HSN Code: ${record.hsn_code}`);
    if (billTo.gst) billLines.push(`GSTIN: ${billTo.gst}`);
    if (billTo.address) billLines.push(`Address: ${billTo.address}`);

    doc.fillColor("#121620").fontSize(10).font(fontBold).text("BILL TO", 320, startY);
    doc.fillColor("#555B68").fontSize(9).font(fontRegular);
    let billY = startY + 15;
    if (billLines.length === 0) {
      doc.text("—", 320, billY, { width: 225 });
      billY += 14;
    } else {
      for (const line of billLines) {
        doc.text(line, 320, billY, { width: 225 });
        billY = doc.y + 2;
      }
    }

    // Content fills each page down to PAGE_BOTTOM before continuing on the next one.
    const PAGE_BOTTOM = 814;
    const TOP_CONT_Y = useQuotationBg ? 156 : 52;

    const termsList = resolveTermsList(record);
    const bank = resolveBankDetails(record);
    const bankLines = bank
      ? [
          bank.accountName && `Account Name: ${bank.accountName}`,
          bank.accountNo && `Account Number: ${bank.accountNo}`,
          bank.bankName && `Bank Name: ${bank.bankName}`,
          bank.ifsc && `IFSC: ${bank.ifsc}`
        ].filter(Boolean)
      : [];

    let y = Math.max(fromY, billY, startY + 56) + 8;
    const ensureSpace = (needed) => {
      if (y + needed <= PAGE_BOTTOM) return false;
      doc.addPage();
      y = TOP_CONT_Y;
      return true;
    };

    // One right edge for the price column and every summary amount.
    const PRICE_X = 450;
    const PRICE_RIGHT_X = 540;
    const hasHsn = [...items, ...(hasPlanB ? planB.items : [])].some((it) => it.hsn);
    const NAME_COL = { x: 84, width: hasHsn ? 112 : 128 };
    const DESC_COL = { x: hasHsn ? 202 : 218, width: hasHsn ? 112 : 142 };
    const HSN_COL = { x: 320, width: 46 };
    const QTY_COL = { x: 366, width: 26 };
    const RATE_COL = { x: 396, width: 68 };
    const itemAmount = (item) => Number(item.qty || 1) * Number(item.unitPrice || 0);

    const drawAmount = (amount, rowY, { bold = false, color = "#121620", negative = false } = {}) => {
      doc
        .fillColor(color)
        .font(bold ? fontBold : fontRegular)
        .fontSize(9)
        .text(`${negative ? "- " : ""}${formatAmount(amount)}`, PRICE_X, rowY, {
          width: PRICE_RIGHT_X - PRICE_X,
          align: "right",
          lineBreak: false
        });
    };

    const drawTableHeader = () => {
      doc.rect(48, y, 499, 24).fill("#121620");
      doc.fillColor("#FFFFFF").fontSize(8.5).font(fontBold);
      doc.text("S.NO", 56, y + 7, { width: 32, lineBreak: false });
      doc.text("SERVICES", NAME_COL.x, y + 7, { width: NAME_COL.width, lineBreak: false });
      doc.text("DELIVERABLES", DESC_COL.x, y + 7, { width: DESC_COL.width, lineBreak: false });
      if (hasHsn) doc.text("HSN/SAC", HSN_COL.x, y + 7, { width: HSN_COL.width, lineBreak: false });
      doc.text("QTY", QTY_COL.x, y + 7, { width: QTY_COL.width, align: "right", lineBreak: false });
      doc.text("RATE", RATE_COL.x, y + 7, { width: RATE_COL.width, align: "right", lineBreak: false });
      doc.text("AMOUNT", PRICE_X, y + 7, { width: PRICE_RIGHT_X - PRICE_X, align: "right", lineBreak: false });
      y += 28;
    };

    const measureItemRow = (item) => {
      doc.font(fontBold).fontSize(9);
      const nameH = doc.heightOfString(item.name || "Service", { width: NAME_COL.width });
      doc.font(fontRegular).fontSize(8.5);
      const delivH = doc.heightOfString(item.deliverables || item.description || "—", { width: DESC_COL.width });
      doc.fontSize(8);
      const hsnH = hasHsn ? doc.heightOfString(String(item.hsn || "—"), { width: HSN_COL.width }) : 0;
      return Math.max(24, Math.ceil(Math.max(nameH, delivH, hsnH)) + 12);
    };

    const drawItemsTable = (list, heading) => {
      // Never leave a heading or table header stranded without its first row.
      const headingH = heading ? 18 : 0;
      ensureSpace(headingH + 28 + (list.length > 0 ? measureItemRow(list[0]) : 0));
      if (heading) {
        doc.fillColor(heading.color).fontSize(11).font(fontBold).text(heading.text, 48, y);
        y += headingH;
      }
      drawTableHeader();
      list.forEach((item, idx) => {
        const rowH = measureItemRow(item);
        if (ensureSpace(rowH)) drawTableHeader();
        if (idx % 2 === 1) {
          doc.rect(48, y - 2, 499, rowH).fill("#F8F9FB");
        }
        doc.fillColor("#121620").font(fontRegular).fontSize(9).text(String(idx + 1), 56, y + 4, { width: 32 });
        doc.font(fontBold).text(item.name || "Service", NAME_COL.x, y + 4, { width: NAME_COL.width });
        doc
          .fillColor("#555B68")
          .font(fontRegular)
          .fontSize(8.5)
          .text(item.deliverables || item.description || "—", DESC_COL.x, y + 4, { width: DESC_COL.width });
        doc
          .fillColor("#121620")
          .fontSize(9)
          .text(String(Number(item.qty || 1)), QTY_COL.x, y + 4, { width: QTY_COL.width, align: "right", lineBreak: false })
          .text(formatAmount(item.unitPrice), RATE_COL.x, y + 4, { width: RATE_COL.width, align: "right", lineBreak: false });
        if (hasHsn) doc.fontSize(8).text(String(item.hsn || "—"), HSN_COL.x, y + 4, { width: HSN_COL.width });
        drawAmount(itemAmount(item), y + 4);
        y += rowH + 2;
      });
    };

    const summaryRows = buildSummaryRows(record, hasPlanB);
    const planBSummaryRows = hasPlanB ? buildPlanBSummaryRows(record, planB) : [];
    const allSummaryRows = [...summaryRows, ...planBSummaryRows];
    doc.font(fontBold).fontSize(9);
    const amountW = Math.max(
      ...allSummaryRows.map((r) => doc.widthOfString(`${r.negative ? "- " : ""}${formatAmount(r.amount)}`))
    );
    const labelW = Math.ceil(Math.max(...allSummaryRows.map((r) => doc.widthOfString(r.label)))) + 6;
    const labelX = PRICE_RIGHT_X - amountW - 18 - labelW;

    const drawSummary = (rows) => {
      // Totals stay together so a total is never separated from its subtotal.
      ensureSpace(14 + rows.length * 16);
      y += 6;
      doc.moveTo(labelX, y).lineTo(PRICE_RIGHT_X, y).strokeColor("#D0D5DD").stroke();
      y += 8;
      for (const { label, amount, bold = false, color = "#121620", negative = false } of rows) {
        doc
          .fillColor(color)
          .font(bold ? fontBold : fontRegular)
          .fontSize(9)
          .text(label, labelX, y, { width: labelW, align: "right", lineBreak: false });
        drawAmount(amount, y, { bold, color, negative });
        y += 16;
      }
    };

    if (!useQuotationBg) {
      doc.rect(48, y, 499, 34).fill("#F2F4F7");
      doc.fillColor("#121620").fontSize(9).font(fontBold);
      doc.text(`Issued Date: ${docDate}`, 60, y + 11);
      doc.text(`${secondaryDateLabel}: ${secondaryDate}`, 220, y + 11);
      if (!isProforma && !isFinalInvoice) {
        doc.text(`Status: ${record.status}`, 400, y + 11);
      }
      y += 50;
    }

    drawItemsTable(items, hasPlanB ? { text: "PLAN A", color: "#F33A3A" } : null);
    drawSummary(summaryRows);
    if (hasPlanB) {
      y += 10;
      drawItemsTable(planB.items, { text: "PLAN B", color: "#2563EB" });
      drawSummary(planBSummaryRows);
    }

    const drawNoteLine = (text, gap) => {
      doc.font(fontRegular).fontSize(8);
      ensureSpace(doc.heightOfString(text, { width: 499 }));
      doc.fillColor("#555B68").text(text, 48, y, { width: 499 });
      y = doc.y + gap;
    };
    const drawNoteBlock = (title, lines, gap, keepTogether = false) => {
      if (lines.length === 0) return;
      y += 12;
      doc.font(fontRegular).fontSize(8);
      const heights = lines.map((line) => doc.heightOfString(line, { width: 499 }) + gap);
      ensureSpace(17 + (keepTogether ? heights.reduce((sum, h) => sum + h, 0) : heights[0]));
      doc.fillColor("#121620").font(fontBold).fontSize(9).text(title, 48, y);
      y = doc.y + 3;
      lines.forEach((line) => drawNoteLine(line, gap));
    };
    drawNoteBlock("Terms & Conditions", termsList.map((point, idx) => `${idx + 1}. ${point}`), 1.5);
    drawNoteBlock("Bank Details", bankLines, 1.2, true);

    doc.end();
  });
}

async function buildDocxBuffer(docType, record, client, logo = "") {
  const customLogo = decodeLogo(logo);
  const items = safeJson(record.items_json, []);
  const planB = safeJson(record.plan_b_json, null);
  const isQuotation = docType.toLowerCase() === "quotation";
  const hasPlanB = Boolean(isQuotation && planB && planB.enabled && Array.isArray(planB.items) && planB.items.length > 0);
  const isProforma = docType.toLowerCase() === "proforma invoice" || record.invoice_type === "PROFORMA";
  const isFinalInvoice =
    docType.toLowerCase() === "invoice" ||
    docType.toLowerCase() === "tax invoice" ||
    record.invoice_type === "FINAL";
  const docNumber = record.quotation_number || record.invoice_number;
  const docDate = record.quotation_date || record.invoice_date;
  const secondaryLabel = record.validity_date ? "Valid Date" : "Due Date";
  const secondaryDate = record.validity_date || record.due_date || "-";
  const fromInfo = resolveFromAddress(record);
  const billTo = resolveBillTo(record, client);
  const termsList = resolveTermsList(record);
  const bank = resolveBankDetails(record);

  const useQuotationBg = (isQuotation || isProforma || isFinalInvoice) && fs.existsSync(QUOTATION_BG_PATH);

  // Exact A4 geometry matching buildPdfBuffer (1pt = 20 twips, content width = 499pt = 9980 twips)
  const CONTENT_W = 9980;
  const hasHsn = [...items, ...(hasPlanB ? planB.items : [])].some((it) => it.hsn);
  const COL_W = hasHsn
    ? { sno: 720, service: 2260, deliverables: 2200, hsn: 1060, qty: 700, rate: 1440, price: 1600 }
    : { sno: 720, service: 2560, deliverables: 2900, hsn: 0, qty: 700, rate: 1440, price: 1660 };

  const noneBorder = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
  const noTableBorders = {
    top: noneBorder,
    bottom: noneBorder,
    left: noneBorder,
    right: noneBorder,
    insideHorizontal: noneBorder,
    insideVertical: noneBorder
  };
  const cellNoBorders = { top: noneBorder, bottom: noneBorder, left: noneBorder, right: noneBorder };
  const summaryTopRule = {
    top: { style: BorderStyle.SINGLE, size: 4, color: "D0D5DD" },
    bottom: noneBorder,
    left: noneBorder,
    right: noneBorder
  };

  const makeHeaderCell = (text, width, align = AlignmentType.LEFT, columnSpan = 1, padLeft = 100, padRight = 100) =>
    new TableCell({
      columnSpan,
      width: { size: width, type: WidthType.DXA },
      verticalAlign: VerticalAlign.CENTER,
      shading: { type: ShadingType.CLEAR, color: "auto", fill: "121620" },
      borders: cellNoBorders,
      margins: { top: 100, bottom: 100, left: padLeft, right: padRight },
      children: [
        new Paragraph({
          alignment: align,
          spacing: { before: 0, after: 0 },
          children: [new TextRun({ text, bold: true, font: "Poppins", size: 17, color: "FFFFFF" })]
        })
      ]
    });

  const makeItemTable = (list) => {
    const headerRow = new TableRow({
      tableHeader: true,
      cantSplit: true,
      children: [
        makeHeaderCell("S.NO", COL_W.sno, AlignmentType.LEFT, 1, 140, 60),
        makeHeaderCell("SERVICES", COL_W.service, AlignmentType.LEFT, 1, 60, 60),
        makeHeaderCell("DELIVERABLES", COL_W.deliverables, AlignmentType.LEFT, 1, 60, 60),
        ...(hasHsn ? [makeHeaderCell("HSN/SAC", COL_W.hsn, AlignmentType.LEFT, 1, 60, 20)] : []),
        makeHeaderCell("QTY", COL_W.qty, AlignmentType.RIGHT, 1, 40, 60),
        makeHeaderCell("RATE", COL_W.rate, AlignmentType.RIGHT, 1, 40, 60),
        makeHeaderCell("AMOUNT", COL_W.price, AlignmentType.RIGHT, 1, 40, 140)
      ]
    });

    const dataRows = list.map((item, idx) => {
      const qty = Number(item.qty || 1);
      const price = Number(item.unitPrice || 0);
      const fill = idx % 2 === 1 ? "F8F9FB" : "FFFFFF";
      const shading = { type: ShadingType.CLEAR, color: "auto", fill };
      const cell = (text, width, { bold = false, color = "121620", size = 18, align = AlignmentType.LEFT, padLeft = 60, padRight = 60 } = {}) =>
        new TableCell({
          width: { size: width, type: WidthType.DXA },
          verticalAlign: VerticalAlign.TOP,
          shading,
          borders: cellNoBorders,
          margins: { top: 90, bottom: 90, left: padLeft, right: padRight },
          children: [
            new Paragraph({
              alignment: align,
              spacing: { before: 0, after: 0 },
              children: [new TextRun({ text: String(text), bold, font: "Poppins", size, color })]
            })
          ]
        });

      return new TableRow({
        cantSplit: true,
        children: [
          cell(idx + 1, COL_W.sno, { padLeft: 140 }),
          cell(item.name || "Service", COL_W.service, { bold: true }),
          cell(item.deliverables || item.description || "—", COL_W.deliverables, { color: "555B68", size: 17 }),
          ...(hasHsn ? [cell(item.hsn || "—", COL_W.hsn, { size: 16, padRight: 20 })] : []),
          cell(qty, COL_W.qty, { align: AlignmentType.RIGHT, padLeft: 40, padRight: 60 }),
          cell(formatAmount(price), COL_W.rate, { align: AlignmentType.RIGHT, padLeft: 20, padRight: 60 }),
          cell(formatAmount(qty * price), COL_W.price, { align: AlignmentType.RIGHT, padLeft: 40, padRight: 140 })
        ]
      });
    });

    return new Table({
      width: { size: CONTENT_W, type: WidthType.DXA },
      layout: TableLayoutType.FIXED,
      columnWidths: Object.values(COL_W).filter(Boolean),
      borders: noTableBorders,
      rows: [headerRow, ...dataRows]
    });
  };

  const makeSummaryTable = (summaryRows) => {
    const labelW = 2200;
    const priceColW = 1760;
    const spacerW = CONTENT_W - labelW - priceColW;
    return new Table({
      width: { size: CONTENT_W, type: WidthType.DXA },
      layout: TableLayoutType.FIXED,
      columnWidths: [spacerW, labelW, priceColW],
      borders: noTableBorders,
      rows: summaryRows.map((row, idx) => {
        const borders = idx === 0 ? summaryTopRule : cellNoBorders;
        const padTop = idx === 0 ? 110 : 35;
        const color = (row.color || "#121620").replace("#", "");
        const bold = Boolean(row.bold);
        const amountText = `${row.negative ? "- " : ""}${formatAmount(row.amount)}`;

        return new TableRow({
          cantSplit: true,
          children: [
            new TableCell({
              width: { size: spacerW, type: WidthType.DXA },
              borders: cellNoBorders,
              margins: { top: 0, bottom: 0, left: 0, right: 0 },
              children: [new Paragraph({ spacing: { before: 0, after: 0 }, text: "" })]
            }),
            new TableCell({
              width: { size: labelW, type: WidthType.DXA },
              borders,
              margins: { top: padTop, bottom: 35, left: 0, right: 160 },
              children: [
                new Paragraph({
                  alignment: AlignmentType.RIGHT,
                  spacing: { before: 0, after: 0 },
                  children: [new TextRun({ text: row.label, bold, font: "Poppins", size: 18, color })]
                })
              ]
            }),
            new TableCell({
              width: { size: priceColW, type: WidthType.DXA },
              borders,
              margins: { top: padTop, bottom: 35, left: 20, right: 140 },
              children: [
                new Paragraph({
                  alignment: AlignmentType.RIGHT,
                  spacing: { before: 0, after: 0 },
                  children: [new TextRun({ text: amountText, bold, font: "Poppins", size: 18, color })]
                })
              ]
            })
          ]
        });
      })
    });
  };

  const fromLines = [
    fromInfo.name,
    fromInfo.phone && `Phone: ${fromInfo.phone}`,
    fromInfo.email && `E-mail: ${fromInfo.email}`,
    fromInfo.gst && `GSTIN: ${fromInfo.gst}`,
    fromInfo.address && `Address: ${fromInfo.address}`
  ].filter(Boolean);
  const billLines = [
    billTo.clientName,
    billTo.companyName,
    billTo.phone && `Phone: ${billTo.phone}`,
    billTo.email && `Email: ${billTo.email}`,
    record.hsn_code && `HSN Code: ${record.hsn_code}`,
    billTo.gst && `GSTIN: ${billTo.gst}`,
    billTo.address && `Address: ${billTo.address}`
  ].filter(Boolean);
  const bankLines = bank
    ? [
        bank.accountName && `Account Name: ${bank.accountName}`,
        bank.accountNo && `Account Number: ${bank.accountNo}`,
        bank.bankName && `Bank Name: ${bank.bankName}`,
        bank.ifsc && `IFSC: ${bank.ifsc}`
      ].filter(Boolean)
    : [];

  const metaParts = [`Issued Date: ${docDate}`, `${secondaryLabel}: ${secondaryDate}`];
  if (!isProforma && !isFinalInvoice) {
    metaParts.push(`Status: ${record.status}`);
  }

  const planASummaryRows = buildSummaryRows(record, hasPlanB);
  const planBSummaryRows = hasPlanB ? buildPlanBSummaryRows(record, planB) : [];

  const addressTable = new Table({
    width: { size: CONTENT_W, type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    columnWidths: [5440, 4540],
    borders: noTableBorders,
    rows: [
      new TableRow({
        cantSplit: true,
        children: [
          new TableCell({
            width: { size: 5440, type: WidthType.DXA },
            borders: cellNoBorders,
            margins: { top: 0, bottom: 0, left: 0, right: 200 },
            children: [
              new Paragraph({
                spacing: { before: 0, after: 60 },
                children: [new TextRun({ text: "FROM ADDRESS", bold: true, font: "Poppins", size: 20, color: "121620" })]
              }),
              ...(fromLines.length > 0 ? fromLines : ["—"]).map(
                (line) =>
                  new Paragraph({
                    spacing: { before: 0, after: 30 },
                    children: [new TextRun({ text: line, font: "Poppins", size: 18, color: "555B68" })]
                  })
              )
            ]
          }),
          new TableCell({
            width: { size: 4540, type: WidthType.DXA },
            borders: cellNoBorders,
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
            children: [
              new Paragraph({
                spacing: { before: 0, after: 60 },
                children: [new TextRun({ text: "BILL TO", bold: true, font: "Poppins", size: 20, color: "121620" })]
              }),
              ...(billLines.length > 0 ? billLines : ["—"]).map(
                (line) =>
                  new Paragraph({
                    spacing: { before: 0, after: 30 },
                    children: [new TextRun({ text: line, font: "Poppins", size: 18, color: "555B68" })]
                  })
              )
            ]
          })
        ]
      })
    ]
  });

  const children = [
    ...(useQuotationBg
      ? [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 0, after: 40 },
            children: [new TextRun({ text: docType.toUpperCase(), bold: true, font: "Poppins", size: 32, color: "F33A3A" })]
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 0, after: 30 },
            children: [new TextRun({ text: `#${docNumber}`, bold: true, font: "Poppins", size: 18, color: "121620" })]
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 0, after: 220 },
            children: [new TextRun({ text: metaParts.join("   |   "), font: "Poppins", size: 17, color: "555B68" })]
          })
        ]
      : [
          new Paragraph({
            spacing: { before: 0, after: 40 },
            children: [
              new TextRun({ text: `${fromInfo.name || COMPANY.name} — ${docType.toUpperCase()}`, bold: true, font: "Poppins", size: 30, color: "121620" })
            ]
          }),
          new Paragraph({
            spacing: { before: 0, after: 180 },
            children: [new TextRun({ text: `#${docNumber}   |   ${metaParts.join("   |   ")}`, font: "Poppins", size: 17, color: "555B68" })]
          })
        ]),
    addressTable,
    new Paragraph({ spacing: { before: 0, after: 160 }, text: "" }),
    ...(hasPlanB
      ? [
          new Paragraph({
            keepNext: true,
            spacing: { before: 0, after: 80 },
            children: [new TextRun({ text: "PLAN A", bold: true, font: "Poppins", size: 22, color: "F33A3A" })]
          })
        ]
      : []),
    makeItemTable(items),
    new Paragraph({ spacing: { before: 0, after: 140 }, text: "" }),
    makeSummaryTable(planASummaryRows),
    ...(hasPlanB
      ? [
          new Paragraph({ spacing: { before: 0, after: 200 }, text: "" }),
          new Paragraph({
            keepNext: true,
            spacing: { before: 0, after: 80 },
            children: [new TextRun({ text: "PLAN B", bold: true, font: "Poppins", size: 22, color: "2563EB" })]
          }),
          makeItemTable(planB.items),
          new Paragraph({ spacing: { before: 0, after: 140 }, text: "" }),
          makeSummaryTable(planBSummaryRows)
        ]
      : []),
    ...(termsList.length > 0
      ? [
          new Paragraph({
            keepNext: true,
            spacing: { before: 260, after: 60 },
            children: [new TextRun({ text: "Terms & Conditions", bold: true, font: "Poppins", size: 18, color: "121620" })]
          }),
          ...termsList.map(
            (point, idx) =>
              new Paragraph({
                spacing: { before: 0, after: 35 },
                children: [new TextRun({ text: `${idx + 1}. ${point}`, font: "Poppins", size: 16, color: "555B68" })]
              })
          )
        ]
      : []),
    ...(bankLines.length > 0
      ? [
          new Paragraph({
            keepNext: true,
            spacing: { before: termsList.length > 0 ? 180 : 260, after: 60 },
            children: [new TextRun({ text: "Bank Details", bold: true, font: "Poppins", size: 18, color: "121620" })]
          }),
          ...bankLines.map(
            (bLine) =>
              new Paragraph({
                spacing: { before: 0, after: 30 },
                children: [new TextRun({ text: bLine, font: "Poppins", size: 16, color: "555B68" })]
              })
          )
        ]
      : [])
  ];

  const sectionConfig = {
    properties: {
      page: {
        size: { width: 11906, height: 16838 }, // A4 (595.28 x 841.89 pt)
        margin: useQuotationBg
          ? { top: 3040, bottom: 1080, left: 960, right: 960, header: 0, footer: 0 }
          : { top: 960, bottom: 960, left: 960, right: 960 }
      }
    },
    headers: useQuotationBg
      ? {
          default: new Header({
            children: [
              new Paragraph({
                children: [
                  new ImageRun({
                    type: customLogo ? customLogo.type : "png",
                    data: customLogo ? customLogo.data : fs.readFileSync(QUOTATION_BG_PATH),
                    transformation: customLogo
                      ? { width: Math.round((customLogo.width * 96) / 72), height: Math.round((customLogo.height * 96) / 72) }
                      : { width: 794, height: 1123 },
                    floating: {
                      horizontalPosition: {
                        relative: HorizontalPositionRelativeFrom.PAGE,
                        offset: customLogo ? Math.round(((595.28 - customLogo.width) / 2) * 12700) : 0
                      },
                      verticalPosition: {
                        relative: VerticalPositionRelativeFrom.PAGE,
                        offset: customLogo ? 34 * 12700 : 0
                      },
                      behindDocument: true
                    }
                  })
                ]
              })
            ]
          })
        }
      : undefined,
    children
  };

  const wordDoc = new Document({
    sections: [sectionConfig]
  });

  return Packer.toBuffer(wordDoc);
}

module.exports = {
  buildPdfBuffer,
  buildDocxBuffer
};
