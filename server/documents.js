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
  HorizontalPositionRelativeFrom,
  VerticalPositionRelativeFrom
} = require("docx");

const QUOTATION_BG_PATH = path.join(__dirname, "assets", "quotation-bg.png");
const DOCUMENT_LAST_PAGE_PATH = path.join(__dirname, "assets", "document-last-page.jpg");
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

function formatCurrency(amount) {
  return `INR ${Number(amount || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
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
  const raw = safeJson(record.bill_to_json, null);
  if (raw && Object.keys(raw).length > 0) {
    const syncedClientName = client && client.client_name
      ? `${client.client_name}${client.client_code ? ` (${client.client_code})` : ""}`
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
      clientName: client.client_name ? `${client.client_name}${client.client_code ? ` (${client.client_code})` : ""}` : "",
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
    const billTo = resolveBillTo(record, client);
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
    const LAST_PAGE_BOTTOM = hasEndingFooter ? FOOTER_START_Y - 10 : useQuotationBg ? 745 : 775;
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

    const drawTableHeader = () => {
      doc.rect(48, y, 499, 24).fill("#121620");
      doc.fillColor("#FFFFFF").fontSize(8.5).font(fontBold);
      doc.text("S.NO", 56, y + 7, { width: 32 });
      doc.text("SERVICES", 92, y + 7, { width: 140 });
      doc.text("DELIVERABLES", 238, y + 7, { width: 160 });
      doc.text("QTY", 404, y + 7, { width: 40, align: "right" });
      doc.text("PRICE", 450, y + 7, { width: 90, align: "right" });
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
      doc.text(String(qty), 404, y + 4, { width: 40, align: "right" });
      doc.text(formatCurrency(price), 450, y + 4, { width: 90, align: "right" });
      y += rowH + 2;
    });

    // Totals
    const taxRows = buildTaxRows(record);
    const hasPaid = record.paid_amount !== undefined && record.paid_amount !== null;
    const totalRowsCount = 2 + taxRows.length + (Number(record.discount) > 0 ? 1 : 0) + (hasPaid ? 2 : 0);
    ensureSpace(totalRowsCount * 16 + 22);

    const summaryStartY = y + 12;
    y = summaryStartY;
    doc.moveTo(315, y).lineTo(547, y).strokeColor("#D0D5DD").stroke();
    y += 8;

    const addTotalRow = (label, value, bold = false, color = "#121620", limit = PAGE_BOTTOM) => {
      ensureSpace(18, limit);
      doc.fillColor(color).font(bold ? fontBold : fontRegular).fontSize(9.5);
      doc.text(label, 315, y, { width: 115, align: "left", lineBreak: false });
      doc.text(value, 435, y, { width: 105, align: "right", lineBreak: false });
      y += 16;
    };

    addTotalRow("Subtotal", formatCurrency(record.subtotal));
    for (const tr of taxRows) {
      addTotalRow(tr.label, formatCurrency(tr.amount));
    }
    if (Number(record.discount) > 0) {
      addTotalRow("Discount", `- ${formatCurrency(record.discount)}`);
    }
    addTotalRow(hasPlanB ? "Plan A Total Price" : "Total Price", formatCurrency(record.grand_total), true, "#F33A3A");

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
        doc.text(String(qty), 404, y + 4, { width: 40, align: "right" });
        doc.text(formatCurrency(price), 450, y + 4, { width: 90, align: "right" });
        y += rowH + 2;
      });

      y += 10;
      doc.moveTo(315, y).lineTo(547, y).strokeColor("#D0D5DD").stroke();
      y += 8;
      addTotalRow("Plan B Subtotal", formatCurrency(planB.subtotal || 0), false, "#121620", planBLimit);
      if (Number(planB.cgstAmount || 0) > 0) addTotalRow(`CGST (${record.cgst_rate || 0}%)`, formatCurrency(planB.cgstAmount), false, "#121620", planBLimit);
      if (Number(planB.sgstAmount || 0) > 0) addTotalRow(`SGST (${record.sgst_rate || 0}%)`, formatCurrency(planB.sgstAmount), false, "#121620", planBLimit);
      if (Number(planB.gstAmount || 0) > 0) addTotalRow(`GST (${record.gst_rate || 0}%)`, formatCurrency(planB.gstAmount), false, "#121620", planBLimit);
      if (Number(planB.discount || 0) > 0) addTotalRow("Discount", `- ${formatCurrency(planB.discount)}`, false, "#121620", planBLimit);
      addTotalRow("Plan B Total Price", formatCurrency(planB.grandTotal || 0), true, "#2563EB", planBLimit);
    }

    if (hasPaid) {
      const paidAmt = Number(record.paid_amount || 0);
      const remainingAmt = Math.max(0, +(Number(record.grand_total || 0) - paidAmt).toFixed(2));
      addTotalRow("Paid Amount", formatCurrency(paidAmt), false, "#067647");
      addTotalRow("Remaining Amount", formatCurrency(remainingAmt), true, remainingAmt > 0 ? "#F33A3A" : "#067647");
    }

    const totalsEndY = y;
    const totalsPageNum = pageNum;

    // Measure Terms & Conditions + Bank Details so we give them generous space BELOW totals whenever
    // they fit cleanly on the current page, only falling back beside Totals when needed to stay on 1 page.

    const estimateNotesHeight = (width) => {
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
        if (h > 0) h += 10;
        doc.font(fontBold).fontSize(9);
        h += doc.heightOfString("Bank Details", { width }) + 3;
        doc.font(fontRegular).fontSize(8);
        bankLines.forEach((bLine) => {
          h += doc.heightOfString(bLine, { width }) + 1.2;
        });
      }
      return h;
    };

    const TERMS_GAP_BELOW_TOTALS = 20;
    const fullNotesH = estimateNotesHeight(499);
    const canPlaceFullWidthBelow =
      !hasPlanB &&
      totalsPageNum === pageNum &&
      totalsEndY + TERMS_GAP_BELOW_TOTALS + fullNotesH <= PAGE_BOTTOM;

    const sideNotesH = estimateNotesHeight(252);
    const sideStartY = summaryStartY + 12;
    const sideBySideFooter =
      !hasPlanB &&
      totalsPageNum === pageNum &&
      !canPlaceFullWidthBelow &&
      (termsList.length > 0 || bankLines.length > 0) &&
      sideStartY + sideNotesH <= PAGE_BOTTOM;

    const noteX = 48;
    let noteWidth = sideBySideFooter ? 252 : 499;
    if (sideBySideFooter) {
      y = sideStartY;
    }

    // Terms & Conditions (Numbered S.No one by one)
    if (termsList.length > 0) {
      if (!sideBySideFooter) y += TERMS_GAP_BELOW_TOTALS;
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

    // Bank Details (below Terms & Conditions)
    if (bankLines.length > 0) {
      y += termsList.length > 0 ? 10 : TERMS_GAP_BELOW_TOTALS;
      if (ensureSpace(62)) {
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
      if (y > FOOTER_START_Y - 10) {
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
  const isQuotationDoc = docType.toLowerCase() === "quotation";
  const hasPlanB = Boolean(isQuotationDoc && planB && planB.enabled && Array.isArray(planB.items) && planB.items.length > 0);
  const docNumber = record.quotation_number || record.invoice_number;
  const docDate = record.quotation_date || record.invoice_date;
  const secondaryLabel = record.validity_date ? "Valid Date" : "Due Date";
  const secondaryDate = record.validity_date || record.due_date || "-";
  const fromInfo = resolveFromAddress(record);
  const billTo = resolveBillTo(record, client);
  const termsList = resolveTermsList(record);
  const taxRows = buildTaxRows(record);

  const makeCell = (text, bold = false, align = AlignmentType.LEFT) =>
    new TableCell({
      margins: { top: 100, bottom: 100, left: 120, right: 120 },
      children: [
        new Paragraph({
          alignment: align,
          children: [new TextRun({ text: String(text), bold, font: "Poppins", size: 20 })]
        })
      ]
    });

  const rows = [
    new TableRow({
      children: [
        makeCell("S.No", true),
        makeCell("Services", true),
        makeCell("Deliverables", true),
        makeCell("Qty", true, AlignmentType.RIGHT),
        makeCell("Price", true, AlignmentType.RIGHT)
      ]
    }),
    ...items.map((item, idx) => {
      const qty = Number(item.qty || 1);
      const price = Number(item.unitPrice || 0);
      return new TableRow({
        children: [
          makeCell(idx + 1),
          makeCell(item.name || "Service", true),
          makeCell(item.deliverables || item.description || "-"),
          makeCell(qty, false, AlignmentType.RIGHT),
          makeCell(formatCurrency(price), false, AlignmentType.RIGHT)
        ]
      });
    })
  ];

  const fromParts = [fromInfo.name, fromInfo.address, fromInfo.phone && `Phone: ${fromInfo.phone}`, fromInfo.email && `E-mail: ${fromInfo.email}`, fromInfo.gst && `GSTIN: ${fromInfo.gst}`].filter(Boolean);
  const billParts = [billTo.clientName, billTo.companyName, billTo.address, billTo.phone && `Phone: ${billTo.phone}`, billTo.email && `Email: ${billTo.email}`, record.hsn_code && `HSN Code: ${record.hsn_code}`, billTo.gst && `GSTIN: ${billTo.gst}`].filter(Boolean);
  const bank = resolveBankDetails(record);
  const isQuotation = docType.toLowerCase() === "quotation";
  const isProforma = docType.toLowerCase() === "pro forma invoice" || record.invoice_type === "PROFORMA";
  const isFinalInvoice =
    docType.toLowerCase() === "invoice" ||
    docType.toLowerCase() === "tax invoice" ||
    record.invoice_type === "FINAL";
  const useQuotationBg = (isQuotation || isProforma || isFinalInvoice) && fs.existsSync(QUOTATION_BG_PATH);

  const sectionConfig = {
    properties: useQuotationBg
      ? {
          page: {
            margin: { top: 2600, bottom: 3200, left: 900, right: 900 }
          }
        }
      : undefined,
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
    children: [
          new Paragraph({
            children: [
              new TextRun({ text: `${fromInfo.name || COMPANY.name} — ${docType.toUpperCase()}`, bold: true, font: "Poppins", size: 32, color: "121620" })
            ]
          }),
          new Paragraph({
            children: [
              new TextRun({
                text: `Document #: ${docNumber}   |   Issued Date: ${docDate}   |   ${secondaryLabel}: ${secondaryDate}${!isProforma && !isFinalInvoice ? `   |   Status: ${record.status}` : ""}`,
                font: "Poppins",
                size: 20,
                color: "555B68"
              })
            ]
          }),
          new Paragraph({ text: "" }),
          new Paragraph({
            children: [new TextRun({ text: "From Address: ", bold: true, font: "Poppins" }), new TextRun({ text: fromParts.join(" | ") || "—", font: "Poppins" })]
          }),
          new Paragraph({
            children: [
              new TextRun({ text: "Bill To: ", bold: true, font: "Poppins" }),
              new TextRun({ text: billParts.join(" | ") || "—", font: "Poppins" })
            ]
          }),
          new Paragraph({ text: "" }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            borders: {
              top: { style: BorderStyle.SINGLE, size: 1, color: "D0D5DD" },
              bottom: { style: BorderStyle.SINGLE, size: 1, color: "D0D5DD" },
              left: { style: BorderStyle.SINGLE, size: 1, color: "D0D5DD" },
              right: { style: BorderStyle.SINGLE, size: 1, color: "D0D5DD" }
            },
            rows
          }),
          new Paragraph({ text: "" }),
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            children: [new TextRun({ text: `Subtotal: ${formatCurrency(record.subtotal)}`, font: "Poppins", size: 20 })]
          }),
          ...taxRows.map(
            (tr) =>
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [new TextRun({ text: `${tr.label}: ${formatCurrency(tr.amount)}`, font: "Poppins", size: 20 })]
              })
          ),
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            children: [new TextRun({ text: `Discount: ${formatCurrency(record.discount)}`, font: "Poppins", size: 20 })]
          }),
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            children: [new TextRun({ text: `${hasPlanB ? "Plan A Total Price" : "Total Price"}: ${formatCurrency(record.grand_total)}`, bold: true, font: "Poppins", size: 20, color: "F33A3A" })]
          }),
          ...(hasPlanB
            ? [
                new Paragraph({ text: "" }),
                new Paragraph({
                  children: [new TextRun({ text: "PLAN B", bold: true, font: "Poppins", size: 24, color: "2563EB" })]
                }),
                new Table({
                  width: { size: 100, type: WidthType.PERCENTAGE },
                  borders: {
                    top: { style: BorderStyle.SINGLE, size: 1, color: "D0D5DD" },
                    bottom: { style: BorderStyle.SINGLE, size: 1, color: "D0D5DD" },
                    left: { style: BorderStyle.SINGLE, size: 1, color: "D0D5DD" },
                    right: { style: BorderStyle.SINGLE, size: 1, color: "D0D5DD" }
                  },
                  rows: [
                    new TableRow({
                      children: [
                        makeCell("S.No", true),
                        makeCell("Services", true),
                        makeCell("Deliverables", true),
                        makeCell("Qty", true, AlignmentType.RIGHT),
                        makeCell("Price", true, AlignmentType.RIGHT)
                      ]
                    }),
                    ...planB.items.map((item, idx) =>
                      new TableRow({
                        children: [
                          makeCell(idx + 1),
                          makeCell(item.name || "Service", true),
                          makeCell(item.deliverables || item.description || "-"),
                          makeCell(Number(item.qty || 1), false, AlignmentType.RIGHT),
                          makeCell(formatCurrency(Number(item.unitPrice || 0)), false, AlignmentType.RIGHT)
                        ]
                      })
                    )
                  ]
                }),
                new Paragraph({ text: "" }),
                new Paragraph({
                  alignment: AlignmentType.RIGHT,
                  children: [new TextRun({ text: `Plan B Subtotal: ${formatCurrency(planB.subtotal || 0)}`, font: "Poppins", size: 20 })]
                }),
                new Paragraph({
                  alignment: AlignmentType.RIGHT,
                  children: [new TextRun({ text: `Plan B Total Price: ${formatCurrency(planB.grandTotal || 0)}`, bold: true, font: "Poppins", size: 20, color: "2563EB" })]
                })
              ]
            : []),
          ...(record.paid_amount !== undefined && record.paid_amount !== null
            ? (() => {
                const paidAmt = Number(record.paid_amount || 0);
                const remainingAmt = Math.max(0, +(Number(record.grand_total || 0) - paidAmt).toFixed(2));
                return [
                  new Paragraph({
                    alignment: AlignmentType.RIGHT,
                    children: [new TextRun({ text: `Paid Amount: ${formatCurrency(paidAmt)}`, font: "Poppins", size: 20, color: "067647" })]
                  }),
                  new Paragraph({
                    alignment: AlignmentType.RIGHT,
                    children: [
                      new TextRun({
                        text: `Remaining Amount: ${formatCurrency(remainingAmt)}`,
                        bold: true,
                        font: "Poppins",
                        size: 20,
                        color: remainingAmt > 0 ? "F33A3A" : "067647"
                      })
                    ]
                  })
                ];
              })()
            : []),
          new Paragraph({ text: "" }),
          new Paragraph({
            children: [new TextRun({ text: "Terms & Conditions:", bold: true, font: "Poppins" })]
          }),
          ...(termsList.length > 0
            ? termsList.map(
                (point, idx) =>
                  new Paragraph({
                    children: [new TextRun({ text: `${idx + 1}. ${point}`, font: "Poppins", size: 20 })]
                  })
              )
            : [
                new Paragraph({
                  children: [new TextRun({ text: "1. Standard Techkey Monk terms apply.", font: "Poppins", size: 20 })]
                })
              ]),
          ...(bank
            ? [
                new Paragraph({ text: "" }),
                new Paragraph({
                  children: [new TextRun({ text: "Bank Details:", bold: true, font: "Poppins" })]
                }),
                ...(bank.accountName
                  ? [new Paragraph({ children: [new TextRun({ text: `Account Name: ${bank.accountName}`, font: "Poppins", size: 20 })] })]
                  : []),
                ...(bank.accountNo
                  ? [new Paragraph({ children: [new TextRun({ text: `Account Number: ${bank.accountNo}`, font: "Poppins", size: 20 })] })]
                  : []),
                ...(bank.bankName
                  ? [new Paragraph({ children: [new TextRun({ text: `Bank Name: ${bank.bankName}`, font: "Poppins", size: 20 })] })]
                  : []),
                ...(bank.ifsc
                  ? [new Paragraph({ children: [new TextRun({ text: `IFSC: ${bank.ifsc}`, font: "Poppins", size: 20 })] })]
                  : [])
              ]
            : [])
        ]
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
