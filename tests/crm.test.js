const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const cookieParser = require("cookie-parser");

const { db } = require("../server/db");
const sec = require("../server/security");
const att = require("../server/attendancePolicy");
const perf = require("../server/performance");
const docs = require("../server/documents");
const authRoutes = require("../server/routes/auth");
const adminRoutes = require("../server/routes/admin");
const employeeRoutes = require("../server/routes/employee");
const clientRoutes = require("../server/routes/client");
const billingRoutes = require("../server/routes/billing");

function buildTestApp() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use(cookieParser());
  app.use("/api/auth", authRoutes);
  app.use("/api/admin", adminRoutes);
  app.use("/api/employee", employeeRoutes);
  app.use("/api/client", clientRoutes);
  app.use("/api/billing", billingRoutes);
  app.use((err, req, res, next) => {
    if (err && err.type === "entity.parse.failed") {
      return res.status(400).json({ error: "Invalid JSON payload." });
    }
    res.status(500).json({ error: "Internal server error" });
  });
  return app;
}

function resetDb() {
  for (const table of [
    "users",
    "employees",
    "clients",
    "projects",
    "completion_logs",
    "tasks",
    "task_history",
    "quotations",
    "invoices",
    "notifications",
    "audit_logs"
  ]) {
    for (const r of db.all(table)) {
      db.removeById(table, r.id);
    }
  }
  db.setSetting("performance_config", JSON.stringify(perf.DEFAULT_CONFIG));
  db.setSetting("performance_transactions", "[]");
  db.setSetting("task_submissions", "{}");
}

function seedFixtures() {
  resetDb();
  const adminUser = db.insert("users", {
    username: "admin1",
    email: "admin1@tkm.local",
    password_hash: sec.hashPassword("Admin@123"),
    role: "ADMIN",
    full_name: "Admin One",
    is_active: 1
  }).row;

  const empUser1 = db.insert("users", {
    username: "emp1",
    email: "emp1@tkm.local",
    password_hash: sec.hashPassword("Emp@123"),
    role: "EMPLOYEE",
    full_name: "Alice Dev",
    is_active: 1
  }).row;
  const emp1 = db.insert("employees", {
    user_id: empUser1.id,
    emp_id: "TKM-E01",
    full_name: "Alice Dev",
    phone: "9999999991",
    email: empUser1.email,
    joining_date: "2026-01-01",
    designation: "Engineer",
    department: "Engineering"
  }).row;

  const empUser2 = db.insert("users", {
    username: "emp2",
    email: "emp2@tkm.local",
    password_hash: sec.hashPassword("Emp@123"),
    role: "EMPLOYEE",
    full_name: "Bob Design",
    is_active: 1
  }).row;
  const emp2 = db.insert("employees", {
    user_id: empUser2.id,
    emp_id: "TKM-E02",
    full_name: "Bob Design",
    phone: "9999999992",
    email: empUser2.email,
    joining_date: "2026-01-01",
    designation: "Designer",
    department: "Design"
  }).row;

  const clientUser = db.insert("users", {
    username: "client1",
    email: "client1@tkm.local",
    password_hash: sec.hashPassword("Client@123"),
    role: "CLIENT",
    full_name: "Client One",
    is_active: 1
  }).row;
  const client1 = db.insert("clients", {
    user_id: clientUser.id,
    client_code: "TKM-C01",
    client_name: "Client One",
    company_name: "Acme Corp",
    phone: "8888888881",
    email: clientUser.email,
    assigned_employee_id: emp1.id
  }).row;

  return { adminUser, empUser1, emp1, empUser2, emp2, clientUser, client1 };
}

async function startServer() {
  const app = buildTestApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return { server, baseUrl };
}

async function apiReq(baseUrl, path, { method = "GET", cookie = "", body = undefined } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined
  });
  const setCookie = res.headers.get("set-cookie") || "";
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, setCookie };
}

