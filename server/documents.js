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
  BorderStyle
} = require("docx");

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

function buildPdfBuffer(docType, record, client) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: "A4" });
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const items = JSON.parse(record.items_json || "[]");
    const docNumber = record.quotation_number || record.invoice_number;
    const docDate = record.quotation_date || record.invoice_date;
    const secondaryDateLabel = record.validity_date ? "Valid Until" : "Due Date";
    const secondaryDate = record.validity_date || record.due_date || "-";

    // Top Header Banner
    doc.rect(0, 0, doc.page.width, 96).fill("#121620");
    doc.fillColor("#FFFFFF").fontSize(20).font("Helvetica-Bold").text(COMPANY.name, 48, 28);
    doc.fillColor("#EAEECB").fontSize(9.5).font("Helvetica").text(COMPANY.tagline, 48, 54);
    doc.fillColor("#F33A3A").fontSize(14).font("Helvetica-Bold").text(docType.toUpperCase(), 350, 32, {
      align: "right",
      width: 195
    });
    doc.fillColor("#FFFFFF").fontSize(10).font("Helvetica").text(`#${docNumber}`, 350, 52, {
      align: "right",
      width: 195
    });

    doc.moveDown(3.2);
    const startY = 120;

    // Company & Client Info
    doc.fillColor("#121620").fontSize(10).font("Helvetica-Bold").text("FROM", 48, startY);
    doc
      .fillColor("#555B68")
      .fontSize(9)
      .font("Helvetica")
      .text(COMPANY.address, 48, startY + 15, { width: 230 })
      .text(`Phone: ${COMPANY.phone}`)
      .text(`Email: ${COMPANY.email}`);

    const billClient = client || {
      client_name: "General / Prospective Client",
      client_code: "STANDALONE",
      company_name: "Standalone Quotation",
      address: "",
      phone: "—",
      email: "—"
    };

    doc.fillColor("#121620").fontSize(10).font("Helvetica-Bold").text("BILL TO", 320, startY);
    doc
      .fillColor("#555B68")
      .fontSize(9)
      .font("Helvetica")
      .text(`${billClient.client_name} (${billClient.client_code})`, 320, startY + 15)
      .text(billClient.company_name)
      .text(billClient.address || "")
      .text(`Phone: ${billClient.phone} | ${billClient.email}`);

    // Meta Bar
    const metaY = startY + 86;
    doc.rect(48, metaY, 499, 34).fill("#F2F4F7");
    doc.fillColor("#121620").fontSize(9).font("Helvetica-Bold");
    doc.text(`Date: ${docDate}`, 60, metaY + 11);
    doc.text(`${secondaryDateLabel}: ${secondaryDate}`, 220, metaY + 11);
    doc.text(`Status: ${record.status}`, 400, metaY + 11);

    // Table Header
    let y = metaY + 52;
    doc.rect(48, y, 499, 24).fill("#121620");
    doc.fillColor("#FFFFFF").fontSize(8.5).font("Helvetica-Bold");
    doc.text("SERVICE / PRODUCT", 56, y + 7, { width: 210 });
    doc.text("QTY", 275, y + 7, { width: 45, align: "right" });
    doc.text("UNIT PRICE", 330, y + 7, { width: 95, align: "right" });
    doc.text("AMOUNT", 435, y + 7, { width: 100, align: "right" });

    y += 28;
    doc.font("Helvetica").fontSize(9);

    items.forEach((item, idx) => {
      const qty = Number(item.qty || 1);
      const price = Number(item.unitPrice || 0);
      const lineTotal = qty * price;
      if (idx % 2 === 1) {
        doc.rect(48, y - 4, 499, 32).fill("#F8F9FB");
      }
      doc.fillColor("#121620").font("Helvetica-Bold").text(item.name || "Service", 56, y, { width: 210 });
      doc
        .fillColor("#555B68")
        .font("Helvetica")
        .fontSize(8)
        .text(item.description || "", 56, y + 12, { width: 210 });
      doc.fillColor("#121620").fontSize(9);
      doc.text(String(qty), 275, y + 4, { width: 45, align: "right" });
      doc.text(formatCurrency(price), 330, y + 4, { width: 95, align: "right" });
      doc.text(formatCurrency(lineTotal), 435, y + 4, { width: 100, align: "right" });
      y += 34;
    });

    // Totals
    y += 12;
    doc.moveTo(320, y).lineTo(547, y).strokeColor("#D0D5DD").stroke();
    y += 10;

    const addTotalRow = (label, value, bold = false, color = "#121620") => {
      doc.fillColor(color).font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(bold ? 10.5 : 9.5);
      doc.text(label, 330, y, { width: 100, align: "left" });
      doc.text(value, 430, y, { width: 112, align: "right" });
      y += 18;
    };

    addTotalRow("Subtotal", formatCurrency(record.subtotal));
    addTotalRow(`GST (${record.tax_rate}%)`, formatCurrency(record.tax_amount));
    if (Number(record.discount) > 0) {
      addTotalRow("Discount", `- ${formatCurrency(record.discount)}`);
    }
    addTotalRow("Grand Total", formatCurrency(record.grand_total), true, "#F33A3A");

    if (typeof record.paid_amount === "number" && record.paid_amount > 0) {
      addTotalRow("Paid Amount", formatCurrency(record.paid_amount), false, "#067647");
    }

    // Terms / Notes
    const notesText = record.terms || record.notes || "";
    if (notesText) {
      y += 16;
      doc.fillColor("#121620").font("Helvetica-Bold").fontSize(9.5).text("Terms & Notes", 48, y);
      y += 14;
      doc.fillColor("#555B68").font("Helvetica").fontSize(8.5).text(notesText, 48, y, { width: 499 });
    }

    doc.end();
  });
}

