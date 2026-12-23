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
const DOCUMENT_LAST_PAGE_PATH = path.join(__dirname, "assets", "document-last-page.jpg");
const DOCUMENT_FOOTER_PATH = path.join(__dirname, "assets", "document-footer.jpg");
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

function formatCurrency(amount) {
  return `INR ${formatAmount(amount)}`;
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

function resolveBillTo(record, client, { includeClientCode = true } = {}) {
  const raw = safeJson(record.bill_to_json, null);
  if (raw && Object.keys(raw).length > 0) {
    const syncedClientName = client && client.client_name
      ? `${client.client_name}${includeClientCode && client.client_code ? ` (${client.client_code})` : ""}`
      : (raw.clientName || "").trim();
    const syncedCompanyName = client && client.company_name
      ? client.company_name
      : (raw.companyName || "").trim();
    return {
      clientName: syncedClientName,
      companyName: syncedCompanyName,
      phone: (raw.phone || (client && client.phone) || "").trim(),
      email: (raw.email || (client && client.email) || "").trim(),
      gst: (raw.gst || "").trim(),
      address: (raw.address || (client && client.address) || "").trim()
    };
  }
  if (client) {
    return {
      clientName: client.client_name
        ? `${client.client_name}${includeClientCode && client.client_code ? ` (${client.client_code})` : ""}`
        : "",
      companyName: client.company_name || "",
      phone: client.phone || "",
      email: client.email || "",
      gst: "",
      address: client.address || ""
    };
  }
  return { clientName: "", companyName: "", phone: "", email: "", gst: "", address: "" };
}

function resolveTermsList(record) {
  const arr = safeJson(record.terms_json, null);
  if (Array.isArray(arr) && arr.length > 0) {
    return arr.map((t) => String(t || "").trim()).filter(Boolean);
  }
  const text = record.terms || record.notes || "";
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
  if (gstRate > 0 || gstAmt > 0) rows.push({ label: `GST (${gstRate}%)`, amount: gstAmt });

  if (rows.length === 0 && (Number(record.tax_rate || 0) > 0 || Number(record.tax_amount || 0) > 0)) {
    rows.push({ label: `GST (${record.tax_rate}%)`, amount: Number(record.tax_amount || 0) });
  }
  return rows;
}

function buildPdfBuffer(docType, record, client) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: "A4" });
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
    const isProforma = docType.toLowerCase() === "pro forma invoice" || record.invoice_type === "PROFORMA";
    const isFinalInvoice =
      docType.toLowerCase() === "invoice" ||
      docType.toLowerCase() === "tax invoice" ||
      record.invoice_type === "FINAL";

    const fromInfo = resolveFromAddress(record);
    const billTo = resolveBillTo(record, client, { includeClientCode: !isQuotation });
    const showCurrencyPrefix = !isQuotation;
    const useQuotationBg = (isQuotation || isProforma || isFinalInvoice) && fs.existsSync(QUOTATION_BG_PATH);

    const hasPoppins = fs.existsSync(POPPINS_REGULAR_PATH) && fs.existsSync(POPPINS_BOLD_PATH);
    if (hasPoppins) {
      doc.registerFont("Poppins", POPPINS_REGULAR_PATH);
      doc.registerFont("Poppins-Bold", POPPINS_BOLD_PATH);
    }
    const fontRegular = hasPoppins ? "Poppins" : "Helvetica";
    const fontBold = hasPoppins ? "Poppins-Bold" : "Helvetica-Bold";

    let pageNum = 1;
    doc.on("pageAdded", () => {
      pageNum += 1;
    });

    const drawQuotationBg = () => {
      if (useQuotationBg) {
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
        .text(`#${docNumber}`, 48, 170, { align: "center", width: 499 });
      const metaParts = [`Issued Date: ${docDate}`, `${secondaryDateLabel}: ${secondaryDate}`];
      if (!isProforma && !isFinalInvoice) {
        metaParts.push(`Status: ${record.status}`);
      }
      doc
        .fillColor("#555B68")
        .fontSize(8.5)
        .font(fontRegular)
        .text(metaParts.join("   |   "), 48, 183, {
          align: "center",
          width: 499
        });
      startY = 204;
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
    if (fromInfo.address) fromLines.push(fromInfo.address);
    if (fromInfo.phone) fromLines.push(`Phone: ${fromInfo.phone}`);
    if (fromInfo.email) fromLines.push(`E-mail: ${fromInfo.email}`);
    if (fromInfo.gst) fromLines.push(`GSTIN: ${fromInfo.gst}`);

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
    if (billTo.address) billLines.push(billTo.address);
    if (billTo.phone) billLines.push(`Phone: ${billTo.phone}`);
    if (billTo.email) billLines.push(`Email: ${billTo.email}`);
    if (record.hsn_code) billLines.push(`HSN Code: ${record.hsn_code}`);
    if (billTo.gst) billLines.push(`GSTIN: ${billTo.gst}`);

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

    const hasEndingFooter =
      (isQuotation || isProforma || isFinalInvoice) && fs.existsSync(DOCUMENT_LAST_PAGE_PATH);
    // Align with the actual top of "Regards," in document-last-page.jpg (~635pt) with zero Y-shift
    // so the watermark stays seamlessly aligned with quotation-bg.png.
    const FOOTER_START_Y = 630;
    const LAST_PAGE_BOTTOM = hasEndingFooter ? FOOTER_START_Y - 4 : useQuotationBg ? 745 : 775;
    // Intermediate pages (without the ending footer) can use the full printable height so Plan B
    // flows right beneath Plan A without leaving a large empty gap at the bottom of page 1.
    const BODY_PAGE_BOTTOM = useQuotationBg ? 775 : 775;
    const PAGE_BOTTOM = LAST_PAGE_BOTTOM;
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
    const hasTrailingNotes = termsList.length > 0 || bankLines.length > 0;

    let y = Math.max(fromY, billY, startY + 56) + 8;
    const ensureSpace = (needed, limit = PAGE_BOTTOM) => {
      if (y + needed > limit) {
        doc.addPage();
        y = TOP_CONT_Y;
        return true;
      }
      return false;
    };

    // Shared price-column coordinates so table item prices and all summary rows align razor-sharp.
    const PRICE_MINUS_X = 454;
    const PRICE_INR_X = 462;
    const PRICE_NUM_X = 480;
    const PRICE_NUM_W = 60;
    const PRICE_RIGHT_X = PRICE_NUM_X + PRICE_NUM_W; // 540

    const drawAlignedPrice = (amount, rowY, { bold = false, color = "#121620", negative = false } = {}) => {
      doc.fillColor(color).font(bold ? fontBold : fontRegular).fontSize(9);
      if (showCurrencyPrefix) {
        if (negative) {
          doc.text("-", PRICE_MINUS_X, rowY, { width: 7, align: "right", lineBreak: false });
        }
        doc.text("INR", PRICE_INR_X, rowY, { width: 18, align: "left", lineBreak: false });
        doc.text(formatAmount(amount), PRICE_NUM_X, rowY, { width: PRICE_NUM_W, align: "right", lineBreak: false });
      } else {
        const value = negative ? `-${formatAmount(amount)}` : formatAmount(amount);
        doc.text(value, PRICE_INR_X, rowY, { width: PRICE_RIGHT_X - PRICE_INR_X, align: "right", lineBreak: false });
      }
    };

    const drawTableHeader = () => {
      doc.rect(48, y, 499, 24).fill("#121620");
      doc.fillColor("#FFFFFF").fontSize(8.5).font(fontBold);
      doc.text("S.NO", 56, y + 7, { width: 32, lineBreak: false });
      doc.text("SERVICES", 92, y + 7, { width: 140, lineBreak: false });
      doc.text("DELIVERABLES", 238, y + 7, { width: 160, lineBreak: false });
      doc.text("QTY", 400, y + 7, { width: 38, align: "right", lineBreak: false });
      doc.text("PRICE", PRICE_INR_X, y + 7, { width: PRICE_RIGHT_X - PRICE_INR_X, align: "right", lineBreak: false });
      y += 28;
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

    ensureSpace(56);
    if (hasPlanB) {
      doc.fillColor("#F33A3A").fontSize(11).font(fontBold).text("PLAN A", 48, y);
      y += 18;
    }
    drawTableHeader();

    items.forEach((item, idx) => {
      const qty = Number(item.qty || 1);
      const price = Number(item.unitPrice || 0);
      const itemName = item.name || "Service";
      const deliverables = item.deliverables || item.description || "—";

      doc.font(fontBold).fontSize(9);
      const nameH = doc.heightOfString(itemName, { width: 140 });
      doc.font(fontRegular).fontSize(8.5);
      const delivH = doc.heightOfString(deliverables, { width: 160 });
      const rowH = Math.max(24, Math.ceil(Math.max(nameH, delivH)) + 12);

      if (ensureSpace(rowH + 4)) {
        drawTableHeader();
      }

      if (idx % 2 === 1) {
        doc.rect(48, y - 2, 499, rowH).fill("#F8F9FB");
      }
      doc.fillColor("#121620").font(fontRegular).fontSize(9).text(String(idx + 1), 56, y + 4, { width: 32 });
      doc.fillColor("#121620").font(fontBold).fontSize(9).text(itemName, 92, y + 4, { width: 140 });
      doc
        .fillColor("#555B68")
        .font(fontRegular)
        .fontSize(8.5)
        .text(deliverables, 238, y + 4, { width: 160 });
      doc.fillColor("#121620").font(fontRegular).fontSize(9);
      doc.text(String(qty), 400, y + 4, { width: 38, align: "right", lineBreak: false });
      drawAlignedPrice(price, y + 4, { bold: false, color: "#121620" });
      y += rowH + 2;
    });

    // Totals
    const taxRows = buildTaxRows(record);
    const hasPaid = record.paid_amount !== undefined && record.paid_amount !== null;
    const allSummaryAmounts = [
      record.subtotal,
      ...taxRows.map((tr) => tr.amount),
      Number(record.discount) > 0 ? record.discount : 0,
      record.grand_total,
      ...(hasPlanB
        ? [
            planB.subtotal || 0,
            planB.cgstAmount || 0,
            planB.sgstAmount || 0,
            planB.gstAmount || 0,
            planB.discount || 0,
            planB.grandTotal || 0
          ]
        : []),
      ...(hasPaid
        ? [
            Number(record.paid_amount || 0),
            Math.max(0, +(Number(record.grand_total || 0) - Number(record.paid_amount || 0)).toFixed(2))
          ]
        : [])
    ];
    const allSummaryLabels = [
      "Subtotal",
      ...taxRows.map((tr) => tr.label),
      ...(Number(record.discount) > 0 ? ["Discount"] : []),
      hasPlanB ? "Plan A Total Price" : "Total Price",
      ...(hasPlanB
        ? [
            "Plan B Subtotal",
            ...(Number(planB.cgstAmount || 0) > 0 ? [`CGST (${record.cgst_rate || 0}%)`] : []),
            ...(Number(planB.sgstAmount || 0) > 0 ? [`SGST (${record.sgst_rate || 0}%)`] : []),
            ...(Number(planB.gstAmount || 0) > 0 ? [`GST (${record.gst_rate || 0}%)`] : []),
            ...(Number(planB.discount || 0) > 0 ? ["Discount"] : []),
            "Plan B Total Price"
          ]
        : []),
      ...(hasPaid ? ["Paid Amount", "Remaining Amount"] : [])
    ];
    doc.font(fontBold).fontSize(9);
    const maxAmountW = Math.max(...allSummaryAmounts.map((a) => doc.widthOfString(formatAmount(a))), 36);
    const maxLabelW = Math.max(...allSummaryLabels.map((l) => doc.widthOfString(l)), 40);
    const hasDiscountRow =
      Number(record.discount) > 0 || (hasPlanB && Number(planB.discount || 0) > 0);
    const SUMMARY_LABEL_RIGHT_X = showCurrencyPrefix
      ? hasDiscountRow
        ? PRICE_MINUS_X - 10
        : PRICE_INR_X - 12
      : PRICE_RIGHT_X - maxAmountW - (hasDiscountRow ? 18 : 14);
    const SUMMARY_LABEL_W = Math.ceil(maxLabelW) + 6;
    const SUMMARY_LABEL_X = SUMMARY_LABEL_RIGHT_X - SUMMARY_LABEL_W;
    const SUMMARY_RULE_X = Math.max(315, SUMMARY_LABEL_X - 2);

    const totalRowsCount = 2 + taxRows.length + (Number(record.discount) > 0 ? 1 : 0) + (hasPaid ? 2 : 0);
    ensureSpace(totalRowsCount * 16 + 22);

    const summaryStartY = y + 12;
    y = summaryStartY;
    doc.moveTo(SUMMARY_RULE_X, y).lineTo(PRICE_RIGHT_X, y).strokeColor("#D0D5DD").stroke();
    y += 8;

    const addTotalRow = (label, amount, bold = false, color = "#121620", limit = PAGE_BOTTOM, negative = false) => {
      ensureSpace(18, limit);
      doc.fillColor(color).font(bold ? fontBold : fontRegular).fontSize(9);
      doc.text(label, SUMMARY_LABEL_X, y, { width: SUMMARY_LABEL_W, align: "right", lineBreak: false });
      drawAlignedPrice(amount, y, { bold, color, negative });
      y += 16;
    };

    addTotalRow("Subtotal", record.subtotal);
    for (const tr of taxRows) {
      addTotalRow(tr.label, tr.amount);
    }
    if (Number(record.discount) > 0) {
      addTotalRow("Discount", record.discount, false, "#121620", PAGE_BOTTOM, true);
    }
    addTotalRow(hasPlanB ? "Plan A Total Price" : "Total Price", record.grand_total, true, "#F33A3A");

    if (hasPlanB) {
      const planBTaxCount =
        (Number(planB.cgstAmount || 0) > 0 ? 1 : 0) +
        (Number(planB.sgstAmount || 0) > 0 ? 1 : 0) +
        (Number(planB.gstAmount || 0) > 0 ? 1 : 0);
      const planBTotalRows = 2 + planBTaxCount + (Number(planB.discount || 0) > 0 ? 1 : 0);
      const planBTotalsH = 10 + 8 + planBTotalRows * 16;

      const measureItemRowH = (item) => {
        const itemName = item.name || "Service";
        const deliverables = item.deliverables || item.description || "—";
        doc.font(fontBold).fontSize(9);
        const nameH = doc.heightOfString(itemName, { width: 140 });
        doc.font(fontRegular).fontSize(8.5);
        const delivH = doc.heightOfString(deliverables, { width: 160 });
        return Math.max(24, Math.ceil(Math.max(nameH, delivH)) + 12);
      };

      const planBRowHeights = planB.items.map(measureItemRowH);
      const planBItemsH = planBRowHeights.reduce((sum, h) => sum + h + 2, 0);
      const planBFullBlockH = 18 + 28 + planBItemsH + planBTotalsH;

      // When trailing Terms/Bank Details exist, Plan B can flow right under Plan A using the full
      // page height (no big empty gap on page 1); trailing notes then share the last page with the footer.
      // Only when there are NO trailing notes do we bound Plan B to LAST_PAGE_BOTTOM to avoid a blank footer-only page.
      const planBLimit = hasTrailingNotes ? BODY_PAGE_BOTTOM : LAST_PAGE_BOTTOM;
      const brokeForPlanB = ensureSpace(14 + planBFullBlockH, planBLimit);
      if (!brokeForPlanB) {
        y += 14;
      }

      doc.fillColor("#2563EB").fontSize(11).font(fontBold).text("PLAN B", 48, y);
      y += 18;
      drawTableHeader();

      planB.items.forEach((item, idx) => {
        const qty = Number(item.qty || 1);
        const price = Number(item.unitPrice || 0);
        const itemName = item.name || "Service";
        const deliverables = item.deliverables || item.description || "—";
        const rowH = planBRowHeights[idx];
        const isLastItem = idx === planB.items.length - 1;
        // If Plan B spans more than one page, carry its last row with the totals so totals are never orphaned.
        const neededH = isLastItem ? rowH + 2 + planBTotalsH : rowH + 4;

        if (ensureSpace(neededH, planBLimit)) {
          drawTableHeader();
        }
        if (idx % 2 === 1) {
          doc.rect(48, y - 2, 499, rowH).fill("#F8F9FB");
        }
        doc.fillColor("#121620").font(fontRegular).fontSize(9).text(String(idx + 1), 56, y + 4, { width: 32 });
        doc.fillColor("#121620").font(fontBold).fontSize(9).text(itemName, 92, y + 4, { width: 140 });
        doc.fillColor("#555B68").font(fontRegular).fontSize(8.5).text(deliverables, 238, y + 4, { width: 160 });
        doc.fillColor("#121620").font(fontRegular).fontSize(9);
        doc.text(String(qty), 400, y + 4, { width: 38, align: "right", lineBreak: false });
        drawAlignedPrice(price, y + 4, { bold: false, color: "#121620" });
        y += rowH + 2;
      });

      y += 10;
      doc.moveTo(SUMMARY_RULE_X, y).lineTo(PRICE_RIGHT_X, y).strokeColor("#D0D5DD").stroke();
      y += 8;
      addTotalRow("Plan B Subtotal", planB.subtotal || 0, false, "#121620", planBLimit);
      if (Number(planB.cgstAmount || 0) > 0) addTotalRow(`CGST (${record.cgst_rate || 0}%)`, planB.cgstAmount, false, "#121620", planBLimit);
      if (Number(planB.sgstAmount || 0) > 0) addTotalRow(`SGST (${record.sgst_rate || 0}%)`, planB.sgstAmount, false, "#121620", planBLimit);
      if (Number(planB.gstAmount || 0) > 0) addTotalRow(`GST (${record.gst_rate || 0}%)`, planB.gstAmount, false, "#121620", planBLimit);
      if (Number(planB.discount || 0) > 0) addTotalRow("Discount", planB.discount, false, "#121620", planBLimit, true);
      addTotalRow("Plan B Total Price", planB.grandTotal || 0, true, "#2563EB", planBLimit);
    }

    if (hasPaid) {
      const paidAmt = Number(record.paid_amount || 0);
      const remainingAmt = Math.max(0, +(Number(record.grand_total || 0) - paidAmt).toFixed(2));
      addTotalRow("Paid Amount", paidAmt, false, "#067647");
      addTotalRow("Remaining Amount", remainingAmt, true, remainingAmt > 0 ? "#F33A3A" : "#067647");
    }

    const totalsEndY = y;
    const totalsPageNum = pageNum;

    // Measure Terms & Conditions + Bank Details so we give them generous space BELOW totals whenever
    // they fit cleanly on the current page, only falling back beside Totals when needed to stay on 1 page.

    const estimateBankHeight = (width) => {
      if (bankLines.length === 0) return 0;
      let h = 0;
      doc.font(fontBold).fontSize(9);
      h += doc.heightOfString("Bank Details", { width }) + 3;
      doc.font(fontRegular).fontSize(8);
      bankLines.forEach((bLine) => {
        h += doc.heightOfString(bLine, { width }) + 1.2;
      });
      return h;
    };

    const estimateNotesHeight = (width, bankGap = 10) => {
      let h = 0;
      if (termsList.length > 0) {
        doc.font(fontBold).fontSize(9);
        h += doc.heightOfString("Terms & Conditions", { width }) + 3;
        doc.font(fontRegular).fontSize(8);
        termsList.forEach((point, idx) => {
          h += doc.heightOfString(`${idx + 1}. ${point}`, { width }) + 1.5;
        });
      }
      if (bankLines.length > 0) {
        if (h > 0) h += bankGap;
        h += estimateBankHeight(width);
      }
      return h;
    };

    let termsGap = 20;
    let bankGap = 10;
    const fullNotesDefaultH = estimateNotesHeight(499, bankGap);
    const fullNotesTightH = estimateNotesHeight(499, 8);
    const canPlaceFullDefault =
      !hasPlanB &&
      totalsPageNum === pageNum &&
      totalsEndY + termsGap + fullNotesDefaultH <= PAGE_BOTTOM;
    const canPlaceFullTight =
      !hasPlanB &&
      totalsPageNum === pageNum &&
      totalsEndY + 12 + fullNotesTightH <= PAGE_BOTTOM;
    if (!canPlaceFullDefault && canPlaceFullTight) {
      termsGap = 12;
      bankGap = 8;
    } else if (!canPlaceFullDefault && termsList.length > 0 && bankLines.length > 0) {
      // Tighten gaps slightly whenever T&C + Bank Details can still fit beneath totals on the current page.
      termsGap = 12;
      bankGap = 8;
    }
    const canPlaceFullWidthBelow = canPlaceFullDefault || canPlaceFullTight;

    const noteX = 48;
    const sideNoteWidth = Math.max(240, Math.min(358, SUMMARY_RULE_X - noteX - 18));
    const sideNotesH = estimateNotesHeight(sideNoteWidth, 8);
    const sideStartY = summaryStartY;
    const sideBySideFooter =
      !hasPlanB &&
      totalsPageNum === pageNum &&
      !canPlaceFullWidthBelow &&
      (termsList.length > 0 || bankLines.length > 0) &&
      sideStartY + sideNotesH <= PAGE_BOTTOM;

    let noteWidth = sideBySideFooter ? sideNoteWidth : 499;
    if (sideBySideFooter) {
      y = sideStartY;
    }

    // Terms & Conditions (Numbered S.No one by one)
    if (termsList.length > 0) {
      if (!sideBySideFooter) y += termsGap;
      if (ensureSpace(26)) {
        noteWidth = 499;
      }
      doc.fillColor("#121620").font(fontBold).fontSize(9).text("Terms & Conditions", noteX, y);
      y = doc.y + 3;
      doc.fillColor("#555B68").font(fontRegular).fontSize(8);
      termsList.forEach((point, idx) => {
        const lineText = `${idx + 1}. ${point}`;
        const ptH = doc.heightOfString(lineText, { width: noteWidth }) + 1.5;
        if (ensureSpace(ptH)) {
          noteWidth = 499;
        }
        doc.fillColor("#555B68").font(fontRegular).fontSize(8).text(lineText, noteX, y, { width: noteWidth });
        y = doc.y + 1.5;
      });
    }

    // Bank Details (below Terms & Conditions when space is available, otherwise next page)
    if (bankLines.length > 0) {
      y += termsList.length > 0 ? bankGap : termsGap;
      const bankBlockH = Math.ceil(estimateBankHeight(noteWidth));
      if (ensureSpace(bankBlockH)) {
        noteWidth = 499;
      }
      doc.fillColor("#121620").font(fontBold).fontSize(9).text("Bank Details", noteX, y);
      y = doc.y + 3;
      doc.fillColor("#555B68").font(fontRegular).fontSize(8);
      for (const bLine of bankLines) {
        const bH = doc.heightOfString(bLine, { width: noteWidth }) + 1.2;
        if (ensureSpace(bH)) {
          noteWidth = 499;
        }
        doc.fillColor("#555B68").font(fontRegular).fontSize(8).text(bLine, noteX, y, { width: noteWidth });
        y = doc.y + 1.2;
      }
    }

    if (sideBySideFooter && totalsPageNum === pageNum) {
      y = Math.max(y, totalsEndY);
    }

    if (hasEndingFooter) {
      // Safety net only; PAGE_BOTTOM already reserves space so content never strands a blank footer-only page.
      if (y > FOOTER_START_Y - 4) {
        doc.addPage();
      }
      doc.save();
      doc.rect(0, FOOTER_START_Y, doc.page.width, doc.page.height - FOOTER_START_Y).clip();
      doc.image(DOCUMENT_LAST_PAGE_PATH, 0, 0, {
        width: doc.page.width,
        height: doc.page.height
      });
      doc.restore();
    }

    doc.end();
  });
}

