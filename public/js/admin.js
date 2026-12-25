(() => {
  "use strict";

  const TABS = [
    { id: "overview", label: "Dashboard" },
    { id: "leads", label: "Leads" },
    { id: "services", label: "Services" },
    { id: "employees", label: "Employees" },
    { id: "clients", label: "Clients" },
    { id: "billing", label: "Quotation & Invoices" },
    { id: "projects", label: "Projects" },
    { id: "tasks", label: "Tasks" },
    { id: "completion-logs", label: "Completion Logs" },
    { id: "attendance", label: "Employee Attendance" },
    { id: "leaves", label: "Employee Leave" },
    { id: "buffer", label: "Buffer & Breaks" },
    { id: "performance", label: "RankPro" },
    { id: "settings", label: "Settings" }
  ];

  function getActiveServiceNames() {
    return (cache.services || []).filter((s) => s.is_active).map((s) => s.name);
  }

  let activeTab = "overview";
  let showAllQuotations = false;
  let clientServiceFilter = "All";
  let clientSearchQuery = "";
  let leadSearchQuery = "";
  let leadStatusFilter = "All";
  let employeeSearchQuery = "";
  let employeeDepartmentFilter = "All";
  let projectLogsFilter = "All";
  let serviceCategoryFilter = "All";
  let leaveEmployeeFilter = "All";
  let perfPeriod = "all";
  let perfDepartment = "All";
  let perfCustomStart = "";
  let perfCustomEnd = "";
  let perfCache = null;
  let lastPerfSignature = "";
  let cache = {};
  let lastCacheSignature = "";
  let loadSeq = 0;

  async function loadAll(source = "manual") {
    const seq = ++loadSeq;
    const uid = TKM.state.user ? TKM.state.user.id : "0";
    const cacheKey = `tkm_admin_cache_${uid}`;

    // If cache is empty (first load), render Dashboard as soon as /api/admin/dashboard arrives
    const dashPromise = TKM.request("/api/admin/dashboard").then((dash) => {
      if (seq === loadSeq && !cache) {
        cache = {
          dash,
          clients: [],
          services: [],
          employees: [],
          projects: [],
          tasks: [],
          attendance: [],
          officeGeofence: null,
          currentClientIp: "",
          bufferSettings: {},
          companyLeaves: [],
          employeeLeaves: [],
          deductionSummary: [],
          bufferRules: [],
          quotations: [],
          nextQuotationNumber: "",
          savedQuotationForm: {},
          invoices: [],
          leads: [],
          leadOptions: {},
          company: null
        };
        if (activeTab === "overview") {
          renderCurrent();
        }
      }
      return dash;
    });

    const [dash, clients, services, employees, projects, tasks, attendance, quotations, invoices, leads, company] =
      await Promise.all([
        dashPromise,
        TKM.request("/api/admin/clients"),
        TKM.request("/api/admin/services"),
        TKM.request("/api/admin/employees"),
        TKM.request("/api/admin/projects"),
        TKM.request("/api/admin/tasks"),
        TKM.request("/api/admin/attendance"),
        TKM.request("/api/billing/quotations"),
        TKM.request("/api/billing/invoices"),
        TKM.request("/api/admin/leads"),
        TKM.request("/api/admin/company")
      ]);
    if (seq !== loadSeq) return;
    const nextCache = {
      dash,
      clients: clients.clients,
      services: services.services,
      employees: employees.employees,
      projects: projects.projects,
      tasks: tasks.tasks,
      attendance: attendance.records,
      officeGeofence: attendance.officeGeofence,
      currentClientIp: attendance.currentClientIp || "",
      bufferSettings: attendance.bufferSettings || {},
      companyLeaves: attendance.companyLeaves || [],
      employeeLeaves: attendance.employeeLeaves || [],
      deductionSummary: attendance.deductionSummary || [],
      bufferRules: attendance.bufferRules || [],
      quotations: quotations.quotations,
      nextQuotationNumber: quotations.nextQuotationNumber || "",
      savedQuotationForm: quotations.savedQuotationForm || {},
      invoices: invoices.invoices,
      leads: leads.leads,
      leadOptions: { statuses: leads.statuses, assignees: leads.assignees },
      company: company.company
    };
    const nextSignature = JSON.stringify(nextCache);
    cache = nextCache;
    try {
      localStorage.setItem(cacheKey, nextSignature);
    } catch {
      // Ignore storage quota errors
    }
    if ((source === "poll" || source === "visibility") && nextSignature === lastCacheSignature) {
      return;
    }
    lastCacheSignature = nextSignature;
    TKM.preserveScroll(renderCurrent);
  }

  function renderCurrent() {
    TKM.renderNav(TABS, activeTab, (tab) => {
      activeTab = tab;
      renderCurrent();
    });
    document.getElementById("topbar-title").textContent =
      TABS.find((t) => t.id === activeTab).label;

    if (activeTab === "overview") renderOverview();
    else if (activeTab === "clients") renderClients();
    else if (activeTab === "leads") renderLeads();
    else if (activeTab === "settings") renderSettings();
    else if (activeTab === "services") renderServices();
    else if (activeTab === "employees") renderEmployees();
    else if (activeTab === "projects") renderProjects();
    else if (activeTab === "completion-logs") renderCompletionLogs();
    else if (activeTab === "tasks") renderTasks();
    else if (activeTab === "attendance") renderAttendance();
    else if (activeTab === "leaves") renderEmployeeLeaves();
    else if (activeTab === "performance") renderPerformanceRanking();
    else if (activeTab === "buffer") renderBuffer();
    else renderBilling();
  }

  function renderOverview() {
    const k = cache.dash.kpis;
    const qPaid = Number(k.quotationTotalPayments ?? 0);
    const qPending = Number(k.quotationPendingPayments ?? 0);
    const qTotal = Number(k.quotationTotalAmount ?? 0);
    const iPaid = Number(k.invoiceTotalPayments ?? 0);
    const iPending = Number(k.invoicePendingPayments ?? 0);
    const iTotal = Number(k.invoiceTotalAmount ?? 0);
    const moneyCards = (label, total, paid, pending) => `
        <button type="button" class="kpi-card is-money is-clickable" data-nav-tab="billing">
          <span>${label} Total Payments</span>
          <strong>${TKM.formatINR(total)}</strong>
        </button>
        <button type="button" class="kpi-card is-money is-clickable" data-nav-tab="billing">
          <span>${label} Collected</span>
          <strong style="color:#067647;">${TKM.formatINR(paid)}</strong>
        </button>
        <button type="button" class="kpi-card is-money is-clickable" data-nav-tab="billing">
          <span>${label} Pending Payments</span>
          <strong style="color:${pending > 0 ? "#d92d20" : "#067647"};">${TKM.formatINR(pending)}</strong>
        </button>`;
    TKM.els.contentArea.innerHTML = `
      <div class="kpi-grid">
        <button type="button" class="kpi-card is-clickable" data-nav-tab="employees"><span>Total Employees</span><strong>${k.totalEmployees}</strong></button>
        <button type="button" class="kpi-card is-clickable" data-nav-tab="clients"><span>Total Clients</span><strong>${k.totalClients}</strong></button>
        <button type="button" class="kpi-card is-clickable" data-nav-tab="leads"><span>New Leads</span><strong>${k.newLeads ?? 0}</strong></button>
        <button type="button" class="kpi-card is-accent is-clickable" data-nav-tab="projects"><span>Active Projects</span><strong>${k.activeProjects}</strong></button>
        <button type="button" class="kpi-card is-clickable" data-nav-tab="projects"><span>Completed Projects</span><strong>${k.completedProjects}</strong></button>
        <button type="button" class="kpi-card is-clickable" data-nav-tab="tasks"><span>Pending Tasks</span><strong>${k.pendingTasks}</strong></button>
        <button type="button" class="kpi-card is-clickable" data-nav-tab="attendance"><span>Today Attendance</span><strong>${k.todayAttendanceCount}</strong></button>
        <button type="button" class="kpi-card is-clickable" data-nav-tab="billing"><span>Quotations</span><strong>${k.totalQuotations ?? k.pendingQuotations}</strong></button>
        <button type="button" class="kpi-card is-clickable" data-nav-tab="billing"><span>Pro Forma Invoices</span><strong>${k.generatedProformas ?? 0}</strong></button>
        <button type="button" class="kpi-card is-clickable" data-nav-tab="billing"><span>Invoices</span><strong>${k.generatedInvoices}</strong></button>
        ${moneyCards("Quotation", qTotal, qPaid, qPending)}
        ${moneyCards("Pro Forma", Number(k.proformaTotalAmount ?? 0), Number(k.proformaTotalPayments ?? 0), Number(k.proformaPendingPayments ?? 0))}
        ${moneyCards("Invoice", iTotal, iPaid, iPending)}
      </div>
    `;

    TKM.els.contentArea.querySelectorAll("[data-nav-tab]").forEach((card) => {
      card.addEventListener("click", () => {
        activeTab = card.dataset.navTab;
        renderCurrent();
      });
    });
  }

  function renderDropdownSlicer(id, placeholder, options, selected = []) {
    const selectedClean = selected.filter(Boolean);
    const label =
      selectedClean.length > 0 ? selectedClean.join(", ") : placeholder;

    return `
      <div class="dropdown-slicer" id="${id}" data-placeholder="${TKM.esc(placeholder)}">
        <button type="button" class="dropdown-slicer-btn" aria-expanded="false">
          <span class="dropdown-slicer-text">${TKM.esc(label)}</span>
          <span aria-hidden="true">&#9662;</span>
        </button>
        <div class="dropdown-slicer-menu" hidden>
          ${
            options.length === 0
              ? `<div style="padding:0.5rem 0.65rem;font-size:0.82rem;color:var(--color-text-muted);">No services available.</div>`
              : options
                  .map((opt) => {
                    const checked = selectedClean.includes(opt);
                    return `
                    <label class="dropdown-slicer-option">
                      <input type="checkbox" value="${TKM.esc(opt)}" ${checked ? "checked" : ""}>
                      <span>${TKM.esc(opt)}</span>
                    </label>`;
                  })
                  .join("")
          }
        </div>
      </div>
    `;
  }

  function bindDropdownSlicer(id) {
    const root = document.getElementById(id);
    if (!root) return;
    const btn = root.querySelector(".dropdown-slicer-btn");
    const textEl = root.querySelector(".dropdown-slicer-text");
    const menu = root.querySelector(".dropdown-slicer-menu");
    const placeholder = root.dataset.placeholder || "Select options";

    const updateLabel = () => {
      const vals = Array.from(root.querySelectorAll("input:checked")).map((i) => i.value);
      textEl.textContent = vals.length > 0 ? vals.join(", ") : placeholder;
    };

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = menu.hidden;
      document.querySelectorAll(".dropdown-slicer-menu").forEach((m) => (m.hidden = true));
      menu.hidden = !willOpen;
      btn.setAttribute("aria-expanded", String(willOpen));
    });

    menu.addEventListener("click", (e) => e.stopPropagation());
    root.querySelectorAll("input[type='checkbox']").forEach((cb) => {
      cb.addEventListener("change", () => {
        updateLabel();
        menu.hidden = true;
        btn.setAttribute("aria-expanded", "false");
      });
    });
  }

  function renderEmployeeMultiSlicer(id, placeholder, selectedIds = []) {
    const selectedSet = new Set((selectedIds || []).map((x) => Number(x)).filter((n) => n > 0));
    const emps = cache.employees || [];
    const selectedNames = emps
      .filter((e) => selectedSet.has(Number(e.id)))
      .map((e) => `${e.full_name} (${e.department || "General"})`);
    const label = selectedNames.length > 0 ? selectedNames.join(", ") : placeholder;

    const byDept = new Map();
    for (const e of emps) {
      const dept = String(e.department || "General").trim() || "General";
      if (!byDept.has(dept)) byDept.set(dept, []);
      byDept.get(dept).push(e);
    }

    const groupsHtml =
      emps.length === 0
        ? `<div style="padding:0.5rem 0.65rem;font-size:0.82rem;color:var(--color-text-muted);">No employees available.</div>`
        : Array.from(byDept.entries())
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(
              ([dept, list]) => `
              <div style="padding:0.35rem 0.65rem 0.2rem;font-size:0.72rem;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--color-text-muted);border-top:1px solid var(--color-border-light);background:var(--color-surface-soft,#f8fafc);">${TKM.esc(dept)}</div>
              ${list
                .map((e) => {
                  const checked = selectedSet.has(Number(e.id));
                  return `
                  <label class="dropdown-slicer-option" data-emp-label="${TKM.esc(e.full_name)} (${TKM.esc(dept)})">
                    <input type="checkbox" value="${e.id}" ${checked ? "checked" : ""}>
                    <span>${TKM.esc(e.full_name)} <small style="color:var(--color-text-muted);">(${TKM.esc(e.emp_id)}${e.designation ? ` · ${TKM.esc(e.designation)}` : ""})</small></span>
                  </label>`;
                })
                .join("")}`
            )
            .join("");

    return `
      <div class="dropdown-slicer" id="${id}" data-placeholder="${TKM.esc(placeholder)}">
        <button type="button" class="dropdown-slicer-btn" aria-expanded="false">
          <span class="dropdown-slicer-text">${TKM.esc(label)}</span>
          <span aria-hidden="true">&#9662;</span>
        </button>
        <div class="dropdown-slicer-menu" hidden>${groupsHtml}</div>
      </div>
    `;
  }

  function bindEmployeeMultiSlicer(id) {
    const root = document.getElementById(id);
    if (!root) return;
    const btn = root.querySelector(".dropdown-slicer-btn");
    const textEl = root.querySelector(".dropdown-slicer-text");
    const menu = root.querySelector(".dropdown-slicer-menu");
    const placeholder = root.dataset.placeholder || "Select Employees";

    const updateLabel = () => {
      const vals = Array.from(root.querySelectorAll("input:checked")).map((cb) => {
        const opt = cb.closest(".dropdown-slicer-option");
        return opt ? opt.dataset.empLabel : cb.value;
      });
      textEl.textContent = vals.length > 0 ? vals.join(", ") : placeholder;
    };

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = menu.hidden;
      document.querySelectorAll(".dropdown-slicer-menu").forEach((m) => (m.hidden = true));
      menu.hidden = !willOpen;
      btn.setAttribute("aria-expanded", String(willOpen));
    });

    menu.addEventListener("click", (e) => e.stopPropagation());
    root.querySelectorAll("input[type='checkbox']").forEach((cb) => {
      cb.addEventListener("change", updateLabel);
    });
  }

  function openResetPasswordModal({ title, endpoint, label, allowUsername = false, currentUsername = "", onSaved = null }) {
    TKM.openModal(
      title,
      `
      <form id="reset-pw-form" class="stack-form" novalidate>
        ${
          allowUsername
            ? `<div class="form-group">
                <label>Username</label>
                <input type="text" id="rp-username" value="${TKM.esc(currentUsername)}">
              </div>`
            : ""
        }
        <div class="form-group">
          <label>${allowUsername ? "New Password (optional, min 6 characters)" : "New Password (min 6 characters)"}</label>
          <input type="password" id="rp-pass">
        </div>
        <div class="form-group">
          <label>Confirm New Password</label>
          <input type="password" id="rp-confirm">
        </div>
        <button type="submit" class="btn btn-primary btn-full">${allowUsername ? "Save Credentials" : "Reset Password"}</button>
      </form>`
    );
    document.getElementById("reset-pw-form").addEventListener("submit", (e) => {
      e.preventDefault();
      TKM.safeRun(async () => {
        const usernameEl = document.getElementById("rp-username");
        const username = usernameEl ? usernameEl.value.trim() : undefined;
        const pw = document.getElementById("rp-pass").value;
        const confirmPw = document.getElementById("rp-confirm").value;
        if (pw || confirmPw) {
          if (pw.length < 6) {
            TKM.toast("New password must be at least 6 characters.");
            return;
          }
          if (pw !== confirmPw) {
            TKM.toast("Passwords do not match.");
            return;
          }
        }
        if (allowUsername && !username && !pw) {
          TKM.toast("Please enter a username or new password.");
          return;
        }
        const res = await TKM.request(endpoint, {
          method: "PATCH",
          body: JSON.stringify({
            ...(allowUsername ? { username } : {}),
            ...(pw ? { newPassword: pw } : {})
          })
        });
        TKM.closeModal();
        TKM.toast(`${allowUsername ? "Credentials updated" : "Password reset"} for ${label}.`);
        if (onSaved) await onSaved(res);
      });
    });
  }

  function renderClients() {
    const activeServiceNames = getActiveServiceNames();
    const q = clientSearchQuery.trim().toLowerCase();
    const filteredClients = (cache.clients || []).filter((c) => {
      const matchesService =
        clientServiceFilter === "All" ||
        (c.services || "")
          .split(",")
          .map((s) => s.trim())
          .includes(clientServiceFilter);
      if (!matchesService) return false;
      if (!q) return true;
      const hay = [
        c.client_code,
        c.client_name,
        c.company_name,
        c.email,
        c.phone,
        c.address,
        c.services,
        c.assigned_employee_name,
        c.assigned_emp_id
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });

    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div style="display:flex;align-items:center;gap:0.75rem;flex-wrap:wrap;">
            <h3>Clients (${filteredClients.length})</h3>
            <input type="search" id="client-search" value="${TKM.esc(clientSearchQuery)}" placeholder="Search client, company, ID, email..." style="padding:0.42rem 0.7rem;border:1px solid var(--color-border);border-radius:var(--radius-sm);font-size:0.84rem;min-width:220px;">
            <select id="client-filter-dropdown" class="slicer-select" aria-label="Filter clients by service">
              <option value="All" ${clientServiceFilter === "All" ? "selected" : ""}>All Services</option>
              ${activeServiceNames
                .map(
                  (srv) =>
                    `<option value="${TKM.esc(srv)}" ${clientServiceFilter === srv ? "selected" : ""}>${TKM.esc(srv)}</option>`
                )
                .join("")}
            </select>
          </div>
          <button class="btn btn-primary btn-sm" id="add-client-btn">+ Onboard Client</button>
        </div>
        <div class="client-cards-grid">
          ${
            filteredClients.length === 0
              ? `<div style="grid-column:1/-1;padding:1rem;color:var(--color-text-muted);">${
                  clientServiceFilter === "All" && !q
                    ? 'No clients onboarded yet. Click "+ Onboard Client" to add one.'
                    : `No clients found${clientServiceFilter !== "All" ? ` for "${TKM.esc(clientServiceFilter)}"` : ""}${q ? ` matching "${TKM.esc(clientSearchQuery)}"` : ""}.`
                }</div>`
              : filteredClients
                  .map(
                    (c) => `
              <div class="client-card">
                <div class="emp-card-head">
                  ${
                    c.photo_url
                      ? `<img src="${TKM.esc(c.photo_url)}" alt="${TKM.esc(c.company_name || c.client_name)}" class="profile-avatar-lg" style="width:48px;height:48px;flex-shrink:0;">`
                      : `<div class="profile-avatar-lg" style="width:48px;height:48px;font-size:0.95rem;flex-shrink:0;">${TKM.esc((c.company_name || c.client_name || "CL").slice(0, 2).toUpperCase())}</div>`
                  }
                  <div class="emp-card-meta">
                    <strong title="${TKM.esc(c.company_name)}">${TKM.esc(c.company_name)}</strong>
                    <small title="${TKM.esc(c.client_name)}">${TKM.esc(c.client_name)}</small>
                  </div>
                  <span class="badge badge-dark">${TKM.esc(c.client_code)}</span>
                </div>

                <div class="client-card-details">
                  <div class="client-card-row">
                    <span>Services</span>
                    <span class="client-card-val" title="${TKM.esc(c.services || "—")}">${TKM.esc(c.services || "—")}</span>
                  </div>
                  <div class="client-card-row">
                    <span>Phone</span>
                    <span class="client-card-val">${TKM.esc(c.phone)}${c.phone_2 ? ` · ${TKM.esc(c.phone_2)}` : ""}</span>
                  </div>
                  <div class="client-card-row">
                    <span>Email</span>
                    <span class="client-card-val" title="${TKM.esc(c.email)}">${TKM.esc(c.email)}</span>
                  </div>
                  <div class="client-card-row">
                    <span>Assigned To</span>
                    <div class="client-assign-inline">
                      <select class="client-assign-select" data-client-assign-select="${c.id}" aria-label="Assigned employee for ${TKM.esc(c.company_name)}">
                        ${
                          Array.isArray(c.assigned_employees) && c.assigned_employees.length > 1
                            ? `<option value="__multi__" selected>${c.assigned_employees.length} Assigned: ${TKM.esc(c.assigned_employees.map((ae) => ae.full_name).join(", "))}</option>`
                            : ""
                        }
                        <option value="" ${!c.assigned_employees || c.assigned_employees.length === 0 ? "selected" : ""}>Unassigned</option>
                        ${(cache.employees || [])
                          .map((emp) => {
                            const isSelected =
                              Array.isArray(c.assigned_employees) &&
                              c.assigned_employees.length === 1 &&
                              Number(c.assigned_employees[0].id) === Number(emp.id);
                            return `<option value="${emp.id}" ${isSelected ? "selected" : ""}>${TKM.esc(emp.full_name)} (${TKM.esc(emp.department || "General")})</option>`;
                          })
                          .join("")}
                      </select>
                      <button type="button" class="table-icon-btn" data-assign-client="${c.id}" data-tooltip="Edit Assigned Employees" title="Edit Assigned Employees" aria-label="Edit Assigned Employees">${TKM.icons.edit}</button>
                    </div>
                  </div>
                </div>

                <div class="emp-card-footer">
                  <small style="color:var(--color-text-muted);"><strong>${c.project_count}</strong> Project${Number(c.project_count) === 1 ? "" : "s"}</small>
                  <div class="table-actions-inline">
                    <button type="button" class="table-icon-btn" data-view-client="${c.id}" data-tooltip="View Details" title="View Details" aria-label="View Details">${TKM.icons.eye}</button>
                    <button type="button" class="table-icon-btn" data-assign-client="${c.id}" data-tooltip="Assign" title="Assign" aria-label="Assign">${TKM.icons.assign}</button>
                    <button type="button" class="table-icon-btn" data-edit-client="${c.id}" data-tooltip="Edit" title="Edit" aria-label="Edit">${TKM.icons.edit}</button>
                    <button type="button" class="table-icon-btn" data-reset-client-pw="${c.id}" data-tooltip="Reset Password" title="Reset Password" aria-label="Reset Password">${TKM.icons.key}</button>
                    <button type="button" class="table-icon-btn is-danger" data-del-client="${c.id}" data-tooltip="Delete" title="Delete" aria-label="Delete">${TKM.icons.trash}</button>
                  </div>
                </div>
              </div>`
                  )
                  .join("")
          }
        </div>
      </div>
    `;

    const clientSearchEl = document.getElementById("client-search");
    clientSearchEl.addEventListener("input", (e) => {
      const pos = e.target.selectionStart;
      clientSearchQuery = e.target.value;
      renderClients();
      const nextEl = document.getElementById("client-search");
      if (nextEl) {
        nextEl.focus();
        nextEl.setSelectionRange(pos, pos);
      }
    });

    document.getElementById("client-filter-dropdown").addEventListener("change", (e) => {
      clientServiceFilter = e.target.value;
      renderClients();
    });

    TKM.els.contentArea.querySelectorAll("[data-reset-client-pw]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const clientId = Number(btn.dataset.resetClientPw);
        const c = cache.clients.find((item) => item.id === clientId);
        if (!c) return;
        openResetPasswordModal({
          title: `Reset Client Password — ${c.company_name}`,
          endpoint: `/api/admin/clients/${clientId}/reset-password`,
          label: c.company_name
        });
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-client-assign-select]").forEach((sel) =>
      sel.addEventListener("change", () => {
        const val = sel.value;
        if (val === "__multi__") return;
        const clientId = Number(sel.dataset.clientAssignSelect);
        const assignedEmployeeIds = val ? [Number(val)] : [];
        TKM.safeRun(async () => {
          await TKM.request(`/api/admin/clients/${clientId}/assign`, {
            method: "PATCH",
            body: JSON.stringify({ assignedEmployeeIds })
          });
          TKM.toast("Client assignment updated.");
          await loadAll();
        });
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-assign-client]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const clientId = Number(btn.dataset.assignClient);
        const c = cache.clients.find((item) => item.id === clientId);
        const selectedIds = Array.isArray(c?.assigned_employee_ids)
          ? c.assigned_employee_ids
          : c?.assigned_employee_id
            ? [c.assigned_employee_id]
            : [];
        TKM.openModal(
          `Assign Employees — ${c ? c.company_name : "Client"}`,
          `
          <form id="assign-client-form" class="stack-form" novalidate>
            <div class="form-group">
              <label>Select Employees (Grouped by Department)</label>
              ${renderEmployeeMultiSlicer("ac-emps", "Unassigned", selectedIds)}
            </div>
            <button type="submit" class="btn btn-primary">Save Assignment</button>
          </form>`
        );
        bindEmployeeMultiSlicer("ac-emps");
        document.getElementById("assign-client-form").addEventListener("submit", (e) => {
          e.preventDefault();
          TKM.safeRun(async () => {
            const assignedEmployeeIds = Array.from(
              document.querySelectorAll("#ac-emps input:checked")
            ).map((el) => Number(el.value));
            await TKM.request(`/api/admin/clients/${clientId}/assign`, {
              method: "PATCH",
              body: JSON.stringify({ assignedEmployeeIds })
            });
            TKM.closeModal();
            TKM.toast("Client assignment updated.");
            await loadAll();
          });
        });
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-view-client]").forEach((btn) =>
      btn.addEventListener("click", () => openClientDetails(Number(btn.dataset.viewClient)))
    );

    TKM.els.contentArea.querySelectorAll("[data-edit-client]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const clientId = Number(btn.dataset.editClient);
        const c = cache.clients.find((item) => item.id === clientId);
        if (!c) return;
        const activeServices = (c.services || "").split(",").map((s) => s.trim());

        TKM.openModal(
          `Edit Client — ${c.client_code}`,
          `
          <form id="edit-client-form" class="form-grid" novalidate>
            <div class="form-group"><label>Client Name</label><input id="ec-name" value="${TKM.esc(c.client_name)}"></div>
            <div class="form-group"><label>Company Name</label><input id="ec-company" value="${TKM.esc(c.company_name)}"></div>
            <div class="form-group"><label>Phone Number 1</label><input id="ec-phone" value="${TKM.esc(c.phone)}"></div>
            <div class="form-group"><label>Phone Number 2</label><input id="ec-phone2" value="${TKM.esc(c.phone_2 || "")}" placeholder="Optional"></div>
            <div class="form-group"><label>Mail ID</label><input type="email" id="ec-email" value="${TKM.esc(c.email)}"></div>
            <div class="form-group"><label>Address</label><input id="ec-addr" value="${TKM.esc(c.address || "")}"></div>
            <div class="form-group"><label>State</label><select id="ec-state">${stateOptions(c.state)}</select></div>
            <div class="form-group"><label>GSTIN</label><input id="ec-gstin" value="${TKM.esc(c.gstin || "")}"></div>
            <div class="form-group full">
              <label>Service (Select Services or Other)</label>
              ${renderDropdownSlicer("ec-services", "Select Services", [...getActiveServiceNames(), "Other"], activeServices)}
            </div>
            <div class="form-group full" id="ec-other-wrap" hidden>
              <label>Other Service Name (Added to Services)</label>
              <input id="ec-other-service" placeholder="Enter new service name (comma-separated for multiple)">
            </div>
            <div class="form-group full">
              <label>Assign To Employees (Grouped by Department)</label>
              ${renderEmployeeMultiSlicer(
                "ec-emps",
                "Unassigned",
                Array.isArray(c.assigned_employee_ids)
                  ? c.assigned_employee_ids
                  : c.assigned_employee_id
                    ? [c.assigned_employee_id]
                    : []
              )}
            </div>
            <div class="form-group"><label>Portal Username</label><input id="ec-user" value="${TKM.esc(c.username || "")}"></div>
            <div class="form-group"><label>Portal Password (Optional)</label><input type="password" id="ec-pass" placeholder="Leave blank to keep current"></div>
            <div class="form-group"><label>Client Photo URL</label><input type="text" id="ec-photo" value="${TKM.esc(c.photo_url || "")}" placeholder="https://... or upload below"></div>
            <div class="form-group"><label>Upload Client Photo</label><input type="file" id="ec-photo-file" accept="image/*" style="padding:0.45rem;"></div>
            <div class="form-group full"><button type="submit" class="btn btn-primary btn-full">Save Client Changes</button></div>
          </form>`
        );

        bindDropdownSlicer("ec-services");
        bindEmployeeMultiSlicer("ec-emps");
        const ecPhotoFile = document.getElementById("ec-photo-file");
        const ecPhotoInput = document.getElementById("ec-photo");
        if (ecPhotoFile && ecPhotoInput) {
          ecPhotoFile.addEventListener("change", () => {
            const file = ecPhotoFile.files && ecPhotoFile.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
              ecPhotoInput.value = String(reader.result || "");
            };
            reader.readAsDataURL(file);
          });
        }
        const ecOtherCb = document.querySelector('#ec-services input[value="Other"]');
        if (ecOtherCb) {
          ecOtherCb.addEventListener("change", () => {
            document.getElementById("ec-other-wrap").hidden = !ecOtherCb.checked;
          });
        }
        document.getElementById("edit-client-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const selected = Array.from(document.querySelectorAll("#ec-services input:checked")).map((el) => el.value);
          const otherService = document.getElementById("ec-other-service").value.trim();
          const assignedEmployeeIds = Array.from(document.querySelectorAll("#ec-emps input:checked")).map((el) => Number(el.value));
          const nextPass = document.getElementById("ec-pass").value;
          try {
            await TKM.request(`/api/admin/clients/${clientId}`, {
              method: "PUT",
              body: JSON.stringify({
                clientName: document.getElementById("ec-name").value,
                companyName: document.getElementById("ec-company").value,
                phone: document.getElementById("ec-phone").value,
                phone2: document.getElementById("ec-phone2").value,
                email: document.getElementById("ec-email").value,
                address: document.getElementById("ec-addr").value,
            state: document.getElementById("ec-state").value,
            gstin: document.getElementById("ec-gstin").value,
                services: selected,
                otherService,
                assignedEmployeeIds,
                username: document.getElementById("ec-user").value,
                password: nextPass || undefined,
                photoUrl: document.getElementById("ec-photo").value.trim()
              })
            });
            TKM.closeModal();
            TKM.toast("Client updated.");
            await loadAll();
          } catch (err) {
            TKM.toast(err.message);
          }
        });
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-del-client]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          if (!confirm("Delete this client and their portal account, projects, and billing records?")) return;
          await TKM.request(`/api/admin/clients/${btn.dataset.delClient}`, { method: "DELETE" });
          TKM.toast("Client deleted.");
          await loadAll();
        })
      )
    );

    document.getElementById("add-client-btn").addEventListener("click", () => {
      TKM.openModal(
        "Onboard New Client",
        `
        <form id="new-client-form" class="form-grid" novalidate>
          <div class="form-group"><label>Client Name</label><input id="nc-name"></div>
          <div class="form-group"><label>Company Name</label><input id="nc-company"></div>
          <div class="form-group"><label>Phone Number 1</label><input id="nc-phone"></div>
          <div class="form-group"><label>Phone Number 2</label><input id="nc-phone2" placeholder="Optional"></div>
          <div class="form-group"><label>Mail ID</label><input type="email" id="nc-email"></div>
          <div class="form-group"><label>Address</label><input id="nc-addr"></div>
          <div class="form-group"><label>State</label><select id="nc-state">${stateOptions()}</select></div>
          <div class="form-group"><label>GSTIN</label><input id="nc-gstin"></div>
          <div class="form-group full">
            <label>Service (Select Services or Other)</label>
            ${renderDropdownSlicer("nc-services", "Select Services", [...getActiveServiceNames(), "Other"])}
          </div>
          <div class="form-group full" id="nc-other-wrap" hidden>
            <label>Other Service Name (Added to Services)</label>
            <input id="nc-other-service" placeholder="Enter new service name (comma-separated for multiple)">
          </div>
          <div class="form-group full">
            <label>Assign To Employees (Grouped by Department)</label>
            ${renderEmployeeMultiSlicer("nc-emps", "Unassigned (Assign Later)", [])}
          </div>
          <div class="form-group"><label>Portal Username</label><input id="nc-user"></div>
          <div class="form-group"><label>Portal Password</label><input type="password" id="nc-pass"></div>
          <div class="form-group"><label>Client Photo URL</label><input type="text" id="nc-photo" placeholder="https://... or upload below"></div>
          <div class="form-group"><label>Upload Client Photo</label><input type="file" id="nc-photo-file" accept="image/*" style="padding:0.45rem;"></div>
          <div class="form-group full"><button type="submit" class="btn btn-primary btn-full">Create Client &amp; Portal</button></div>
        </form>`
      );

      bindDropdownSlicer("nc-services");
      bindEmployeeMultiSlicer("nc-emps");
      const ncPhotoFile = document.getElementById("nc-photo-file");
      const ncPhotoInput = document.getElementById("nc-photo");
      if (ncPhotoFile && ncPhotoInput) {
        ncPhotoFile.addEventListener("change", () => {
          const file = ncPhotoFile.files && ncPhotoFile.files[0];
          if (!file) return;
          const reader = new FileReader();
          reader.onload = () => {
            ncPhotoInput.value = String(reader.result || "");
          };
          reader.readAsDataURL(file);
        });
      }
      const ncOtherCb = document.querySelector('#nc-services input[value="Other"]');
      if (ncOtherCb) {
        ncOtherCb.addEventListener("change", () => {
          const wrap = document.getElementById("nc-other-wrap");
          wrap.hidden = !ncOtherCb.checked;
          if (ncOtherCb.checked) document.getElementById("nc-other-service").focus();
        });
      }
      document.getElementById("new-client-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const selectedServices = Array.from(document.querySelectorAll("#nc-services input:checked")).map((el) => el.value);
        const otherService = document.getElementById("nc-other-service").value.trim();
        const assignedEmployeeIds = Array.from(document.querySelectorAll("#nc-emps input:checked")).map((el) => Number(el.value));
        try {
          const clientPayload = {
            clientName: document.getElementById("nc-name").value,
            companyName: document.getElementById("nc-company").value,
            phone: document.getElementById("nc-phone").value,
            phone2: document.getElementById("nc-phone2").value,
            email: document.getElementById("nc-email").value,
            address: document.getElementById("nc-addr").value,
            state: document.getElementById("nc-state").value,
            gstin: document.getElementById("nc-gstin").value,
            services: selectedServices,
            otherService,
            assignedEmployeeIds,
            username: document.getElementById("nc-user").value,
            password: document.getElementById("nc-pass").value,
            photoUrl: document.getElementById("nc-photo").value.trim()
          };
          const res = await TKM.request("/api/admin/clients", {
            method: "POST",
            body: JSON.stringify(clientPayload)
          });
          TKM.closeModal();
          const assignedEmps = (cache.employees || []).filter((emp) =>
            assignedEmployeeIds.includes(Number(emp.id))
          );
          const primaryEmp = assignedEmps[0] || null;
          const displayServices = [
            ...selectedServices.filter((s) => s !== "Other"),
            ...(otherService ? otherService.split(",").map((s) => s.trim()).filter(Boolean) : [])
          ].join(", ");
          cache.clients = [
            {
              id: res.id,
              client_code: res.clientCode,
              client_name: clientPayload.clientName,
              company_name: clientPayload.companyName,
              phone: clientPayload.phone,
              phone_2: clientPayload.phone2,
              email: clientPayload.email,
              address: clientPayload.address,
              state: clientPayload.state,
              gstin: clientPayload.gstin,
              services: displayServices,
              assigned_employee_ids: assignedEmployeeIds,
              assigned_employees: assignedEmps,
              assigned_employee_id: primaryEmp ? primaryEmp.id : null,
              assigned_employee_name: assignedEmps.length > 0 ? assignedEmps.map((e) => e.full_name).join(", ") : null,
              assigned_emp_id: primaryEmp ? primaryEmp.emp_id : null,
              username: clientPayload.username,
              project_count: 0
            },
            ...(cache.clients || [])
          ];
          renderClients();
          TKM.toast(`Client onboarded (${res.clientCode})`);
          loadAll().catch(() => {});
        } catch (err) {
          TKM.toast(err.message);
        }
      });
    });
  }

  function openClientDetails(clientId) {
    const c = cache.clients.find((item) => item.id === clientId);
    if (!c) return;
    const assignedText =
      Array.isArray(c.assigned_employees) && c.assigned_employees.length > 0
        ? c.assigned_employees.map((ae) => `${ae.full_name} (${ae.department || "General"})`).join(", ")
        : "Unassigned";
    TKM.openModal(
      `Client Details — ${c.client_code}`,
      `
      <div style="display:flex;align-items:center;gap:1rem;margin-bottom:1.25rem;padding-bottom:1rem;border-bottom:1px solid var(--color-border-light);">
        ${
          c.photo_url
            ? `<img src="${TKM.esc(c.photo_url)}" alt="${TKM.esc(c.company_name || c.client_name)}" class="profile-avatar-lg" style="width:78px;height:78px;flex-shrink:0;">`
            : `<div class="profile-avatar-lg" style="width:78px;height:78px;font-size:1.4rem;flex-shrink:0;">${TKM.esc((c.company_name || c.client_name || "CL").slice(0, 2).toUpperCase())}</div>`
        }
        <div>
          <h4 style="margin-bottom:0.2rem;">${TKM.esc(c.company_name || "—")}</h4>
          <div style="font-size:0.86rem;color:var(--color-text-muted);">${TKM.esc(c.client_name || "—")}</div>
          <div style="margin-top:0.35rem;display:flex;gap:0.4rem;flex-wrap:wrap;align-items:center;">
            <span class="badge badge-dark">${TKM.esc(c.client_code)}</span>
            <span class="badge badge-gray">${c.project_count || 0} Project${Number(c.project_count) === 1 ? "" : "s"}</span>
          </div>
        </div>
      </div>
      <div class="emp-profile-grid">
        <div class="emp-profile-field"><span>Client Name</span><strong>${TKM.esc(c.client_name || "—")}</strong></div>
        <div class="emp-profile-field"><span>Company Name</span><strong>${TKM.esc(c.company_name || "—")}</strong></div>
        <div class="emp-profile-field"><span>Phone Number 1</span><strong>${TKM.esc(c.phone || "—")}</strong></div>
        <div class="emp-profile-field"><span>Phone Number 2</span><strong>${TKM.esc(c.phone_2 || "—")}</strong></div>
        <div class="emp-profile-field"><span>Mail ID</span><strong>${TKM.esc(c.email || "—")}</strong></div>
        <div class="emp-profile-field"><span>Portal Username</span><strong>${TKM.esc(c.username || "—")}</strong></div>
        <div class="emp-profile-field" style="grid-column:1/-1;"><span>Address</span><strong>${TKM.esc(c.address || "—")}</strong></div>
        <div class="emp-profile-field"><span>State</span><strong>${TKM.esc(c.state || "—")}</strong></div>
        <div class="emp-profile-field"><span>GSTIN</span><strong>${TKM.esc(c.gstin || "—")}</strong></div>
        <div class="emp-profile-field" style="grid-column:1/-1;"><span>Services</span><strong>${TKM.esc(c.services || "—")}</strong></div>
        <div class="emp-profile-field" style="grid-column:1/-1;"><span>Assigned Employees</span><strong>${TKM.esc(assignedText)}</strong></div>
      </div>
      <div style="margin-top:1rem;display:flex;justify-content:flex-end;gap:0.5rem;flex-wrap:wrap;">
        <button type="button" class="btn btn-outline btn-sm" data-cd-create="QUOTATION">Create Quotation</button>
        <button type="button" class="btn btn-outline btn-sm" data-cd-create="PROFORMA">Create Pro Forma</button>
        <button type="button" class="btn btn-outline btn-sm" data-cd-create="FINAL">Create Invoice</button>
        <button type="button" class="btn btn-primary btn-sm" id="cd-edit-photo-btn">Edit Client / Add Photo</button>
      </div>
      ${documentHistoryHtml({ clientId: c.id })}`,
      { wide: true }
    );
    bindDocumentLinks();
    document.querySelectorAll("[data-cd-create]").forEach((btn) =>
      btn.addEventListener("click", () => openQuotationModal(null, { kind: btn.dataset.cdCreate, client: c }))
    );
    const editBtn = document.getElementById("cd-edit-photo-btn");
    if (editBtn) {
      editBtn.addEventListener("click", () => {
        TKM.closeModal();
        clientSearchQuery = "";
        clientServiceFilter = "All";
        goToTab("clients");
        const trigger = TKM.els.contentArea.querySelector(`[data-edit-client="${c.id}"]`);
        if (trigger) trigger.click();
      });
    }
  }

  function renderServices() {
    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h3>Provided Services (${cache.services.length})</h3>
            <p style="font-size:0.82rem;color:var(--color-text-muted);margin-top:0.2rem;">Services shown here power the Service Slicers across Employees, Clients, and Projects.</p>
          </div>
          <button class="btn btn-primary btn-sm" id="add-service-btn">+ Add Service</button>
        </div>

        <div class="service-slicer services-list">
          ${
            cache.services.length === 0
              ? `<small style="color:var(--color-text-muted);">No services added yet. Click "+ Add Service" to add one.</small>`
              : cache.services
                  .map(
                    (s) => `
                <span class="slicer-pill is-selected" style="gap:0.55rem;cursor:default;">
                  <span>${TKM.esc(s.name)}</span>
                  <button type="button" data-del-srv="${s.id}" aria-label="Remove ${TKM.esc(s.name)}" title="Remove" style="color:#fff;font-weight:700;line-height:1;opacity:0.85;">&times;</button>
                </span>`
                  )
                  .join("")
          }
        </div>
      </div>
    `;

    document.getElementById("add-service-btn").addEventListener("click", () => {
      TKM.openModal(
        "Add Service",
        `
        <form id="new-srv-form" class="stack-form" novalidate>
          <div class="form-group">
            <label>Service Name</label>
            <input id="ns-name" placeholder="e.g. Web Development">
          </div>
          <button type="submit" class="btn btn-primary btn-full">Add Service</button>
        </form>`
      );

      document.getElementById("new-srv-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          const srvName = document.getElementById("ns-name").value.trim();
          const res = await TKM.request("/api/admin/services", {
            method: "POST",
            body: JSON.stringify({
              name: srvName
            })
          });
          TKM.closeModal();
          cache.services = [
            { id: res.id, name: srvName, category: "General", description: "", base_price: 0, is_active: 1 },
            ...(cache.services || [])
          ];
          renderServices();
          TKM.toast("Service added.");
          loadAll().catch(() => {});
        } catch (err) {
          TKM.toast(err.message);
        }
      });
    });

    TKM.els.contentArea.querySelectorAll("[data-del-srv]").forEach((btn) =>
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        TKM.safeRun(async () => {
          const id = Number(btn.dataset.delSrv);
          if (!confirm("Remove this service?")) return;
          btn.disabled = true;
          try {
            await TKM.request(`/api/admin/services/${id}`, { method: "DELETE" });
            cache.services = (cache.services || []).filter((s) => s.id !== id);
            TKM.toast("Service removed.");
            renderServices();
            await loadAll();
          } catch (err) {
            if (err && /not found/i.test(err.message)) {
              cache.services = (cache.services || []).filter((s) => s.id !== id);
              renderServices();
              await loadAll();
            }
            throw err;
          } finally {
            btn.disabled = false;
          }
        });
      })
    );
  }

  function renderEmployees() {
    const departments = Array.from(
      new Set(
        (cache.employees || [])
          .map((e) => String(e.department || "").trim())
          .filter(Boolean)
      )
    ).sort((a, b) => a.localeCompare(b));

    if (employeeDepartmentFilter !== "All" && !departments.includes(employeeDepartmentFilter)) {
      employeeDepartmentFilter = "All";
    }

    const q = employeeSearchQuery.trim().toLowerCase();
    const filteredEmployees = (cache.employees || []).filter((e) => {
      const matchesDept =
        employeeDepartmentFilter === "All" ||
        String(e.department || "").trim() === employeeDepartmentFilter;
      if (!matchesDept) return false;
      if (!q) return true;
      const socialValues =
        e.social_links && typeof e.social_links === "object"
          ? Object.values(e.social_links)
          : [];
      const hay = [
        e.emp_id,
        e.full_name,
        e.username,
        e.designation,
        e.department,
        e.email,
        e.phone,
        e.emergency_contact,
        e.aadhaar,
        e.pan,
        e.blood_group,
        e.salary,
        e.address,
        e.joining_date,
        e.is_active ? "active" : "inactive",
        `${e.completed_tasks} done`,
        `${e.active_tasks} active`,
        `${(Number(e.total_minutes || 0) / 60).toFixed(1)} hrs`,
        ...socialValues
      ]
        .filter((v) => v !== undefined && v !== null && v !== "")
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });

    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div style="display:flex;align-items:center;gap:0.75rem;flex-wrap:wrap;">
            <h3>Employees (${filteredEmployees.length})</h3>
            <input type="search" id="employee-search" value="${TKM.esc(employeeSearchQuery)}" placeholder="Search all employee data (ID, name, role, dept, Aadhaar, PAN, contact...)" style="padding:0.42rem 0.7rem;border:1px solid var(--color-border-light);border-radius:var(--radius-sm);font-size:0.84rem;min-width:0;width:100%;max-width:320px;flex:1 1 220px;">
            <select id="employee-dept-filter" class="slicer-select" aria-label="Filter employees by department">
              <option value="All" ${employeeDepartmentFilter === "All" ? "selected" : ""}>All Departments</option>
              ${departments
                .map(
                  (dept) =>
                    `<option value="${TKM.esc(dept)}" ${employeeDepartmentFilter === dept ? "selected" : ""}>${TKM.esc(dept)}</option>`
                )
                .join("")}
            </select>
          </div>
          <button class="btn btn-primary btn-sm" id="add-emp-btn">+ Add Employee</button>
        </div>
        <div class="emp-cards-grid">
          ${
            filteredEmployees.length === 0
              ? `<div style="grid-column:1/-1;padding:1rem;color:var(--color-text-muted);">${
                  q || employeeDepartmentFilter !== "All"
                    ? `No employees found${employeeDepartmentFilter !== "All" ? ` in "${TKM.esc(employeeDepartmentFilter)}"` : ""}${q ? ` matching "${TKM.esc(employeeSearchQuery)}"` : ""}.`
                    : 'No employees added yet. Click "+ Add Employee" to create one.'
                }</div>`
              : filteredEmployees
                  .map(
                    (e) => `
              <div class="emp-card">
                <div class="emp-card-head">
                  ${
                    e.photo_url
                      ? `<img src="${TKM.esc(e.photo_url)}" alt="${TKM.esc(e.full_name)}" class="profile-avatar-lg" style="width:56px;height:56px;flex-shrink:0;">`
                      : `<div class="profile-avatar-lg" style="width:56px;height:56px;font-size:1rem;flex-shrink:0;">${TKM.esc((e.full_name || "EM").slice(0, 2).toUpperCase())}</div>`
                  }
                  <div class="emp-card-meta">
                    <strong>${TKM.esc(e.full_name)}</strong>
                    <small title="${TKM.esc(e.designation)} • ${TKM.esc(e.department)}">${TKM.esc(e.designation)} &bull; ${TKM.esc(e.department)}</small>
                  </div>
                  <span class="badge badge-dark">${TKM.esc(e.emp_id)}</span>
                </div>
                <div style="font-size:0.8rem;color:var(--color-text-body);display:flex;justify-content:space-between;gap:0.5rem;">
                  <span class="task-cell-ellipsis" title="${TKM.esc(e.email)}">${TKM.esc(e.email)}</span>
                  <strong style="white-space:nowrap;">${TKM.formatINR(e.salary)}</strong>
                </div>
                <div class="emp-card-footer">
                  <small style="color:var(--color-text-muted);">${e.completed_tasks} done / ${e.active_tasks} active &bull; ${(e.total_minutes / 60).toFixed(1)}h</small>
                  <div class="table-actions-inline">
                    <button type="button" class="table-icon-btn" data-view-emp="${e.id}" data-tooltip="View Profile" title="View Profile" aria-label="View Profile">${TKM.icons.eye}</button>
                    <button type="button" class="table-icon-btn" data-emp-activity="${e.id}" data-tooltip="Activity" title="Activity" aria-label="Activity">${TKM.icons.activity}</button>
                    <button type="button" class="table-icon-btn" data-edit-emp="${e.id}" data-tooltip="Edit" title="Edit" aria-label="Edit">${TKM.icons.edit}</button>
                    <button type="button" class="table-icon-btn" data-reset-emp-pw="${e.id}" data-tooltip="Reset Username / Password" title="Reset Username / Password" aria-label="Reset Username / Password">${TKM.icons.key}</button>
                    <button type="button" class="table-icon-btn is-danger" data-del-emp="${e.id}" data-tooltip="Delete" title="Delete" aria-label="Delete">${TKM.icons.trash}</button>
                  </div>
                </div>
              </div>`
                  )
                  .join("")
          }
        </div>
      </div>
    `;

    const empSearchEl = document.getElementById("employee-search");
    empSearchEl.addEventListener("input", (e) => {
      const pos = e.target.selectionStart;
      employeeSearchQuery = e.target.value;
      renderEmployees();
      const nextEl = document.getElementById("employee-search");
      if (nextEl) {
        nextEl.focus();
        nextEl.setSelectionRange(pos, pos);
      }
    });

    document.getElementById("employee-dept-filter").addEventListener("change", (e) => {
      employeeDepartmentFilter = e.target.value;
      renderEmployees();
    });

    TKM.els.contentArea.querySelectorAll("[data-view-emp]").forEach((btn) =>
      btn.addEventListener("click", () => openEmployeeProfileModal(Number(btn.dataset.viewEmp)))
    );

    TKM.els.contentArea.querySelectorAll("[data-reset-emp-pw]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const empId = Number(btn.dataset.resetEmpPw);
        const e = cache.employees.find((item) => item.id === empId);
        if (!e) return;
        openResetPasswordModal({
          title: `Reset Employee Credentials — ${e.full_name}`,
          endpoint: `/api/admin/employees/${empId}/reset-password`,
          label: e.full_name,
          allowUsername: true,
          currentUsername: e.username || "",
          onSaved: loadAll
        });
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-emp-activity]").forEach((btn) =>
      btn.addEventListener("click", () => TKM.safeRun(() => openEmployeeActivityModal(Number(btn.dataset.empActivity))))
    );

    TKM.els.contentArea.querySelectorAll("[data-edit-emp]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const empId = Number(btn.dataset.editEmp);
        const e = cache.employees.find((item) => item.id === empId);
        if (!e) return;
        const sl = e.social_links || {};

        TKM.openModal(
          `Edit Employee — ${e.emp_id}`,
          `
          <form id="edit-emp-form" class="form-grid" novalidate>
            <div class="form-group"><label>Employee ID</label><input id="ee-empid" value="${TKM.esc(e.emp_id)}"></div>
            <div class="form-group"><label>Full Name</label><input id="ee-name" value="${TKM.esc(e.full_name)}"></div>
            <div class="form-group"><label>Username</label><input id="ee-username" value="${TKM.esc(e.username || "")}"></div>
            <div class="form-group"><label>Password (Optional)</label><input type="password" id="ee-password" value="${TKM.esc(e.password || "")}" placeholder="Leave blank to keep or enter new password"></div>
            <div class="form-group"><label>Phone Number</label><input id="ee-phone" value="${TKM.esc(e.phone)}"></div>
            <div class="form-group"><label>Emergency Contact</label><input id="ee-emergency" value="${TKM.esc(e.emergency_contact || "")}" placeholder="e.g. Name - Phone"></div>
            <div class="form-group"><label>Email ID</label><input type="email" id="ee-email" value="${TKM.esc(e.email)}"></div>
            <div class="form-group"><label>Address</label><input id="ee-address" value="${TKM.esc(e.address || "")}" placeholder="Full residential address"></div>
            <div class="form-group"><label>Blood Group</label><input id="ee-blood" value="${TKM.esc(e.blood_group || "")}"></div>
            <div class="form-group"><label>Designation</label><input id="ee-desig" value="${TKM.esc(e.designation)}"></div>
            <div class="form-group full">
              <label>Department (Service Slicer)</label>
              ${(() => {
                const activeDepts = (e.department || "").split(",").map((d) => d.trim()).filter(Boolean);
                const opts = Array.from(new Set([...getActiveServiceNames(), ...activeDepts]));
                return renderDropdownSlicer("ee-dept-slicer", "Select Department(s)", opts, activeDepts);
              })()}
            </div>
            <div class="form-group"><label>Joining Date</label><input type="date" id="ee-join" value="${TKM.esc(e.joining_date)}"></div>
            <div class="form-group"><label>Aadhaar Number (Encrypted)</label><input id="ee-aadhaar" value="${TKM.esc(e.aadhaar || "")}"></div>
            <div class="form-group"><label>PAN Number (Encrypted)</label><input id="ee-pan" value="${TKM.esc(e.pan || "")}"></div>
            <div class="form-group"><label>Monthly Salary (INR)</label><input type="number" id="ee-salary" min="0" value="${TKM.esc(e.salary || 0)}"></div>
            <div class="form-group"><label>LinkedIn URL (Optional)</label><input type="url" id="ee-linkedin" value="${TKM.esc(sl.linkedin || "")}"></div>
            <div class="form-group"><label>Instagram URL (Optional)</label><input type="url" id="ee-instagram" value="${TKM.esc(sl.instagram || "")}"></div>
            <div class="form-group"><label>Facebook URL (Optional)</label><input type="url" id="ee-facebook" value="${TKM.esc(sl.facebook || "")}"></div>
            <div class="form-group"><label>Threads URL (Optional)</label><input type="url" id="ee-threads" value="${TKM.esc(sl.threads || "")}"></div>
            <div class="form-group"><label>Profile Photo URL</label><input type="text" id="ee-photo" value="${TKM.esc(e.photo_url || "")}" placeholder="https://... or upload below"></div>
            <div class="form-group"><label>Upload Photo</label><input type="file" id="ee-photo-file" accept="image/*" style="padding:0.45rem;"></div>
            <div class="form-group full"><button type="submit" class="btn btn-primary btn-full">Save Employee Changes</button></div>
          </form>`
        );

        const eePhotoFile = document.getElementById("ee-photo-file");
        const eePhotoInput = document.getElementById("ee-photo");
        eePhotoFile.addEventListener("change", () => {
          const file = eePhotoFile.files && eePhotoFile.files[0];
          if (!file) return;
          const reader = new FileReader();
          reader.onload = () => {
            eePhotoInput.value = String(reader.result || "");
          };
          reader.readAsDataURL(file);
        });

        bindDropdownSlicer("ee-dept-slicer");
        document.getElementById("edit-emp-form").addEventListener("submit", async (ev) => {
          ev.preventDefault();
          const selectedDepts = Array.from(
            document.querySelectorAll("#ee-dept-slicer input:checked")
          ).map((el) => el.value);
          try {
            await TKM.request(`/api/admin/employees/${empId}`, {
              method: "PUT",
              body: JSON.stringify({
                empId: document.getElementById("ee-empid").value.trim(),
                fullName: document.getElementById("ee-name").value,
                username: document.getElementById("ee-username").value.trim(),
                password: document.getElementById("ee-password").value || undefined,
                phone: document.getElementById("ee-phone").value,
                email: document.getElementById("ee-email").value,
                designation: document.getElementById("ee-desig").value,
                department: selectedDepts.join(", "),
                joiningDate: document.getElementById("ee-join").value,
                aadhaar: document.getElementById("ee-aadhaar").value,
                pan: document.getElementById("ee-pan").value,
                salary: document.getElementById("ee-salary").value,
                bloodGroup: document.getElementById("ee-blood").value,
                emergencyContact: document.getElementById("ee-emergency").value.trim(),
                address: document.getElementById("ee-address").value.trim(),
                photoUrl: document.getElementById("ee-photo").value.trim(),
                socialLinks: {
                  linkedin: document.getElementById("ee-linkedin").value.trim(),
                  instagram: document.getElementById("ee-instagram").value.trim(),
                  facebook: document.getElementById("ee-facebook").value.trim(),
                  threads: document.getElementById("ee-threads").value.trim()
                }
              })
            });
            TKM.closeModal();
            TKM.toast("Employee updated.");
            await loadAll();
          } catch (err) {
            TKM.toast(err.message);
          }
        });
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-del-emp]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          if (!confirm("Delete this employee and their login account?")) return;
          await TKM.request(`/api/admin/employees/${btn.dataset.delEmp}`, { method: "DELETE" });
          TKM.toast("Employee deleted.");
          await loadAll();
        })
      )
    );

    document.getElementById("add-emp-btn").addEventListener("click", () => {
      TKM.openModal(
        "Create Employee Account",
        `
        <form id="new-emp-form" class="form-grid" novalidate>
          <div class="form-group"><label>Employee ID</label><input id="ne-empid" placeholder="e.g. TKM-EMP-0001"></div>
          <div class="form-group"><label>Full Name</label><input id="ne-name"></div>
          <div class="form-group"><label>Phone Number</label><input id="ne-phone"></div>
          <div class="form-group"><label>Emergency Contact</label><input id="ne-emergency" placeholder="e.g. Name - Phone"></div>
          <div class="form-group"><label>Email ID</label><input type="email" id="ne-email"></div>
          <div class="form-group"><label>Address</label><input id="ne-address" placeholder="Full residential address"></div>
          <div class="form-group"><label>Blood Group</label><input id="ne-blood"></div>
          <div class="form-group"><label>Designation</label><input id="ne-desig"></div>
          <div class="form-group full">
            <label>Department (Service Slicer)</label>
            ${renderDropdownSlicer("ne-dept-slicer", "Select Department(s)", getActiveServiceNames())}
          </div>
          <div class="form-group"><label>Joining Date</label><input type="date" id="ne-join" value="${new Date().toISOString().slice(0, 10)}"></div>
          <div class="form-group"><label>Aadhaar Number (Encrypted)</label><input id="ne-aadhaar"></div>
          <div class="form-group"><label>PAN Number (Encrypted)</label><input id="ne-pan"></div>
          <div class="form-group"><label>Monthly Salary (INR)</label><input type="number" id="ne-salary" min="0"></div>
          <div class="form-group"><label>LinkedIn URL (Optional)</label><input type="url" id="ne-linkedin" placeholder="https://linkedin.com/in/..."></div>
          <div class="form-group"><label>Instagram URL (Optional)</label><input type="url" id="ne-instagram" placeholder="https://instagram.com/..."></div>
          <div class="form-group"><label>Facebook URL (Optional)</label><input type="url" id="ne-facebook" placeholder="https://facebook.com/..."></div>
          <div class="form-group"><label>Threads URL (Optional)</label><input type="url" id="ne-threads" placeholder="https://threads.net/@..."></div>
          <div class="form-group"><label>Profile Photo URL</label><input type="text" id="ne-photo" placeholder="https://... or upload below"></div>
          <div class="form-group"><label>Upload Photo</label><input type="file" id="ne-photo-file" accept="image/*" style="padding:0.45rem;"></div>
          <div class="form-group"><label>Username</label><input id="ne-user"></div>
          <div class="form-group"><label>Password</label><input type="password" id="ne-pass"></div>
          <div class="form-group full"><button type="submit" class="btn btn-primary btn-full">Create Employee</button></div>
        </form>`
      );
      bindDropdownSlicer("ne-dept-slicer");
      const nePhotoFile = document.getElementById("ne-photo-file");
      const nePhotoInput = document.getElementById("ne-photo");
      nePhotoFile.addEventListener("change", () => {
        const file = nePhotoFile.files && nePhotoFile.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          nePhotoInput.value = String(reader.result || "");
        };
        reader.readAsDataURL(file);
      });
      document.getElementById("new-emp-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const selectedDepts = Array.from(
          document.querySelectorAll("#ne-dept-slicer input:checked")
        ).map((el) => el.value);
        try {
          const empPayload = {
            empId: document.getElementById("ne-empid").value.trim(),
            fullName: document.getElementById("ne-name").value,
            phone: document.getElementById("ne-phone").value,
            email: document.getElementById("ne-email").value,
            designation: document.getElementById("ne-desig").value,
            department: selectedDepts.join(", "),
            joiningDate: document.getElementById("ne-join").value,
            aadhaar: document.getElementById("ne-aadhaar").value,
            pan: document.getElementById("ne-pan").value,
            salary: document.getElementById("ne-salary").value,
            bloodGroup: document.getElementById("ne-blood").value,
            emergencyContact: document.getElementById("ne-emergency").value.trim(),
            address: document.getElementById("ne-address").value.trim(),
            photoUrl: document.getElementById("ne-photo").value.trim(),
            socialLinks: {
              linkedin: document.getElementById("ne-linkedin").value.trim(),
              instagram: document.getElementById("ne-instagram").value.trim(),
              facebook: document.getElementById("ne-facebook").value.trim(),
              threads: document.getElementById("ne-threads").value.trim()
            },
            username: document.getElementById("ne-user").value,
            password: document.getElementById("ne-pass").value
          };
          const res = await TKM.request("/api/admin/employees", {
            method: "POST",
            body: JSON.stringify(empPayload)
          });
          TKM.closeModal();
          cache.employees = [
            {
              id: res.id,
              emp_id: res.empId,
              full_name: empPayload.fullName,
              phone: empPayload.phone,
              email: empPayload.email,
              designation: empPayload.designation,
              department: empPayload.department,
              joining_date: empPayload.joiningDate,
              aadhaar: empPayload.aadhaar,
              pan: empPayload.pan,
              salary: empPayload.salary,
              blood_group: empPayload.bloodGroup,
              emergency_contact: empPayload.emergencyContact,
              address: empPayload.address,
              photo_url: empPayload.photoUrl,
              social_links: empPayload.socialLinks,
              completed_tasks: 0,
              active_tasks: 0,
              total_minutes: 0
            },
            ...(cache.employees || [])
          ];
          renderEmployees();
          TKM.toast(`Employee created (${res.empId})`);
          loadAll().catch(() => {});
        } catch (err) {
          TKM.toast(err.message);
        }
      });
    });
  }

  function openEmployeeProfileModal(empId) {
    const e = (cache.employees || []).find((item) => item.id === empId);
    if (!e) return;

    TKM.openModal(
      `Employee Profile — ${e.full_name}`,
      `
      <div style="display:flex;align-items:center;gap:1rem;margin-bottom:1.25rem;padding-bottom:1rem;border-bottom:1px solid var(--color-border-light);">
        ${
          e.photo_url
            ? `<img src="${TKM.esc(e.photo_url)}" alt="${TKM.esc(e.full_name)}" class="profile-avatar-lg" style="width:78px;height:78px;flex-shrink:0;">`
            : `<div class="profile-avatar-lg" style="width:78px;height:78px;font-size:1.4rem;flex-shrink:0;">${TKM.esc((e.full_name || "EM").slice(0, 2).toUpperCase())}</div>`
        }
        <div>
          <h4 style="margin-bottom:0.2rem;">${TKM.esc(e.full_name)}</h4>
          <div style="font-size:0.84rem;color:var(--color-text-muted);">${TKM.esc(e.designation)} &bull; ${TKM.esc(e.department)}</div>
          <div style="margin-top:0.35rem;"><span class="badge badge-dark">${TKM.esc(e.emp_id)}</span></div>
        </div>
      </div>

      <div class="emp-profile-grid">
        <div class="emp-profile-field"><span>Username</span><strong>${TKM.esc(e.username || "—")}</strong></div>
        <div class="emp-profile-field"><span>Password</span><strong>${TKM.esc(e.password || "Not stored (reset to view)")}</strong></div>
        <div class="emp-profile-field"><span>Joining Date</span><strong>${TKM.esc(e.joining_date || "—")}</strong></div>
        <div class="emp-profile-field"><span>Phone</span><strong>${TKM.esc(e.phone || "—")}</strong></div>
        <div class="emp-profile-field"><span>Email</span><strong>${TKM.esc(e.email || "—")}</strong></div>
        <div class="emp-profile-field"><span>Emergency Contact</span><strong>${TKM.esc(e.emergency_contact || "—")}</strong></div>
        <div class="emp-profile-field is-full" style="grid-column:1/-1;"><span>Address</span><strong>${TKM.esc(e.address || "—")}</strong></div>
        <div class="emp-profile-field"><span>Blood Group</span><strong>${TKM.esc(e.blood_group || "—")}</strong></div>
        <div class="emp-profile-field"><span>Aadhaar Number</span><strong>${TKM.esc(e.aadhaar || "—")}</strong></div>
        <div class="emp-profile-field"><span>PAN Number</span><strong>${TKM.esc(e.pan || "—")}</strong></div>
        <div class="emp-profile-field"><span>Monthly Salary</span><strong>${TKM.formatINR(e.salary)}</strong></div>
        <div class="emp-profile-field"><span>Tasks &amp; Hours</span><strong>${e.completed_tasks} done / ${e.active_tasks} active &bull; ${(Number(e.total_minutes || 0) / 60).toFixed(1)} hrs</strong></div>
        <div class="emp-profile-field" style="grid-column:1/-1;"><span>Social Media Links</span><div>${TKM.renderSocialIcons(e.social_links)}</div></div>
      </div>`
    );
  }

  async function openEmployeeActivityModal(empId) {
    const data = await TKM.request(`/api/admin/employees/${empId}/activity`);
    const {
      employee,
      todayDate,
      todaySummary = { activeMinutes: 0, inactiveMinutes: 0, incidentInactiveMinutes: 0, breakMinutes: 0 },
      summary,
      todayAttendance = [],
      previousAttendance = [],
      todayBreaks = [],
      previousBreaks = [],
      todayIncidents = [],
      previousIncidents = []
    } = data;

    const formatDuration = (mins) => {
      const m = Math.max(0, Math.round(Number(mins || 0)));
      if (m < 60) return `${m}m`;
      const h = Math.floor(m / 60);
      const rem = m % 60;
      return rem === 0 ? `${h}hr` : `${h}.${String(rem).padStart(2, "0")}hr`;
    };
    const capPct = (activeM, breakM, incidentM) => {
      const aM = Math.max(0, Number(activeM || 0));
      const bM = Math.max(0, Number(breakM || 0));
      const iM = Math.max(0, Number(incidentM || 0));
      const t = aM + bM + iM;
      if (t <= 0) return { activePct: 100, breakPct: 0, inactivePct: 0 };
      const activePct = Math.round((aM / t) * 100);
      const breakPct = Math.round((bM / t) * 100);
      const inactivePct = Math.max(0, 100 - activePct - breakPct);
      return { activePct, breakPct, inactivePct };
    };
    const todayBar = capPct(
      todaySummary.activeMinutes,
      todaySummary.breakMinutes,
      todaySummary.incidentInactiveMinutes
    );
    const allBar = capPct(
      summary.activeMinutes,
      summary.breakMinutes,
      summary.incidentInactiveMinutes
    );

    const renderAttendanceRows = (list, emptyText) =>
      list.length === 0
        ? `<p style="font-size:0.82rem;color:var(--color-text-muted);">${emptyText}</p>`
        : list
            .map(
              (a) => `
          <div style="border-left:4px solid #10B981;background:#ECFDF5;padding:0.55rem 0.8rem;border-radius:8px;font-size:0.82rem;display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
            <div>
              <strong>${TKM.esc(a.work_date)}</strong> &bull; ${new Date(a.punch_in_at).toLocaleTimeString()} – ${a.punch_out_at ? new Date(a.punch_out_at).toLocaleTimeString() : "Active"}
            </div>
            <span class="badge ${a.status === "Active" ? "badge-blue" : "badge-green"}">${formatDuration(a.total_minutes)} (${TKM.esc(a.status)})</span>
          </div>`
            )
            .join("");

    const renderBreakRows = (list, emptyText) =>
      list.length === 0
        ? `<p style="font-size:0.82rem;color:var(--color-text-muted);">${emptyText}</p>`
        : list
            .map((b) => {
              const label = b.type ? b.type.charAt(0).toUpperCase() + b.type.slice(1) : "Break";
              const timeWindow = b.startAt
                ? `${new Date(b.startAt).toLocaleTimeString()} – ${b.endAt ? new Date(b.endAt).toLocaleTimeString() : "Active Now"}`
                : "Time not recorded";
              return `
          <div style="border-left:4px solid #F59E0B;background:#FEF9C3;padding:0.55rem 0.8rem;border-radius:8px;font-size:0.82rem;display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;color:#713F12;">
            <div>
              <strong>${TKM.esc(b.date)}</strong> &bull; <strong>${TKM.esc(label)} Break</strong> &bull; ${TKM.esc(timeWindow)}
            </div>
            <span class="badge" style="background:#FDE047;color:#713F12;">${formatDuration(b.minutes)}${b.active ? " (Running)" : ""}</span>
          </div>`;
            })
            .join("");

    const renderIncidentRows = (list, emptyText) =>
      list.length === 0
        ? `<p style="font-size:0.82rem;color:var(--color-text-muted);">${emptyText}</p>`
        : list
            .map(
              (inc) => `
          <div style="border-left:4px solid #F33A3A;background:#FEF2F2;padding:0.6rem 0.8rem;border-radius:8px;font-size:0.82rem;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <strong style="color:#991B1B;">${TKM.esc(inc.incident_type)}</strong>
              <span class="badge ${inc.status === "LOCKED" ? "badge-red" : "badge-gray"}">${TKM.esc(inc.status)}</span>
            </div>
            <div>Detected: ${new Date(inc.detected_at).toLocaleString()} ${inc.resumed_at ? `| Resumed: ${new Date(inc.resumed_at).toLocaleString()} (${formatDuration(inc.inactive_minutes)} inactive)` : ""}</div>
            ${inc.employee_reason ? `<div><strong>Reason:</strong> ${TKM.esc(inc.employee_reason)}</div>` : ""}
          </div>`
            )
            .join("");

    TKM.openModal(
      `Activity Capsule — ${employee.full_name} (${employee.emp_id})`,
      `
      <div style="display:flex;align-items:center;gap:0.9rem;margin-bottom:1.15rem;">
        ${
          employee.photo_url
            ? `<img src="${TKM.esc(employee.photo_url)}" alt="" class="profile-avatar-lg" style="width:52px;height:52px;">`
            : `<div class="profile-avatar-lg" style="width:52px;height:52px;font-size:1rem;">${TKM.esc(employee.full_name.slice(0, 2).toUpperCase())}</div>`
        }
        <div>
          <strong>${TKM.esc(employee.full_name)}</strong>
          <div style="font-size:0.8rem;color:var(--color-text-muted);">${TKM.esc(employee.designation)} &bull; ${TKM.esc(employee.department)}</div>
        </div>
        ${summary.hasLockedIncident ? `<span class="badge badge-red" style="margin-left:auto;">SYSTEM OFF / LOCKED</span>` : `<span class="badge badge-green" style="margin-left:auto;">NORMAL</span>`}
      </div>

      <div style="background:var(--color-surface-soft, #F8FAFC);border:1px solid var(--color-border-light);border-radius:10px;padding:0.9rem;margin-bottom:1rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.45rem;">
          <strong style="font-size:0.86rem;">Today's Summary (${TKM.esc(todayDate || "Today")})</strong>
          <span style="font-size:0.76rem;color:var(--color-text-muted);">Breaks: ${formatDuration(todaySummary.breakMinutes)} &bull; System Off: ${formatDuration(todaySummary.incidentInactiveMinutes)}</span>
        </div>
        <div class="capsule-bar" title="Green = Active Hours Today, Yellow = Breaks Today, Red = System Off Today">
          <div class="capsule-seg-active" style="width:${todayBar.activePct}%"></div>
          <div style="width:${todayBar.breakPct}%;background:#F59E0B;"></div>
          <div class="capsule-seg-inactive" style="width:${todayBar.inactivePct}%"></div>
        </div>
        <div class="capsule-legend">
          <span><i class="legend-dot" style="background:#10B981;"></i>Today Active: ${formatDuration(todaySummary.activeMinutes)}</span>
          <span><i class="legend-dot" style="background:#F59E0B;"></i>Today Breaks: ${formatDuration(todaySummary.breakMinutes)}</span>
          <span><i class="legend-dot" style="background:#F33A3A;"></i>Today Inactive / System Off: ${formatDuration(todaySummary.incidentInactiveMinutes)}</span>
        </div>
      </div>

      <h4 style="font-size:0.85rem;margin-bottom:0.45rem;">Today's Attendance Activity (${todayAttendance.length})</h4>
      <div style="display:flex;flex-direction:column;gap:0.4rem;margin-bottom:0.95rem;">
        ${renderAttendanceRows(todayAttendance, "No attendance sessions recorded today.")}
      </div>

      <h4 style="font-size:0.85rem;margin-bottom:0.45rem;">Today's Breaks Taken (${todayBreaks.length})</h4>
      <div style="display:flex;flex-direction:column;gap:0.4rem;margin-bottom:0.95rem;">
        ${renderBreakRows(todayBreaks, "No breaks taken today.")}
      </div>

      ${
        todayIncidents.length > 0
          ? `
        <h4 style="font-size:0.85rem;margin-bottom:0.45rem;">Today's Incidents (${todayIncidents.length})</h4>
        <div style="display:flex;flex-direction:column;gap:0.45rem;margin-bottom:1rem;">
          ${renderIncidentRows(todayIncidents, "")}
        </div>`
          : ""
      }

      <hr style="border:none;border-top:1px solid var(--color-border-light);margin:1rem 0;">

      <div style="margin-bottom:1rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.45rem;">
          <strong style="font-size:0.86rem;">Overall History Summary (All Time)</strong>
          <span style="font-size:0.76rem;color:var(--color-text-muted);">Total Breaks: ${formatDuration(summary.breakMinutes || 0)} &bull; System Off: ${formatDuration(summary.incidentInactiveMinutes || 0)}</span>
        </div>
        <div class="capsule-bar" title="Green = Active Hours, Yellow = Breaks, Red = System Off">
          <div class="capsule-seg-active" style="width:${allBar.activePct}%"></div>
          <div style="width:${allBar.breakPct}%;background:#F59E0B;"></div>
          <div class="capsule-seg-inactive" style="width:${allBar.inactivePct}%"></div>
        </div>
        <div class="capsule-legend">
          <span><i class="legend-dot" style="background:#10B981;"></i>Total Active Hours: ${formatDuration(summary.activeMinutes)}</span>
          <span><i class="legend-dot" style="background:#F59E0B;"></i>Total Breaks: ${formatDuration(summary.breakMinutes || 0)}</span>
          <span><i class="legend-dot" style="background:#F33A3A;"></i>Total Inactive / System Off: ${formatDuration(summary.incidentInactiveMinutes || 0)}</span>
        </div>
      </div>

      <h4 style="font-size:0.85rem;margin-bottom:0.45rem;">Previous Attendance History (${previousAttendance.length})</h4>
      <div style="display:flex;flex-direction:column;gap:0.4rem;max-height:200px;overflow-y:auto;margin-bottom:0.95rem;">
        ${renderAttendanceRows(previousAttendance, "No previous attendance history.")}
      </div>

      <h4 style="font-size:0.85rem;margin-bottom:0.45rem;">Previous Breaks History (${previousBreaks.length})</h4>
      <div style="display:flex;flex-direction:column;gap:0.4rem;max-height:180px;overflow-y:auto;margin-bottom:0.95rem;">
        ${renderBreakRows(previousBreaks, "No previous breaks recorded.")}
      </div>

      <h4 style="font-size:0.85rem;margin-bottom:0.45rem;">Previous System Off / Sleep / Incident History (${previousIncidents.length})</h4>
      <div style="display:flex;flex-direction:column;gap:0.45rem;max-height:180px;overflow-y:auto;">
        ${renderIncidentRows(previousIncidents, "No previous system off or suspicious activity incidents recorded.")}
      </div>`
    );
  }

  function renderProjects() {
    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h3>Projects (${cache.projects.length})</h3>
          <button class="btn btn-primary btn-sm" id="add-proj-btn">+ Assign New Project</button>
        </div>
        <div class="emp-cards-grid">
          ${
            cache.projects.length === 0
              ? `<p style="font-size:0.88rem;color:var(--color-text-muted);grid-column:1/-1;">No projects created yet.</p>`
              : cache.projects
                  .map(
                    (p) => `
              <div class="client-card">
                <div class="emp-card-head">
                  <div class="profile-avatar-lg" style="width:46px;height:46px;font-size:0.9rem;flex-shrink:0;">${TKM.esc((p.project_name || "PR").slice(0, 2).toUpperCase())}</div>
                  <div class="emp-card-meta">
                    <strong title="${TKM.esc(p.project_name)}">${TKM.esc(p.project_name)}</strong>
                    <small title="${TKM.esc(p.category)}">${TKM.esc(p.category || "General")}</small>
                  </div>
                  ${TKM.statusBadge(p.status)}
                </div>

                <div class="client-card-details">
                  <div class="client-card-row">
                    <span>Client</span>
                    <span class="client-card-val" title="${TKM.esc(p.company_name || "Internal")}">${TKM.esc(p.company_name || "Internal Project")}</span>
                  </div>
                  <div class="client-card-row">
                    <span>Assigned To</span>
                    <span class="client-card-val">${TKM.esc(p.assigned_employee_name || "Unassigned")}</span>
                  </div>
                  <div class="client-card-row">
                    <span>Progress</span>
                    <span class="client-card-val"><strong>${Number(p.progress_percent || 0)}%</strong></span>
                  </div>
                  <div class="perf-progress-track" style="margin:0.2rem 0 0.35rem;">
                    <div class="perf-progress-fill" style="width:${Math.min(100, Math.max(0, Number(p.progress_percent || 0)))}%;"></div>
                  </div>
                  ${
                    p.live_link
                      ? `<div class="client-card-row">
                          <span>Live Link</span>
                          <a href="${TKM.esc(/^https?:\/\//i.test(p.live_link) ? p.live_link : `https://${p.live_link}`)}" target="_blank" rel="noopener noreferrer" style="color:var(--color-accent);font-weight:600;font-size:0.82rem;">Open &nearr;</a>
                        </div>`
                      : ""
                  }
                </div>

                <div class="emp-card-footer">
                  <small style="color:var(--color-text-muted);"><strong>${(p.completion_logs || []).length}</strong> Log${(p.completion_logs || []).length === 1 ? "" : "s"}</small>
                  <div class="table-actions-inline">
                    <button type="button" class="table-icon-btn" data-proj-logs="${p.id}" data-tooltip="Logs (${(p.completion_logs || []).length})" title="Logs (${(p.completion_logs || []).length})" aria-label="Logs">${TKM.icons.logs}</button>
                    <button type="button" class="table-icon-btn" data-edit-proj="${p.id}" data-tooltip="Edit" title="Edit" aria-label="Edit">${TKM.icons.edit}</button>
                    <button type="button" class="table-icon-btn is-danger" data-del-proj="${p.id}" data-tooltip="Delete" title="Delete" aria-label="Delete">${TKM.icons.trash}</button>
                  </div>
                </div>
              </div>`
                  )
                  .join("")
          }
        </div>
      </div>
    `;

    // View / Create / Edit / Delete Completion Logs Modal
    TKM.els.contentArea.querySelectorAll("[data-proj-logs]").forEach((btn) =>
      btn.addEventListener("click", () => openProjectLogsModal(Number(btn.dataset.projLogs)))
    );

    TKM.els.contentArea.querySelectorAll("[data-edit-proj]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const pid = Number(btn.dataset.editProj);
        const p = cache.projects.find((item) => item.id === pid);
        if (!p) return;

        TKM.openModal(
          `Edit Project — ${p.project_name}`,
          `
          <form id="edit-proj-form" class="form-grid" novalidate>
            <div class="form-group"><label>Client (Optional)</label>
              <select id="ep-client"><option value="">No Client (Internal Project)</option>${cache.clients.map((c) => `<option value="${c.id}" ${c.id === p.client_id ? "selected" : ""}>${TKM.esc(c.company_name)}</option>`).join("")}</select>
            </div>
            <div class="form-group"><label>Assigned Employee</label>
              <select id="ep-emp"><option value="">Unassigned</option>${cache.employees.map((e) => `<option value="${e.id}" ${e.id === p.assigned_employee_id ? "selected" : ""}>${TKM.esc(e.full_name)}</option>`).join("")}</select>
            </div>
            <div class="form-group"><label>Project Name</label><input id="ep-name" value="${TKM.esc(p.project_name)}"></div>
            <div class="form-group"><label>Category</label><input id="ep-cat" value="${TKM.esc(p.category)}"></div>
            <div class="form-group"><label>Status</label>
              <select id="ep-status">
                ${["Not Started", "Assigned", "In Progress", "Under Review", "Client Review", "Completed", "On Hold"]
                  .map((s) => `<option ${s === p.status ? "selected" : ""}>${s}</option>`)
                  .join("")}
              </select>
            </div>
            <div class="form-group"><label>Progress (%)</label><input type="number" id="ep-prog" min="0" max="100" value="${p.progress_percent}"></div>
            <div class="form-group full"><label>Live Link</label><input type="url" id="ep-link" value="${TKM.esc(p.live_link || "")}"></div>
            <div class="form-group"><label>Start Date</label><input type="date" id="ep-start" value="${TKM.esc(p.start_date)}"></div>
            <div class="form-group"><label>Expected Completion</label><input type="date" id="ep-end" value="${TKM.esc(p.expected_completion_date)}"></div>
            <div class="form-group full"><label>Description</label><textarea id="ep-desc" rows="2">${TKM.esc(p.description || "")}</textarea></div>
            <div class="form-group full"><button type="submit" class="btn btn-primary btn-full">Save Project Changes</button></div>
          </form>`
        );

        document.getElementById("edit-proj-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          await TKM.request(`/api/admin/projects/${pid}`, {
            method: "PUT",
            body: JSON.stringify({
              clientId: document.getElementById("ep-client").value ? Number(document.getElementById("ep-client").value) : null,
              assignedEmployeeId: document.getElementById("ep-emp").value ? Number(document.getElementById("ep-emp").value) : null,
              projectName: document.getElementById("ep-name").value,
              category: document.getElementById("ep-cat").value,
              status: document.getElementById("ep-status").value,
              progressPercent: Number(document.getElementById("ep-prog").value),
              liveLink: document.getElementById("ep-link").value,
              startDate: document.getElementById("ep-start").value,
              expectedCompletionDate: document.getElementById("ep-end").value,
              description: document.getElementById("ep-desc").value
            })
          });
          TKM.closeModal();
          TKM.toast("Project updated.");
          await loadAll();
        });
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-del-proj]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          if (!confirm("Delete this project and all its completion logs & tasks?")) return;
          await TKM.request(`/api/admin/projects/${btn.dataset.delProj}`, { method: "DELETE" });
          TKM.toast("Project deleted.");
          await loadAll();
        })
      )
    );

    document.getElementById("add-proj-btn").addEventListener("click", () => {
      const today = new Date().toISOString().slice(0, 10);
      TKM.openModal(
        "Create Project",
        `
        <form id="new-proj-form" class="form-grid" novalidate>
          <div class="form-group"><label>Client (Optional)</label>
            <select id="np-client"><option value="">No Client (Internal Project)</option>${cache.clients.map((c) => `<option value="${c.id}">${TKM.esc(c.company_name)} (${TKM.esc(c.client_code)})</option>`).join("")}</select>
          </div>
          <div class="form-group"><label>Assign Employee</label>
            <select id="np-emp"><option value="">Unassigned</option>${cache.employees.map((e) => `<option value="${e.id}">${TKM.esc(e.full_name)} (${TKM.esc(e.emp_id)})</option>`).join("")}</select>
          </div>
          <div class="form-group"><label>Project Name</label><input id="np-name"></div>
          <div class="form-group"><label>Category</label>
            ${
              getActiveServiceNames().length > 0
                ? `<select id="np-cat">${getActiveServiceNames().map((s) => `<option>${TKM.esc(s)}</option>`).join("")}</select>`
                : `<input id="np-cat" placeholder="e.g. Web Development">`
            }
          </div>
          <div class="form-group"><label>Start Date</label><input type="date" id="np-start" value="${today}"></div>
          <div class="form-group"><label>Expected Completion</label><input type="date" id="np-end" value="${today}"></div>
          <div class="form-group full"><label>Description</label><textarea id="np-desc" rows="2"></textarea></div>
          <div class="form-group full"><button type="submit" class="btn btn-primary btn-full">Create Project</button></div>
        </form>`
      );
      document.getElementById("new-proj-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          await TKM.request("/api/admin/projects", {
            method: "POST",
            body: JSON.stringify({
              clientId: document.getElementById("np-client").value ? Number(document.getElementById("np-client").value) : null,
              assignedEmployeeId: document.getElementById("np-emp").value ? Number(document.getElementById("np-emp").value) : null,
              projectName: document.getElementById("np-name").value,
              category: document.getElementById("np-cat").value,
              startDate: document.getElementById("np-start").value,
              expectedCompletionDate: document.getElementById("np-end").value,
              description: document.getElementById("np-desc").value
            })
          });
          TKM.closeModal();
          TKM.toast("Project created.");
          await loadAll();
        } catch (err) {
          TKM.toast(err.message);
        }
      });
    });
  }

  function renderCompletionLogs() {
    const allLogs = (cache.projects || [])
      .flatMap((p) =>
        (p.completion_logs || []).map((l) => ({
          ...l,
          project_id: p.id,
          project_name: p.project_name,
          company_name: p.company_name
        }))
      )
      .sort((a, b) => String(b.completion_date || "").localeCompare(String(a.completion_date || "")) || b.id - a.id);

    const projectOptions = [...(cache.projects || [])].sort((a, b) =>
      String(a.project_name || "").localeCompare(String(b.project_name || ""))
    );
    if (projectLogsFilter !== "All" && !projectOptions.some((p) => String(p.id) === String(projectLogsFilter))) {
      projectLogsFilter = "All";
    }
    const filteredLogs =
      projectLogsFilter === "All"
        ? allLogs
        : allLogs.filter((l) => String(l.project_id) === String(projectLogsFilter));

    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div style="display:flex;align-items:center;gap:0.75rem;flex-wrap:wrap;">
            <h3>Completion Logs (${filteredLogs.length})</h3>
            <select id="logs-project-filter" class="slicer-select" aria-label="Filter completion logs by project">
              <option value="All" ${projectLogsFilter === "All" ? "selected" : ""}>All Projects</option>
              ${projectOptions
                .map(
                  (p) =>
                    `<option value="${p.id}" ${String(projectLogsFilter) === String(p.id) ? "selected" : ""}>${TKM.esc(p.project_name)} (${(p.completion_logs || []).length})</option>`
                )
                .join("")}
            </select>
          </div>
          <button class="btn btn-primary btn-sm" id="add-completion-log-btn">+ Add Completion Log</button>
        </div>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead><tr><th>Project</th><th>Work Completed</th><th>Description</th><th>Logged By</th><th>Status</th><th>Date</th><th>Link</th><th>Actions</th></tr></thead>
            <tbody>
              ${
                filteredLogs.length === 0
                  ? `<tr><td colspan="8">${projectLogsFilter === "All" ? "No completion logs recorded yet." : "No completion logs recorded for the selected project."}</td></tr>`
                  : filteredLogs
                      .map(
                        (l) => `
                  <tr>
                    <td><div class="task-cell-ellipsis" title="${TKM.esc(l.project_name)}"><strong>${TKM.esc(l.project_name)}</strong></div></td>
                    <td><div class="task-cell-ellipsis" title="${TKM.esc(l.work_completed)}"><strong>${TKM.esc(l.work_completed)}</strong></div></td>
                    <td><div class="task-cell-ellipsis" title="${TKM.esc(l.work_description)}">${TKM.esc(l.work_description)}</div></td>
                    <td>${TKM.esc(l.employee_name || "Admin")}</td>
                    <td>${TKM.statusBadge(l.status)}</td>
                    <td>${TKM.esc(l.completion_date)}</td>
                    <td>${l.project_link ? `<a href="${TKM.esc(/^https?:\/\//i.test(l.project_link) ? l.project_link : `https://${l.project_link}`)}" target="_blank" rel="noopener noreferrer" style="color:var(--color-accent);">Open &nearr;</a>` : "—"}</td>
                    <td>
                      <div class="table-actions-inline">
                        <button type="button" class="table-icon-btn" data-inline-edit-log="${l.id}" data-tooltip="Edit" title="Edit" aria-label="Edit">${TKM.icons.edit}</button>
                        <button type="button" class="table-icon-btn is-danger" data-inline-del-log="${l.id}" data-tooltip="Delete" title="Delete" aria-label="Delete">${TKM.icons.trash}</button>
                      </div>
                    </td>
                  </tr>`
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById("logs-project-filter").addEventListener("change", (e) => {
      projectLogsFilter = e.target.value;
      renderCompletionLogs();
    });

    document.getElementById("add-completion-log-btn").addEventListener("click", () => {
      if (projectOptions.length === 0) {
        TKM.toast("Create a project first.");
        return;
      }
      const defaultPid = projectLogsFilter !== "All" ? projectLogsFilter : projectOptions[0].id;
      const today = new Date().toISOString().slice(0, 10);
      TKM.openModal(
        "Add Completion Log",
        `
        <form id="standalone-add-log-form" class="form-grid" novalidate>
          <div class="form-group"><label>Project</label>
            <select id="sal-project">${projectOptions.map((p) => `<option value="${p.id}" ${String(p.id) === String(defaultPid) ? "selected" : ""}>${TKM.esc(p.project_name)}</option>`).join("")}</select>
          </div>
          <div class="form-group"><label>Status</label>
            <select id="sal-status">${["In Progress", "Under Review", "Client Review", "Completed", "On Hold", "Assigned", "Not Started"].map((s) => `<option>${s}</option>`).join("")}</select>
          </div>
          <div class="form-group"><label>Work Completed</label><input id="sal-work"></div>
          <div class="form-group"><label>Date</label><input type="date" id="sal-date" value="${today}"></div>
          <div class="form-group full"><label>Project Link</label><input type="text" id="sal-link" placeholder="https://..."></div>
          <div class="form-group full"><label>Work Description</label><textarea id="sal-desc" rows="2"></textarea></div>
          <div class="form-group full"><label>Additional Notes</label><input id="sal-notes" placeholder="Optional"></div>
          <div class="form-group full"><button type="submit" class="btn btn-primary btn-full">Save Completion Log</button></div>
        </form>`
      );
      document.getElementById("standalone-add-log-form").addEventListener("submit", (e) => {
        e.preventDefault();
        TKM.safeRun(async () => {
          const pid = Number(document.getElementById("sal-project").value);
          await TKM.request(`/api/admin/projects/${pid}/logs`, {
            method: "POST",
            body: JSON.stringify({
              workCompleted: document.getElementById("sal-work").value,
              status: document.getElementById("sal-status").value,
              projectLink: document.getElementById("sal-link").value,
              completionDate: document.getElementById("sal-date").value,
              workDescription: document.getElementById("sal-desc").value,
              additionalNotes: document.getElementById("sal-notes").value
            })
          });
          TKM.closeModal();
          TKM.toast("Completion log added.");
          await loadAll();
        });
      });
    });

    TKM.els.contentArea.querySelectorAll("[data-inline-edit-log]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const logId = Number(btn.dataset.inlineEditLog);
        const log = allLogs.find((x) => x.id === logId);
        if (log) openEditLogModal(log, () => TKM.closeModal());
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-inline-del-log]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          if (!confirm("Delete this completion log?")) return;
          await TKM.request(`/api/admin/completion-logs/${btn.dataset.inlineDelLog}`, { method: "DELETE" });
          TKM.toast("Completion log deleted.");
          await loadAll();
        })
      )
    );
  }

  function openEditLogModal(log, onSaved) {
    TKM.openModal(
      "Edit Completion Log",
      `
      <form id="edit-log-form" class="form-grid" novalidate>
        <div class="form-group"><label>Work Completed</label><input id="el-work" value="${TKM.esc(log.work_completed)}"></div>
        <div class="form-group"><label>Status</label>
          <select id="el-status">${["In Progress", "Under Review", "Client Review", "Completed", "On Hold", "Assigned", "Not Started"].map((s) => `<option ${s === log.status ? "selected" : ""}>${s}</option>`).join("")}</select>
        </div>
        <div class="form-group"><label>Project Link</label><input type="text" id="el-link" value="${TKM.esc(log.project_link || "")}" placeholder="https://..."></div>
        <div class="form-group"><label>Date</label><input type="date" id="el-date" value="${TKM.esc(log.completion_date)}"></div>
        <div class="form-group full"><label>Description</label><textarea id="el-desc" rows="2">${TKM.esc(log.work_description)}</textarea></div>
        <div class="form-group full"><label>Additional Notes</label><input id="el-notes" value="${TKM.esc(log.additional_notes || "")}"></div>
        <div class="form-group full"><button type="submit" class="btn btn-primary btn-full">Save Log Changes</button></div>
      </form>`
    );
    document.getElementById("edit-log-form").addEventListener("submit", (e) => {
      e.preventDefault();
      TKM.safeRun(async () => {
        await TKM.request(`/api/admin/completion-logs/${log.id}`, {
          method: "PUT",
          body: JSON.stringify({
            workCompleted: document.getElementById("el-work").value,
            status: document.getElementById("el-status").value,
            projectLink: document.getElementById("el-link").value,
            completionDate: document.getElementById("el-date").value,
            workDescription: document.getElementById("el-desc").value,
            additionalNotes: document.getElementById("el-notes").value
          })
        });
        TKM.toast("Log updated.");
        await loadAll();
        if (onSaved) onSaved();
      });
    });
  }

  function openProjectLogsModal(projectId) {
    const p = cache.projects.find((item) => item.id === projectId);
    if (!p) return;
    const today = new Date().toISOString().slice(0, 10);

    TKM.openModal(
      `Completion Logs — ${p.project_name}`,
      `
      <form id="admin-add-log-form" class="form-grid" style="margin-bottom:1.25rem;padding-bottom:1rem;border-bottom:1px solid var(--color-border-light);" novalidate>
        <div class="form-group"><label>Work Completed</label><input id="al-work"></div>
        <div class="form-group"><label>Status</label>
          <select id="al-status">${["In Progress", "Under Review", "Client Review", "Completed", "On Hold", "Assigned", "Not Started"].map((s) => `<option>${s}</option>`).join("")}</select>
        </div>
        <div class="form-group"><label>Project Link</label><input type="text" id="al-link" value="${TKM.esc(p.live_link || "")}" placeholder="https://..."></div>
        <div class="form-group"><label>Date</label><input type="date" id="al-date" value="${today}"></div>
        <div class="form-group full"><label>Work Description</label><input id="al-desc"></div>
        <div class="form-group full"><button type="submit" class="btn btn-primary btn-sm">+ Add Completion Log</button></div>
      </form>

      <div style="display:flex;flex-direction:column;gap:0.75rem;">
        ${
          p.completion_logs.length === 0
            ? `<p style="font-size:0.85rem;color:var(--color-text-muted);">No completion logs yet.</p>`
            : p.completion_logs
                .map(
                  (l) => `
            <div style="border:1px solid var(--color-border-light);border-radius:10px;padding:0.75rem;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
                <strong>${TKM.esc(l.work_completed)}</strong>
                ${TKM.statusBadge(l.status)}
              </div>
              <p style="font-size:0.82rem;margin:0.25rem 0;">${TKM.esc(l.work_description)}</p>
              <div style="font-size:0.76rem;color:var(--color-text-muted);margin-bottom:0.45rem;">${TKM.esc(l.completion_date)} &bull; ${
                l.project_link
                  ? `<a href="${TKM.esc(/^https?:\/\//i.test(l.project_link) ? l.project_link : `https://${l.project_link}`)}" target="_blank" rel="noopener noreferrer" style="color:var(--color-accent);font-weight:600;">Preview Link &nearr;</a>`
                  : "No link"
              }</div>
              <div style="display:flex;gap:0.4rem;">
                <button type="button" class="btn btn-outline btn-sm" data-edit-log="${l.id}">Edit</button>
                <button type="button" class="btn btn-danger btn-sm" data-del-log="${l.id}">Delete</button>
              </div>
            </div>`
                )
                .join("")
        }
      </div>`
    );

    document.getElementById("admin-add-log-form").addEventListener("submit", (e) => {
      e.preventDefault();
      TKM.safeRun(async () => {
        await TKM.request(`/api/admin/projects/${projectId}/logs`, {
          method: "POST",
          body: JSON.stringify({
            workCompleted: document.getElementById("al-work").value,
            status: document.getElementById("al-status").value,
            projectLink: document.getElementById("al-link").value,
            completionDate: document.getElementById("al-date").value,
            workDescription: document.getElementById("al-desc").value
          })
        });
        TKM.toast("Completion log added.");
        await loadAll();
        openProjectLogsModal(projectId);
      });
    });

    document.querySelectorAll("[data-del-log]").forEach((b) =>
      b.addEventListener("click", () =>
        TKM.safeRun(async () => {
          await TKM.request(`/api/admin/completion-logs/${b.dataset.delLog}`, { method: "DELETE" });
          TKM.toast("Completion log deleted.");
          await loadAll();
          openProjectLogsModal(projectId);
        })
      )
    );

    document.querySelectorAll("[data-edit-log]").forEach((b) =>
      b.addEventListener("click", () => {
        const logId = Number(b.dataset.editLog);
        const log = p.completion_logs.find((x) => x.id === logId);
        if (!log) return;
        openEditLogModal(log, () => openProjectLogsModal(projectId));
      })
    );
  }

  function renderTasks() {
    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h3>Task Management &amp; Transfers (${cache.tasks.length})</h3>
          <button class="btn btn-primary btn-sm" id="add-task-btn">+ Assign Task</button>
        </div>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead><tr><th>Task</th><th>Project</th><th>Assigned To</th><th>Progress</th><th>Priority</th><th>Status</th><th>Due</th><th>Actions</th></tr></thead>
            <tbody>
              ${
                cache.tasks.length === 0
                  ? `<tr><td colspan="8">No tasks assigned yet.</td></tr>`
                  : cache.tasks
                      .map(
                        (t) => `
                  <tr>
                    <td><div class="task-cell-ellipsis" title="${TKM.esc(t.title)}"><strong>${TKM.esc(t.title)}</strong></div></td>
                    <td><div class="task-cell-ellipsis" title="${TKM.esc(t.project_name)}">${TKM.esc(t.project_name)}</div></td>
                    <td>${TKM.esc(t.assigned_employee_name || "Unassigned")}</td>
                    <td>${t.progress_percent}%</td>
                    <td><span class="badge badge-gray">${TKM.esc(t.priority)}</span></td>
                    <td>${TKM.statusBadge(t.status)}</td>
                    <td>${TKM.esc(t.due_date || "—")}</td>
                    <td>
                      <div class="table-actions-inline">
                        <button type="button" class="table-icon-btn" data-edit-task="${t.id}" data-tooltip="Edit" title="Edit" aria-label="Edit">
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>
                        </button>
                        <button type="button" class="table-icon-btn" data-transfer="${t.id}" data-tooltip="Transfer" title="Transfer" aria-label="Transfer">
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="17 1 21 5 17 9"></polyline><path d="M3 11V9a4 4 0 0 1 4-4h14"></path><polyline points="7 23 3 19 7 15"></polyline><path d="M21 13v2a4 4 0 0 1-4 4H3"></path></svg>
                        </button>
                        <button type="button" class="table-icon-btn is-danger" data-del-task="${t.id}" data-tooltip="Delete" title="Delete" aria-label="Delete">
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                        </button>
                      </div>
                    </td>
                  </tr>`
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById("add-task-btn").addEventListener("click", () => {
      if (cache.employees.length === 0) {
        TKM.toast("Create an employee first.");
        return;
      }
      TKM.openModal(
        "Assign New Task",
        `
        <form id="new-task-form" class="form-grid" novalidate>
          <div class="form-group"><label>Project (Optional)</label>
            <select id="nt-proj"><option value="">No Project (Standalone Task)</option>${cache.projects.map((p) => `<option value="${p.id}">${TKM.esc(p.project_name)}</option>`).join("")}</select>
          </div>
          <div class="form-group"><label>Assign To Employee</label>
            <select id="nt-emp">${cache.employees.map((e) => `<option value="${e.id}">${TKM.esc(e.full_name)} (${TKM.esc(e.emp_id)})</option>`).join("")}</select>
          </div>
          <div class="form-group full"><label>Task Title</label><input id="nt-title"></div>
          <div class="form-group"><label>Priority</label>
            <select id="nt-prio"><option>Medium</option><option>High</option><option>Urgent</option><option>Low</option></select>
          </div>
          <div class="form-group"><label>Due Date</label><input type="date" id="nt-due"></div>
          <div class="form-group full"><label>Description</label><textarea id="nt-desc" rows="2"></textarea></div>
          <div class="form-group full"><button type="submit" class="btn btn-primary btn-full">Assign Task</button></div>
        </form>`
      );
      document.getElementById("new-task-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          await TKM.request("/api/admin/tasks", {
            method: "POST",
            body: JSON.stringify({
              projectId: document.getElementById("nt-proj").value ? Number(document.getElementById("nt-proj").value) : null,
              assignedToEmployeeId: Number(document.getElementById("nt-emp").value),
              title: document.getElementById("nt-title").value,
              priority: document.getElementById("nt-prio").value,
              dueDate: document.getElementById("nt-due").value,
              description: document.getElementById("nt-desc").value
            })
          });
          TKM.closeModal();
          TKM.toast("Task assigned.");
          await loadAll();
        } catch (err) {
          TKM.toast(err.message);
        }
      });
    });

    TKM.els.contentArea.querySelectorAll("[data-edit-task]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const tid = Number(btn.dataset.editTask);
        const t = cache.tasks.find((item) => item.id === tid);
        if (!t) return;
        TKM.openModal(
          `Edit Task — ${t.title}`,
          `
          <form id="edit-task-form" class="form-grid" novalidate>
            <div class="form-group full"><label>Task Title</label><input id="et-title" value="${TKM.esc(t.title)}"></div>
            <div class="form-group"><label>Priority</label>
              <select id="et-prio">${["Low", "Medium", "High", "Urgent"].map((p) => `<option ${p === t.priority ? "selected" : ""}>${p}</option>`).join("")}</select>
            </div>
            <div class="form-group"><label>Status</label>
              <select id="et-status">${["Pending", "Accepted", "Rejected", "In Progress", "Completed", "Cancelled"].map((s) => `<option ${s === t.status ? "selected" : ""}>${s}</option>`).join("")}</select>
            </div>
            <div class="form-group"><label>Progress (%)</label><input type="number" id="et-prog" min="0" max="100" value="${t.progress_percent}"></div>
            <div class="form-group"><label>Due Date</label><input type="date" id="et-due" value="${TKM.esc(t.due_date || "")}"></div>
            <div class="form-group full"><label>Description</label><textarea id="et-desc" rows="2">${TKM.esc(t.description || "")}</textarea></div>
            <div class="form-group full"><button type="submit" class="btn btn-primary btn-full">Save Task Changes</button></div>
          </form>`
        );
        document.getElementById("edit-task-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          await TKM.request(`/api/admin/tasks/${tid}`, {
            method: "PUT",
            body: JSON.stringify({
              title: document.getElementById("et-title").value,
              priority: document.getElementById("et-prio").value,
              status: document.getElementById("et-status").value,
              progressPercent: Number(document.getElementById("et-prog").value),
              dueDate: document.getElementById("et-due").value,
              description: document.getElementById("et-desc").value
            })
          });
          TKM.closeModal();
          TKM.toast("Task updated.");
          await loadAll();
        });
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-transfer]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const taskId = Number(btn.dataset.transfer);
        TKM.openModal(
          "Transfer Task (Admin Only)",
          `
          <form id="transfer-form" class="stack-form" novalidate>
            <div class="form-group"><label>New Employee</label>
              <select id="tf-emp">${cache.employees.map((e) => `<option value="${e.id}">${TKM.esc(e.full_name)} (${TKM.esc(e.emp_id)})</option>`).join("")}</select>
            </div>
            <div class="form-group"><label>Transfer Note</label><input id="tf-note" placeholder="Reason for reassignment"></div>
            <button type="submit" class="btn btn-primary">Confirm Transfer</button>
          </form>`
        );
        document.getElementById("transfer-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          await TKM.request(`/api/admin/tasks/${taskId}/transfer`, {
            method: "POST",
            body: JSON.stringify({
              newEmployeeId: Number(document.getElementById("tf-emp").value),
              note: document.getElementById("tf-note").value
            })
          });
          TKM.closeModal();
          TKM.toast("Task transferred & employees notified.");
          await loadAll();
        });
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-cancel]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          await TKM.request(`/api/admin/tasks/${btn.dataset.cancel}/cancel`, { method: "PATCH" });
          TKM.toast("Task cancelled.");
          await loadAll();
        })
      )
    );

    TKM.els.contentArea.querySelectorAll("[data-del-task]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          if (!confirm("Delete this task?")) return;
          await TKM.request(`/api/admin/tasks/${btn.dataset.delTask}`, { method: "DELETE" });
          TKM.toast("Task deleted.");
          await loadAll();
        })
      )
    );
  }

  function renderAttendance() {
    const g = cache.officeGeofence;

    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h3>Office Wi-Fi &amp; Punch-In Code Settings</h3>
            <small style="color:var(--color-text-muted);">Configure authorized Office Wi-Fi Public IPs and the fallback Admin Punch-In Code for employees when Wi-Fi is unavailable.</small>
          </div>
        </div>
        <form id="geofence-form" class="form-grid" novalidate>
          <div class="form-group"><label>Office Name</label><input id="gf-name" value="${TKM.esc(g.name)}"></div>
          <div class="form-group">
            <label>Fallback Punch-In Code (given by Admin)</label>
            <div style="display:flex;gap:0.45rem;align-items:center;">
              <input type="text" id="gf-punch-code" value="${TKM.esc(g.punchInCode || "")}" placeholder="e.g. TKM-2026" style="flex:1;">
              <button type="button" class="btn btn-outline btn-sm" id="generate-punch-code-btn">Generate</button>
            </div>
            <small style="color:var(--color-text-muted);display:block;margin-top:0.2rem;">Employees enter this code to punch in when Office Wi-Fi is not available.</small>
          </div>
          <div class="form-group full">
            <label>Authorized Office Wi-Fi Public IPs / CIDRs (comma-separated)</label>
            <div style="display:flex;gap:0.5rem;flex-wrap:wrap;align-items:center;">
              <input type="text" id="gf-wifi-ips" style="flex:1 1 280px;" value="${TKM.esc((g.officeWifiIps || []).join(", "))}" placeholder="e.g. 49.205.112.10, 103.45.22.0/24 (leave empty to require Punch-In Code)">
              <button type="button" class="btn btn-outline btn-sm" id="use-current-wifi-ip-btn">Use Current Wi-Fi IP (${TKM.esc(cache.currentClientIp || "—")})</button>
            </div>
            <small style="color:var(--color-text-muted);display:block;margin-top:0.25rem;">When connected to Office Wi-Fi, employees punch in directly. Otherwise, they must enter the Admin Punch-In Code.</small>
          </div>
          <div class="form-group full"><button type="submit" class="btn btn-dark">Save Attendance Config</button></div>
        </form>
      </div>

      <div class="card">
        <div class="card-header"><h3>Employee Attendance &amp; Working Hours</h3></div>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead><tr><th>Employee</th><th>Date</th><th>Punch In</th><th>Punch Out</th><th>Distance</th><th>Total Hours</th><th>Status</th></tr></thead>
            <tbody>
              ${
                cache.attendance.length === 0
                  ? `<tr><td colspan="7">No attendance records yet.</td></tr>`
                  : cache.attendance
                      .map(
                        (a) => `
                  <tr>
                    <td><strong>${TKM.esc(a.full_name)}</strong> <small>(${TKM.esc(a.emp_id)})</small></td>
                    <td>${TKM.esc(a.work_date)}</td>
                    <td>${new Date(a.punch_in_at).toLocaleTimeString()}</td>
                    <td>${a.punch_out_at ? new Date(a.punch_out_at).toLocaleTimeString() : "—"}</td>
                    <td>${a.distance_meters}m</td>
                    <td>${(a.total_minutes / 60).toFixed(2)}h</td>
                    <td>${TKM.statusBadge(a.status)}</td>
                  </tr>`
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    const useCurrentWifiBtn = document.getElementById("use-current-wifi-ip-btn");
    if (useCurrentWifiBtn) {
      useCurrentWifiBtn.addEventListener("click", () => {
        if (!cache.currentClientIp) {
          TKM.toast("Current Wi-Fi IP could not be detected.");
          return;
        }
        const input = document.getElementById("gf-wifi-ips");
        const existing = input.value
          .split(/[\n,;]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (!existing.includes(cache.currentClientIp)) {
          existing.push(cache.currentClientIp);
          input.value = existing.join(", ");
        }
        TKM.toast(`Added current Wi-Fi IP: ${cache.currentClientIp}`);
      });
    }

    const genCodeBtn = document.getElementById("generate-punch-code-btn");
    if (genCodeBtn) {
      genCodeBtn.addEventListener("click", () => {
        const rand = Math.floor(1000 + Math.random() * 9000);
        document.getElementById("gf-punch-code").value = `TKM-${rand}`;
      });
    }

    document.getElementById("geofence-form").addEventListener("submit", (e) => {
      e.preventDefault();
      TKM.safeRun(async () => {
        const gfPayload = {
          name: document.getElementById("gf-name").value,
          address: g.address || "",
          officeWifiIps: document.getElementById("gf-wifi-ips").value,
          punchInCode: document.getElementById("gf-punch-code").value
        };
        const res = await TKM.request("/api/admin/settings/geofence", {
          method: "PUT",
          body: JSON.stringify(gfPayload)
        });
        cache.officeGeofence = res.officeGeofence || gfPayload;
        renderAttendance();
        TKM.toast("Attendance configuration updated.");
        loadAll().catch(() => {});
      });
    });
  }

  function renderEmployeeLeaves() {
    const leaves = cache.companyLeaves || [];
    const empLeaves = cache.employeeLeaves || [];
    const todayDateStr = new Date().toISOString().slice(0, 10);
    const monthPrefix = todayDateStr.slice(0, 7);
    const monthEmpLeavesCount = empLeaves.filter((l) => String(l.date || "").startsWith(monthPrefix)).length;

    const filteredEmpLeaves =
      leaveEmployeeFilter === "All"
        ? empLeaves
        : empLeaves.filter((l) => String(l.employeeId) === String(leaveEmployeeFilter));

    TKM.els.contentArea.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card"><span>Total Employee Leaves</span><strong>${empLeaves.length}</strong></div>
        <div class="kpi-card is-accent"><span>Leaves This Month</span><strong>${monthEmpLeavesCount}</strong></div>
        <div class="kpi-card"><span>Company Holidays</span><strong>${leaves.length}</strong></div>
      </div>

      <div class="card">
        <div class="card-header" style="flex-wrap:wrap;gap:0.75rem;">
          <div>
            <h3>Mark Employee Leave (${filteredEmpLeaves.length})</h3>
            <small style="color:var(--color-text-muted);">Mark individual employee leave dates. Marked leave dates will not trigger late/salary deductions.</small>
          </div>
          <div class="card-header-controls">
            <select id="leave-emp-filter" style="padding:0.45rem 0.7rem;border:1px solid var(--color-border-light);border-radius:var(--radius-sm);font-size:0.84rem;">
              <option value="All" ${leaveEmployeeFilter === "All" ? "selected" : ""}>All Employees</option>
              ${(cache.employees || []).map((e) => `<option value="${e.id}" ${String(leaveEmployeeFilter) === String(e.id) ? "selected" : ""}>${TKM.esc(e.full_name)} (${TKM.esc(e.emp_id)})</option>`).join("")}
            </select>
          </div>
        </div>
        <form id="employee-leave-form" class="form-grid" style="margin-bottom:1rem;" novalidate>
          <div class="form-group">
            <label>Employee</label>
            <select id="el-emp-id">
              <option value="">Select Employee</option>
              ${(cache.employees || []).map((e) => `<option value="${e.id}">${TKM.esc(e.full_name)} (${TKM.esc(e.emp_id)})</option>`).join("")}
            </select>
          </div>
          <div class="form-group"><label>Leave Date</label><input type="date" id="el-leave-date" value="${TKM.esc(todayDateStr)}"></div>
          <div class="form-group">
            <label>Leave Type</label>
            <select id="el-leave-type">
              <option value="Casual Leave">Casual Leave</option>
              <option value="Sick Leave">Sick Leave</option>
              <option value="Paid Leave">Paid Leave</option>
              <option value="Unpaid Leave">Unpaid Leave</option>
              <option value="Half Day Leave">Half Day Leave</option>
            </select>
          </div>
          <div class="form-group"><label>Reason (Optional)</label><input type="text" id="el-leave-reason" placeholder="e.g. Personal, Medical, Family event"></div>
          <div class="form-group full"><button type="submit" class="btn btn-dark btn-sm">+ Mark Employee Leave</button></div>
        </form>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead><tr><th>Employee</th><th>Date</th><th>Leave Type</th><th>Reason</th><th>Marked By</th><th>Actions</th></tr></thead>
            <tbody>
              ${
                filteredEmpLeaves.length === 0
                  ? `<tr><td colspan="6">No employee leaves found.</td></tr>`
                  : filteredEmpLeaves
                      .map(
                        (l) => `
                  <tr>
                    <td><strong>${TKM.esc(l.full_name)}</strong> <small style="color:var(--color-text-muted);">(${TKM.esc(l.emp_id)})</small></td>
                    <td>${TKM.esc(l.date)}</td>
                    <td><span class="badge badge-dark">${TKM.esc(l.leaveType || "Leave")}</span></td>
                    <td>${TKM.esc(l.reason || "—")}</td>
                    <td>${TKM.esc(l.markedBy || "Admin")}</td>
                    <td>
                      <div class="table-actions-inline">
                        <button type="button" class="table-icon-btn is-danger" data-del-emp-leave="${l.id}" data-tooltip="Remove Leave" title="Remove Leave" aria-label="Remove Leave">${TKM.icons.trash}</button>
                      </div>
                    </td>
                  </tr>`
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3>Company Leaves &amp; Holidays (${leaves.length})</h3>
            <small style="color:var(--color-text-muted);">Every Sunday is automatically a weekly holiday. No salary deduction on Sundays or Company Leaves.</small>
          </div>
        </div>
        <form id="company-leave-form" class="form-grid" style="margin-bottom:1rem;" novalidate>
          <div class="form-group"><label>Leave Date</label><input type="date" id="cl-leave-date"></div>
          <div class="form-group"><label>Holiday / Leave Reason</label><input type="text" id="cl-leave-reason" placeholder="e.g. Pongal, Republic Day, Company Off"></div>
          <div class="form-group full"><button type="submit" class="btn btn-dark btn-sm">+ Add Company Leave</button></div>
        </form>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead><tr><th>Date</th><th>Reason</th><th>Actions</th></tr></thead>
            <tbody>
              ${
                leaves.length === 0
                  ? `<tr><td colspan="3">No company leaves added yet. Sundays are always holidays.</td></tr>`
                  : leaves
                      .map(
                        (l) => `
                  <tr>
                    <td><strong>${TKM.esc(l.date)}</strong></td>
                    <td>${TKM.esc(l.reason)}</td>
                    <td>
                      <div class="table-actions-inline">
                        <button type="button" class="table-icon-btn is-danger" data-del-leave="${TKM.esc(l.date)}" data-tooltip="Delete" title="Delete" aria-label="Delete">${TKM.icons.trash}</button>
                      </div>
                    </td>
                  </tr>`
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById("leave-emp-filter").addEventListener("change", (e) => {
      leaveEmployeeFilter = e.target.value || "All";
      renderEmployeeLeaves();
    });

    document.getElementById("company-leave-form").addEventListener("submit", (e) => {
      e.preventDefault();
      TKM.safeRun(async () => {
        await TKM.request("/api/admin/company-leaves", {
          method: "POST",
          body: JSON.stringify({
            date: document.getElementById("cl-leave-date").value,
            reason: document.getElementById("cl-leave-reason").value
          })
        });
        TKM.toast("Company leave added.");
        await loadAll();
      });
    });

    TKM.els.contentArea.querySelectorAll("[data-del-leave]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          await TKM.request(`/api/admin/company-leaves/${btn.dataset.delLeave}`, { method: "DELETE" });
          TKM.toast("Company leave removed.");
          await loadAll();
        })
      )
    );

    document.getElementById("employee-leave-form").addEventListener("submit", (e) => {
      e.preventDefault();
      TKM.safeRun(async () => {
        await TKM.request("/api/admin/employee-leaves", {
          method: "POST",
          body: JSON.stringify({
            employeeId: Number(document.getElementById("el-emp-id").value),
            date: document.getElementById("el-leave-date").value,
            leaveType: document.getElementById("el-leave-type").value,
            reason: document.getElementById("el-leave-reason").value
          })
        });
        TKM.toast("Employee leave marked.");
        await loadAll();
      });
    });

    TKM.els.contentArea.querySelectorAll("[data-del-emp-leave]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          await TKM.request(`/api/admin/employee-leaves/${btn.dataset.delEmpLeave}`, { method: "DELETE" });
          TKM.toast("Employee leave removed.");
          await loadAll();
        })
      )
    );
  }

  function renderBuffer() {
    const b = cache.bufferSettings || {
      shiftStartTime: "09:30",
      shiftEndTime: "18:30",
      punchInBufferMinutes: 15,
      punchOutBufferMinutes: 0,
      morningBreakMinutes: 15,
      lunchBreakMinutes: 45,
      eveningBreakMinutes: 15,
      breakBufferMinutes: 75,
      workingDaysPerWeek: 6,
      consecutiveLatePenaltyDays: 3
    };
    const deductions = cache.deductionSummary || [];

    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h3>Buffer Timings &amp; Break Configuration</h3>
            <small style="color:var(--color-text-muted);">Shift 09:30 AM – 06:30 PM (no punch-in after 6:30 PM). Buffer 09:30–09:45 AM; late punch-in deducts from 09:30 AM. 3 consecutive late days = half-day deduction. Breaks: 15m AM + 45m Lunch + 15m PM.</small>
          </div>
        </div>
        <form id="buffer-form" class="form-grid" novalidate>
          <div class="form-group"><label>Shift Start Time</label><input type="time" id="bf-start" value="${TKM.esc(b.shiftStartTime || "09:30")}"></div>
          <div class="form-group"><label>Shift End Time (Punch-In Cutoff)</label><input type="time" id="bf-end" value="${TKM.esc(b.shiftEndTime || "18:30")}"></div>
          <div class="form-group"><label>Punch-In Buffer (mins)</label><input type="number" id="bf-in" min="0" max="180" value="${Number(b.punchInBufferMinutes ?? 15)}"></div>
          <div class="form-group"><label>Consecutive Late Days (Half-Day Penalty)</label><input type="number" id="bf-streak" min="1" max="31" value="${Number(b.consecutiveLatePenaltyDays ?? 3)}"></div>
          <div class="form-group"><label>Morning Break (mins)</label><input type="number" id="bf-mbreak" min="0" max="120" value="${Number(b.morningBreakMinutes ?? 15)}"></div>
          <div class="form-group"><label>Lunch Break (mins)</label><input type="number" id="bf-lbreak" min="0" max="180" value="${Number(b.lunchBreakMinutes ?? 45)}"></div>
          <div class="form-group"><label>Evening Break (mins)</label><input type="number" id="bf-ebreak" min="0" max="120" value="${Number(b.eveningBreakMinutes ?? 15)}"></div>
          <div class="form-group"><label>Working Days / Week (Sunday Holiday)</label><input type="number" id="bf-wdays" min="1" max="7" value="${Number(b.workingDaysPerWeek ?? 6)}"></div>
          <div class="form-group"><label>Punch-Out Buffer (mins)</label><input type="number" id="bf-out" min="0" max="180" value="${Number(b.punchOutBufferMinutes ?? 0)}"></div>
          <div class="form-group full"><button type="submit" class="btn btn-primary">Save Buffer Timings</button></div>
        </form>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3>Monthly Salary &amp; Late Deduction Summary</h3>
            <small style="color:var(--color-text-muted);">6-day week (26 working days/mo): Rs. 15,000 = Rs. 72.11/hr (Rs. 1.20/min). Late beyond buffer deducts from 09:30 AM; 3 consecutive late days = half-day deduction.</small>
          </div>
        </div>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead><tr><th>Employee</th><th>Salary</th><th>Hourly Rate</th><th>Days</th><th>Late Days</th><th>Late Mins</th><th>Half-Day Penalties</th><th>Deduction</th><th>Net Salary</th></tr></thead>
            <tbody>
              ${
                deductions.length === 0
                  ? `<tr><td colspan="9">No employees found.</td></tr>`
                  : deductions
                      .map(
                        (d) => `
                  <tr>
                    <td><strong>${TKM.esc(d.full_name)}</strong> <small>(${TKM.esc(d.emp_id)})</small></td>
                    <td>${TKM.formatINR(d.rates.monthlySalary)}</td>
                    <td>${TKM.formatINR(d.rates.hourlyRate)}/hr</td>
                    <td>${d.daysPresent}</td>
                    <td>${d.totalLateCount}</td>
                    <td>${d.totalLateMinutes}m</td>
                    <td>${d.halfDayPenalties}</td>
                    <td><strong style="color:var(--color-accent);">${TKM.formatINR(d.totalDeduction)}</strong></td>
                    <td><strong>${TKM.formatINR(d.netSalary)}</strong></td>
                  </tr>`
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>Buffer Time &amp; Salary Deduction Rules (${cache.bufferRules.length})</h3>
          <button type="button" class="btn btn-primary btn-sm" id="add-buffer-rule-btn">+ Add Buffer Rule</button>
        </div>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead><tr><th>Rule Name</th><th>Buffer Type</th><th>Buffer Time</th><th>Salary Deduction</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              ${
                cache.bufferRules.length === 0
                  ? `<tr><td colspan="6">No buffer deduction rules added yet. Click "+ Add Buffer Rule" to create one.</td></tr>`
                  : cache.bufferRules
                      .map(
                        (r) => `
                  <tr>
                    <td><div class="task-cell-ellipsis" title="${TKM.esc(r.rule_name)}"><strong>${TKM.esc(r.rule_name)}</strong></div></td>
                    <td><span class="badge badge-gray">${TKM.esc(r.buffer_type)}</span></td>
                    <td>${r.buffer_minutes} mins</td>
                    <td><strong>${r.deduction_type === "PERCENT" ? `${r.deduction_amount}%` : TKM.formatINR(r.deduction_amount)}</strong></td>
                    <td>${r.is_active ? `<span class="badge badge-green">Active</span>` : `<span class="badge badge-dark">Inactive</span>`}</td>
                    <td>
                      <div class="table-actions-inline">
                        <button type="button" class="table-icon-btn" data-edit-brule="${r.id}" data-tooltip="Edit" title="Edit" aria-label="Edit">${TKM.icons.edit}</button>
                        <button type="button" class="table-icon-btn is-danger" data-del-brule="${r.id}" data-tooltip="Delete" title="Delete" aria-label="Delete">${TKM.icons.trash}</button>
                      </div>
                    </td>
                  </tr>`
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById("buffer-form").addEventListener("submit", (e) => {
      e.preventDefault();
      TKM.safeRun(async () => {
        const mBreak = Number(document.getElementById("bf-mbreak").value);
        const lBreak = Number(document.getElementById("bf-lbreak").value);
        const eBreak = Number(document.getElementById("bf-ebreak").value);
        await TKM.request("/api/admin/settings/buffer", {
          method: "PUT",
          body: JSON.stringify({
            shiftStartTime: document.getElementById("bf-start").value,
            shiftEndTime: document.getElementById("bf-end").value,
            punchInBufferMinutes: Number(document.getElementById("bf-in").value),
            punchOutBufferMinutes: Number(document.getElementById("bf-out").value),
            morningBreakMinutes: mBreak,
            lunchBreakMinutes: lBreak,
            eveningBreakMinutes: eBreak,
            breakBufferMinutes: mBreak + lBreak + eBreak,
            workingDaysPerWeek: Number(document.getElementById("bf-wdays").value),
            consecutiveLatePenaltyDays: Number(document.getElementById("bf-streak").value)
          })
        });
        TKM.toast("Buffer timings & break configuration saved.");
        await loadAll();
      });
    });

    document.getElementById("add-buffer-rule-btn").addEventListener("click", () => {
      TKM.openModal(
        "Add Buffer Time & Salary Deduction Rule",
        `
        <form id="new-brule-form" class="form-grid" novalidate>
          <div class="form-group"><label>Rule Name</label><input id="nbr-name" placeholder="e.g. Late Arrival > 15m" required></div>
          <div class="form-group"><label>Buffer Type</label>
            <select id="nbr-type">
              <option>Punch-In Late</option>
              <option>Punch-Out Early</option>
              <option>Break Overrun</option>
              <option>Custom</option>
            </select>
          </div>
          <div class="form-group"><label>Buffer Time (mins)</label><input type="number" id="nbr-mins" min="0" value="15"></div>
          <div class="form-group"><label>Salary Deduction Type</label>
            <select id="nbr-dtype">
              <option value="FIXED">Fixed Amount (INR)</option>
              <option value="PERCENT">Percentage (%)</option>
            </select>
          </div>
          <div class="form-group"><label>Deduction Amount</label><input type="number" id="nbr-damt" min="0" step="any" value="0"></div>
          <div class="form-group"><label>Status</label>
            <select id="nbr-active"><option value="1">Active</option><option value="0">Inactive</option></select>
          </div>
          <div class="form-group full"><button type="submit" class="btn btn-primary btn-full">Save Buffer Rule</button></div>
        </form>`
      );

      document.getElementById("new-brule-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        await TKM.request("/api/admin/buffer-rules", {
          method: "POST",
          body: JSON.stringify({
            ruleName: document.getElementById("nbr-name").value,
            bufferType: document.getElementById("nbr-type").value,
            bufferMinutes: Number(document.getElementById("nbr-mins").value),
            deductionType: document.getElementById("nbr-dtype").value,
            deductionAmount: Number(document.getElementById("nbr-damt").value),
            isActive: document.getElementById("nbr-active").value === "1"
          })
        });
        TKM.closeModal();
        TKM.toast("Buffer rule added.");
        await loadAll();
      });
    });

    TKM.els.contentArea.querySelectorAll("[data-edit-brule]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const rid = Number(btn.dataset.editBrule);
        const r = cache.bufferRules.find((x) => x.id === rid);
        if (!r) return;

        TKM.openModal(
          `Edit Buffer Rule — ${r.rule_name}`,
          `
          <form id="edit-brule-form" class="form-grid" novalidate>
            <div class="form-group"><label>Rule Name</label><input id="ebr-name" value="${TKM.esc(r.rule_name)}"></div>
            <div class="form-group"><label>Buffer Type</label>
              <select id="ebr-type">
                ${["Punch-In Late", "Punch-Out Early", "Break Overrun", "Custom"]
                  .map((t) => `<option ${t === r.buffer_type ? "selected" : ""}>${t}</option>`)
                  .join("")}
              </select>
            </div>
            <div class="form-group"><label>Buffer Time (mins)</label><input type="number" id="ebr-mins" min="0" value="${r.buffer_minutes}"></div>
            <div class="form-group"><label>Salary Deduction Type</label>
              <select id="ebr-dtype">
                <option value="FIXED" ${r.deduction_type === "FIXED" ? "selected" : ""}>Fixed Amount (INR)</option>
                <option value="PERCENT" ${r.deduction_type === "PERCENT" ? "selected" : ""}>Percentage (%)</option>
              </select>
            </div>
            <div class="form-group"><label>Deduction Amount</label><input type="number" id="ebr-damt" min="0" step="any" value="${r.deduction_amount}"></div>
            <div class="form-group"><label>Status</label>
              <select id="ebr-active">
                <option value="1" ${r.is_active ? "selected" : ""}>Active</option>
                <option value="0" ${!r.is_active ? "selected" : ""}>Inactive</option>
              </select>
            </div>
            <div class="form-group full"><button type="submit" class="btn btn-primary btn-full">Save Rule Changes</button></div>
          </form>`
        );

        document.getElementById("edit-brule-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          await TKM.request(`/api/admin/buffer-rules/${rid}`, {
            method: "PUT",
            body: JSON.stringify({
              ruleName: document.getElementById("ebr-name").value,
              bufferType: document.getElementById("ebr-type").value,
              bufferMinutes: Number(document.getElementById("ebr-mins").value),
              deductionType: document.getElementById("ebr-dtype").value,
              deductionAmount: Number(document.getElementById("ebr-damt").value),
              isActive: document.getElementById("ebr-active").value === "1"
            })
          });
          TKM.closeModal();
          TKM.toast("Buffer rule updated.");
          await loadAll();
        });
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-del-brule]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          if (!confirm("Delete this buffer rule?")) return;
          await TKM.request(`/api/admin/buffer-rules/${btn.dataset.delBrule}`, { method: "DELETE" });
          TKM.toast("Buffer rule deleted.");
          await loadAll();
        })
      )
    );
  }

  function renderBilling() {
    const allQuotes = cache.quotations || [];
    const visibleQuotes = showAllQuotations ? allQuotes : allQuotes.slice(0, 3);
    const hasMoreQuotes = allQuotes.length > 3;

    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h3><span class="doc-type-quotation">Quotations</span> (${allQuotes.length})</h3>
          <button class="btn btn-primary btn-sm" id="new-quote-btn">+ Create <strong style="font-weight:800;">Quotation</strong></button>
        </div>
        <div class="quote-table-desktop">
          <div class="table-wrap task-table-scroll">
            <table class="data-table task-table-single">
              <thead><tr><th><span class="doc-type-quotation">Quotation #</span></th><th>Issued Date</th><th>Valid Date</th><th>Client / Bill To</th><th>Total Price</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                ${
                  visibleQuotes.length === 0
                    ? `<tr><td colspan="7">No quotations created yet.</td></tr>`
                    : visibleQuotes
                        .map(
                          (q) => `
                    <tr>
                      <td><strong class="doc-type-quotation">${TKM.esc(q.quotation_number)}</strong></td>
                      <td>${TKM.esc(q.quotation_date)}</td>
                      <td>${TKM.esc(q.validity_date || "—")}</td>
                      <td><div class="task-cell-ellipsis" title="${TKM.esc(q.company_name)}">${TKM.esc(q.company_name)}</div></td>
                      <td>${(() => {
                        let pb = null;
                        try { pb = q.plan_b_json ? JSON.parse(q.plan_b_json) : null; } catch { pb = null; }
                        if (pb && pb.enabled) {
                          return `<div><small style="color:#dc2626;font-weight:600;">Plan A:</small> <strong>${TKM.formatINR(q.grand_total)}</strong></div><div><small style="color:#2563eb;font-weight:600;">Plan B:</small> <strong style="color:#2563eb;">${TKM.formatINR(pb.grandTotal || 0)}</strong></div>`;
                        }
                        return `<strong>${TKM.formatINR(q.grand_total)}</strong>`;
                      })()}</td>
                      <td>${TKM.statusBadge(q.status)}</td>
                      <td>
                        <div class="table-actions-inline">
                          <button type="button" class="table-icon-btn" data-view-q="${q.id}" data-tooltip="View Quotation" title="View Quotation" aria-label="View Quotation">${TKM.icons.eye}</button>
                          <button type="button" class="table-icon-btn" data-dl-menu data-pdf-url="/api/billing/quotations/${q.id}/download/pdf" data-docx-url="/api/billing/quotations/${q.id}/download/docx" data-tooltip="Download" title="Download" aria-label="Download" aria-haspopup="menu" aria-expanded="false">${TKM.icons.download}</button>
                          <button type="button" class="table-icon-btn is-whatsapp" data-wa-q="${q.id}" data-tooltip="Share PDF on WhatsApp" title="Share PDF on WhatsApp" aria-label="Share PDF on WhatsApp">${TKM.icons.whatsapp}</button>
                          <button type="button" class="table-icon-btn" data-edit-q="${q.id}" data-tooltip="Edit" title="Edit" aria-label="Edit">${TKM.icons.edit}</button>
                          ${q.status === "Draft" ? `<button type="button" class="table-icon-btn" data-send-q="${q.id}" data-tooltip="Send" title="Send" aria-label="Send">${TKM.icons.send}</button>` : ""}
                          <button type="button" class="table-icon-btn" data-proforma="${q.id}" data-tooltip="Convert to Pro Forma" title="Convert to Pro Forma" aria-label="Convert to Pro Forma">${TKM.icons.arrowRight}</button>
                          <button type="button" class="table-icon-btn" data-invoice-q="${q.id}" data-tooltip="Create Invoice" title="Create Invoice" aria-label="Create Invoice">${TKM.icons.rupee}</button>
                          <button type="button" class="table-icon-btn is-danger" data-del-q="${q.id}" data-tooltip="Delete" title="Delete" aria-label="Delete">${TKM.icons.trash}</button>
                        </div>
                      </td>
                    </tr>`
                        )
                        .join("")
                }
              </tbody>
            </table>
          </div>
        </div>

        <div class="quote-cards-mobile">
          ${
            visibleQuotes.length === 0
              ? `<p style="font-size:0.86rem;color:var(--color-text-muted);">No quotations created yet.</p>`
              : visibleQuotes
                  .map(
                    (q) => `
              <div class="quote-card">
                <div class="quote-card-head">
                  <div class="quote-card-title">
                    <strong class="doc-type-quotation">${TKM.esc(q.quotation_number)}</strong>
                    <small>${TKM.esc(q.company_name || "—")}</small>
                  </div>
                  ${TKM.statusBadge(q.status)}
                </div>
                <div class="quote-card-grid">
                  <div class="quote-card-field">
                    <span>Issued Date</span>
                    <strong>${TKM.esc(q.quotation_date || "—")}</strong>
                  </div>
                  <div class="quote-card-field">
                    <span>Valid Until</span>
                    <strong>${TKM.esc(q.validity_date || "—")}</strong>
                  </div>
                  <div class="quote-card-field is-total" style="grid-column:1/-1;">
                    <span>Grand Total</span>
                    ${(() => {
                      let pb = null;
                      try { pb = q.plan_b_json ? JSON.parse(q.plan_b_json) : null; } catch { pb = null; }
                      if (pb && pb.enabled) {
                        return `<div><small style="color:#dc2626;font-weight:600;">Plan A:</small> <strong>${TKM.formatINR(q.grand_total)}</strong> &bull; <small style="color:#2563eb;font-weight:600;">Plan B:</small> <strong style="color:#2563eb;">${TKM.formatINR(pb.grandTotal || 0)}</strong></div>`;
                      }
                      return `<strong>${TKM.formatINR(q.grand_total)}</strong>`;
                    })()}
                  </div>
                </div>
                <div class="quote-card-actions">
                  <button type="button" class="table-icon-btn" data-view-q="${q.id}" title="View Quotation" aria-label="View Quotation">${TKM.icons.eye}</button>
                  <button type="button" class="table-icon-btn" data-dl-menu data-pdf-url="/api/billing/quotations/${q.id}/download/pdf" data-docx-url="/api/billing/quotations/${q.id}/download/docx" title="Download" aria-label="Download" aria-haspopup="menu" aria-expanded="false">${TKM.icons.download}</button>
                  <button type="button" class="table-icon-btn is-whatsapp" data-wa-q="${q.id}" title="Share PDF on WhatsApp" aria-label="Share PDF on WhatsApp">${TKM.icons.whatsapp}</button>
                  <button type="button" class="table-icon-btn" data-edit-q="${q.id}" title="Edit" aria-label="Edit">${TKM.icons.edit}</button>
                  ${q.status === "Draft" ? `<button type="button" class="table-icon-btn" data-send-q="${q.id}" title="Send" aria-label="Send">${TKM.icons.send}</button>` : ""}
                  <button type="button" class="table-icon-btn" data-proforma="${q.id}" title="Convert to Pro Forma" aria-label="Convert to Pro Forma">${TKM.icons.arrowRight}</button>
                          <button type="button" class="table-icon-btn" data-invoice-q="${q.id}" title="Create Invoice" aria-label="Create Invoice">${TKM.icons.rupee}</button>
                  <button type="button" class="table-icon-btn is-danger" data-del-q="${q.id}" title="Delete" aria-label="Delete" style="margin-left:auto;">${TKM.icons.trash}</button>
                </div>
              </div>`
                  )
                  .join("")
          }
        </div>
        ${
          hasMoreQuotes
            ? `<div style="margin-top:0.85rem;display:flex;justify-content:center;">
                <button type="button" class="btn btn-outline btn-sm" id="toggle-all-quotes-btn">
                  ${showAllQuotations ? "Show Top 3 Quotations" : `View All Quotations (${allQuotes.length})`}
                </button>
              </div>`
            : ""
        }
      </div>

      ${(() => {
        const proformaInvoices = cache.invoices.filter((inv) => inv.invoice_type === "PROFORMA");
        const finalInvoices = cache.invoices.filter((inv) => inv.invoice_type !== "PROFORMA");
        const renderInvoiceRows = (list, emptyLabel) => {
          if (list.length === 0) {
            return `<tr><td colspan="7">${emptyLabel}</td></tr>`;
          }
          return list
            .map((inv) => {
              const remaining = Math.max(0, +(Number(inv.grand_total || 0) - Number(inv.paid_amount || 0)).toFixed(2));
              const isProforma = inv.invoice_type === "PROFORMA";
              return `
                  <tr>
                    <td><strong class="${isProforma ? "doc-type-proforma" : "doc-type-invoice"}">${TKM.esc(inv.invoice_number)}</strong>${inv.hsn_code ? `<br><small style="color:var(--color-text-muted)">HSN: ${TKM.esc(inv.hsn_code)}</small>` : ""}</td>
                    <td><div class="task-cell-ellipsis" title="${TKM.esc(inv.company_name)}">${TKM.esc(inv.company_name)}</div></td>
                    <td><strong>${TKM.formatINR(inv.grand_total)}</strong></td>
                    <td>${TKM.formatINR(inv.paid_amount)}</td>
                    <td><strong style="color:${remaining > 0 ? "var(--color-danger, #d92d20)" : "var(--color-success, #067647)"}">${TKM.formatINR(remaining)}</strong></td>
                    <td>${TKM.statusBadge(inv.status)}</td>
                    <td>
                      <div class="table-actions-inline">
                        <button type="button" class="table-icon-btn" data-view-inv="${inv.id}" data-tooltip="View ${isProforma ? "Pro Forma Invoice" : "Invoice"}" title="View ${isProforma ? "Pro Forma Invoice" : "Invoice"}" aria-label="View ${isProforma ? "Pro Forma Invoice" : "Invoice"}">${TKM.icons.eye}</button>
                        <button type="button" class="table-icon-btn" data-dl-menu data-pdf-url="/api/billing/invoices/${inv.id}/download/pdf" data-docx-url="/api/billing/invoices/${inv.id}/download/docx" data-tooltip="Download" title="Download" aria-label="Download" aria-haspopup="menu" aria-expanded="false">${TKM.icons.download}</button>
                        <button type="button" class="table-icon-btn is-whatsapp" data-wa-inv="${inv.id}" data-tooltip="Share PDF on WhatsApp" title="Share PDF on WhatsApp" aria-label="Share PDF on WhatsApp">${TKM.icons.whatsapp}</button>
                        <button type="button" class="table-icon-btn" data-edit-inv="${inv.id}" data-tooltip="Edit" title="Edit" aria-label="Edit">${TKM.icons.edit}</button>
                        ${isProforma ? `<button type="button" class="table-icon-btn" data-final="${inv.id}" data-tooltip="Convert to Final" title="Convert to Final" aria-label="Convert to Final">${TKM.icons.arrowRight}</button>` : ""}
                        ${!isProforma && inv.status !== "Cancelled" && invoiceBalance(inv) > 0 ? `<button type="button" class="table-icon-btn" data-pay-inv="${inv.id}" data-tooltip="Record Payment" title="Record Payment" aria-label="Record Payment">${TKM.icons.rupee}</button>` : ""}
                        <button type="button" class="table-icon-btn is-danger" data-del-inv="${inv.id}" data-tooltip="Delete" title="Delete" aria-label="Delete">${TKM.icons.trash}</button>
                      </div>
                    </td>
                  </tr>`;
            })
            .join("");
        };

        const renderInvoiceCards = (list, emptyLabel) => {
          if (list.length === 0) {
            return `<p style="font-size:0.86rem;color:var(--color-text-muted);">${emptyLabel}</p>`;
          }
          return list
            .map((inv) => {
              const remaining = Math.max(0, +(Number(inv.grand_total || 0) - Number(inv.paid_amount || 0)).toFixed(2));
              const isProforma = inv.invoice_type === "PROFORMA";
              return `
                <div class="quote-card">
                  <div class="quote-card-head">
                    <div class="quote-card-title">
                      <strong class="${isProforma ? "doc-type-proforma" : "doc-type-invoice"}">${TKM.esc(inv.invoice_number)}</strong>
                      <small>${TKM.esc(inv.company_name || "—")}${inv.hsn_code ? ` &bull; HSN: ${TKM.esc(inv.hsn_code)}` : ""}</small>
                    </div>
                    ${TKM.statusBadge(inv.status)}
                  </div>
                  <div class="quote-card-grid">
                    <div class="quote-card-field">
                      <span>Paid</span>
                      <strong>${TKM.formatINR(inv.paid_amount)}</strong>
                    </div>
                    <div class="quote-card-field">
                      <span>Remaining</span>
                      <strong style="color:${remaining > 0 ? "var(--color-danger, #d92d20)" : "var(--color-success, #067647)"};">${TKM.formatINR(remaining)}</strong>
                    </div>
                    <div class="quote-card-field is-total" style="grid-column:1/-1;">
                      <span>Total</span>
                      <strong>${TKM.formatINR(inv.grand_total)}</strong>
                    </div>
                  </div>
                  <div class="quote-card-actions">
                    <button type="button" class="table-icon-btn" data-view-inv="${inv.id}" title="View ${isProforma ? "Pro Forma Invoice" : "Invoice"}" aria-label="View ${isProforma ? "Pro Forma Invoice" : "Invoice"}">${TKM.icons.eye}</button>
                    <button type="button" class="table-icon-btn" data-dl-menu data-pdf-url="/api/billing/invoices/${inv.id}/download/pdf" data-docx-url="/api/billing/invoices/${inv.id}/download/docx" title="Download" aria-label="Download" aria-haspopup="menu" aria-expanded="false">${TKM.icons.download}</button>
                    <button type="button" class="table-icon-btn is-whatsapp" data-wa-inv="${inv.id}" title="Share PDF on WhatsApp" aria-label="Share PDF on WhatsApp">${TKM.icons.whatsapp}</button>
                    <button type="button" class="table-icon-btn" data-edit-inv="${inv.id}" title="Edit" aria-label="Edit">${TKM.icons.edit}</button>
                    ${isProforma ? `<button type="button" class="table-icon-btn" data-final="${inv.id}" title="Convert to Final" aria-label="Convert to Final">${TKM.icons.arrowRight}</button>` : ""}
                        ${!isProforma && inv.status !== "Cancelled" && invoiceBalance(inv) > 0 ? `<button type="button" class="table-icon-btn" data-pay-inv="${inv.id}" title="Record Payment" aria-label="Record Payment">${TKM.icons.rupee}</button>` : ""}
                    <button type="button" class="table-icon-btn is-danger" data-del-inv="${inv.id}" title="Delete" aria-label="Delete" style="margin-left:auto;">${TKM.icons.trash}</button>
                  </div>
                </div>`;
            })
            .join("");
        };

        return `
      <div class="card">
        <div class="card-header">
          <h3><span class="doc-type-proforma">Pro Forma Invoices</span> (${proformaInvoices.length})</h3>
          <button class="btn btn-primary btn-sm" id="new-proforma-btn">+ Create Pro Forma</button>
        </div>
        <div class="quote-table-desktop">
          <div class="table-wrap task-table-scroll">
            <table class="data-table task-table-single">
              <thead><tr><th>Pro Forma #</th><th>Client</th><th>Total</th><th>Paid</th><th>Remaining</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>${renderInvoiceRows(proformaInvoices, "No pro forma invoices generated yet.")}</tbody>
            </table>
          </div>
        </div>
        <div class="quote-cards-mobile">${renderInvoiceCards(proformaInvoices, "No pro forma invoices generated yet.")}</div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3><span class="doc-type-invoice">Invoices</span> (${finalInvoices.length})</h3>
          <button class="btn btn-primary btn-sm" id="new-inv-btn">+ Create Invoice</button>
        </div>
        <div class="quote-table-desktop">
          <div class="table-wrap task-table-scroll">
            <table class="data-table task-table-single">
              <thead><tr><th>Invoice #</th><th>Client</th><th>Total</th><th>Paid</th><th>Remaining</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>${renderInvoiceRows(finalInvoices, "No final invoices generated yet.")}</tbody>
            </table>
          </div>
        </div>
        <div class="quote-cards-mobile">${renderInvoiceCards(finalInvoices, "No final invoices generated yet.")}</div>
      </div>`;
      })()}
    `;

    const toggleQuotesBtn = document.getElementById("toggle-all-quotes-btn");
    if (toggleQuotesBtn) {
      toggleQuotesBtn.addEventListener("click", () => {
        showAllQuotations = !showAllQuotations;
        renderBilling();
      });
    }

    TKM.els.contentArea.querySelectorAll("[data-view-q]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const qid = Number(btn.dataset.viewQ);
        const q = cache.quotations.find((x) => x.id === qid);
        if (q) openQuotationPreviewModal(q);
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-wa-q]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          const qid = Number(btn.dataset.waQ);
          const q = cache.quotations.find((x) => x.id === qid);
          if (q) await shareQuotationPdfWhatsApp(q);
        })
      )
    );

    TKM.els.contentArea.querySelectorAll("[data-view-inv]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const iid = Number(btn.dataset.viewInv);
        const inv = cache.invoices.find((x) => x.id === iid);
        if (inv) openInvoicePreviewModal(inv);
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-wa-inv]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          const iid = Number(btn.dataset.waInv);
          const inv = cache.invoices.find((x) => x.id === iid);
          if (inv) await shareInvoicePdfWhatsApp(inv);
        })
      )
    );

    document.getElementById("new-quote-btn").addEventListener("click", () => openQuotationModal(null));

    TKM.els.contentArea.querySelectorAll("[data-edit-q]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const qid = Number(btn.dataset.editQ);
        const q = cache.quotations.find((x) => x.id === qid);
        if (q) openQuotationModal(q);
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-del-q]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          if (!confirm("Delete this quotation?")) return;
          await TKM.request(`/api/billing/quotations/${btn.dataset.delQ}`, { method: "DELETE" });
          TKM.toast("Quotation deleted.");
          await loadAll();
        })
      )
    );

    const newProformaBtn = document.getElementById("new-proforma-btn");
    if (newProformaBtn) newProformaBtn.addEventListener("click", () => openQuotationModal(null, { kind: "PROFORMA" }));
    document.getElementById("new-inv-btn").addEventListener("click", () => openQuotationModal(null, { kind: "FINAL" }));

    TKM.els.contentArea.querySelectorAll("[data-edit-inv]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const inv = cache.invoices.find((x) => x.id === Number(btn.dataset.editInv));
        if (inv) openEditInvoiceModal(inv);
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-del-inv]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          if (!confirm("Delete this invoice?")) return;
          await TKM.request(`/api/billing/invoices/${btn.dataset.delInv}`, { method: "DELETE" });
          TKM.toast("Invoice deleted.");
          await loadAll();
        })
      )
    );

    TKM.els.contentArea.querySelectorAll("[data-send-q]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          await TKM.request(`/api/billing/quotations/${btn.dataset.sendQ}`, {
            method: "PUT",
            body: JSON.stringify({ status: "Sent" })
          });
          TKM.toast("Quotation sent to client.");
          await loadAll();
        })
      )
    );

    TKM.els.contentArea.querySelectorAll("[data-proforma]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const q = cache.quotations.find((x) => x.id === Number(btn.dataset.proforma));
        if (q) openProformaModal(q);
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-invoice-q]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const q = cache.quotations.find((x) => x.id === Number(btn.dataset.invoiceQ));
        if (q) openFinalInvoiceModal(q);
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-final]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const inv = cache.invoices.find((x) => x.id === Number(btn.dataset.final));
        if (inv) openFinalInvoiceModal(inv);
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-pay-inv]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const inv = cache.invoices.find((x) => x.id === Number(btn.dataset.payInv));
        if (inv) openPaymentModal(inv);
      })
    );
  }

  // Creates or edits a quotation, or creates a pro forma / invoice directly. `lead` or
  // `client` fills in the customer.
  function openQuotationModal(q = null, { kind = "QUOTATION", lead = null, client = null } = {}) {
    const isEdit = Boolean(q);
    const isInvoice = kind !== "QUOTATION";
    const docName = { QUOTATION: "Quotation", PROFORMA: "Pro Forma Invoice", FINAL: "Invoice" }[kind];
    const company = companyInfo();
    if (lead && lead.client_id) client = (cache.clients || []).find((c) => c.id === lead.client_id) || client;
    const prefilled = Boolean(lead || client);
    // Details kept by the Save button for a quotation that is not generated yet.
    // Only the reusable details apply to an invoice or a chosen customer.
    const savedForm = cache.savedQuotationForm || {};
    const saved = isEdit
      ? {}
      : isInvoice || prefilled
        ? Object.fromEntries(
            ["fromAddress", "termsList", "bankDetails", "cgstRate", "sgstRate", "gstRate"].map((k) => [k, savedForm[k]])
          )
        : savedForm;
    const safeParse = (val, fallback) => {
      try {
        return val ? JSON.parse(val) : fallback;
      } catch {
        return fallback;
      }
    };

    const addDaysToIso = (isoStr, days) => {
      const d = new Date(`${isoStr}T00:00:00`);
      if (Number.isNaN(d.getTime())) return isoStr;
      d.setDate(d.getDate() + days);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      return `${y}-${m}-${day}`;
    };
    const todayStr = new Date().toISOString().slice(0, 10);
    const validDefaultStr = addDaysToIso(todayStr, isInvoice ? 14 : 5);
    const displayQuoteNum = isEdit ? q.quotation_number : isInvoice ? "Number added when created" : (saved.quotationNumber || cache.nextQuotationNumber || "Auto-generated");

    const companyFrom = {
      name: company.name,
      phone: company.phone,
      email: company.email,
      gst: company.gstin,
      address: company.address,
      state: company.state
    };
    const fromAddr = isEdit ? safeParse(q.from_address_json, companyFrom) : { ...companyFrom, ...(saved.fromAddress || {}) };
    const customerOf = (c, l) =>
      c
        ? { clientName: c.client_name, companyName: c.company_name, phone: c.phone, email: c.email, gst: c.gstin, state: c.state, address: c.address }
        : { clientName: l.contact_name, companyName: l.organisation, phone: l.phone, email: l.email, gst: l.gstin, state: l.state, address: l.address };
    const billTo = isEdit ? safeParse(q.bill_to_json, {}) : prefilled ? customerOf(client, lead) : saved.billTo || {};
    const selectedClientId = isEdit ? q.client_id : client ? client.id : saved.clientId || null;
    // A lead that is not a client yet; the server adds it to Clients with the document.
    let selectedLeadId = isEdit ? null : lead ? lead.id : saved.leadId || null;
    const openLeads = isEdit ? [] : (cache.leads || []).filter((l) => !l.client_id);
    const bankDetails = isEdit ? safeParse(q.bank_details_json, {}) : saved.bankDetails || company.bank;
    const items = isEdit
      ? safeParse(q.items_json, [{ name: "", description: "", qty: 1, unitPrice: 0 }])
      : saved.items && saved.items.length > 0
        ? saved.items
        : [{ name: (lead && lead.service) || "", description: "", qty: 1, unitPrice: "" }];
    let termsList = isEdit
      ? safeParse(q.terms_json, [])
      : [...(saved.termsList || company.terms)];
    if (isEdit && termsList.length === 0 && q.terms) {
      termsList = String(q.terms).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    }

    const cgstDefault = isEdit ? Number(q.cgst_rate || 0) : Number(saved.cgstRate ?? Number(company.gstRate) / 2);
    const sgstDefault = isEdit ? Number(q.sgst_rate || 0) : Number(saved.sgstRate ?? Number(company.gstRate) / 2);
    const gstDefault = isEdit
      ? Number((Number(q.cgst_rate || 0) + Number(q.sgst_rate || 0) + Number(q.gst_rate || 0)) || q.tax_rate || 0)
      : cgstDefault + sgstDefault + Number(saved.gstRate || 0);

    TKM.openModal(
      isEdit ? `Edit Quotation — ${q.quotation_number}` : `Create ${docName}`,
      `
      <form id="quotation-form" class="form-grid" novalidate>
        <div class="form-group full" style="background:var(--color-bg-subtle, #f6f8fa);padding:0.75rem 1rem;border-radius:8px;border:1px solid var(--color-border);">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.5rem;">
            <div id="qf-num-wrap" style="display:flex;align-items:center;gap:0.55rem;flex-wrap:wrap;">
              <span style="font-weight:700;font-size:1.05rem;letter-spacing:0.04em;">${docName.toUpperCase()}</span>
              <button type="button" class="badge badge-dark" id="qf-num-badge" ${isInvoice ? "disabled" : `title="Double-tap or double-click to edit quotation number"`} style="font-size:0.78rem;border:none;cursor:${isInvoice ? "default" : "pointer"};">${TKM.esc(displayQuoteNum)}</button>
              <small id="qf-num-hint" ${isInvoice ? "hidden" : ""} style="font-size:0.72rem;color:var(--color-text-muted);">(Double-tap to edit)</small>
              <div id="qf-num-edit-box" style="display:none;gap:0.35rem;align-items:center;flex-wrap:nowrap;">
                <input type="text" id="qf-num-input" value="${TKM.esc(isEdit ? q.quotation_number : (saved.quotationNumber || cache.nextQuotationNumber || ""))}" placeholder="Enter quotation number" maxlength="80" style="width:195px;max-width:58vw;padding:0.28rem 0.5rem;">
                <button type="button" class="btn btn-sm" id="qf-num-done-btn">Done</button>
                <button type="button" class="btn btn-sm" id="qf-num-reset-btn" title="Revert quotation number">Reset</button>
              </div>
            </div>
          </div>
          <div class="form-grid" style="gap:0.65rem;">
            <div class="form-group"><label>Issued Date</label><input type="date" id="qf-issued-date" value="${TKM.esc(isEdit ? q.quotation_date : saved.quotationDate || todayStr)}"></div>
            <div class="form-group"><label>${isInvoice ? "Due Date" : "Valid Date"}</label><input type="date" id="qf-valid-date" value="${TKM.esc(isEdit ? q.validity_date : saved.validityDate || validDefaultStr)}"></div>
          </div>
        </div>

        <div class="form-group full" style="border-top:1px solid var(--color-border);padding-top:0.6rem;margin-top:0.2rem;">
          <strong style="font-size:0.85rem;">FROM ADDRESS (Optional)</strong>
        </div>
        <div class="form-group"><label>TECHKEYMONK (Optional)</label><input id="qf-from-name" value="${TKM.esc(fromAddr.name ?? "TECHKEYMONK")}" placeholder="TECHKEYMONK"></div>
        <div class="form-group"><label>Phone Number (Optional)</label><input id="qf-from-phone" value="${TKM.esc(fromAddr.phone || "")}" placeholder="Optional"></div>
        <div class="form-group"><label>E-mail (Optional)</label><input type="email" id="qf-from-email" value="${TKM.esc(fromAddr.email || "")}" placeholder="Optional"></div>
        <div class="form-group"><label>GSTIN (Optional)</label><input id="qf-from-gst" value="${TKM.esc(fromAddr.gst || "")}" placeholder="Optional"></div>
        <div class="form-group"><label>State</label><select id="qf-from-state">${stateOptions(fromAddr.state || (isEdit ? company.state : ""))}</select></div>
        <div class="form-group"><label>Address (Optional)</label><input id="qf-from-addr" value="${TKM.esc(fromAddr.address || "")}" placeholder="Optional"></div>

        <div class="form-group full" style="border-top:1px solid var(--color-border);padding-top:0.6rem;margin-top:0.2rem;">
          <strong style="font-size:0.85rem;">BILL TO (Optional)</strong>
        </div>
        <div class="form-group" id="qf-client-wrap"><label id="qf-client-label">Select Client or Lead (Optional) <small style="font-weight:400;color:var(--color-text-muted);">(Double-tap to type)</small></label>
          <div id="qf-client-select-box" style="display:flex;gap:0.35rem;align-items:center;">
            <select id="qf-client" style="flex:1;"><option value="">No Client / Custom Bill To</option><optgroup label="Clients">${cache.clients.map((c) => `<option value="${c.id}" ${c.id === selectedClientId ? "selected" : ""}>${TKM.esc(c.company_name)} (${TKM.esc(c.client_name)})</option>`).join("")}</optgroup>${openLeads.length ? `<optgroup label="Leads">${openLeads.map((l) => `<option value="lead:${l.id}" ${!selectedClientId && l.id === selectedLeadId ? "selected" : ""}>${TKM.esc(leadTitle(l))}</option>`).join("")}</optgroup>` : ""}</select>
            <button type="button" class="btn btn-sm" id="qf-client-type-btn" title="Switch to typing client name">Type</button>
          </div>
          <div id="qf-client-type-box" style="display:none;gap:0.35rem;align-items:center;">
            <input type="text" id="qf-client-search" list="qf-client-datalist" placeholder="Type client or company name..." style="flex:1;">
            <button type="button" class="btn btn-sm" id="qf-client-back-btn" title="Switch back to dropdown">List</button>
          </div>
          <datalist id="qf-client-datalist">${cache.clients.map((c) => `<option value="${TKM.esc(c.company_name)} (${TKM.esc(c.client_name)})"></option>`).join("")}</datalist>
        </div>
        ${
          isEdit
            ? `<div class="form-group"><label>Status</label>
          <select id="qf-status">${["Sent", "Viewed", "Accepted", "Rejected", "Expired"].map((s) => `<option ${s === q.status ? "selected" : ""}>${s}</option>`).join("")}</select>
        </div>`
            : ""
        }
        <div class="form-group"><label>Company Name (Optional)</label><input id="qf-bill-company" value="${TKM.esc(billTo.companyName || "")}" placeholder="Optional"></div>
        <div class="form-group"><label>Phone Number (Optional)</label><input id="qf-bill-phone" value="${TKM.esc(billTo.phone || "")}" placeholder="Optional"></div>
        <div class="form-group"><label>Email (Optional)</label><input type="email" id="qf-bill-email" value="${TKM.esc(billTo.email || "")}" placeholder="Optional"></div>
        <div class="form-group"><label>GSTIN (Optional)</label><input id="qf-bill-gst" value="${TKM.esc(billTo.gst || "")}" placeholder="Optional"></div>
        <div class="form-group"><label>State (decides CGST + SGST or IGST)</label><select id="qf-bill-state">${stateOptions(billTo.state)}</select></div>
        <div class="form-group"><label>Address (Optional)</label><input id="qf-bill-addr" value="${TKM.esc(billTo.address || "")}" placeholder="Optional"></div>

        <div class="form-group full qf-plan qf-plan-a">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;margin-bottom:0.6rem;">
            <div>${isInvoice ? "" : `<span class="qf-plan-badge">Plan A</span> `}<strong style="font-size:0.85rem;color:#dc2626;">Line Items</strong></div>
            <button type="button" class="btn btn-sm" id="qf-add-item-btn">+ Add Item</button>
          </div>
          <div id="qf-items-container" style="display:flex;flex-direction:column;gap:0.6rem;"></div>
        </div>

        <div class="form-group full" ${isInvoice ? "hidden" : ""} style="border-top:1px solid var(--color-border);padding-top:0.6rem;margin-top:0.2rem;${isInvoice ? "display:none;" : ""}">
          <label style="display:flex;align-items:center;gap:0.5rem;cursor:pointer;font-weight:600;font-size:0.85rem;">
            <input type="checkbox" id="qf-planb-toggle" style="width:auto;" ${(isEdit ? safeParse(q.plan_b_json, null) : saved.planB)?.enabled ? "checked" : ""}>
            <span>Add Plan B (Optional)</span>
          </label>
        </div>
        <div class="form-group full qf-plan qf-plan-b" id="qf-planb-wrap" hidden>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.5rem;">
            <div>
              <span class="qf-plan-badge">Plan B</span>
              <div style="font-size:0.76rem;color:var(--color-text-muted);">Same services &amp; terms as Plan A — enter prices below</div>
            </div>
            <button type="button" class="btn btn-outline btn-sm" id="qf-planb-copy-btn">Copy Plan A Prices</button>
          </div>
          <div id="qf-planb-items" style="display:flex;flex-direction:column;gap:0.5rem;"></div>
          <div id="qf-planb-totals"></div>
        </div>

        <div class="form-group" id="qf-cgst-wrap"><label>CGST (%)</label><input type="number" step="0.01" min="0" id="qf-cgst" value="${cgstDefault}"></div>
        <div class="form-group" id="qf-sgst-wrap"><label>SGST (%)</label><input type="number" step="0.01" min="0" id="qf-sgst" value="${sgstDefault}"></div>
        <div class="form-group"><label id="qf-gst-label">Total GST (%)</label><input type="number" step="0.01" min="0" id="qf-gst" value="${gstDefault}"></div>
        <div class="form-group"><label>Discount</label><input type="number" step="0.01" min="0" id="qf-disc" value="${Number((isEdit ? q.discount : saved.discount) || 0)}"></div>

        <div class="form-group full qf-plan qf-plan-a" id="qf-totals-preview"></div>

        <div class="form-group full" style="border-top:1px solid var(--color-border);padding-top:0.6rem;margin-top:0.2rem;display:flex;flex-direction:row;justify-content:space-between;align-items:center;">
          <strong style="font-size:0.85rem;">Terms &amp; Conditions</strong>
          <div style="display:flex;gap:0.4rem;">
            <button type="button" class="btn btn-sm" id="qf-add-tc-btn">+ Add T&amp;C</button>
            <button type="button" class="btn btn-primary btn-sm" id="qf-save-tc-btn">Save T&amp;C</button>
          </div>
        </div>
        <div class="form-group full" id="qf-tc-container" style="display:flex;flex-direction:column;gap:0.5rem;"></div>

        <div class="form-group full" style="border-top:1px solid var(--color-border);padding-top:0.6rem;margin-top:0.2rem;">
          <strong style="font-size:0.85rem;">Bank Details (Optional)</strong>
        </div>
        <div class="form-group"><label>Account Name (Optional)</label><input id="qf-bank-holder" value="${TKM.esc(bankDetails.accountName ?? "")}" placeholder="TECH KEY MONK"></div>
        <div class="form-group"><label>Account Number (Optional)</label><input id="qf-bank-acc" value="${TKM.esc(bankDetails.accountNo ?? "")}" placeholder="0277073000002388"></div>
        <div class="form-group"><label>Bank Name (Optional)</label><input id="qf-bank-name" value="${TKM.esc(bankDetails.bankName ?? "")}" placeholder="South Indian Bank"></div>
        <div class="form-group"><label>IFSC (Optional)</label><input id="qf-bank-ifsc" value="${TKM.esc(bankDetails.ifsc ?? "")}" placeholder="SIBL0000277"></div>

        ${
          isInvoice
            ? `<div class="form-group"><label>Paid Amount</label><input type="number" step="0.01" min="0" id="qf-paid" value="0"></div>
        <div class="form-group"><label>Notes</label><input id="qf-notes"></div>`
            : ""
        }
        <div class="form-group full" style="display:flex;flex-direction:row;gap:0.6rem;">
          ${isInvoice || prefilled ? "" : `<button type="button" class="btn btn-outline" id="qf-save-btn" style="flex:1;">Save</button>`}
          <button type="submit" class="btn btn-primary" style="flex:2;">${isEdit ? "Save &amp; Close" : `Generate ${docName}`}</button>
        </div>
      </form>`,
      { noDraft: true }
    );
    const quotationForm = document.getElementById("quotation-form");

    const itemsContainer = document.getElementById("qf-items-container");
    const tcContainer = document.getElementById("qf-tc-container");
    const totalsPreview = document.getElementById("qf-totals-preview");

    // Different states: one IGST rate. Same state: CGST + SGST.
    const isInterState = () => {
      const from = document.getElementById("qf-from-state").value;
      const to = document.getElementById("qf-bill-state").value;
      return Boolean(from && to && from !== to);
    };

    const updateTotalsPreview = () => {
      const rows = Array.from(itemsContainer.querySelectorAll(".qf-item-row"));
      const subtotal = +rows
        .reduce((sum, row) => {
          const qty = Number(row.querySelector(".qf-item-qty").value || 0);
          const price = Number(row.querySelector(".qf-item-price").value || 0);
          return sum + qty * price;
        }, 0)
        .toFixed(2);
      const cgstRate = Number(document.getElementById("qf-cgst").value || 0);
      const sgstRate = Number(document.getElementById("qf-sgst").value || 0);
      const gstInputVal = Number(document.getElementById("qf-gst").value || 0);
      const useCombinedGst = cgstRate === 0 && sgstRate === 0 && gstInputVal > 0;
      const gstRate = useCombinedGst ? +gstInputVal.toFixed(2) : +(cgstRate + sgstRate).toFixed(2);
      const disc = Math.max(0, +Number(document.getElementById("qf-disc").value || 0).toFixed(2));
      const taxableAmount = Math.max(0, +(subtotal - disc).toFixed(2));

      const cgstAmt = +(taxableAmount * (cgstRate / 100)).toFixed(2);
      const sgstAmt = +(taxableAmount * (sgstRate / 100)).toFixed(2);
      const combinedGstAmt = useCombinedGst ? +(taxableAmount * (gstRate / 100)).toFixed(2) : 0;
      const totalTaxAmt = +(cgstAmt + sgstAmt + combinedGstAmt).toFixed(2);
      const total = +(taxableAmount + totalTaxAmt).toFixed(2);

      totalsPreview.innerHTML = TKM.renderTotals([
        { label: isInvoice ? "Subtotal" : "Plan A Subtotal", amount: subtotal },
        ...(disc > 0
          ? [
              { label: "Discount", amount: disc, negative: true },
              { label: "Taxable Value", amount: taxableAmount }
            ]
          : []),
        ...(isInterState()
          ? [{ label: `IGST (${gstRate}%)`, amount: totalTaxAmt }]
          : [
              { label: `CGST (${cgstRate}%)`, amount: cgstAmt },
              { label: `SGST (${sgstRate}%)`, amount: sgstAmt },
              { label: `Total GST (${gstRate}%)`, amount: totalTaxAmt }
            ]),
        { label: isInvoice ? "Total Price" : "Plan A Total Price", amount: total, bold: true, color: "#dc2626" }
      ]);
    };

    const renderItemRows = (list) => {
      itemsContainer.innerHTML = "";
      list.forEach((item, idx) => {
        const row = document.createElement("div");
        row.className = "qf-item-row form-grid";
        row.style.cssText = "padding:0.6rem;border:1px solid var(--color-border);border-radius:6px;background:#fff;";
        row.innerHTML = `
          <div class="form-group"><label>Services</label><input class="qf-item-name" value="${TKM.esc(item.name || "")}"></div>
          <div class="form-group"><label>Price</label><input type="number" step="0.01" min="0" class="qf-item-price" placeholder="Enter price" value="${item.unitPrice === "" ? "" : Number(item.unitPrice || 0)}"></div>
          <div class="form-group"><label>Quantity</label><input type="number" min="1" class="qf-item-qty" value="${Number(item.qty || 1)}"></div>
          <div class="form-group"><label>Deliverables</label><input class="qf-item-desc" value="${TKM.esc(item.description || "")}"></div>
          <div class="form-group"><label>HSN / SAC (Optional)</label><input class="qf-item-hsn" value="${TKM.esc(item.hsn || "")}"></div>
          ${list.length > 1 ? `<div class="form-group full" style="text-align:right;"><button type="button" class="btn btn-sm qf-remove-item" data-idx="${idx}">Remove Item</button></div>` : ""}
        `;
        itemsContainer.appendChild(row);
      });
      itemsContainer.querySelectorAll(".qf-item-qty, .qf-item-price").forEach((inp) => {
        inp.addEventListener("input", updateTotalsPreview);
      });
      itemsContainer.querySelectorAll(".qf-remove-item").forEach((b) => {
        b.addEventListener("click", () => {
          const current = collectItems();
          current.splice(Number(b.dataset.idx), 1);
          planBPrices.splice(Number(b.dataset.idx), 1);
          renderItemRows(current);
          updateTotalsPreview();
          if (planBToggle.checked) renderPlanBRows();
        });
      });
    };

    const collectItems = () =>
      Array.from(itemsContainer.querySelectorAll(".qf-item-row")).map((row) => ({
        name: row.querySelector(".qf-item-name").value.trim(),
        description: row.querySelector(".qf-item-desc").value.trim(),
        hsn: row.querySelector(".qf-item-hsn").value.trim(),
        qty: Number(row.querySelector(".qf-item-qty").value || 1),
        unitPrice: Number(row.querySelector(".qf-item-price").value || 0)
      }));

    const renderTcRows = () => {
      tcContainer.innerHTML = "";
      if (termsList.length === 0) {
        tcContainer.innerHTML = `<div style="font-size:0.82rem;color:var(--color-text-muted);">No Terms &amp; Conditions added yet. Click "+ Add T&amp;C" to add numbered points.</div>`;
        return;
      }
      termsList.forEach((val, idx) => {
        const row = document.createElement("div");
        row.style.cssText = "display:flex;align-items:center;gap:0.5rem;";
        row.innerHTML = `
          <span style="min-width:28px;font-weight:600;">${idx + 1}.</span>
          <input type="text" class="qf-tc-input" data-idx="${idx}" value="${TKM.esc(val)}" placeholder="Enter term or condition..." style="flex:1;">
          <button type="button" class="btn btn-sm qf-tc-del" data-idx="${idx}" title="Remove">&times;</button>
        `;
        tcContainer.appendChild(row);
      });
      tcContainer.querySelectorAll(".qf-tc-input").forEach((inp) => {
        inp.addEventListener("input", () => {
          termsList[Number(inp.dataset.idx)] = inp.value;
        });
      });
      tcContainer.querySelectorAll(".qf-tc-del").forEach((b) => {
        b.addEventListener("click", () => {
          termsList.splice(Number(b.dataset.idx), 1);
          renderTcRows();
        });
      });
    };

    renderItemRows(items);
    renderTcRows();
    updateTotalsPreview();

    // Plan B state & helpers
    const planBToggle = document.getElementById("qf-planb-toggle");
    const planBWrap = document.getElementById("qf-planb-wrap");
    const planBItemsEl = document.getElementById("qf-planb-items");
    const planBTotalsEl = document.getElementById("qf-planb-totals");
    const existingPlanB = isEdit ? safeParse(q.plan_b_json, null) : saved.planB;
    let planBPrices = Array.isArray(existingPlanB?.items)
      ? existingPlanB.items.map((it) => Number(it.unitPrice || 0))
      : [];

    const collectPlanBItems = () => {
      const baseItems = collectItems();
      const inputs = Array.from(planBItemsEl.querySelectorAll(".qf-planb-price"));
      return baseItems.map((it, idx) => ({
        ...it,
        unitPrice: inputs[idx] ? Number(inputs[idx].value || 0) : Number(planBPrices[idx] ?? it.unitPrice ?? 0)
      }));
    };

    const updatePlanBTotals = () => {
      if (!planBToggle.checked) return;
      const pbItems = collectPlanBItems();
      const pbSub = +pbItems.reduce((s, it) => s + Number(it.qty || 0) * Number(it.unitPrice || 0), 0).toFixed(2);
      const cgst = Number(document.getElementById("qf-cgst").value || 0);
      const sgst = Number(document.getElementById("qf-sgst").value || 0);
      const gst = cgst === 0 && sgst === 0 ? Number(document.getElementById("qf-gst").value || 0) : cgst + sgst;
      // Same order as the server: tax applies to the discounted amount.
      const pbDisc = Math.max(0, Number(document.getElementById("qf-disc").value || 0));
      const pbTaxable = Math.max(0, +(pbSub - pbDisc).toFixed(2));
      const pbTax = +((pbTaxable * gst) / 100).toFixed(2);
      planBTotalsEl.innerHTML = TKM.renderTotals([
        { label: "Plan B Subtotal", amount: pbSub },
        ...(pbDisc > 0 ? [{ label: "Discount", amount: pbDisc, negative: true }] : []),
        { label: `${isInterState() ? "IGST" : "Total GST"} (${gst}%)`, amount: pbTax },
        { label: "Plan B Total Price", amount: +(pbTaxable + pbTax).toFixed(2), bold: true, color: "#2563eb" }
      ]);
    };

    const renderPlanBRows = (copyFromA = false) => {
      const baseItems = collectItems();
      if (copyFromA) {
        planBPrices = baseItems.map((it) => Number(it.unitPrice || 0));
      }
      planBItemsEl.innerHTML = baseItems
        .map((it, idx) => {
          const p = planBPrices[idx] !== undefined ? planBPrices[idx] : Number(it.unitPrice || 0);
          return `
            <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;background:#fff;padding:0.45rem 0.6rem;border-radius:6px;border:1px solid var(--color-border-light);">
              <span style="flex:1;min-width:140px;font-size:0.83rem;font-weight:600;">${idx + 1}. ${TKM.esc(it.name || "Service")} (Qty: ${Number(it.qty || 1)})</span>
              <label style="font-size:0.75rem;color:var(--color-text-muted);">Plan B Price</label>
              <input type="number" step="0.01" min="0" class="qf-planb-price" data-idx="${idx}" value="${p}" style="width:130px;padding:0.35rem 0.5rem;border:1px solid var(--color-border);border-radius:6px;">
            </div>`;
        })
        .join("");
      planBItemsEl.querySelectorAll(".qf-planb-price").forEach((inp) => {
        inp.addEventListener("input", () => {
          planBPrices[Number(inp.dataset.idx)] = Number(inp.value || 0);
          updatePlanBTotals();
        });
      });
      updatePlanBTotals();
    };

    const syncPlanBVisibility = () => {
      planBWrap.hidden = !planBToggle.checked;
      if (planBToggle.checked) {
        renderPlanBRows(planBPrices.length === 0);
      }
    };
    planBToggle.addEventListener("change", syncPlanBVisibility);
    ["qf-disc", "qf-cgst", "qf-sgst", "qf-gst"].forEach((id) =>
      // Runs after the CGST/SGST/GST fields have synced with each other.
      document.getElementById(id).addEventListener("input", () => setTimeout(updatePlanBTotals))
    );
    itemsContainer.addEventListener("input", () => {
      if (planBToggle.checked) renderPlanBRows();
    });
    document.getElementById("qf-planb-copy-btn").addEventListener("click", () => {
      renderPlanBRows(true);
      TKM.toast("Copied Plan A prices to Plan B.");
    });
    syncPlanBVisibility();

    document.getElementById("qf-add-item-btn").addEventListener("click", () => {
      const current = collectItems();
      current.push({ name: "", description: "", qty: 1, unitPrice: "" });
      renderItemRows(current);
      updateTotalsPreview();
      if (planBToggle.checked) renderPlanBRows();
    });

    document.getElementById("qf-add-tc-btn").addEventListener("click", () => {
      termsList.push("");
      renderTcRows();
      const inputs = tcContainer.querySelectorAll(".qf-tc-input");
      if (inputs.length > 0) inputs[inputs.length - 1].focus();
    });

    const cleanTerms = () => termsList.map((t) => String(t || "").trim()).filter(Boolean);
    const saveNewForm = async (body) => {
      const res = await TKM.request("/api/billing/quotation-form", { method: "PUT", body: JSON.stringify(body) });
      cache.savedQuotationForm = res.savedQuotationForm;
    };
    document.getElementById("qf-save-tc-btn").addEventListener("click", () =>
      TKM.safeRun(async () => {
        const terms = cleanTerms();
        if (isEdit) {
          const res = await TKM.request(`/api/billing/quotations/${q.id}/terms`, {
            method: "PUT",
            body: JSON.stringify({ termsList: terms })
          });
          TKM.toast(
            res.updatedInvoices > 0
              ? `T&C saved and copied to ${res.updatedInvoices} linked invoice(s).`
              : "T&C saved. They will be copied to the Pro Forma Invoice and Invoice."
          );
          await loadAll();
        } else {
          await saveNewForm({ termsList: terms });
          TKM.toast("T&C saved. They will be used in the quotation, Pro Forma Invoice and Invoice.");
        }
      })
    );

    const cgstInput = document.getElementById("qf-cgst");
    const sgstInput = document.getElementById("qf-sgst");
    const gstInput = document.getElementById("qf-gst");
    const syncFromSplitGst = () => {
      const sum = +(Number(cgstInput.value || 0) + Number(sgstInput.value || 0)).toFixed(2);
      gstInput.value = sum;
      updateTotalsPreview();
    };
    cgstInput.addEventListener("input", syncFromSplitGst);
    sgstInput.addEventListener("input", syncFromSplitGst);
    gstInput.addEventListener("input", () => {
      const totalGst = Math.max(0, Number(gstInput.value || 0));
      const half = isInterState() ? 0 : +(totalGst / 2).toFixed(2);
      cgstInput.value = half;
      sgstInput.value = isInterState() ? 0 : +(totalGst - half).toFixed(2);
      updateTotalsPreview();
    });
    const applyStateTax = () => {
      const inter = isInterState();
      document.getElementById("qf-cgst-wrap").style.display = inter ? "none" : "";
      document.getElementById("qf-sgst-wrap").style.display = inter ? "none" : "";
      document.getElementById("qf-gst-label").textContent = inter ? "IGST (%)" : "Total GST (%)";
      const isSplit = Number(cgstInput.value || 0) + Number(sgstInput.value || 0) > 0;
      const statesKnown = document.getElementById("qf-from-state").value && document.getElementById("qf-bill-state").value;
      if (inter ? isSplit : statesKnown && !isSplit) gstInput.dispatchEvent(new Event("input"));
      updateTotalsPreview();
      updatePlanBTotals();
    };
    document.getElementById("qf-from-state").addEventListener("change", applyStateTax);
    document.getElementById("qf-bill-state").addEventListener("change", applyStateTax);
    applyStateTax();
    document.getElementById("qf-disc").addEventListener("input", updateTotalsPreview);

    const issuedDateEl = document.getElementById("qf-issued-date");
    const validDateEl = document.getElementById("qf-valid-date");
    let validDateManuallyChanged = false;
    validDateEl.addEventListener("input", () => {
      validDateManuallyChanged = true;
    });
    issuedDateEl.addEventListener("change", () => {
      if (!validDateManuallyChanged && issuedDateEl.value) {
        validDateEl.value = addDaysToIso(issuedDateEl.value, 5);
      }
    });

    const defaultQuoteNum = isEdit ? (q.quotation_number || "") : (cache.nextQuotationNumber || "");
    let quoteNumManuallyEdited = Boolean(saved.quotationNumber);
    const qfNumWrap = document.getElementById("qf-num-wrap");
    const qfNumBadge = document.getElementById("qf-num-badge");
    const qfNumHint = document.getElementById("qf-num-hint");
    const qfNumEditBox = document.getElementById("qf-num-edit-box");
    const qfNumInput = document.getElementById("qf-num-input");
    const qfNumDoneBtn = document.getElementById("qf-num-done-btn");
    const qfNumResetBtn = document.getElementById("qf-num-reset-btn");

    const openQuoteNumEdit = () => {
      if (isInvoice) return;
      qfNumBadge.style.display = "none";
      qfNumHint.style.display = "none";
      qfNumEditBox.style.display = "flex";
      qfNumInput.focus();
      qfNumInput.select();
    };
    const commitQuoteNumEdit = () => {
      const val = qfNumInput.value.trim();
      if (val) {
        qfNumBadge.textContent = val;
        quoteNumManuallyEdited = val !== defaultQuoteNum;
      } else {
        qfNumInput.value = defaultQuoteNum;
        qfNumBadge.textContent = defaultQuoteNum || displayQuoteNum;
        quoteNumManuallyEdited = false;
      }
      qfNumEditBox.style.display = "none";
      qfNumBadge.style.display = "";
      qfNumHint.style.display = "";
    };

    let lastQuoteNumTap = 0;
    const handleQuoteNumDoubleTap = (e) => {
      if (qfNumEditBox.style.display !== "none") return;
      if (e.target && e.target.closest("#qf-num-edit-box")) return;
      const now = Date.now();
      if (now - lastQuoteNumTap < 400) {
        if (e.cancelable) e.preventDefault();
        lastQuoteNumTap = 0;
        openQuoteNumEdit();
        return;
      }
      lastQuoteNumTap = now;
    };
    qfNumBadge.addEventListener("dblclick", openQuoteNumEdit);
    qfNumHint.addEventListener("dblclick", openQuoteNumEdit);
    qfNumWrap.addEventListener("touchend", handleQuoteNumDoubleTap, { passive: false });
    qfNumDoneBtn.addEventListener("click", commitQuoteNumEdit);
    qfNumResetBtn.addEventListener("click", () => {
      qfNumInput.value = defaultQuoteNum;
      qfNumBadge.textContent = defaultQuoteNum || displayQuoteNum;
      quoteNumManuallyEdited = false;
      qfNumEditBox.style.display = "none";
      qfNumBadge.style.display = "";
      qfNumHint.style.display = "";
    });
    qfNumInput.addEventListener("input", () => {
      const val = qfNumInput.value.trim();
      quoteNumManuallyEdited = Boolean(val && val !== defaultQuoteNum);
    });
    qfNumInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitQuoteNumEdit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        qfNumResetBtn.click();
      }
    });

    const qfClientWrap = document.getElementById("qf-client-wrap");
    const qfClientLabel = document.getElementById("qf-client-label");
    const qfClientSelectBox = document.getElementById("qf-client-select-box");
    const qfClientSelect = document.getElementById("qf-client");
    const qfClientTypeBtn = document.getElementById("qf-client-type-btn");
    const qfClientTypeBox = document.getElementById("qf-client-type-box");
    const qfClientSearch = document.getElementById("qf-client-search");
    const qfClientBackBtn = document.getElementById("qf-client-back-btn");

    if (!isEdit && !selectedClientId && !selectedLeadId && billTo.clientName) {
      qfClientSearch.value = billTo.clientName;
      qfClientSelectBox.style.display = "none";
      qfClientTypeBox.style.display = "flex";
    }

    const fillBillTo = (c, l = null) => {
      if (!c && !l) return;
      const to = customerOf(c, l);
      document.getElementById("qf-bill-company").value = to.companyName || "";
      document.getElementById("qf-bill-phone").value = to.phone || "";
      document.getElementById("qf-bill-email").value = to.email || "";
      document.getElementById("qf-bill-gst").value = to.gst || "";
      document.getElementById("qf-bill-state").innerHTML = stateOptions(to.state);
      document.getElementById("qf-bill-addr").value = to.address || "";
      applyStateTax();
    };

    const switchToTypeClient = () => {
      qfClientSelectBox.style.display = "none";
      qfClientTypeBox.style.display = "flex";
      const selectedOpt = qfClientSelect.selectedOptions[0];
      if (qfClientSelect.value && selectedOpt) {
        qfClientSearch.value = selectedOpt.textContent;
      }
      qfClientSearch.focus();
    };

    let lastClientTap = 0;
    const handleClientDoubleTap = (e) => {
      if (qfClientTypeBox.style.display !== "none") return;
      if (e.target && e.target.closest("button")) return;
      const now = Date.now();
      if (now - lastClientTap < 400) {
        if (e.cancelable) e.preventDefault();
        lastClientTap = 0;
        switchToTypeClient();
        return;
      }
      lastClientTap = now;
    };

    qfClientSelect.addEventListener("dblclick", switchToTypeClient);
    qfClientLabel.addEventListener("dblclick", switchToTypeClient);
    qfClientWrap.addEventListener("touchend", handleClientDoubleTap, { passive: false });
    qfClientTypeBtn.addEventListener("click", switchToTypeClient);

    qfClientBackBtn.addEventListener("click", () => {
      qfClientTypeBox.style.display = "none";
      qfClientSelectBox.style.display = "flex";
    });

    qfClientSearch.addEventListener("input", () => {
      const val = qfClientSearch.value.trim();
      const lower = val.toLowerCase();
      const matched = cache.clients.find(
        (c) =>
          `${c.company_name} (${c.client_name})`.toLowerCase() === lower ||
          String(c.company_name || "").toLowerCase() === lower ||
          String(c.client_name || "").toLowerCase() === lower
      );
      if (matched) {
        qfClientSelect.value = String(matched.id);
        selectedLeadId = null;
        fillBillTo(matched);
      } else {
        qfClientSelect.value = "";
        selectedLeadId = null;
      }
    });

    qfClientSelect.addEventListener("change", (e) => {
      const chosenLead = e.target.value.startsWith("lead:")
        ? openLeads.find((l) => l.id === Number(e.target.value.slice(5)))
        : null;
      selectedLeadId = chosenLead ? chosenLead.id : null;
      fillBillTo(cache.clients.find((x) => x.id === Number(e.target.value)), chosenLead);
      const firstName = itemsContainer.querySelector(".qf-item-name");
      if (chosenLead && firstName && !firstName.value.trim()) firstName.value = chosenLead.service || "";
    });

    const chosenClientId = () => {
      const value = document.getElementById("qf-client").value;
      return value && !value.startsWith("lead:") ? Number(value) : null;
    };
    const collectPayload = () => {
      const customQuoteNum = qfNumInput.value.trim();
      return {
        ...(quoteNumManuallyEdited && customQuoteNum ? { quotationNumber: customQuoteNum } : {}),
        clientId: chosenClientId(),
        ...(isEdit ? {} : { leadId: selectedLeadId }),
        ...(isInvoice
          ? {
              invoiceType: kind,
              invoiceDate: document.getElementById("qf-issued-date").value,
              dueDate: document.getElementById("qf-valid-date").value,
              paidAmount: Number(document.getElementById("qf-paid").value || 0),
              notes: document.getElementById("qf-notes").value.trim()
            }
          : {
              quotationDate: document.getElementById("qf-issued-date").value,
              validityDate: document.getElementById("qf-valid-date").value
            }),
        ...(isEdit ? { status: document.getElementById("qf-status").value } : {}),
        fromAddress: {
          name: document.getElementById("qf-from-name").value.trim(),
          phone: document.getElementById("qf-from-phone").value.trim(),
          email: document.getElementById("qf-from-email").value.trim(),
          gst: document.getElementById("qf-from-gst").value.trim(),
          address: document.getElementById("qf-from-addr").value.trim(),
          state: document.getElementById("qf-from-state").value
        },
        billTo: (() => {
          const cid = chosenClientId();
          const selectedClient = cid ? cache.clients.find((x) => x.id === cid) : null;
          const selectedLead = selectedLeadId ? cache.leads.find((x) => x.id === selectedLeadId) : null;
          // An unchanged customer keeps the name already on the quotation.
          const keptName = isEdit && cid === q.client_id && billTo.fixed ? billTo.clientName : "";
          const typedClient = qfClientSearch.value.trim();
          return {
            clientName: keptName || (selectedClient || selectedLead ? customerOf(selectedClient, selectedLead).clientName || "" : "") || typedClient || (isEdit ? billTo.clientName || "" : ""),
            companyName: document.getElementById("qf-bill-company").value.trim(),
            phone: document.getElementById("qf-bill-phone").value.trim(),
            email: document.getElementById("qf-bill-email").value.trim(),
            gst: document.getElementById("qf-bill-gst").value.trim(),
            state: document.getElementById("qf-bill-state").value,
            address: document.getElementById("qf-bill-addr").value.trim()
          };
        })(),
        cgstRate: Number(document.getElementById("qf-cgst").value || 0),
        sgstRate: Number(document.getElementById("qf-sgst").value || 0),
        gstRate:
          Number(document.getElementById("qf-cgst").value || 0) === 0 &&
          Number(document.getElementById("qf-sgst").value || 0) === 0
            ? Number(document.getElementById("qf-gst").value || 0)
            : 0,
        discount: Number(document.getElementById("qf-disc").value || 0),
        termsList: cleanTerms(),
        bankDetails: {
          bankName: document.getElementById("qf-bank-name").value.trim(),
          accountNo: document.getElementById("qf-bank-acc").value.trim(),
          ifsc: document.getElementById("qf-bank-ifsc").value.trim(),
          accountName: document.getElementById("qf-bank-holder").value.trim()
        },
        items: collectItems(),
        planB: planBToggle.checked
          ? {
              enabled: true,
              items: collectPlanBItems()
            }
          : { enabled: false, items: [] }
      };
    };

    // Save keeps the form open; a new quotation gets its number only when generated.
    const saveBtn = document.getElementById("qf-save-btn");
    if (saveBtn) saveBtn.addEventListener("click", () =>
      TKM.safeRun(async () => {
        const payload = collectPayload();
        if (isEdit) {
          await TKM.request(`/api/billing/quotations/${q.id}`, { method: "PUT", body: JSON.stringify(payload) });
        } else {
          await saveNewForm({ quotationNumber: "", ...payload });
        }
        delete quotationForm.dataset.dirty;
        TKM.toast(isEdit ? "Quotation saved." : "Quotation details saved.");
        if (isEdit) await loadAll();
      })
    );

    quotationForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const payload = collectPayload();
        const res = await TKM.request(isEdit ? `/api/billing/quotations/${q.id}` : `/api/billing/${isInvoice ? "invoices" : "quotations"}`, {
          method: isEdit ? "PUT" : "POST",
          body: JSON.stringify(payload)
        });
        TKM.closeModal();
        TKM.toast(
          isEdit
            ? "Quotation updated."
            : res && res.autoCreatedClient
              ? `Quotation created and added client (${res.autoCreatedClient.clientCode}).`
              : `${docName} created.`
        );
        await loadAll();
        if (isEdit) return;
        const list = isInvoice ? cache.invoices : cache.quotations;
        const created = list.find((x) => x.id === res.id);
        if (created) (isInvoice ? openInvoicePreviewModal : openQuotationPreviewModal)(created);
      } catch (err) {
        TKM.toast(err.message);
      }
    });
  }

  function openQuotationPreviewModal(q) {
    const safeParse = (val, fallback) => {
      try { return val ? JSON.parse(val) : fallback; } catch { return fallback; }
    };
    const items = safeParse(q.items_json, []);
    const planB = safeParse(q.plan_b_json, null);
    const hasPlanB = Boolean(planB && planB.enabled && Array.isArray(planB.items) && planB.items.length > 0);
    const billTo = safeParse(q.bill_to_json, {});
    const termsList = safeParse(q.terms_json, []);
    const linkedClient = q.client_id ? (cache.clients || []).find((c) => Number(c.id) === Number(q.client_id)) : null;
    const clientAddress = TKM.billToAddress(billTo, q.client_address || (linkedClient && linkedClient.address));
    TKM.openModal(
      `Quotation #${q.id} — ${q.quotation_number}`,
      `
      <div style="margin-bottom:0.85rem;padding-bottom:0.75rem;border-bottom:1px solid var(--color-border-light);">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:nowrap;">
          <div style="display:flex;align-items:baseline;gap:0.45rem;min-width:0;flex-wrap:nowrap;">
            <strong class="doc-type-quotation" style="font-size:1.05rem;white-space:nowrap;">${TKM.esc(q.quotation_number)}</strong>
            <span style="font-size:0.76rem;color:var(--color-text-muted);font-weight:600;white-space:nowrap;">#${q.id}</span>
          </div>
          ${TKM.statusBadge(q.status)}
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:nowrap;font-size:0.8rem;color:var(--color-text-muted);margin-top:0.35rem;">
          <span style="white-space:nowrap;">Issued: ${TKM.esc(q.quotation_date || "—")}</span>
          <span style="white-space:nowrap;">Valid: ${TKM.esc(q.validity_date || "—")}</span>
        </div>
      </div>
      <div class="emp-profile-grid" style="margin-bottom:0.9rem;">
        <div class="emp-profile-field"><span>Client / Company</span><strong>${TKM.esc(q.company_name || billTo.companyName || "—")}</strong></div>
        <div class="emp-profile-field"><span>Contact Name</span><strong>${TKM.esc(q.client_name || billTo.clientName || "—")}</strong></div>
        <div class="emp-profile-field"><span>Phone</span><strong>${TKM.esc(billTo.phone || "—")}</strong></div>
        <div class="emp-profile-field"><span>Email</span><strong>${TKM.esc(billTo.email || "—")}</strong></div>
        <div class="emp-profile-field" style="grid-column:1/-1;"><span>Address</span><strong>${TKM.esc(clientAddress || "—")}</strong></div>
      </div>
      ${documentLinksHtml(q, true)}
      ${hasPlanB ? `<h4 style="margin-bottom:0.4rem;" class="doc-type-quotation">Plan A</h4>` : ""}
      ${TKM.renderDocItems(items, "#dc2626")}
      ${TKM.renderTotals(TKM.documentTotalRows(q, { prefix: hasPlanB ? "Plan A " : "", totalColor: "#dc2626" }))}
      ${
        hasPlanB
          ? `<h4 style="margin:0.85rem 0 0.4rem;color:#2563eb;">Plan B</h4>
             ${TKM.renderDocItems(planB.items, "#2563eb")}
             ${TKM.renderTotals(TKM.planBTotalRows(planB, q))}`
          : ""
      }
      ${termsList.length > 0 ? `<div style="margin-top:0.6rem;"><strong>Terms &amp; Conditions</strong><ol style="padding-left:1.2rem;font-size:0.84rem;color:var(--color-text-muted);margin-top:0.25rem;">${termsList.map((t) => `<li>${TKM.esc(t)}</li>`).join("")}</ol></div>` : ""}
      <div class="table-actions-inline" style="margin-top:1rem;flex-wrap:wrap;">
        <button type="button" class="btn btn-primary btn-sm" id="qp-proforma-btn">Create Pro Forma Invoice</button>
        <button type="button" class="btn btn-primary btn-sm" id="qp-invoice-btn">Create Invoice</button>
        <button type="button" class="btn btn-outline btn-sm" id="qp-print-btn">Print</button>
        <button type="button" class="table-icon-btn" id="qp-edit-btn" data-tooltip="Edit Quotation" title="Edit Quotation" aria-label="Edit Quotation">${TKM.icons.edit}</button>
        <button type="button" class="table-icon-btn" data-dl-menu data-pdf-url="/api/billing/quotations/${q.id}/download/pdf" data-docx-url="/api/billing/quotations/${q.id}/download/docx" data-tooltip="Download" title="Download" aria-label="Download" aria-haspopup="menu" aria-expanded="false">${TKM.icons.download}</button>
        <button type="button" class="table-icon-btn is-whatsapp" id="qp-whatsapp-btn" data-tooltip="Share PDF on WhatsApp" title="Share PDF on WhatsApp" aria-label="Share PDF on WhatsApp">${TKM.icons.whatsapp}</button>
      </div>`,
      { wide: true }
    );
    bindDocumentLinks();
    document.getElementById("qp-proforma-btn").addEventListener("click", () => openProformaModal(q));
    document.getElementById("qp-invoice-btn").addEventListener("click", () => openFinalInvoiceModal(q));
    document.getElementById("qp-print-btn").addEventListener("click", () =>
      TKM.safeRun(() => TKM.printPdf(`/api/billing/quotations/${q.id}/download/pdf`))
    );
    const qpEditBtn = document.getElementById("qp-edit-btn");
    if (qpEditBtn) {
      qpEditBtn.addEventListener("click", () => {
        TKM.closeModal();
        openQuotationModal(q);
      });
    }
    const qpWaBtn = document.getElementById("qp-whatsapp-btn");
    if (qpWaBtn) {
      qpWaBtn.addEventListener("click", () => TKM.safeRun(() => shareQuotationPdfWhatsApp(q)));
    }
  }

  function resolveBillingPhone(record) {
    let billTo = {};
    try { billTo = record.bill_to_json ? JSON.parse(record.bill_to_json) : {}; } catch { billTo = {}; }
    const client = record.client_id ? (cache.clients || []).find((c) => c.id === record.client_id) : null;
    return billTo.phone || (client && (client.phone || client.phone_2)) || "";
  }

  function shareQuotationPdfWhatsApp(q) {
    const recipient = q.company_name || q.client_name || "there";
    return TKM.sharePdfViaWhatsApp({
      pdfUrl: `/api/billing/quotations/${q.id}/download/pdf`,
      fileName: `${q.quotation_number}.pdf`,
      title: `Quotation ${q.quotation_number}`,
      text: `Hello ${recipient}, please find attached Quotation ${q.quotation_number} for ${TKM.formatINR(q.grand_total)}.`,
      phone: resolveBillingPhone(q)
    });
  }

  function shareInvoicePdfWhatsApp(inv) {
    const isProforma = inv.invoice_type === "PROFORMA";
    const docLabel = isProforma ? "Pro Forma Invoice" : "Tax Invoice";
    const recipient = inv.company_name || inv.client_name || "there";
    return TKM.sharePdfViaWhatsApp({
      pdfUrl: `/api/billing/invoices/${inv.id}/download/pdf`,
      fileName: `${inv.invoice_number}.pdf`,
      title: `${docLabel} ${inv.invoice_number}`,
      text: `Hello ${recipient}, please find attached ${docLabel} ${inv.invoice_number} for ${TKM.formatINR(inv.grand_total)}.`,
      phone: resolveBillingPhone(inv)
    });
  }

  function openInvoicePreviewModal(inv) {
    const safeParse = (val, fallback) => {
      try { return val ? JSON.parse(val) : fallback; } catch { return fallback; }
    };
    const isProforma = inv.invoice_type === "PROFORMA";
    const docLabel = isProforma ? "Pro Forma Invoice" : "Invoice";
    const accentClass = isProforma ? "doc-type-proforma" : "doc-type-invoice";
    const badgeClass = isProforma ? "doc-badge-proforma" : "doc-badge-invoice";
    const accentColor = isProforma ? "#d97706" : "#067647";
    const items = safeParse(inv.items_json, []);
    const billTo = safeParse(inv.bill_to_json, {});
    const termsList = safeParse(inv.terms_json, []);
    const bank = safeParse(inv.bank_details_json, null);

    TKM.openModal(
      `${docLabel} #${inv.id} — ${inv.invoice_number}`,
      `
      <div style="margin-bottom:0.85rem;padding-bottom:0.75rem;border-bottom:1px solid var(--color-border-light);">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:0.45rem;min-width:0;flex-wrap:wrap;">
            <strong class="${accentClass}" style="font-size:1.05rem;">${TKM.esc(inv.invoice_number)}</strong>
            <span class="badge ${badgeClass}">${isProforma ? "PROFORMA INVOICE" : (Number(inv.tax_amount || 0) > 0 ? "TAX INVOICE" : "INVOICE")}</span>
          </div>
          ${TKM.statusBadge(inv.status)}
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;font-size:0.8rem;color:var(--color-text-muted);margin-top:0.35rem;">
          <span>Issued: ${TKM.esc(inv.invoice_date || "—")}</span>
          <span>Due: ${TKM.esc(inv.due_date || "—")}</span>
          ${inv.hsn_code ? `<span>HSN: ${TKM.esc(inv.hsn_code)}</span>` : ""}
        </div>
      </div>
      <div class="emp-profile-grid" style="margin-bottom:0.9rem;">
        <div class="emp-profile-field"><span>Client / Company</span><strong>${TKM.esc(inv.company_name || billTo.companyName || "—")}</strong></div>
        <div class="emp-profile-field"><span>Contact Name</span><strong>${TKM.esc(inv.client_name || billTo.clientName || "—")}</strong></div>
        <div class="emp-profile-field"><span>Phone</span><strong>${TKM.esc(billTo.phone || "—")}</strong></div>
        <div class="emp-profile-field"><span>Email</span><strong>${TKM.esc(billTo.email || "—")}</strong></div>
        <div class="emp-profile-field" style="grid-column:1/-1;"><span>Address</span><strong>${TKM.esc(TKM.billToAddress(billTo, "") || "—")}</strong></div>
      </div>
      ${documentLinksHtml(inv, false)}
      ${TKM.renderDocItems(items, accentColor)}
      ${TKM.renderTotals(TKM.documentTotalRows(inv, { totalColor: accentColor, withPaid: true }))}
      ${isProforma ? "" : paymentsHtml(inv)}
      ${Array.isArray(termsList) && termsList.length > 0 ? `<div style="margin-top:0.6rem;"><strong>Terms &amp; Conditions</strong><ol style="padding-left:1.2rem;font-size:0.84rem;color:var(--color-text-muted);margin-top:0.25rem;">${termsList.map((t) => `<li>${TKM.esc(t)}</li>`).join("")}</ol></div>` : ""}
      ${bank && (bank.accountName || bank.accountNo || bank.bankName || bank.ifsc) ? `<div style="margin-top:0.65rem;font-size:0.84rem;color:var(--color-text-muted);"><strong>Bank Details</strong><div>${[bank.accountName && `Account: ${TKM.esc(bank.accountName)}`, bank.accountNo && `A/C No: ${TKM.esc(bank.accountNo)}`, bank.bankName && `Bank: ${TKM.esc(bank.bankName)}`, bank.ifsc && `IFSC: ${TKM.esc(bank.ifsc)}`].filter(Boolean).join(" • ")}</div></div>` : ""}
      <div class="table-actions-inline" style="margin-top:1rem;flex-wrap:wrap;">
        ${isProforma ? `<button type="button" class="btn btn-primary btn-sm" id="ip-final-btn">Convert to Invoice</button>` : ""}
        ${!isProforma && inv.status !== "Cancelled" && invoiceBalance(inv) > 0 ? `<button type="button" class="btn btn-primary btn-sm" id="ip-pay-btn">Record Payment</button>` : ""}
        <button type="button" class="btn btn-outline btn-sm" id="ip-print-btn">Print</button>
        <button type="button" class="table-icon-btn" id="ip-edit-btn" data-tooltip="Edit ${docLabel}" title="Edit ${docLabel}" aria-label="Edit ${docLabel}">${TKM.icons.edit}</button>
        <button type="button" class="table-icon-btn" data-dl-menu data-pdf-url="/api/billing/invoices/${inv.id}/download/pdf" data-docx-url="/api/billing/invoices/${inv.id}/download/docx" data-tooltip="Download" title="Download" aria-label="Download" aria-haspopup="menu" aria-expanded="false">${TKM.icons.download}</button>
        <button type="button" class="table-icon-btn is-whatsapp" id="ip-whatsapp-btn" data-tooltip="Share PDF on WhatsApp" title="Share PDF on WhatsApp" aria-label="Share PDF on WhatsApp">${TKM.icons.whatsapp}</button>
      </div>`,
      { wide: true }
    );
    bindDocumentLinks();
    document.getElementById("ip-edit-btn").addEventListener("click", () => openEditInvoiceModal(inv));
    document.getElementById("ip-print-btn").addEventListener("click", () =>
      TKM.safeRun(() => TKM.printPdf(`/api/billing/invoices/${inv.id}/download/pdf`))
    );
    const ipFinalBtn = document.getElementById("ip-final-btn");
    if (ipFinalBtn) ipFinalBtn.addEventListener("click", () => openFinalInvoiceModal(inv));
    const ipPayBtn = document.getElementById("ip-pay-btn");
    if (ipPayBtn) ipPayBtn.addEventListener("click", () => openPaymentModal(inv));
    const ipWaBtn = document.getElementById("ip-whatsapp-btn");
    if (ipWaBtn) {
      ipWaBtn.addEventListener("click", () => TKM.safeRun(() => shareInvoicePdfWhatsApp(inv)));
    }
  }

  function openEditInvoiceModal(inv) {
    TKM.openModal(
      `Edit Invoice — ${inv.invoice_number}`,
      `
      <form id="edit-inv-form" class="form-grid" novalidate>
        <div class="form-group"><label>Status</label>
          <select id="ei-status">${["Pending Payment", "Partially Paid", "Paid", "Overdue", "Cancelled"].map((s) => `<option ${s === inv.status ? "selected" : ""}>${s}</option>`).join("")}</select>
        </div>
        <div class="form-group"><label>Paid Amount</label><input type="number" id="ei-paid" value="${inv.paid_amount}"></div>
        <div class="form-group"><label>Due Date</label><input type="date" id="ei-due" value="${TKM.esc(inv.due_date)}"></div>
        <div class="form-group"><label>Notes</label><input id="ei-notes" value="${TKM.esc(inv.notes || "")}"></div>
        <div class="form-group full"><button type="submit" class="btn btn-primary btn-full">Save Invoice</button></div>
      </form>`,
      { noDraft: true }
    );
    document.getElementById("edit-inv-form").addEventListener("submit", (e) => {
      e.preventDefault();
      TKM.safeRun(async () => {
      await TKM.request(`/api/billing/invoices/${inv.id}`, {
        method: "PUT",
        body: JSON.stringify({
          status: document.getElementById("ei-status").value,
          paidAmount: Number(document.getElementById("ei-paid").value),
          dueDate: document.getElementById("ei-due").value,
          notes: document.getElementById("ei-notes").value
        })
      });
      TKM.closeModal();
      TKM.toast("Invoice updated.");
      await loadAll();
      });
    });
  }

  // ---------- Leads ----------
  const INDIAN_STATES = [
    "Andaman and Nicobar Islands", "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chandigarh",
    "Chhattisgarh", "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Goa", "Gujarat", "Haryana",
    "Himachal Pradesh", "Jammu and Kashmir", "Jharkhand", "Karnataka", "Kerala", "Ladakh", "Lakshadweep",
    "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland", "Odisha", "Puducherry",
    "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand",
    "West Bengal", "Outside India"
  ];

  function stateOptions(selected = "") {
    const current = String(selected || "").trim();
    const known = INDIAN_STATES.find((s) => s.toLowerCase() === current.toLowerCase());
    const list = current && !known ? [current, ...INDIAN_STATES] : INDIAN_STATES;
    return `<option value="">Select state</option>${list
      .map((s) => `<option ${s === (known || current) ? "selected" : ""}>${TKM.esc(s)}</option>`)
      .join("")}`;
  }

  function companyInfo() {
    const c = cache.company || {};
    return { name: "", phone: "", email: "", address: "", state: "", gstin: "", gstRate: 18, terms: [], logo: "", ...c, bank: c.bank || {} };
  }

  function goToTab(tab) {
    activeTab = tab;
    renderCurrent();
  }

  const leadTitle = (l) => (l.organisation ? `${l.contact_name} (${l.organisation})` : l.contact_name);
  const leadContactText = (l) => [l.phone, l.email].filter(Boolean).join(" · ") || "—";

  function renderLeads() {
    const statuses = (cache.leadOptions || {}).statuses || [];
    const q = leadSearchQuery.trim().toLowerCase();
    const leads = (cache.leads || []).filter(
      (l) =>
        (leadStatusFilter === "All" || l.status === leadStatusFilter) &&
        (!q ||
          [l.contact_name, l.organisation, l.phone, l.email, l.service, l.requirements, l.source]
            .join(" ")
            .toLowerCase()
            .includes(q))
    );
    const empty =
      (cache.leads || []).length === 0
        ? "No leads yet. Website enquiries will appear here."
        : "No leads match this search.";

    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div style="display:flex;align-items:center;gap:0.75rem;flex-wrap:wrap;">
            <h3>Leads (${leads.length})</h3>
            <input type="search" id="lead-search" value="${TKM.esc(leadSearchQuery)}" placeholder="Search name, company, phone, service..." style="padding:0.42rem 0.7rem;border:1px solid var(--color-border);border-radius:var(--radius-sm);font-size:0.84rem;min-width:220px;">
            <select id="lead-status-filter" class="slicer-select" aria-label="Filter leads by status">
              ${["All", ...statuses]
                .map((s) => `<option value="${TKM.esc(s)}" ${s === leadStatusFilter ? "selected" : ""}>${s === "All" ? "All Statuses" : TKM.esc(s)}</option>`)
                .join("")}
            </select>
          </div>
          <button class="btn btn-primary btn-sm" id="add-lead-btn">+ New Lead</button>
        </div>
        <div class="quote-table-desktop">
          <div class="table-wrap task-table-scroll">
            <table class="data-table task-table-single">
              <thead><tr><th>Date</th><th>Name</th><th>Company</th><th>Phone / Email</th><th>Service</th><th>Source</th><th>Assignee</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                ${
                  leads.length === 0
                    ? `<tr><td colspan="9">${empty}</td></tr>`
                    : leads
                        .map(
                          (l) => `
                    <tr>
                      <td>${TKM.esc(l.lead_date)}</td>
                      <td><strong>${TKM.esc(l.contact_name)}</strong></td>
                      <td><div class="task-cell-ellipsis" title="${TKM.esc(l.organisation)}">${TKM.esc(l.organisation || "—")}</div></td>
                      <td>${TKM.esc(l.phone || "—")}<br><small style="color:var(--color-text-muted);">${TKM.esc(l.email || "—")}</small></td>
                      <td><div class="task-cell-ellipsis" title="${TKM.esc(l.service)}">${TKM.esc(l.service || "—")}</div></td>
                      <td>${TKM.esc(l.source || "—")}</td>
                      <td>${TKM.esc(l.assignee_name || "Unassigned")}</td>
                      <td>${TKM.statusBadge(l.status)}</td>
                      <td>
                        <div class="table-actions-inline">
                          <button type="button" class="table-icon-btn" data-view-lead="${l.id}" data-tooltip="Open Lead" title="Open Lead" aria-label="Open Lead">${TKM.icons.eye}</button>
                          <button type="button" class="table-icon-btn is-danger" data-del-lead="${l.id}" data-tooltip="Delete" title="Delete" aria-label="Delete">${TKM.icons.trash}</button>
                        </div>
                      </td>
                    </tr>`
                        )
                        .join("")
                }
              </tbody>
            </table>
          </div>
        </div>
        <div class="quote-cards-mobile">
          ${
            leads.length === 0
              ? `<p style="font-size:0.86rem;color:var(--color-text-muted);">${empty}</p>`
              : leads
                  .map(
                    (l) => `
              <div class="quote-card">
                <div class="quote-card-head">
                  <div class="quote-card-title">
                    <strong>${TKM.esc(l.contact_name)}</strong>
                    <small>${TKM.esc(l.organisation || "No company")}</small>
                  </div>
                  ${TKM.statusBadge(l.status)}
                </div>
                <div class="quote-card-grid">
                  <div class="quote-card-field"><span>Date</span><strong>${TKM.esc(l.lead_date)}</strong></div>
                  <div class="quote-card-field"><span>Source</span><strong>${TKM.esc(l.source || "—")}</strong></div>
                  <div class="quote-card-field" style="grid-column:1/-1;"><span>Service</span><strong>${TKM.esc(l.service || "—")}</strong></div>
                  <div class="quote-card-field" style="grid-column:1/-1;"><span>Phone / Email</span><strong>${TKM.esc(leadContactText(l))}</strong></div>
                </div>
                <div class="quote-card-actions">
                  <button type="button" class="table-icon-btn" data-view-lead="${l.id}" title="Open Lead" aria-label="Open Lead">${TKM.icons.eye}</button>
                  <button type="button" class="table-icon-btn is-danger" data-del-lead="${l.id}" title="Delete" aria-label="Delete" style="margin-left:auto;">${TKM.icons.trash}</button>
                </div>
              </div>`
                  )
                  .join("")
          }
        </div>
      </div>`;

    document.getElementById("lead-search").addEventListener("input", (e) => {
      const pos = e.target.selectionStart;
      leadSearchQuery = e.target.value;
      renderLeads();
      const el = document.getElementById("lead-search");
      el.focus();
      el.setSelectionRange(pos, pos);
    });
    document.getElementById("lead-status-filter").addEventListener("change", (e) => {
      leadStatusFilter = e.target.value;
      renderLeads();
    });
    document.getElementById("add-lead-btn").addEventListener("click", () => openLeadModal());
    TKM.els.contentArea.querySelectorAll("[data-view-lead]").forEach((btn) =>
      btn.addEventListener("click", () => openLeadModal(Number(btn.dataset.viewLead)))
    );
    TKM.els.contentArea.querySelectorAll("[data-del-lead]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          if (!confirm("Delete this lead? Its client and documents are kept.")) return;
          await TKM.request(`/api/admin/leads/${btn.dataset.delLead}`, { method: "DELETE" });
          TKM.toast("Lead deleted.");
          await loadAll();
        })
      )
    );
  }

  function openLeadModal(leadId = null) {
    const lead = leadId ? (cache.leads || []).find((l) => l.id === leadId) : null;
    if (leadId && !lead) return TKM.toast("This lead no longer exists.");
    const l = lead || {};
    const { statuses = [], assignees = [] } = cache.leadOptions || {};
    const client = l.client_id ? (cache.clients || []).find((c) => c.id === l.client_id) : null;
    const field = (label, id, value, extra = "") =>
      `<div class="form-group"><label>${label}</label><input id="${id}" value="${TKM.esc(value || "")}" ${extra}></div>`;
    const info = (label, value) =>
      `<div class="emp-profile-field"><span>${label}</span><strong>${TKM.esc(value || "—")}</strong></div>`;

    TKM.openModal(
      lead ? `Lead — ${l.contact_name}` : "New Lead",
      `
      ${
        lead
          ? `<div style="display:flex;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.9rem;">
              <button type="button" class="btn btn-primary btn-sm" id="ld-client-btn">${client ? "View Client" : "Add to Clients"}</button>
              <button type="button" class="btn btn-primary btn-sm" data-ld-create="QUOTATION">Create Quotation</button>
              <button type="button" class="btn btn-outline btn-sm" data-ld-create="PROFORMA">Create Pro Forma</button>
              <button type="button" class="btn btn-outline btn-sm" data-ld-create="FINAL">Create Invoice</button>
            </div>
            <div class="emp-profile-grid" style="margin-bottom:0.9rem;">
              ${info("Lead Date", l.lead_date)}
              ${info("Source", l.source)}
              ${info("Pipeline", l.pipeline)}
              ${info("Received", TKM.formatLocalTime(l.created_at))}
              ${client ? info("Client", `${client.company_name} (${client.client_code})`) : ""}
            </div>`
          : ""
      }
      <form id="lead-form" class="form-grid" novalidate>
        ${field("Name", "ld-name", l.contact_name)}
        ${field("Company", "ld-org", l.organisation)}
        ${field("Phone", "ld-phone", l.phone)}
        ${field("Email", "ld-email", l.email, 'type="email"')}
        <div class="form-group"><label>Status</label>
          <select id="ld-status">${[...new Set([...(l.status ? [l.status] : []), ...statuses])]
            .map((s) => `<option ${s === l.status ? "selected" : ""}>${TKM.esc(s)}</option>`)
            .join("")}</select>
        </div>
        <div class="form-group"><label>Assignee${l.assignee && !l.assignee_user_id ? ` <small style="font-weight:400;color:var(--color-text-muted);">(sent as: ${TKM.esc(l.assignee)})</small>` : ""}</label>
          <select id="ld-assignee"><option value="">Unassigned</option>${assignees
            .map((a) => `<option value="${a.id}" ${a.id === l.assignee_user_id ? "selected" : ""}>${TKM.esc(a.name)}</option>`)
            .join("")}</select>
        </div>
        ${field("Service", "ld-service", l.service)}
        ${field("Next Action", "ld-next", lead ? l.next_action : "Follow-up")}
        <div class="form-group full"><label>Requirements</label><textarea id="ld-req" rows="5">${TKM.esc(l.requirements || "")}</textarea></div>
        <div class="form-group full"><label>Notes</label><textarea id="ld-notes" rows="3">${TKM.esc(l.notes || "")}</textarea></div>
        ${field("Billing Address", "ld-addr", l.address)}
        <div class="form-group"><label>State</label><select id="ld-state">${stateOptions(l.state)}</select></div>
        ${field("GSTIN", "ld-gstin", l.gstin)}
        <div class="form-group full"><button type="submit" class="btn btn-primary btn-full">${lead ? "Save Lead" : "Create Lead"}</button></div>
      </form>
      ${lead ? documentHistoryHtml({ leadId: l.id }) : ""}`,
      { wide: true, noDraft: true }
    );

    const form = document.getElementById("lead-form");
    const val = (id) => document.getElementById(id).value;
    const save = async () => {
      const res = await TKM.request(lead ? `/api/admin/leads/${l.id}` : "/api/admin/leads", {
        method: lead ? "PUT" : "POST",
        body: JSON.stringify({
          contactName: val("ld-name"),
          organisation: val("ld-org"),
          phone: val("ld-phone"),
          email: val("ld-email"),
          status: val("ld-status"),
          assigneeUserId: val("ld-assignee") || null,
          service: val("ld-service"),
          nextAction: val("ld-next"),
          requirements: val("ld-req"),
          notes: val("ld-notes"),
          address: val("ld-addr"),
          state: val("ld-state"),
          gstin: val("ld-gstin")
        })
      });
      delete form.dataset.dirty;
      return res;
    };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      TKM.safeRun(async () => {
        await save();
        TKM.closeModal();
        TKM.toast(lead ? "Lead saved." : "Lead created.");
        await loadAll();
      });
    });
    if (!lead) return;

    bindDocumentLinks();
    // Unsaved changes are kept before moving on, so the client or document gets them.
    const saveIfChanged = async () => {
      if (form.dataset.dirty !== "1") return;
      await save();
      await loadAll();
    };
    document.getElementById("ld-client-btn").addEventListener("click", () =>
      TKM.safeRun(async () => {
        await saveIfChanged();
        if (client) return openClientDetails(client.id);
        await addLeadToClients(l.id);
      })
    );
    document.querySelectorAll("[data-ld-create]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          await saveIfChanged();
          const fresh = cache.leads.find((x) => x.id === l.id);
          openQuotationModal(null, { kind: btn.dataset.ldCreate, lead: fresh || l });
        })
      )
    );
  }

  async function addLeadToClients(leadId, clientId = null) {
    const res = await TKM.request(`/api/admin/leads/${leadId}/client`, {
      method: "POST",
      body: JSON.stringify(clientId ? { clientId } : {})
    });
    if (!res.matches) {
      TKM.toast(res.created ? "Client created and linked to this lead." : "Lead linked to the client.");
      await loadAll();
      openClientDetails(res.clientId);
      return;
    }
    TKM.openModal(
      "Client Already Exists",
      `
      <p style="font-size:0.9rem;margin-bottom:0.85rem;">A client with the same email or phone number is already in the CRM. Link this lead to that client?</p>
      ${res.matches
        .map(
          (c) => `
        <div class="quote-card" style="margin-bottom:0.6rem;">
          <div class="quote-card-head">
            <div class="quote-card-title"><strong>${TKM.esc(c.company_name || c.client_name)}</strong><small>${TKM.esc(c.client_name)} &bull; ${TKM.esc(c.client_code)}</small></div>
            <button type="button" class="btn btn-primary btn-sm" data-link-client="${c.id}">Link to this client</button>
          </div>
          <small style="color:var(--color-text-muted);">${TKM.esc([c.phone, c.email].filter(Boolean).join(" · "))}</small>
        </div>`
        )
        .join("")}
      <button type="button" class="btn btn-outline btn-sm" id="link-client-cancel">Back to Lead</button>`
    );
    document.querySelectorAll("[data-link-client]").forEach((btn) =>
      btn.addEventListener("click", () => TKM.safeRun(() => addLeadToClients(leadId, Number(btn.dataset.linkClient))))
    );
    document.getElementById("link-client-cancel").addEventListener("click", () => openLeadModal(leadId));
  }

  // Every lead, quotation, pro forma and invoice of a lead or client.
  function documentHistoryHtml({ leadId = null, clientId = null }) {
    const mine = (row) => (leadId ? row.lead_id === leadId : row.client_id === clientId);
    const section = (title, rows) => `
      <div style="margin-top:0.9rem;">
        <strong style="font-size:0.85rem;">${title} (${rows.length})</strong>
        ${
          rows.length === 0
            ? `<div style="font-size:0.82rem;color:var(--color-text-muted);margin-top:0.25rem;">None yet.</div>`
            : rows
                .map(
                  (r) => `
          <button type="button" ${r.attr} class="history-row">
            <span><strong class="${r.cls || ""}">${TKM.esc(r.name)}</strong> <small>${TKM.esc(r.date || "")}</small></span>
            <span>${r.amount !== undefined ? `<strong>${TKM.formatINR(r.amount)}</strong> ` : ""}${TKM.statusBadge(r.status)}</span>
          </button>`
                )
                .join("")
        }
      </div>`;
    const invoices = (type, cls) =>
      (cache.invoices || [])
        .filter((i) => mine(i) && (i.invoice_type === "PROFORMA") === (type === "PROFORMA"))
        .map((i) => ({ attr: `data-open-inv="${i.id}"`, cls, name: i.invoice_number, date: i.invoice_date, amount: i.grand_total, status: i.status }));
    return `
      <div style="margin-top:1rem;padding-top:0.4rem;border-top:1px solid var(--color-border-light);">
        ${
          clientId
            ? section(
                "Leads",
                (cache.leads || [])
                  .filter(mine)
                  .map((l) => ({ attr: `data-open-lead="${l.id}"`, name: l.service || l.contact_name, date: l.lead_date, status: l.status }))
              )
            : ""
        }
        ${section(
          "Quotations",
          (cache.quotations || []).filter(mine).map((q) => ({
            attr: `data-open-q="${q.id}"`, cls: "doc-type-quotation", name: q.quotation_number, date: q.quotation_date, amount: q.grand_total, status: q.status
          }))
        )}
        ${section("Pro Forma Invoices", invoices("PROFORMA", "doc-type-proforma"))}
        ${section("Invoices", invoices("FINAL", "doc-type-invoice"))}
      </div>`;
  }

  function bindDocumentLinks() {
    const bind = (attr, open) =>
      document.querySelectorAll(`#modal-body [${attr}]`).forEach((btn) =>
        btn.addEventListener("click", () => open(Number(btn.getAttribute(attr))))
      );
    bind("data-open-lead", (id) => openLeadModal(id));
    bind("data-open-client", (id) => openClientDetails(id));
    bind("data-open-q", (id) => {
      const q = cache.quotations.find((x) => x.id === id);
      if (q) openQuotationPreviewModal(q);
    });
    bind("data-open-inv", (id) => {
      const inv = cache.invoices.find((x) => x.id === id);
      if (inv) openInvoicePreviewModal(inv);
    });
  }

  // Where a document came from and what was made from it.
  function documentLinksHtml(rec, isQuotation) {
    const links = [];
    const add = (attr, id, label, text) =>
      links.push(`<button type="button" class="btn btn-outline btn-sm" ${attr}="${id}">${label}: ${TKM.esc(text)}</button>`);
    const lead = rec.lead_id && (cache.leads || []).find((l) => l.id === rec.lead_id);
    const client = rec.client_id && (cache.clients || []).find((c) => c.id === rec.client_id);
    if (lead) add("data-open-lead", lead.id, "Lead", leadTitle(lead));
    if (client) add("data-open-client", client.id, "Client", client.company_name || client.client_name);
    const quotationId = isQuotation ? rec.id : rec.quotation_id;
    if (!isQuotation && quotationId) {
      const q = cache.quotations.find((x) => x.id === quotationId);
      if (q) add("data-open-q", q.id, "Quotation", q.quotation_number);
    }
    for (const i of cache.invoices) {
      if (!isQuotation && i.id === rec.id) continue;
      const related =
        (quotationId && i.quotation_id === quotationId) ||
        (!isQuotation && (i.id === rec.source_invoice_id || i.source_invoice_id === rec.id));
      if (related) add("data-open-inv", i.id, i.invoice_type === "PROFORMA" ? "Pro Forma" : "Invoice", i.invoice_number);
    }
    return links.length ? `<div style="display:flex;gap:0.4rem;flex-wrap:wrap;margin-bottom:0.9rem;">${links.join("")}</div>` : "";
  }

  // ---------- Settings ----------
  function renderSettings() {
    const c = companyInfo();
    let logo = c.logo || "";
    const field = (label, id, value, extra = "") =>
      `<div class="form-group"><label>${label}</label><input id="${id}" value="${TKM.esc(value ?? "")}" ${extra}></div>`;
    const heading = (title) =>
      `<div class="form-group full" style="border-top:1px solid var(--color-border);padding-top:0.7rem;"><strong style="font-size:0.88rem;">${title}</strong></div>`;
    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header"><h3>Company &amp; Billing Settings</h3></div>
        <p style="font-size:0.84rem;color:var(--color-text-muted);margin-bottom:0.9rem;">Used for new quotations, pro forma invoices and invoices. Documents already created do not change.</p>
        <form id="settings-form" class="form-grid" novalidate>
          ${field("Company Name", "st-name", c.name)}
          ${field("GSTIN", "st-gstin", c.gstin)}
          ${field("Phone", "st-phone", c.phone)}
          ${field("Email", "st-email", c.email, 'type="email"')}
          ${field("Address", "st-addr", c.address)}
          <div class="form-group"><label>State</label><select id="st-state">${stateOptions(c.state)}</select></div>
          ${heading("Bank Details")}
          ${field("Account Name", "st-bank-holder", c.bank.accountName)}
          ${field("Account Number", "st-bank-acc", c.bank.accountNo)}
          ${field("Bank Name", "st-bank-name", c.bank.bankName)}
          ${field("IFSC", "st-bank-ifsc", c.bank.ifsc)}
          ${heading("Documents")}
          ${field("Default GST (%)", "st-gst", c.gstRate, 'type="number" step="0.01" min="0" max="100"')}
          <div class="form-group"><label>Next Quotation Number</label><input id="st-next" value="${TKM.esc(c.nextQuotationNumber || "")}" maxlength="80">
            <small style="color:var(--color-text-muted);">Sets the number format. QT becomes PFI and INV on the pro forma and invoice.</small></div>
          <div class="form-group full"><label>Default Terms &amp; Conditions (one per line)</label><textarea id="st-terms" rows="5">${TKM.esc(c.terms.join("\n"))}</textarea></div>
          <div class="form-group full"><label>Logo for Documents (PNG or JPG, under 500 KB)</label>
            <input type="file" id="st-logo-file" accept="image/png,image/jpeg" style="padding:0.45rem;">
            <div id="st-logo-box" style="display:flex;align-items:center;gap:0.7rem;margin-top:0.3rem;"></div></div>
          <div class="form-group full"><button type="submit" class="btn btn-primary btn-full">Save Settings</button></div>
        </form>
      </div>`;

    const form = document.getElementById("settings-form");
    const markDirty = () => (form.dataset.dirty = "1");
    form.addEventListener("input", markDirty);
    form.addEventListener("change", markDirty);
    const logoBox = document.getElementById("st-logo-box");
    const showLogo = () => {
      logoBox.innerHTML = logo
        ? `<img src="${TKM.esc(logo)}" alt="Logo" style="max-height:64px;max-width:220px;"><button type="button" class="btn btn-sm" id="st-logo-remove">Remove</button>`
        : `<small style="color:var(--color-text-muted);">No logo uploaded. Documents use the current Techkey Monk letterhead.</small>`;
      const remove = document.getElementById("st-logo-remove");
      if (remove) {
        remove.addEventListener("click", () => {
          logo = "";
          markDirty();
          showLogo();
        });
      }
    };
    showLogo();
    document.getElementById("st-logo-file").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      if (!["image/png", "image/jpeg"].includes(file.type) || file.size > 500 * 1024) {
        e.target.value = "";
        TKM.toast("The logo must be a PNG or JPG image under 500 KB.");
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        logo = String(reader.result || "");
        showLogo();
      };
      reader.readAsDataURL(file);
    });
    const val = (id) => document.getElementById(id).value;
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      TKM.safeRun(async () => {
        await TKM.request("/api/admin/company", {
          method: "PUT",
          body: JSON.stringify({
            name: val("st-name"),
            gstin: val("st-gstin"),
            phone: val("st-phone"),
            email: val("st-email"),
            address: val("st-addr"),
            state: val("st-state"),
            bank: {
              accountName: val("st-bank-holder"),
              accountNo: val("st-bank-acc"),
              bankName: val("st-bank-name"),
              ifsc: val("st-bank-ifsc")
            },
            gstRate: val("st-gst"),
            nextQuotationNumber: val("st-next"),
            terms: val("st-terms").split(/\r?\n/),
            logo
          })
        });
        delete form.dataset.dirty;
        TKM.toast("Settings saved.");
        await loadAll();
      });
    });
  }

  // ---------- Conversions and payments ----------
  // Runs a conversion and shows its result. If the document exists already, shows that one.
  async function convertDocument(url, body, message) {
    let id;
    try {
      const res = await TKM.request(url, { method: "POST", body: JSON.stringify(body) });
      id = res.invoiceId;
      TKM.toast(message(res.invoiceNumber));
    } catch (err) {
      id = err.data && err.data.existingId;
      if (!id) throw err;
      TKM.toast(err.message);
    }
    TKM.closeModal();
    await loadAll();
    const inv = cache.invoices.find((x) => x.id === id);
    if (inv) openInvoicePreviewModal(inv);
  }

  function showExisting(existing, sourceNumber) {
    TKM.toast(`${existing.invoice_type === "PROFORMA" ? "Pro Forma Invoice" : "Invoice"} ${existing.invoice_number} already exists for ${sourceNumber}.`);
    openInvoicePreviewModal(existing);
  }

  function openProformaModal(q) {
    const existing = cache.invoices.find((i) => i.invoice_type === "PROFORMA" && i.quotation_id === q.id);
    if (existing) return showExisting(existing, q.quotation_number);
    TKM.openModal(
      `Convert to Pro Forma Invoice — ${q.quotation_number}`,
      `
      <form id="proforma-hsn-form" class="stack-form" novalidate>
        <div class="form-group">
          <label>HSN Code</label>
          <input id="pf-hsn" placeholder="Enter HSN / SAC Code (e.g. 998314)">
        </div>
        <button type="submit" class="btn btn-primary btn-full">Generate Pro Forma Invoice</button>
      </form>`,
      { noDraft: true }
    );
    document.getElementById("pf-hsn").focus();
    document.getElementById("proforma-hsn-form").addEventListener("submit", (e) => {
      e.preventDefault();
      TKM.safeRun(() =>
        convertDocument(
          `/api/billing/quotations/${q.id}/convert-proforma`,
          { hsnCode: document.getElementById("pf-hsn").value.trim() },
          (n) => `Pro Forma ${n} generated!`
        )
      );
    });
  }

  // `source` is a quotation or a pro forma invoice.
  function openFinalInvoiceModal(source) {
    const isQuotation = !source.invoice_number;
    const sourceNumber = isQuotation ? source.quotation_number : source.invoice_number;
    const quotationId = isQuotation ? source.id : source.quotation_id;
    const existing = cache.invoices.find(
      (i) =>
        i.invoice_type !== "PROFORMA" &&
        ((quotationId && i.quotation_id === quotationId) || (!isQuotation && i.source_invoice_id === source.id))
    );
    if (existing) return showExisting(existing, sourceNumber);
    TKM.openModal(
      `${isQuotation ? "Create" : "Convert to"} Invoice — ${sourceNumber}`,
      `
      <form id="final-invoice-form" class="stack-form" novalidate>
        <div style="font-size:0.9rem;color:var(--color-text-muted);">Total Invoice Amount: <strong>${TKM.formatINR(source.grand_total)}</strong></div>
        <div class="form-group"><label>Due Date</label><input type="date" id="fi-due" value="${new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10)}"></div>
        <div class="form-group">
          <label>Paid Amount</label>
          <input type="number" step="0.01" min="0" id="fi-paid" value="0" placeholder="Enter paid amount (0 or more)">
        </div>
        <div style="font-size:0.9rem;color:var(--color-text-muted);">Remaining Amount: <strong id="fi-remaining">${TKM.formatINR(source.grand_total)}</strong></div>
        <div class="form-group">
          <label>Payment Notes (Optional)</label>
          <input id="fi-notes" placeholder="e.g. Advance received via UPI / Bank Transfer">
        </div>
        <button type="submit" class="btn btn-primary btn-full">Generate Invoice</button>
      </form>`,
      { noDraft: true }
    );
    const paidEl = document.getElementById("fi-paid");
    paidEl.addEventListener("input", () => {
      const remaining = Math.max(0, +(Number(source.grand_total || 0) - Number(paidEl.value || 0)).toFixed(2));
      document.getElementById("fi-remaining").textContent = TKM.formatINR(remaining);
    });
    paidEl.focus();
    document.getElementById("final-invoice-form").addEventListener("submit", (e) => {
      e.preventDefault();
      TKM.safeRun(() =>
        convertDocument(
          `/api/billing/${isQuotation ? "quotations" : "invoices"}/${source.id}/convert-final`,
          {
            paidAmount: Number(paidEl.value || 0),
            dueDate: document.getElementById("fi-due").value,
            paymentNotes: document.getElementById("fi-notes").value.trim() || undefined
          },
          (n) => `Invoice ${n} issued!`
        )
      );
    });
  }

  const invoiceBalance = (inv) =>
    inv.status === "Paid" ? 0 : Math.max(0, +(Number(inv.grand_total || 0) - Number(inv.paid_amount || 0)).toFixed(2));

  function openPaymentModal(inv) {
    const balance = invoiceBalance(inv);
    TKM.openModal(
      `Record Payment — ${inv.invoice_number}`,
      `
      <form id="payment-form" class="stack-form" novalidate>
        <div style="font-size:0.9rem;color:var(--color-text-muted);">Balance: <strong>${TKM.formatINR(balance)}</strong></div>
        <div class="form-group"><label>Amount Received</label><input type="number" step="0.01" min="0" id="pay-amount" value="${balance}"></div>
        <div class="form-group"><label>Date</label><input type="date" id="pay-date" value="${new Date().toISOString().slice(0, 10)}"></div>
        <div class="form-group"><label>Method</label><select id="pay-method">${["UPI", "Bank Transfer", "Cash", "Cheque", "Card", "Other"].map((m) => `<option>${m}</option>`).join("")}</select></div>
        <div class="form-group"><label>Note (Optional)</label><input id="pay-note" placeholder="e.g. Transaction reference"></div>
        <button type="submit" class="btn btn-primary btn-full">Save Payment</button>
      </form>`,
      { noDraft: true }
    );
    document.getElementById("pay-amount").select();
    document.getElementById("payment-form").addEventListener("submit", (e) => {
      e.preventDefault();
      TKM.safeRun(async () => {
        const res = await TKM.request(`/api/billing/invoices/${inv.id}/payments`, {
          method: "POST",
          body: JSON.stringify({
            amount: document.getElementById("pay-amount").value,
            date: document.getElementById("pay-date").value,
            method: document.getElementById("pay-method").value,
            note: document.getElementById("pay-note").value
          })
        });
        TKM.closeModal();
        TKM.toast(res.balance > 0 ? `Payment saved. Balance ${TKM.formatINR(res.balance)}.` : "Payment saved. Invoice fully paid.");
        await loadAll();
        const fresh = cache.invoices.find((x) => x.id === inv.id);
        if (fresh) openInvoicePreviewModal(fresh);
      });
    });
  }

  function paymentsHtml(inv) {
    let payments = [];
    try { payments = JSON.parse(inv.payments_json || "[]"); } catch { payments = []; }
    if (!Array.isArray(payments) || payments.length === 0) return "";
    return `
      <div style="margin:0.6rem 0;font-size:0.84rem;"><strong>Payments</strong>
        ${payments
          .map(
            (p) =>
              `<div style="display:flex;justify-content:space-between;gap:0.6rem;padding:0.25rem 0;border-bottom:1px solid var(--color-border-light);"><span>${TKM.esc([p.date, p.method, p.note].filter(Boolean).join(" · "))}</span><strong>${TKM.formatINR(p.amount)}</strong></div>`
          )
          .join("")}
      </div>`;
  }

  function perfIconSvg(type) {
    const clean = String(type || "").replace(/^[^\w]+/, "").trim();
    const attrs = 'width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;flex-shrink:0;"';
    if (clean === "Employee of the Month" || clean === "trophy") {
      return `<svg ${attrs}><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"></path><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"></path><path d="M4 22h16"></path><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"></path><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"></path><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"></path></svg>`;
    }
    if (clean === "Fast Performer") {
      return `<svg ${attrs}><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>`;
    }
    if (clean === "Task Master") {
      return `<svg ${attrs}><circle cx="12" cy="12" r="10"></circle><circle cx="12" cy="12" r="6"></circle><circle cx="12" cy="12" r="2"></circle></svg>`;
    }
    if (clean === "Project Champion") {
      return `<svg ${attrs}><path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"></path><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"></path></svg>`;
    }
    if (clean === "Consistent Performer") {
      return `<svg ${attrs}><path d="M6 3h12l4 6-10 13L2 9Z"></path><path d="M11 3 8 9l4 13 4-13-3-6"></path><path d="M2 9h20"></path></svg>`;
    }
    return `<svg ${attrs}><circle cx="12" cy="8" r="6"></circle><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"></path></svg>`;
  }

  function renderPerfBadgeChip(badge) {
    const label = String(badge || "").replace(/^[^\w]+/, "").trim();
    return `<span class="perf-badge-chip">${perfIconSvg(label)} ${TKM.esc(label)}</span>`;
  }

  function renderPerfAvatar(name, photoUrl, small = false) {
    const cls = small ? "perf-avatar perf-avatar-sm" : "perf-avatar";
    if (photoUrl) {
      return `<div class="${cls}"><img src="${TKM.esc(photoUrl)}" alt="${TKM.esc(name)}"></div>`;
    }
    const initials = String(name || "EM")
      .split(/\s+/)
      .map((w) => w[0])
      .filter(Boolean)
      .slice(0, 2)
      .join("")
      .toUpperCase();
    return `<div class="${cls}">${TKM.esc(initials || "EM")}</div>`;
  }

  function renderPerfBarChart(title, series) {
    const maxPts = Math.max(1, ...(series || []).map((s) => Number(s.points || 0)));
    return `
      <div class="perf-chart-card">
        <strong style="font-size:0.85rem;">${TKM.esc(title)}</strong>
        ${
          !series || series.length === 0
            ? `<p style="color:var(--color-text-muted);font-size:0.82rem;margin-top:0.5rem;">No completed performance data in this period.</p>`
            : `<div class="perf-bar-chart">
                ${series
                  .map((s) => {
                    const pct = Math.max(6, Math.round((Number(s.points || 0) / maxPts) * 100));
                    return `
                      <div class="perf-bar-col" title="${TKM.esc(s.label)}: ${s.points} pts">
                        <span class="perf-bar-val">${s.points}</span>
                        <div class="perf-bar-track"><div class="perf-bar" style="height:${pct}%;"></div></div>
                        <span class="perf-bar-lbl">${TKM.esc(s.label)}</span>
                      </div>`;
                  })
                  .join("")}
              </div>`
        }
      </div>
    `;
  }

  async function loadPerformanceData() {
    const qs = new URLSearchParams({
      period: perfPeriod,
      department: perfDepartment,
      startDate: perfCustomStart,
      endDate: perfCustomEnd
    });
    perfCache = await TKM.request(`/api/admin/performance?${qs.toString()}`);
    return perfCache;
  }

  async function openEmployeePerformanceModal(employeeId) {
    const qs = new URLSearchParams({
      period: perfPeriod,
      startDate: perfCustomStart,
      endDate: perfCustomEnd
    });
    const detail = await TKM.request(`/api/admin/performance/employee/${employeeId}?${qs.toString()}`);
    TKM.openModal(
      `Performance Report — ${detail.fullName}`,
      `
        <div style="display:flex;flex-direction:column;gap:1rem;">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.75rem;">
            <div class="perf-emp-head">
              ${renderPerfAvatar(detail.fullName, detail.photoUrl)}
              <div>
                <strong style="font-size:1rem;">${TKM.esc(detail.fullName)}</strong>
                <div style="font-size:0.8rem;color:var(--color-text-muted);">${TKM.esc(detail.empId)} · ${TKM.esc(detail.department)} · ${TKM.esc(detail.designation)}</div>
              </div>
            </div>
            <span class="perf-rank-pill ${detail.rank === 1 ? "gold" : detail.rank === 2 ? "silver" : detail.rank === 3 ? "bronze" : ""}">
              ${detail.rank ? `Rank #${detail.rank} of ${detail.totalEmployeesRanked}` : "Unranked"}
            </span>
          </div>

          ${
            detail.badges && detail.badges.length > 0
              ? `<div class="perf-badges-wrap">${detail.badges.map(renderPerfBadgeChip).join("")}</div>`
              : ""
          }

          <div class="kpi-grid" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:0.65rem;">
            <div class="kpi-card is-accent"><span>Total Points</span><strong>${detail.totalPoints}</strong></div>
            <div class="kpi-card"><span>Assigned Tasks</span><strong>${detail.totalAssignedTasks}</strong></div>
            <div class="kpi-card"><span>Completed Tasks</span><strong>${detail.totalCompletedTasks}</strong></div>
            <div class="kpi-card"><span>Pending Tasks</span><strong>${detail.pendingTasks}</strong></div>
            <div class="kpi-card"><span>Overdue Tasks</span><strong>${detail.overdueTasks}</strong></div>
            <div class="kpi-card"><span>Completed Projects</span><strong>${detail.totalCompletedProjects}</strong></div>
            <div class="kpi-card"><span>Avg Time Saved</span><strong>${detail.avgTimeSavedDays}d</strong></div>
            <div class="kpi-card"><span>Deadline Adherence</span><strong>${detail.deadlineAdherencePercent}%</strong></div>
          </div>

          <div>
            <div style="display:flex;justify-content:space-between;font-size:0.8rem;margin-bottom:0.3rem;">
              <span>Deadline Adherence</span>
              <strong>${detail.deadlineAdherencePercent}% (${detail.earlyCompletions} Early · ${detail.onTimeCompletions} On-Time · ${detail.lateCompletions} Late)</strong>
            </div>
            <div class="perf-progress-track">
              <div class="perf-progress-fill" style="width:${detail.deadlineAdherencePercent}%;"></div>
            </div>
          </div>

          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:0.75rem;">
            ${renderPerfBarChart("Daily Performance", detail.dailyPerformance)}
            ${renderPerfBarChart("Weekly Performance", detail.weeklyPerformance)}
            ${renderPerfBarChart("Monthly Performance", detail.monthlyPerformance)}
          </div>

          <div>
            <strong style="font-size:0.88rem;display:block;margin-bottom:0.5rem;">Task &amp; Project Completion History (${detail.transactions.length})</strong>
            <div class="table-wrap task-table-scroll" style="max-height:240px;">
              <table class="data-table task-table-single">
                <thead><tr><th>Type</th><th>Title</th><th>Assigned</th><th>Due</th><th>Completed</th><th>Time Saved</th><th>Status</th><th>Points</th></tr></thead>
                <tbody>
                  ${
                    detail.transactions.length === 0
                      ? `<tr><td colspan="8">No approved performance transactions in this period.</td></tr>`
                      : detail.transactions
                          .map(
                            (tx) => `
                      <tr>
                        <td><span class="badge ${tx.type === "PROJECT" ? "badge-dark" : ""}">${TKM.esc(tx.type)}</span></td>
                        <td><strong>${TKM.esc(tx.title)}</strong></td>
                        <td>${TKM.esc(tx.assignedDate)}</td>
                        <td>${TKM.esc(tx.dueDate)}</td>
                        <td>${TKM.esc(tx.completedDate)}</td>
                        <td>${tx.timeSavedDays >= 0 ? `+${tx.timeSavedDays}d` : `${tx.timeSavedDays}d`}</td>
                        <td><small>${TKM.esc(tx.tierLabel)}</small></td>
                        <td><strong>+${tx.points}</strong></td>
                      </tr>`
                          )
                          .join("")
                  }
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `,
      { wide: true }
    );
  }

  function openPerformanceConfigModal(cfg) {
    const t = cfg.taskScoring;
    const p = cfg.projectScoring;
    TKM.openModal(
      "Configure Performance Scoring",
      `
        <form id="perf-config-form" class="form-grid" novalidate>
          <div class="form-group full"><strong style="font-size:0.85rem;">Task Completion Points</strong></div>
          <div class="form-group"><label>4+ days early</label><input type="number" min="0" id="pc-t-e4" value="${t.early4Plus}"></div>
          <div class="form-group"><label>3 days early</label><input type="number" min="0" id="pc-t-e3" value="${t.early3}"></div>
          <div class="form-group"><label>2 days early</label><input type="number" min="0" id="pc-t-e2" value="${t.early2}"></div>
          <div class="form-group"><label>1 day early</label><input type="number" min="0" id="pc-t-e1" value="${t.early1}"></div>
          <div class="form-group"><label>On deadline</label><input type="number" min="0" id="pc-t-on" value="${t.onTime}"></div>
          <div class="form-group"><label>1 day late</label><input type="number" min="0" id="pc-t-l1" value="${t.late1}"></div>
          <div class="form-group"><label>2 days late</label><input type="number" min="0" id="pc-t-l2" value="${t.late2}"></div>
          <div class="form-group"><label>3 days late</label><input type="number" min="0" id="pc-t-l3" value="${t.late3}"></div>
          <div class="form-group"><label>4+ days late</label><input type="number" min="0" id="pc-t-l4" value="${t.late4Plus}"></div>

          <div class="form-group full" style="border-top:1px solid var(--color-border-light);padding-top:0.6rem;"><strong style="font-size:0.85rem;">Project Completion Points</strong></div>
          <div class="form-group"><label>5+ days early</label><input type="number" min="0" id="pc-p-e5" value="${p.early5Plus}"></div>
          <div class="form-group"><label>3–4 days early</label><input type="number" min="0" id="pc-p-e34" value="${p.early3to4}"></div>
          <div class="form-group"><label>1–2 days early</label><input type="number" min="0" id="pc-p-e12" value="${p.early1to2}"></div>
          <div class="form-group"><label>On deadline</label><input type="number" min="0" id="pc-p-on" value="${p.onTime}"></div>
          <div class="form-group"><label>1–2 days late</label><input type="number" min="0" id="pc-p-l12" value="${p.late1to2}"></div>
          <div class="form-group"><label>3–5 days late</label><input type="number" min="0" id="pc-p-l35" value="${p.late3to5}"></div>
          <div class="form-group"><label>More than 5 days late</label><input type="number" min="0" id="pc-p-l6" value="${p.late6Plus}"></div>

          <div class="form-group full" style="border-top:1px solid var(--color-border-light);padding-top:0.6rem;">
            <label style="display:flex;align-items:center;gap:0.5rem;cursor:pointer;">
              <input type="checkbox" id="pc-show-lb" ${cfg.showLeaderboardToEmployees ? "checked" : ""} style="width:auto;">
              <span>Allow employees to view Company Leaderboard</span>
            </label>
          </div>
          <div class="form-group full"><button type="submit" class="btn btn-dark">Save Scoring Rules</button></div>
        </form>
      `
    );

    document.getElementById("perf-config-form").addEventListener("submit", (e) => {
      e.preventDefault();
      TKM.safeRun(async () => {
        await TKM.request("/api/admin/performance/config", {
          method: "PUT",
          body: JSON.stringify({
            taskScoring: {
              early4Plus: Number(document.getElementById("pc-t-e4").value),
              early3: Number(document.getElementById("pc-t-e3").value),
              early2: Number(document.getElementById("pc-t-e2").value),
              early1: Number(document.getElementById("pc-t-e1").value),
              onTime: Number(document.getElementById("pc-t-on").value),
              late1: Number(document.getElementById("pc-t-l1").value),
              late2: Number(document.getElementById("pc-t-l2").value),
              late3: Number(document.getElementById("pc-t-l3").value),
              late4Plus: Number(document.getElementById("pc-t-l4").value)
            },
            projectScoring: {
              early5Plus: Number(document.getElementById("pc-p-e5").value),
              early3to4: Number(document.getElementById("pc-p-e34").value),
              early1to2: Number(document.getElementById("pc-p-e12").value),
              onTime: Number(document.getElementById("pc-p-on").value),
              late1to2: Number(document.getElementById("pc-p-l12").value),
              late3to5: Number(document.getElementById("pc-p-l35").value),
              late6Plus: Number(document.getElementById("pc-p-l6").value)
            },
            showLeaderboardToEmployees: document.getElementById("pc-show-lb").checked
          })
        });
        TKM.closeModal();
        TKM.toast("Performance scoring rules updated.");
        renderPerformanceRanking();
      });
    });
  }

  async function renderPerformanceRanking() {
    if (!perfCache) {
      TKM.els.contentArea.innerHTML = `<div class="card"><p style="color:var(--color-text-muted);">Loading RankPro...</p></div>`;
    }
    let data;
    try {
      data = await loadPerformanceData();
    } catch (err) {
      TKM.els.contentArea.innerHTML = `<div class="card"><p class="form-error">${TKM.esc(err.message)}</p></div>`;
      return;
    }

    const nextSignature = JSON.stringify({
      period: perfPeriod,
      department: perfDepartment,
      start: perfCustomStart,
      end: perfCustomEnd,
      data
    });
    if (nextSignature === lastPerfSignature && document.getElementById("perf-period-filter")) {
      return;
    }
    lastPerfSignature = nextSignature;

    const lb = data.leaderboard || [];
    const top3 = lb.filter((r) => r.rank !== null && r.rank <= 3 && r.totalPoints > 0).slice(0, 3);
    const pending = data.pendingApprovals || [];
    const txs = data.transactions || [];
    const medalInfo = [
      { cls: "gold", label: `${perfIconSvg("medal")} #1 Gold` },
      { cls: "silver", label: `${perfIconSvg("medal")} #2 Silver` },
      { cls: "bronze", label: `${perfIconSvg("medal")} #3 Bronze` }
    ];

    const exportQs = new URLSearchParams({
      period: perfPeriod,
      department: perfDepartment,
      startDate: perfCustomStart,
      endDate: perfCustomEnd
    }).toString();

    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header" style="flex-wrap:wrap;gap:0.75rem;">
          <div>
            <h3>${perfIconSvg("trophy")} RankPro</h3>
            <small style="color:var(--color-text-muted);">Server-calculated rankings based on approved task &amp; project completion timelines.</small>
          </div>
          <div class="card-header-controls">
            <select id="perf-period-filter" style="padding:0.45rem 0.7rem;border:1px solid var(--color-border-light);border-radius:var(--radius-sm);font-size:0.84rem;">
              <option value="all" ${perfPeriod === "all" ? "selected" : ""}>All Time</option>
              <option value="today" ${perfPeriod === "today" ? "selected" : ""}>Today</option>
              <option value="week" ${perfPeriod === "week" ? "selected" : ""}>This Week</option>
              <option value="month" ${perfPeriod === "month" ? "selected" : ""}>This Month</option>
              <option value="year" ${perfPeriod === "year" ? "selected" : ""}>This Year</option>
              <option value="custom" ${perfPeriod === "custom" ? "selected" : ""}>Custom Date Range</option>
            </select>
            <select id="perf-dept-filter" style="padding:0.45rem 0.7rem;border:1px solid var(--color-border-light);border-radius:var(--radius-sm);font-size:0.84rem;">
              <option value="All" ${perfDepartment === "All" ? "selected" : ""}>All Departments</option>
              ${(data.departments || []).map((d) => `<option value="${TKM.esc(d)}" ${perfDepartment === d ? "selected" : ""}>${TKM.esc(d)}</option>`).join("")}
            </select>
            <button type="button" class="btn btn-outline btn-sm" id="perf-config-btn">Configure Scoring</button>
            <a href="/api/admin/performance/export?${exportQs}" class="btn btn-dark btn-sm" download>Export CSV</a>
          </div>
        </div>
        ${
          perfPeriod === "custom"
            ? `<div style="display:flex;flex-wrap:wrap;gap:0.6rem;align-items:flex-end;margin-top:0.5rem;">
                <div class="form-group" style="min-width:150px;"><label>From</label><input type="date" id="perf-custom-start" value="${TKM.esc(perfCustomStart)}"></div>
                <div class="form-group" style="min-width:150px;"><label>To</label><input type="date" id="perf-custom-end" value="${TKM.esc(perfCustomEnd)}"></div>
                <button type="button" class="btn btn-dark btn-sm" id="perf-apply-custom-btn">Apply Range</button>
              </div>`
            : ""
        }
      </div>

      ${
        top3.length > 0
          ? `<div class="perf-podium-grid">
              ${top3
                .map(
                  (emp, idx) => `
                <div class="perf-podium-card rank-${idx + 1}" data-perf-emp="${emp.employeeId}">
                  <span class="perf-rank-pill ${medalInfo[idx].cls}">${medalInfo[idx].label}</span>
                  <div class="perf-emp-head">
                    ${renderPerfAvatar(emp.fullName, emp.photoUrl)}
                    <div>
                      <strong>${TKM.esc(emp.fullName)}</strong>
                      <div style="font-size:0.78rem;color:var(--color-text-muted);">${TKM.esc(emp.department)} · ${TKM.esc(emp.designation)}</div>
                    </div>
                  </div>
                  <div style="display:flex;justify-content:space-between;align-items:baseline;">
                    <strong style="font-size:1.35rem;">${emp.totalPoints} pts</strong>
                    <small style="color:var(--color-text-muted);">${emp.totalCompletedTasks} Tasks · ${emp.totalCompletedProjects} Projects</small>
                  </div>
                  <div class="perf-progress-track"><div class="perf-progress-fill" style="width:${emp.deadlineAdherencePercent}%;"></div></div>
                  <div class="perf-badges-wrap">
                    ${(emp.badges || []).slice(0, 3).map(renderPerfBadgeChip).join("")}
                  </div>
                </div>`
                )
                .join("")}
            </div>`
          : ""
      }

      <div class="card">
        <div class="card-header">
          <div>
            <h3>Pending Task Completion Approvals (${pending.length})</h3>
            <small style="color:var(--color-text-muted);">Points are awarded automatically only after manager approval of completed tasks.</small>
          </div>
        </div>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead><tr><th>Task</th><th>Employee</th><th>Assigned</th><th>Due</th><th>Completed</th><th>Time Saved</th><th>Preview Pts</th><th>Actions</th></tr></thead>
            <tbody>
              ${
                pending.length === 0
                  ? `<tr><td colspan="8">No completed tasks awaiting approval.</td></tr>`
                  : pending
                      .map(
                        (p) => `
                  <tr>
                    <td><strong>${TKM.esc(p.title)}</strong><br><small style="color:var(--color-text-muted);">${TKM.esc(p.priority)}</small></td>
                    <td><strong>${TKM.esc(p.employeeName)}</strong> <small>(${TKM.esc(p.empId)})</small></td>
                    <td>${TKM.esc(p.assignedDate)}</td>
                    <td>${TKM.esc(p.dueDate)}</td>
                    <td>${TKM.esc(p.completedDate)}</td>
                    <td>${p.timeSavedDays >= 0 ? `+${p.timeSavedDays}d` : `${p.timeSavedDays}d`}</td>
                    <td><strong>+${p.previewPoints}</strong> <small>(${TKM.esc(p.previewTier)})</small></td>
                    <td>
                      <div class="table-actions-inline">
                        <button type="button" class="btn btn-dark btn-sm" data-approve-task="${p.taskId}">Approve</button>
                        <button type="button" class="btn btn-outline btn-sm" data-reject-task="${p.taskId}">Reject</button>
                      </div>
                    </td>
                  </tr>`
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3>Employee Leaderboard (${lb.length})</h3>
            <small style="color:var(--color-text-muted);">Click any employee row to view their detailed performance report, charts, and history.</small>
          </div>
        </div>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead>
              <tr>
                <th>Rank</th>
                <th>Employee</th>
                <th>Department</th>
                <th>Assigned</th>
                <th>Completed</th>
                <th>Early / On-Time / Late</th>
                <th>Points</th>
                <th>Badges</th>
              </tr>
            </thead>
            <tbody>
              ${
                lb.length === 0
                  ? `<tr><td colspan="8">No employees found for the selected filter.</td></tr>`
                  : lb
                      .map(
                        (r) => `
                  <tr data-perf-emp="${r.employeeId}" style="cursor:pointer;">
                    <td>
                      ${
                        r.rank === null
                          ? `<span style="color:var(--color-text-muted);">—</span>`
                          : r.rank <= 3
                            ? `<span class="perf-rank-pill ${medalInfo[r.rank - 1].cls}">#${r.rank}</span>`
                            : `<strong>#${r.rank}</strong>`
                      }
                    </td>
                    <td>
                      <div class="perf-emp-head">
                        ${renderPerfAvatar(r.fullName, r.photoUrl, true)}
                        <div><strong>${TKM.esc(r.fullName)}</strong><br><small style="color:var(--color-text-muted);">${TKM.esc(r.empId)}</small></div>
                      </div>
                    </td>
                    <td>${TKM.esc(r.department)}</td>
                    <td>${r.totalAssignedTasks}</td>
                    <td>${r.totalCompletedTasks}</td>
                    <td><span style="color:#16a34a;font-weight:600;">${r.earlyCompletions}</span> / <span>${r.onTimeCompletions}</span> / <span style="color:#dc2626;font-weight:600;">${r.lateCompletions}</span></td>
                    <td><strong>${r.totalPoints}</strong></td>
                    <td><div class="perf-badges-wrap">${(r.badges || []).slice(0, 2).map(renderPerfBadgeChip).join("") || "—"}</div></td>
                  </tr>`
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3>Performance Transaction History (${txs.length})</h3>
            <small style="color:var(--color-text-muted);">Permanent server-verified ledger of all approved task &amp; project points.</small>
          </div>
        </div>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead><tr><th>Type</th><th>Title</th><th>Employee</th><th>Assigned</th><th>Due</th><th>Completed</th><th>Allotted / Actual</th><th>Time Saved</th><th>Tier</th><th>Points</th></tr></thead>
            <tbody>
              ${
                txs.length === 0
                  ? `<tr><td colspan="10">No approved performance transactions in this period.</td></tr>`
                  : txs
                      .slice(0, 50)
                      .map(
                        (tx) => `
                  <tr>
                    <td><span class="badge ${tx.type === "PROJECT" ? "badge-dark" : ""}">${TKM.esc(tx.type)}</span></td>
                    <td><strong>${TKM.esc(tx.title)}</strong></td>
                    <td>${TKM.esc(tx.employeeName)} <small>(${TKM.esc(tx.empId)})</small></td>
                    <td>${TKM.esc(tx.assignedDate)}</td>
                    <td>${TKM.esc(tx.dueDate)}</td>
                    <td>${TKM.esc(tx.completedDate)}</td>
                    <td>${tx.allottedDays}d / ${tx.actualDays}d</td>
                    <td>${tx.timeSavedDays >= 0 ? `+${tx.timeSavedDays}d` : `${tx.timeSavedDays}d`}</td>
                    <td><small>${TKM.esc(tx.tierLabel)}</small></td>
                    <td><strong>+${tx.points}</strong></td>
                  </tr>`
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById("perf-period-filter").addEventListener("change", (e) => {
      perfPeriod = e.target.value;
      if (perfPeriod === "custom" && (!perfCustomStart || !perfCustomEnd)) {
        const today = new Date().toISOString().slice(0, 10);
        perfCustomStart = `${today.slice(0, 7)}-01`;
        perfCustomEnd = today;
      }
      renderPerformanceRanking();
    });
    document.getElementById("perf-dept-filter").addEventListener("change", (e) => {
      perfDepartment = e.target.value;
      renderPerformanceRanking();
    });
    const applyCustomBtn = document.getElementById("perf-apply-custom-btn");
    if (applyCustomBtn) {
      applyCustomBtn.addEventListener("click", () => {
        perfCustomStart = document.getElementById("perf-custom-start").value;
        perfCustomEnd = document.getElementById("perf-custom-end").value;
        renderPerformanceRanking();
      });
    }
    document.getElementById("perf-config-btn").addEventListener("click", () => {
      openPerformanceConfigModal(data.config);
    });

    TKM.els.contentArea.querySelectorAll("[data-perf-emp]").forEach((el) => {
      el.addEventListener("click", () => {
        TKM.safeRun(() => openEmployeePerformanceModal(Number(el.dataset.perfEmp)));
      });
    });

    TKM.els.contentArea.querySelectorAll("[data-approve-task]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        btn.disabled = true;
        TKM.safeRun(async () => {
          try {
            const res = await TKM.request(`/api/admin/performance/tasks/${btn.dataset.approveTask}/approve`, {
              method: "POST"
            });
            TKM.toast(`Approved! Awarded +${res.transaction.points} pts.`);
            await loadAll();
          } finally {
            btn.disabled = false;
          }
        });
      });
    });

    TKM.els.contentArea.querySelectorAll("[data-reject-task]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        const reason = window.prompt("Reason for rejecting this task submission:", "Needs revision before approval");
        if (reason === null) return;
        btn.disabled = true;
        TKM.safeRun(async () => {
          try {
            await TKM.request(`/api/admin/performance/tasks/${btn.dataset.rejectTask}/reject`, {
              method: "POST",
              body: JSON.stringify({ reason })
            });
            TKM.toast("Task submission rejected (0 points awarded).");
            await loadAll();
          } finally {
            btn.disabled = false;
          }
        });
      });
    });
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  async function initAdminWebPush() {
    const btn = document.getElementById("admin-push-btn");
    const isIos = /iPad|iPhone|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const isStandalone = Boolean(
      window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true
    );
    const pushSupported =
      "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

    if (!pushSupported) {
      if (btn) {
        if (isIos && !isStandalone) {
          btn.hidden = false;
          btn.title = "Install to Home Screen on iOS to enable Push Notifications";
          if (!btn.dataset.bound) {
            btn.dataset.bound = "1";
            btn.addEventListener("click", () => {
              TKM.toast("On iPhone/iPad: tap Share -> Add to Home Screen, then open the app to enable push notifications.");
            });
          }
        } else {
          btn.hidden = true;
        }
      }
      return;
    }

    const setBtnState = (enabled) => {
      if (!btn) return;
      btn.style.color = enabled ? "#16a34a" : "";
      btn.title = enabled
        ? "Background Push Notifications Active (click to disable)"
        : "Enable Background Push Notifications";
    };

    let reg = null;
    try {
      await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      reg = await navigator.serviceWorker.ready;
    } catch {
      return;
    }

    const subscribeAndSync = async () => {
      const { publicKey } = await TKM.request("/api/admin/push/vapid-public-key");
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey)
        });
      }
      await TKM.request("/api/admin/push/subscribe", {
        method: "POST",
        body: JSON.stringify({ subscription: sub.toJSON ? sub.toJSON() : sub })
      });
      setBtnState(true);
    };

    try {
      const existing = await reg.pushManager.getSubscription();
      if (existing && Notification.permission === "granted") {
        await subscribeAndSync();
      } else {
        setBtnState(false);
      }
    } catch {
      setBtnState(false);
    }

    if (btn && !btn.dataset.bound) {
      btn.dataset.bound = "1";
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          const currentSub = await reg.pushManager.getSubscription();
          if (currentSub) {
            await TKM.request("/api/admin/push/unsubscribe", {
              method: "POST",
              body: JSON.stringify({ endpoint: currentSub.endpoint })
            });
            await currentSub.unsubscribe();
            setBtnState(false);
            TKM.toast("Background push notifications disabled.");
            return;
          }
          const perm = await Notification.requestPermission();
          if (perm !== "granted") {
            TKM.toast("Please allow browser notifications to receive background alerts.");
            return;
          }
          await subscribeAndSync();
          await TKM.request("/api/admin/push/test", { method: "POST" }).catch(() => {});
          TKM.toast("Background push notifications enabled (works even when screen is off).");
        })
      );
    }
  }

  window.TKM_ADMIN = {
    mount() {
      activeTab = TKM.restoreTab(TABS, "overview");
      TKM.state.openLeads = () => {
        TKM.closeModal();
        goToTab("leads");
        loadAll();
      };
      TKM.state.onLiveRefresh = (source) => {
        if (activeTab === "performance" && !["performance_updated", "task_updated", "project_updated"].includes(source)) {
          return;
        }
        loadAll(source);
      };
      initAdminWebPush();
      const adminAcctBtn = document.getElementById("admin-account-btn");
      if (adminAcctBtn && !adminAcctBtn.dataset.bound) {
        adminAcctBtn.dataset.bound = "1";
        adminAcctBtn.addEventListener("click", () => {
          const dropdown = document.getElementById("font-settings-dropdown");
          if (dropdown) dropdown.hidden = true;
          const curUser = TKM.state.user || {};
          openResetPasswordModal({
            title: "Reset Admin Username & Password",
            endpoint: "/api/admin/account",
            label: "Admin",
            allowUsername: true,
            currentUsername: curUser.username || "",
            onSaved: async (res) => {
              if (res && res.user) {
                TKM.state.user = res.user;
              }
            }
          });
        });
      }
      const downloadDbBtn = document.getElementById("download-db-json-btn");
      if (downloadDbBtn && !downloadDbBtn.dataset.bound) {
        downloadDbBtn.dataset.bound = "1";
        downloadDbBtn.addEventListener("click", () =>
          TKM.safeRun(async () => {
            const dropdown = document.getElementById("font-settings-dropdown");
            if (dropdown) dropdown.hidden = true;
            const res = await fetch("/api/admin/database/export", { credentials: "include" });
            if (!res.ok) {
              const err = await res.json().catch(() => ({}));
              throw new Error(err.error || "Failed to export database.");
            }
            const blob = await res.blob();
            const disposition = res.headers.get("Content-Disposition") || "";
            const match = disposition.match(/filename="([^"]+)"/);
            const filename = match ? match[1] : `techkeymonk-database-${new Date().toISOString().slice(0, 10)}.json`;
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
            TKM.toast("Database JSON downloaded.");
          })
        );
      }
      try {
        const uid = TKM.state.user ? TKM.state.user.id : "0";
        const cachedRaw = localStorage.getItem(`tkm_admin_cache_${uid}`);
        if (cachedRaw) {
          cache = JSON.parse(cachedRaw);
          lastCacheSignature = cachedRaw;
          renderCurrent();
        }
      } catch {
        // Ignore cache parse errors
      }
      loadAll();
    }
  };
})();