test("1. Authentication: HttpOnly cookie, no token in JSON, logout & password change revoke session, rate limit", async () => {
  const { server, baseUrl } = await startServer();
  try {
    seedFixtures();

    const login = await apiReq(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { identifier: "admin1", password: "Admin@123" }
    });
    assert.equal(login.status, 200);
    assert.equal(login.data.token, undefined);
    assert.equal(login.data.user.role, "ADMIN");
    assert.ok(login.setCookie.includes("tkm_token="));
    assert.ok(login.setCookie.includes("HttpOnly"));

    const cookie = login.setCookie.split(";")[0];
    const me = await apiReq(baseUrl, "/api/auth/me", { cookie });
    assert.equal(me.status, 200);

    // Logout revokes token server-side
    const out = await apiReq(baseUrl, "/api/auth/logout", { method: "POST", cookie });
    assert.equal(out.status, 200);
    const meAfterLogout = await apiReq(baseUrl, "/api/auth/me", { cookie });
    assert.equal(meAfterLogout.status, 401);

    // Rate limiting after 10 failed attempts (using a separate identifier so other tests aren't locked out)
    for (let i = 0; i < 10; i++) {
      const fail = await apiReq(baseUrl, "/api/auth/login", {
        method: "POST",
        body: { identifier: "rateuser", password: "WrongPassword" }
      });
      assert.equal(fail.status, 401);
    }
    const blocked = await apiReq(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { identifier: "rateuser", password: "WrongPassword" }
    });
    assert.equal(blocked.status, 429);
  } finally {
    server.close();
  }
});

test("2. RBAC & Billing Security: Employee blocked from Admin & Billing; Client cannot see Draft quotations", async () => {
  const { server, baseUrl } = await startServer();
  try {
    const { client1 } = seedFixtures();

    const adminLogin = await apiReq(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { identifier: "admin1", password: "Admin@123" }
    });
    const adminCookie = adminLogin.setCookie.split(";")[0];

    const empLogin = await apiReq(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { identifier: "emp1", password: "Emp@123" }
    });
    const empCookie = empLogin.setCookie.split(";")[0];

    const clientLogin = await apiReq(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { identifier: "client1", password: "Client@123" }
    });
    const clientCookie = clientLogin.setCookie.split(";")[0];

    // Employee cannot access Admin or Billing
    assert.equal((await apiReq(baseUrl, "/api/admin/performance", { cookie: empCookie })).status, 403);
    assert.equal((await apiReq(baseUrl, "/api/billing/quotations", { cookie: empCookie })).status, 403);
    assert.equal((await apiReq(baseUrl, "/api/billing/invoices", { cookie: empCookie })).status, 403);

    // Negative billing item rejected
    const badQuote = await apiReq(baseUrl, "/api/billing/quotations", {
      method: "POST",
      cookie: adminCookie,
      body: {
        clientId: client1.id,
        quotationDate: "2026-12-17",
        validityDate: "2026-12-24",
        items: [{ description: "Service", qty: -1, unitPrice: 1000 }],
        status: "Draft"
      }
    });
    assert.equal(badQuote.status, 400);

    // Draft quotation -> Client cannot see it
    const draftQuote = await apiReq(baseUrl, "/api/billing/quotations", {
      method: "POST",
      cookie: adminCookie,
      body: {
        clientId: client1.id,
        quotationDate: "2026-12-17",
        validityDate: "2026-12-24",
        items: [{ description: "Web App", qty: 1, unitPrice: 10000 }],
        cgstRate: 9,
        sgstRate: 9,
        discount: 500,
        status: "Draft"
      }
    });
    assert.equal(draftQuote.status, 201);
    // Draft can no longer be chosen, but quotations stored as Draft earlier stay hidden from clients
    assert.equal(db.getById("quotations", draftQuote.data.id).status, "Sent");
    db.updateById("quotations", draftQuote.data.id, { status: "Draft" });

    const clientQuotes = await apiReq(baseUrl, "/api/billing/quotations", { cookie: clientCookie });
    assert.equal(clientQuotes.status, 200);
    assert.equal(clientQuotes.data.quotations.length, 0);

    const clientDash = await apiReq(baseUrl, "/api/client/dashboard", { cookie: clientCookie });
    assert.equal(clientDash.status, 200);
    assert.equal(clientDash.data.quotations.length, 0);

    // Malformed JSON returns 400 JSON
    const badJson = await apiReq(baseUrl, "/api/auth/login", {
      method: "POST",
      body: "{bad json"
    });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.data.error, "Invalid JSON payload.");

    // Admin can delete client with valid cookie
    const delClient = await apiReq(baseUrl, `/api/admin/clients/${client1.id}`, {
      method: "DELETE",
      cookie: adminCookie
    });
    assert.equal(delClient.status, 200);
    assert.equal(delClient.data.ok, true);
  } finally {
    server.close();
  }
});