async function buildDocxBuffer(docType, record, client) {
  const items = safeJson(record.items_json, []);
  const planB = safeJson(record.plan_b_json, null);
  const isQuotation = docType.toLowerCase() === "quotation";
  const hasPlanB = Boolean(isQuotation && planB && planB.enabled && Array.isArray(planB.items) && planB.items.length > 0);
  const isProforma = docType.toLowerCase() === "pro forma invoice" || record.invoice_type === "PROFORMA";
  const isFinalInvoice =
    docType.toLowerCase() === "invoice" ||
    docType.toLowerCase() === "tax invoice" ||
    record.invoice_type === "FINAL";
  const docNumber = record.quotation_number || record.invoice_number;
  const docDate = record.quotation_date || record.invoice_date;
  const secondaryLabel = record.validity_date ? "Valid Date" : "Due Date";
  const secondaryDate = record.validity_date || record.due_date || "-";
  const fromInfo = resolveFromAddress(record);
  const billTo = resolveBillTo(record, client, { includeClientCode: !isQuotation });
  const showCurrencyPrefix = !isQuotation;
  const termsList = resolveTermsList(record);
  const bank = resolveBankDetails(record);
  const taxRows = buildTaxRows(record);
  const hasPaid = record.paid_amount !== undefined && record.paid_amount !== null;

  const useQuotationBg = (isQuotation || isProforma || isFinalInvoice) && fs.existsSync(QUOTATION_BG_PATH);
  const useFooterImage = (isQuotation || isProforma || isFinalInvoice) && fs.existsSync(DOCUMENT_FOOTER_PATH);

  // Exact A4 geometry matching buildPdfBuffer (1pt = 20 twips, content width = 499pt = 9980 twips)
  const CONTENT_W = 9980;
  const COL_W = { sno: 880, service: 2920, deliverables: 3320, qty: 900, inr: 520, amount: 1440 };
  const SUMMARY_W = { spacer: 5340, label: 2680, inr: 520, amount: 1440 };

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
    const priceColW = COL_W.inr + COL_W.amount;
    const headerRow = new TableRow({
      tableHeader: true,
      cantSplit: true,
      children: [
        makeHeaderCell("S.NO", COL_W.sno, AlignmentType.LEFT, 1, 140, 60),
        makeHeaderCell("SERVICES", COL_W.service, AlignmentType.LEFT, 1, 60, 60),
        makeHeaderCell("DELIVERABLES", COL_W.deliverables, AlignmentType.LEFT, 1, 60, 60),
        makeHeaderCell("QTY", COL_W.qty, AlignmentType.RIGHT, 1, 40, 120),
        makeHeaderCell("PRICE", priceColW, AlignmentType.RIGHT, showCurrencyPrefix ? 2 : 1, 40, 140)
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

      const priceCells = showCurrencyPrefix
        ? [
            cell("INR", COL_W.inr, { align: AlignmentType.LEFT, padLeft: 40, padRight: 0 }),
            cell(formatAmount(price), COL_W.amount, { align: AlignmentType.RIGHT, padLeft: 20, padRight: 140 })
          ]
        : [cell(formatAmount(price), priceColW, { align: AlignmentType.RIGHT, padLeft: 40, padRight: 140 })];

      return new TableRow({
        cantSplit: true,
        children: [
          cell(idx + 1, COL_W.sno, { padLeft: 140 }),
          cell(item.name || "Service", COL_W.service, { bold: true }),
          cell(item.deliverables || item.description || "—", COL_W.deliverables, { color: "555B68", size: 17 }),
          cell(qty, COL_W.qty, { align: AlignmentType.RIGHT, padLeft: 40, padRight: 120 }),
          ...priceCells
        ]
      });
    });

    return new Table({
      width: { size: CONTENT_W, type: WidthType.DXA },
      layout: TableLayoutType.FIXED,
      columnWidths: showCurrencyPrefix
        ? [COL_W.sno, COL_W.service, COL_W.deliverables, COL_W.qty, COL_W.inr, COL_W.amount]
        : [COL_W.sno, COL_W.service, COL_W.deliverables, COL_W.qty, priceColW],
      borders: noTableBorders,
      rows: [headerRow, ...dataRows]
    });
  };

  const makeSummaryTable = (summaryRows) => {
    const labelW = 2200;
    const priceColW = showCurrencyPrefix ? SUMMARY_W.inr + SUMMARY_W.amount : 1360;
    const spacerW = CONTENT_W - labelW - priceColW;
    return new Table({
      width: { size: CONTENT_W, type: WidthType.DXA },
      layout: TableLayoutType.FIXED,
      columnWidths: showCurrencyPrefix
        ? [spacerW, labelW, SUMMARY_W.inr, SUMMARY_W.amount]
        : [spacerW, labelW, priceColW],
      borders: noTableBorders,
      rows: summaryRows.map((row, idx) => {
        const borders = idx === 0 ? summaryTopRule : cellNoBorders;
        const padTop = idx === 0 ? 110 : 35;
        const color = (row.color || "#121620").replace("#", "");
        const bold = Boolean(row.bold);
        const prefix = row.negative ? "- INR" : "INR";
        const amountText = !showCurrencyPrefix && row.negative ? `-${formatAmount(row.amount)}` : formatAmount(row.amount);
        const valueCells = showCurrencyPrefix
          ? [
              new TableCell({
                width: { size: SUMMARY_W.inr, type: WidthType.DXA },
                borders,
                margins: { top: padTop, bottom: 35, left: row.negative ? 0 : 40, right: 0 },
                children: [
                  new Paragraph({
                    alignment: row.negative ? AlignmentType.RIGHT : AlignmentType.LEFT,
                    spacing: { before: 0, after: 0 },
                    children: [new TextRun({ text: prefix, bold, font: "Poppins", size: 18, color })]
                  })
                ]
              }),
              new TableCell({
                width: { size: SUMMARY_W.amount, type: WidthType.DXA },
                borders,
                margins: { top: padTop, bottom: 35, left: 20, right: 140 },
                children: [
                  new Paragraph({
                    alignment: AlignmentType.RIGHT,
                    spacing: { before: 0, after: 0 },
                    children: [new TextRun({ text: formatAmount(row.amount), bold, font: "Poppins", size: 18, color })]
                  })
                ]
              })
            ]
          : [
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
            ];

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
            ...valueCells
          ]
        });
      })
    });
  };

  const fromLines = [
    fromInfo.name,
    fromInfo.address,
    fromInfo.phone && `Phone: ${fromInfo.phone}`,
    fromInfo.email && `E-mail: ${fromInfo.email}`,
    fromInfo.gst && `GSTIN: ${fromInfo.gst}`
  ].filter(Boolean);
  const billLines = [
    billTo.clientName,
    billTo.companyName,
    billTo.address,
    billTo.phone && `Phone: ${billTo.phone}`,
    billTo.email && `Email: ${billTo.email}`,
    record.hsn_code && `HSN Code: ${record.hsn_code}`,
    billTo.gst && `GSTIN: ${billTo.gst}`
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

  const planASummaryRows = [
    { label: "Subtotal", amount: record.subtotal },
    ...taxRows.map((tr) => ({ label: tr.label, amount: tr.amount })),
    ...(Number(record.discount) > 0 ? [{ label: "Discount", amount: record.discount, negative: true }] : []),
    { label: hasPlanB ? "Plan A Total Price" : "Total Price", amount: record.grand_total, bold: true, color: "#F33A3A" }
  ];

  if (!hasPlanB && hasPaid) {
    const paidAmt = Number(record.paid_amount || 0);
    const remainingAmt = Math.max(0, +(Number(record.grand_total || 0) - paidAmt).toFixed(2));
    planASummaryRows.push(
      { label: "Paid Amount", amount: paidAmt, color: "#067647" },
      { label: "Remaining Amount", amount: remainingAmt, bold: true, color: remainingAmt > 0 ? "#F33A3A" : "#067647" }
    );
  }

  const planBSummaryRows = hasPlanB
    ? [
        { label: "Plan B Subtotal", amount: planB.subtotal || 0 },
        ...(Number(planB.cgstAmount || 0) > 0 ? [{ label: `CGST (${record.cgst_rate || 0}%)`, amount: planB.cgstAmount }] : []),
        ...(Number(planB.sgstAmount || 0) > 0 ? [{ label: `SGST (${record.sgst_rate || 0}%)`, amount: planB.sgstAmount }] : []),
        ...(Number(planB.gstAmount || 0) > 0 ? [{ label: `GST (${record.gst_rate || 0}%)`, amount: planB.gstAmount }] : []),
        ...(Number(planB.discount || 0) > 0 ? [{ label: "Discount", amount: planB.discount, negative: true }] : []),
        { label: "Plan B Total Price", amount: planB.grandTotal || 0, bold: true, color: "#2563EB" }
      ]
    : [];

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
          makeSummaryTable(planBSummaryRows),
          ...(hasPaid
            ? [
                makeSummaryTable([
                  { label: "Paid Amount", amount: Number(record.paid_amount || 0), color: "#067647" },
                  {
                    label: "Remaining Amount",
                    amount: Math.max(0, +(Number(record.grand_total || 0) - Number(record.paid_amount || 0)).toFixed(2)),
                    bold: true,
                    color: Number(record.grand_total || 0) - Number(record.paid_amount || 0) > 0 ? "#F33A3A" : "#067647"
                  }
                ])
              ]
            : [])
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
      : []),
    // Anchor the ending footer image on the final paragraph so it renders ONLY on the last page (matching PDF).
    ...(useFooterImage
      ? [
          new Paragraph({
            spacing: { before: 0, after: 0 },
            children: [
              new ImageRun({
                type: "jpg",
                data: fs.readFileSync(DOCUMENT_FOOTER_PATH),
                transformation: { width: 794, height: 283 },
                floating: {
                  horizontalPosition: {
                    relative: HorizontalPositionRelativeFrom.PAGE,
                    offset: 0
                  },
                  verticalPosition: {
                    relative: VerticalPositionRelativeFrom.PAGE,
                    offset: 8001000 // 630pt in EMU (matches PDF FOOTER_START_Y = 630)
                  },
                  behindDocument: true
                }
              })
            ]
          })
        ]
      : [])
  ];

  const sectionConfig = {
    properties: {
      page: {
        size: { width: 11906, height: 16838 }, // A4 (595.28 x 841.89 pt)
        margin: useQuotationBg
          ? { top: 3040, bottom: useFooterImage ? 4260 : 1200, left: 960, right: 960, header: 0, footer: 0 }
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
                    type: "png",
                    data: fs.readFileSync(QUOTATION_BG_PATH),
                    transformation: { width: 794, height: 1123 },
                    floating: {
                      horizontalPosition: {
                        relative: HorizontalPositionRelativeFrom.PAGE,
                        offset: 0
                      },
                      verticalPosition: {
                        relative: VerticalPositionRelativeFrom.PAGE,
                        offset: 0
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