async function buildDocxBuffer(docType, record, client) {
  const items = JSON.parse(record.items_json || "[]");
  const docNumber = record.quotation_number || record.invoice_number;
  const docDate = record.quotation_date || record.invoice_date;
  const secondaryLabel = record.validity_date ? "Valid Until" : "Due Date";
  const secondaryDate = record.validity_date || record.due_date || "-";

  const makeCell = (text, bold = false, align = AlignmentType.LEFT) =>
    new TableCell({
      margins: { top: 100, bottom: 100, left: 120, right: 120 },
      children: [
        new Paragraph({
          alignment: align,
          children: [new TextRun({ text: String(text), bold, font: "Calibri", size: 20 })]
        })
      ]
    });

  const rows = [
    new TableRow({
      children: [
        makeCell("Service / Product", true),
        makeCell("Description", true),
        makeCell("Qty", true, AlignmentType.RIGHT),
        makeCell("Unit Price", true, AlignmentType.RIGHT),
        makeCell("Total", true, AlignmentType.RIGHT)
      ]
    }),
    ...items.map((item) => {
      const qty = Number(item.qty || 1);
      const price = Number(item.unitPrice || 0);
      return new TableRow({
        children: [
          makeCell(item.name || "Service", true),
          makeCell(item.description || "-"),
          makeCell(qty, false, AlignmentType.RIGHT),
          makeCell(formatCurrency(price), false, AlignmentType.RIGHT),
          makeCell(formatCurrency(qty * price), false, AlignmentType.RIGHT)
        ]
      });
    })
  ];

  const wordDoc = new Document({
    sections: [
      {
        children: [
          new Paragraph({
            children: [
              new TextRun({ text: `${COMPANY.name} — ${docType.toUpperCase()}`, bold: true, size: 32, color: "121620" })
            ]
          }),
          new Paragraph({
            children: [
              new TextRun({ text: `Document #: ${docNumber}   |   Date: ${docDate}   |   ${secondaryLabel}: ${secondaryDate}   |   Status: ${record.status}`, size: 20, color: "555B68" })
            ]
          }),
          new Paragraph({ text: "" }),
          new Paragraph({
            children: [new TextRun({ text: "From: ", bold: true }), new TextRun(`${COMPANY.name}, ${COMPANY.address} (${COMPANY.phone}, ${COMPANY.email})`)]
          }),
          new Paragraph({
            children: [
              new TextRun({ text: "Bill To: ", bold: true }),
              new TextRun(
                `${(client && client.client_name) || "General / Prospective Client"} (${(client && client.client_code) || "STANDALONE"}) — ${(client && client.company_name) || "Standalone Quotation"}, ${(client && client.address) || ""} | ${(client && client.phone) || "—"} | ${(client && client.email) || "—"}`
              )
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
            children: [new TextRun({ text: `Subtotal: ${formatCurrency(record.subtotal)}`, size: 20 })]
          }),
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            children: [new TextRun({ text: `GST (${record.tax_rate}%): ${formatCurrency(record.tax_amount)}`, size: 20 })]
          }),
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            children: [new TextRun({ text: `Discount: ${formatCurrency(record.discount)}`, size: 20 })]
          }),
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            children: [new TextRun({ text: `Grand Total: ${formatCurrency(record.grand_total)}`, bold: true, size: 24, color: "F33A3A" })]
          }),
          new Paragraph({ text: "" }),
          new Paragraph({
            children: [
              new TextRun({ text: "Terms & Notes: ", bold: true }),
              new TextRun(record.terms || record.notes || "Standard Techkey Monk terms apply.")
            ]
          })
        ]
      }
    ]
  });

  return Packer.toBuffer(wordDoc);
}

module.exports = {
  buildPdfBuffer,
  buildDocxBuffer
};