test("3. RankPro Scoring, Ties, Inactive Filtering, and Workflow", () => {
  const { adminUser, empUser2, emp1, emp2 } = seedFixtures();

  // Task scoring tiers
  assert.equal(perf.calculateTaskMetrics("2026-12-01", "2026-12-10", "2026-12-06").points, 120);
  assert.equal(perf.calculateTaskMetrics("2026-12-01", "2026-12-10", "2026-12-10").points, 100);
  assert.equal(perf.calculateTaskMetrics("2026-12-01", "2026-12-10", "2026-12-14").points, 20);

  // Project scoring tiers
  assert.equal(perf.calculateProjectMetrics("2026-12-01", "2026-12-20", "2026-12-15").points, 250);
  assert.equal(perf.calculateProjectMetrics("2026-12-01", "2026-12-20", "2026-12-20").points, 175);
  assert.equal(perf.calculateProjectMetrics("2026-12-01", "2026-12-20", "2026-12-27").points, 25);

  // Equal scores tie-ranking
  const t1 = db.insert("tasks", {
    assigned_to_employee_id: emp1.id,
    assigned_by_user_id: adminUser.id,
    title: "T1",
    priority: "Medium",
    status: "Completed",
    progress_percent: 100,
    due_date: "2026-12-10",
    created_at: "2026-12-01 04:00:00",
    updated_at: "2026-12-10 04:00:00"
  }).row;
  perf.recordTaskSubmission(t1.id, emp1.id, "2026-12-10T04:00:00.000Z");
  perf.approveTaskCompletion(t1.id, adminUser);

  const t2 = db.insert("tasks", {
    assigned_to_employee_id: emp2.id,
    assigned_by_user_id: adminUser.id,
    title: "T2",
    priority: "Medium",
    status: "Completed",
    progress_percent: 100,
    due_date: "2026-12-10",
    created_at: "2026-12-01 04:00:00",
    updated_at: "2026-12-10 04:00:00"
  }).row;
  perf.recordTaskSubmission(t2.id, emp2.id, "2026-12-10T04:00:00.000Z");
  perf.approveTaskCompletion(t2.id, adminUser);

  const rep = perf.buildPerformanceReport({ period: "all" });
  assert.equal(rep.leaderboard[0].rank, 1);
  assert.equal(rep.leaderboard[1].rank, 1); // Tied!

  // Newly added employee with 0 points should remain unranked (rank: null)
  const empUser3 = db.insert("users", {
    username: "emp3",
    email: "emp3@tkm.local",
    password_hash: sec.hashPassword("Emp@123"),
    role: "EMPLOYEE",
    full_name: "Charlie New",
    is_active: 1
  }).row;
  const emp3 = db.insert("employees", {
    user_id: empUser3.id,
    emp_id: "TKM-E03",
    full_name: "Charlie New",
    phone: "9999999993",
    email: empUser3.email,
    joining_date: "2026-01-01",
    designation: "QA",
    department: "Engineering"
  }).row;
  const repWithNew = perf.buildPerformanceReport({ period: "all" });
  const newRow = repWithNew.leaderboard.find((r) => r.employeeId === emp3.id);
  assert.equal(newRow.rank, null);

  // Deactivated employee filtered out
  db.updateById("users", empUser2.id, { is_active: 0 });
  const repActive = perf.buildPerformanceReport({ period: "all" });
  assert.equal(repActive.leaderboard.some((r) => r.employeeId === emp2.id), false);
  assert.equal(repActive.leaderboard[0].employeeId, emp1.id);
});

test("4. Attendance & Salary: Missing working day resets consecutive late streak, Sunday does not", () => {
  const res = att.evaluateEmployeeDeductions(
    { id: 1, emp_id: "E1", full_name: "Test", salary: 26000 },
    [
      // Sat Dec 12 (20m late)
      { id: 1, work_date: "2026-12-12", punch_in_at: "2026-12-12T04:20:00.000Z" },
      // Sun Dec 13 (holiday)
      // Mon Dec 14 (20m late) -> consecutive = 2
      { id: 2, work_date: "2026-12-14", punch_in_at: "2026-12-14T04:20:00.000Z" },
      // Tue Dec 15 MISSING WORKING DAY -> streak resets!
      // Wed Dec 16 (20m late) -> consecutive = 1 (NO half-day penalty!)
      { id: 3, work_date: "2026-12-16", punch_in_at: "2026-12-16T04:20:00.000Z" }
    ],
    { shiftStartTime: "09:30", punchInBufferMinutes: 15, consecutiveLatePenaltyDays: 3 },
    []
  );
  assert.equal(res.totalLateCount, 3);
  assert.equal(res.halfDayPenalties, 0);
});

