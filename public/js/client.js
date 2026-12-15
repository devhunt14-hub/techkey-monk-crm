(() => {
  "use strict";

  const TABS = [
    { id: "projects", label: "Projects & Completion Logs" },
    { id: "quotations", label: "Quotations" },
    { id: "invoices", label: "Invoices" }
  ];

  let activeTab = "projects";
  let cache = null;
  let loadSeq = 0;

  async function loadData() {
    const seq = ++loadSeq;
    const next = await TKM.request("/api/client/dashboard");
    if (seq !== loadSeq) return;
    cache = next;
    renderCurrent();
  }

  function renderCurrent() {
    TKM.renderNav(TABS, activeTab, (tab) => {
      activeTab = tab;
      renderCurrent();
    });

    const c = cache.client;
    document.getElementById("topbar-title").textContent =
      `${c.company_name} (${c.client_code}) — ${TABS.find((t) => t.id === activeTab).label}`;

    if (activeTab === "projects") renderProjects();
    else if (activeTab === "quotations") renderQuotations();
    else renderInvoices();
  }

  function renderProjects() {
    const { client, projects } = cache;
    const completed = projects.filter((p) => p.status === "Completed").length;

    TKM.els.contentArea.innerHTML = `
      <div class="kpi-grid">
        <button type="button" class="kpi-card is-clickable" data-client-scroll="projects"><span>Client Name</span><strong>${TKM.esc(client.client_name)}</strong></button>
        <button type="button" class="kpi-card is-clickable" data-client-scroll="projects"><span>Client ID</span><strong>${TKM.esc(client.client_code)}</strong></button>
        <button type="button" class="kpi-card is-clickable" data-client-scroll="projects"><span>Total Projects</span><strong>${projects.length}</strong></button>
        <button type="button" class="kpi-card is-accent is-clickable" data-client-scroll="projects"><span>Completed</span><strong>${completed}</strong></button>
      </div>

      <div class="projects-grid">
        ${
          projects.length === 0
            ? `<div class="card">No projects assigned yet.</div>`
            : projects
                .map(
                  (p) => `
          <div class="project-card">
            <div class="card-header" style="margin-bottom:0;">
              <div>
                <span class="eyebrow">${TKM.esc(p.category)}</span>
                <h3>${TKM.esc(p.project_name)}</h3>
              </div>
              ${TKM.statusBadge(p.status)}
            </div>
            <p style="font-size:0.88rem;">${TKM.esc(p.description || "No description provided.")}</p>

            <div>
              <div style="display:flex;justify-content:space-between;font-size:0.78rem;font-weight:700;margin-bottom:0.3rem;">
                <span>Completion Progress</span>
                <span>${p.progress_percent}%</span>
              </div>
              <div class="progress-track"><div class="progress-fill" style="width:${p.progress_percent}%"></div></div>
            </div>

            <div class="project-meta-grid">
              <div><span>Assigned Team</span><strong>${TKM.esc(p.assigned_employee_name || "Unassigned")}</strong></div>
              <div><span>Live Link</span><strong>${
                p.live_link
                  ? `<a href="${TKM.esc(p.live_link)}" target="_blank" rel="noopener noreferrer" style="color:var(--color-accent);">Open Project &nearr;</a>`
                  : "Pending Deployment"
              }</strong></div>
              <div><span>Start Date</span><strong>${TKM.esc(p.start_date)}</strong></div>
              <div><span>Expected Completion</span><strong>${TKM.esc(p.expected_completion_date)}</strong></div>
            </div>

            <div>
              <strong style="font-size:0.82rem;display:block;margin-bottom:0.6rem;">Completion Logs (${p.completion_logs.length})</strong>
              ${
                p.completion_logs.length === 0
                  ? `<p style="font-size:0.82rem;color:var(--color-text-muted);">No completion logs recorded yet.</p>`
                  : `<ul class="timeline-list">
                    ${p.completion_logs
                      .map(
                        (log) => `
                      <li class="timeline-item">
                        <div style="display:flex;justify-content:space-between;gap:0.5rem;align-items:center;">
                          <strong style="font-size:0.86rem;">${TKM.esc(log.work_completed)}</strong>
                          ${TKM.statusBadge(log.status)}
                        </div>
                        <p style="font-size:0.82rem;margin:0.2rem 0;">${TKM.esc(log.work_description)}</p>
                        <div style="font-size:0.75rem;color:var(--color-text-muted);">
                          ${TKM.esc(log.completion_date)} &bull; By ${TKM.esc(log.employee_name || "Team")}
                          ${
                            log.project_link
                              ? ` &bull; <a href="${TKM.esc(/^https?:\/\//i.test(log.project_link) ? log.project_link : `https://${log.project_link}`)}" target="_blank" rel="noopener noreferrer" style="color:var(--color-accent);font-weight:600;">Preview Link &nearr;</a>`
                              : ""
                          }
                        </div>
                        ${log.additional_notes ? `<div style="font-size:0.76rem;font-style:italic;margin-top:0.15rem;">Note: ${TKM.esc(log.additional_notes)}</div>` : ""}
                      </li>`
                      )
                      .join("")}
                    </ul>`
              }
            </div>
          </div>`
                )
                .join("")
        }
      </div>
    `;

    TKM.els.contentArea.querySelectorAll("[data-client-scroll]").forEach((card) => {
      card.addEventListener("click", () => {
        const grid = TKM.els.contentArea.querySelector(".projects-grid");
        if (grid) grid.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  function renderQuotations() {
    const { quotations } = cache;
    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header"><h3>Your Quotations</h3></div>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead>
              <tr>
                <th>Quotation #</th>
                <th>Date</th>
                <th>Valid Until</th>
                <th>Grand Total</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                quotations.length === 0
                  ? `<tr><td colspan="6">No quotations found.</td></tr>`
                  : quotations
                      .map(
                        (q) => `
                <tr>
                  <td><strong>${TKM.esc(q.quotation_number)}</strong></td>
                  <td>${TKM.esc(q.quotation_date)}</td>
                  <td>${TKM.esc(q.validity_date)}</td>
                  <td><strong>${TKM.formatINR(q.grand_total)}</strong></td>
                  <td>${TKM.statusBadge(q.status)}</td>
                  <td>
                    <div class="table-actions-inline">
                      <a class="table-icon-btn" href="/api/billing/quotations/${q.id}/download/pdf" target="_blank" data-tooltip="Download PDF" title="Download PDF" aria-label="Download PDF">${TKM.icons.pdf}</a>
                      <a class="table-icon-btn" href="/api/billing/quotations/${q.id}/download/docx" target="_blank" data-tooltip="Download DOCX" title="Download DOCX" aria-label="Download DOCX">${TKM.icons.docx}</a>
                      ${
                        ["Sent", "Viewed"].includes(q.status)
                          ? `<button type="button" class="table-icon-btn" data-q-accept="${q.id}" data-tooltip="Accept" title="Accept" aria-label="Accept">${TKM.icons.check}</button>
                             <button type="button" class="table-icon-btn is-danger" data-q-reject="${q.id}" data-tooltip="Reject" title="Reject" aria-label="Reject">${TKM.icons.close}</button>`
                          : ""
                      }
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

    TKM.els.contentArea.querySelectorAll("[data-q-accept]").forEach((btn) =>
      btn.addEventListener("click", () => respondQuotation(btn.dataset.qAccept, "Accepted"))
    );
    TKM.els.contentArea.querySelectorAll("[data-q-reject]").forEach((btn) =>
      btn.addEventListener("click", () => respondQuotation(btn.dataset.qReject, "Rejected"))
    );
  }

  async function respondQuotation(id, decision) {
    try {
      await TKM.request(`/api/client/quotations/${id}/respond`, {
        method: "POST",
        body: JSON.stringify({ decision })
      });
      TKM.toast(`Quotation ${decision.toLowerCase()}.`);
      await loadData();
    } catch (err) {
      TKM.toast(err.message);
    }
  }

  function renderInvoices() {
    const { invoices } = cache;
    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header"><h3>Pro Forma &amp; Tax Invoices</h3></div>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead>
              <tr>
                <th>Invoice #</th>
                <th>Type</th>
                <th>Date</th>
                <th>Total</th>
                <th>Paid</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                invoices.length === 0
                  ? `<tr><td colspan="7">No invoices generated yet.</td></tr>`
                  : invoices
                      .map(
                        (inv) => `
                <tr>
                  <td><strong>${TKM.esc(inv.invoice_number)}</strong></td>
                  <td><span class="badge badge-gray">${TKM.esc(inv.invoice_type)}</span></td>
                  <td>${TKM.esc(inv.invoice_date)}</td>
                  <td><strong>${TKM.formatINR(inv.grand_total)}</strong></td>
                  <td>${TKM.formatINR(inv.paid_amount)}</td>
                  <td>${TKM.statusBadge(inv.status)}</td>
                  <td>
                    <div class="table-actions-inline">
                      <a class="table-icon-btn" href="/api/billing/invoices/${inv.id}/download/pdf" target="_blank" data-tooltip="Download PDF" title="Download PDF" aria-label="Download PDF">${TKM.icons.pdf}</a>
                      <a class="table-icon-btn" href="/api/billing/invoices/${inv.id}/download/docx" target="_blank" data-tooltip="Download DOCX" title="Download DOCX" aria-label="Download DOCX">${TKM.icons.docx}</a>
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

    TKM.els.contentArea.querySelectorAll("[data-client-scroll]").forEach((card) => {
      card.addEventListener("click", () => {
        const grid = TKM.els.contentArea.querySelector(".projects-grid");
        if (grid) grid.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  window.TKM_CLIENT = {
    mount() {
      activeTab = "projects";
      TKM.state.onLiveRefresh = loadData;
      loadData();
    }
  };
})();