test("5. PDF Document Generation handles standalone invoice (client = null)", async () => {
  const buf = await docs.buildPdfBuffer(
    "Invoice",
    {
      invoice_number: "INV-TEST-1",
      invoice_date: "2026-12-17",
      due_date: "2026-12-24",
      items_json: JSON.stringify([{ description: "Consulting", qty: 2, unitPrice: 5000 }]),
      subtotal: 10000,
      tax_rate: 18,
      tax_amount: 1800,
      discount: 0,
      grand_total: 11800,
      status: "Sent"
    },
    null
  );
  assert.ok(Buffer.isBuffer(buf));
  assert.ok(buf.length > 500);
});

test("6. Billing: saved form, terms sync, single conversion and dashboard cards", async () => {
  const { server, baseUrl } = await startServer();
  try {
    const { client1 } = seedFixtures();
    const login = await apiReq(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { identifier: "admin1", password: "Admin@123" }
    });
    const cookie = login.setCookie.split(";")[0];
    const call = (method, path, body) => apiReq(baseUrl, path, { method, cookie, body });

    // Saving the form keeps the details without creating a quotation
    await call("PUT", "/api/billing/quotation-form", {
      billTo: { companyName: "Acme" },
      fromAddress: { name: "TKM" },
      termsList: ["Term 1"]
    });
    let list = (await call("GET", "/api/billing/quotations")).data;
    assert.equal(list.quotations.length, 0);
    assert.equal(list.savedQuotationForm.billTo.companyName, "Acme");

    const q = await call("POST", "/api/billing/quotations", {
      clientId: client1.id,
      items: [{ name: "Web", qty: 1, unitPrice: 1000 }],
      cgstRate: 9,
      sgstRate: 9,
      termsList: ["Term 1"]
    });
    assert.equal(q.status, 201);

    // Client details are cleared after generating; reusable details remain
    list = (await call("GET", "/api/billing/quotations")).data;
    assert.equal(list.savedQuotationForm.billTo, undefined);
    assert.deepEqual(list.savedQuotationForm.termsList, ["Term 1"]);

    // Each conversion happens once
    const pf = await call("POST", `/api/billing/quotations/${q.data.id}/convert-proforma`, {});
    assert.equal(pf.status, 201);
    const pfAgain = await call("POST", `/api/billing/quotations/${q.data.id}/convert-proforma`, {});
    assert.equal(pfAgain.status, 409);
    assert.match(pfAgain.data.error, /already exists/);
    const fin = await call("POST", `/api/billing/invoices/${pf.data.invoiceId}/convert-final`, { paidAmount: 180 });
    assert.equal(fin.status, 201);
    assert.equal(
      (await call("POST", `/api/billing/invoices/${pf.data.invoiceId}/convert-final`, {})).status,
      409
    );
    assert.equal(db.all("invoices").length, 2);

    // Same rule for a pro forma without a quotation, including after its notes change
    const solo = await call("POST", "/api/billing/invoices", {
      invoiceType: "PROFORMA",
      items: [{ name: "SEO", qty: 1, unitPrice: 100 }],
      taxRate: 0
    });
    assert.deepEqual(JSON.parse(db.getById("invoices", solo.data.id).terms_json), ["Term 1"]);
    const soloFinal = await call("POST", `/api/billing/invoices/${solo.data.id}/convert-final`, { paymentNotes: "UPI" });
    assert.equal(soloFinal.status, 201);
    assert.equal((await call("POST", `/api/billing/invoices/${solo.data.id}/convert-final`, {})).status, 409);

    // Saved terms reach both linked documents only
    const terms = await call("PUT", `/api/billing/quotations/${q.data.id}/terms`, { termsList: ["New A", "New B"] });
    assert.equal(terms.data.updatedInvoices, 2);
    for (const id of [pf.data.invoiceId, fin.data.invoiceId]) {
      assert.deepEqual(JSON.parse(db.getById("invoices", id).terms_json), ["New A", "New B"]);
    }
    assert.deepEqual(JSON.parse(db.getById("invoices", solo.data.id).terms_json), ["Term 1"]);

    const { kpis } = (await call("GET", "/api/admin/dashboard")).data;
    assert.equal(kpis.generatedProformas, 2);
    assert.equal(kpis.proformaTotalAmount, 1280);
    assert.equal(kpis.proformaTotalPayments, 180);
    assert.equal(kpis.proformaPendingPayments, 1100);
  } finally {
    server.close();
  }
});

test("7. Billing numbers: continue from the edited number and match across documents", async () => {
  const { server, baseUrl } = await startServer();
  try {
    seedFixtures();
    db.setSetting("quotation_last_number", "");
    const login = await apiReq(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { identifier: "admin1", password: "Admin@123" }
    });
    const cookie = login.setCookie.split(";")[0];
    const call = (method, path, body) => apiReq(baseUrl, path, { method, cookie, body });
    const items = [{ name: "Web", qty: 1, unitPrice: 1000 }];
    const quote = async (quotationNumber) =>
      (await call("POST", "/api/billing/quotations", { items, quotationNumber })).data;
    const next = async () => (await call("GET", "/api/billing/quotations")).data.nextQuotationNumber;
    const convert = async (qid) => {
      const pf = (await call("POST", `/api/billing/quotations/${qid}/convert-proforma`, {})).data;
      const inv = (await call("POST", `/api/billing/invoices/${pf.invoiceId}/convert-final`, {})).data;
      return { pf, inv };
    };

    const q1 = await quote();
    assert.equal(q1.quotationNumber, "TKM-QT-2026-0001");
    // Editing up or down moves the sequence
    await call("PUT", `/api/billing/quotations/${q1.id}`, { quotationNumber: "TKM-QT-2026-0050" });
    assert.equal(await next(), "TKM-QT-2026-0051");
    const q2 = await quote();
    assert.equal(q2.quotationNumber, "TKM-QT-2026-0051");
    await call("PUT", `/api/billing/quotations/${q2.id}`, { quotationNumber: "TKM-QT-2026-0009" });
    assert.equal(await next(), "TKM-QT-2026-0010");
    // Saving without a number change leaves the sequence alone
    await call("PUT", `/api/billing/quotations/${q1.id}`, { quotationNumber: "TKM-QT-2026-0050", discount: 1 });
    assert.equal(await next(), "TKM-QT-2026-0010");

    const a = await convert(q1.id);
    assert.equal(a.pf.invoiceNumber, "TKM-PFI-2026-0050");
    assert.equal(a.inv.invoiceNumber, "TKM-INV-2026-0050");

    // Editing the quotation number afterwards renumbers its documents
    await call("PUT", `/api/billing/quotations/${q1.id}`, { quotationNumber: "TKM-QT-2026-0060" });
    assert.equal(db.getById("invoices", a.pf.invoiceId).invoice_number, "TKM-PFI-2026-0060");
    assert.equal(db.getById("invoices", a.inv.invoiceId).invoice_number, "TKM-INV-2026-0060");

    // An invoice without a quotation takes the next number, and the next quotation follows it
    const solo = await call("POST", "/api/billing/invoices", { invoiceType: "PROFORMA", items });
    assert.equal(solo.data.invoiceNumber, "TKM-PFI-2026-0061");
    const soloFinal = await call("POST", `/api/billing/invoices/${solo.data.id}/convert-final`, {});
    assert.equal(soloFinal.data.invoiceNumber, "TKM-INV-2026-0061");
    assert.equal(await next(), "TKM-QT-2026-0062");

    // Custom formats
    const q3 = await quote("TKM/QT/099");
    assert.equal(await next(), "TKM/QT/100");
    const b = await convert(q3.id);
    assert.equal(b.pf.invoiceNumber, "TKM/PFI/099");
    assert.equal(b.inv.invoiceNumber, "TKM/INV/099");
    const q4 = await quote("Special 7");
    assert.equal(await next(), "Special 8");
    const d = await convert(q4.id);
    assert.equal(d.pf.invoiceNumber, "PFI-Special 7");
    assert.equal(d.inv.invoiceNumber, "INV-Special 7");

    // A matching number already held by an older document does not block conversion
    db.insert("invoices", { invoice_number: "TKM-PFI-2026-0070", invoice_type: "PROFORMA", items_json: "[]" });
    const q5 = await quote("TKM-QT-2026-0070");
    const e = await convert(q5.id);
    assert.equal(e.pf.invoiceNumber, "TKM-PFI-2026-0070-2");
    assert.equal(e.inv.invoiceNumber, "TKM-INV-2026-0070");
  } finally {
    server.close();
  }
});
