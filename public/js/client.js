(() => {
  "use strict";

  const TABS = [
    { id: "projects", label: "Projects & Completion Logs" },
    { id: "quotations", label: "Quotations" },
    { id: "invoices", label: "Invoices" }
  ];

  let activeTab = "projects";
  let showAllClientQuotations = false;
  let cache = null;
  let loadSeq = 0;

  async function loadData() {
    const seq = ++loadSeq;
    const next = await TKM.request("/api/client/dashboard");
    if (seq !== loadSeq) return;
    cache = next;
    TKM.preserveScroll(renderCurrent);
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
    const { client, assignedMembers = [], projects } = cache;
    const completed = projects.filter((p) => p.status === "Completed").length;

    const membersByDept = new Map();
    for (const m of assignedMembers) {
      const dept = String(m.department || "General").trim() || "General";
      if (!membersByDept.has(dept)) membersByDept.set(dept, []);
      membersByDept.get(dept).push(m);
    }

    TKM.els.contentArea.innerHTML = `
      <div class="kpi-grid">
        <button type="button" class="kpi-card is-clickable" data-client-scroll="projects"><span>Client Name</span><strong>${TKM.esc(client.client_name)}</strong></button>
        <button type="button" class="kpi-card is-clickable" data-client-scroll="projects"><span>Client ID</span><strong>${TKM.esc(client.client_code)}</strong></button>
        <button type="button" class="kpi-card is-clickable" data-client-scroll="projects"><span>Total Projects</span><strong>${projects.length}</strong></button>
        <button type="button" class="kpi-card is-accent is-clickable" data-client-scroll="projects"><span>Completed</span><strong>${completed}</strong></button>
      </div>

      <div class="card" style="margin-bottom:1.15rem;">
        <div class="card-header" style="margin-bottom:0.65rem;">
          <h3>Assigned Team Members (${assignedMembers.length})</h3>
        </div>
        ${
          assignedMembers.length === 0
            ? `<p style="font-size:0.86rem;color:var(--color-text-muted);">No team members assigned yet.</p>`
            : `<div style="display:flex;flex-direction:column;gap:0.85rem;">
                ${Array.from(membersByDept.entries())
                  .sort((a, b) => a[0].localeCompare(b[0]))
                  .map(
                    ([dept, members]) => `
                    <div>
                      <div style="font-size:0.75rem;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--color-text-muted);margin-bottom:0.45rem;">${TKM.esc(dept)}</div>
                      <div style="display:flex;flex-wrap:wrap;gap:0.65rem;">
                        ${members
                          .map(
                            (m) => `
                          <div style="display:flex;align-items:center;gap:0.65rem;padding:0.55rem 0.8rem;border:1px solid var(--color-border-light);border-radius:var(--radius-md);background:var(--color-surface-soft,#f8fafc);flex:1 1 210px;min-width:0;max-width:100%;">
                            ${
                              m.photo_url
                                ? `<img src="${TKM.esc(m.photo_url)}" alt="${TKM.esc(m.full_name)}" class="profile-avatar-lg" style="width:42px;height:42px;flex-shrink:0;">`
                                : `<div class="profile-avatar-lg" style="width:42px;height:42px;font-size:0.85rem;flex-shrink:0;">${TKM.esc((m.full_name || "TM").slice(0, 2).toUpperCase())}</div>`
                            }
                            <div style="min-width:0;">
                              <strong style="display:block;font-size:0.88rem;color:var(--color-text-main);">${TKM.esc(m.full_name)}</strong>
                              <small style="display:block;font-size:0.75rem;color:var(--color-text-muted);">${TKM.esc(m.designation || "Team Member")} &bull; ${TKM.esc(m.department || dept)}</small>
                            </div>
                          </div>`
                          )
                          .join("")}
                      </div>
                    </div>`
                  )
                  .join("")}
              </div>`
        }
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
                        <div style="display:flex;justify-content:space-between;gap:0.5rem;align-items:center;flex-wrap:wrap;">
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
                        ${
                          log.asset_video_link || log.asset_photo_url
                            ? `<div style="font-size:0.78rem;margin-top:0.35rem;display:flex;gap:0.75rem;flex-wrap:wrap;align-items:center;">
                                ${log.asset_video_link ? `<a href="${TKM.esc(/^https?:\/\//i.test(log.asset_video_link) ? log.asset_video_link : `https://${log.asset_video_link}`)}" target="_blank" rel="noopener noreferrer" style="color:var(--color-accent);font-weight:600;">Video Asset (Drive) &nearr;</a>` : ""}
                                ${
                                  log.asset_photo_url
                                    ? log.asset_photo_url.startsWith("data:image/")
                                      ? `<a href="${TKM.esc(log.asset_photo_url)}" target="_blank" rel="noopener noreferrer" style="color:var(--color-accent);font-weight:600;">View Photo Asset &nearr;</a>`
                                      : `<a href="${TKM.esc(/^https?:\/\//i.test(log.asset_photo_url) ? log.asset_photo_url : `https://${log.asset_photo_url}`)}" target="_blank" rel="noopener noreferrer" style="color:var(--color-accent);font-weight:600;">Photo Asset &nearr;</a>`
                                    : ""
                                }
                              </div>`
                            : ""
                        }
                      </li>`
                      )
                      .join("")}
                    </ul>`
              }
            </div>

            <div style="border-top:1px solid var(--color-border);padding-top:0.85rem;margin-top:0.5rem;">
              <strong style="font-size:0.84rem;display:block;margin-bottom:0.5rem;">Project Feedback (Comment &amp; Voice Message)</strong>
              <form class="client-feedback-form stack-form" data-fb-project="${p.id}" style="gap:0.55rem;">
                <div class="form-group">
                  <textarea class="cfb-comment" rows="2" placeholder="Write your comment or command about the log updates..."></textarea>
                </div>
                <div style="display:flex;gap:0.5rem;flex-wrap:wrap;align-items:center;">
                  <button type="button" class="btn btn-dark btn-sm cfb-record-btn">Record Voice</button>
                  <button type="button" class="btn btn-sm cfb-clear-voice" hidden>Clear Voice</button>
                  <span class="cfb-voice-status" style="font-size:0.78rem;color:var(--color-text-muted);"></span>
                </div>
                <audio class="cfb-audio-preview" controls hidden style="width:100%;height:34px;"></audio>
                <input type="hidden" class="cfb-voice-data">
                <button type="submit" class="btn btn-primary btn-sm">Send Feedback</button>
              </form>
              ${
                Array.isArray(p.feedback) && p.feedback.length > 0
                  ? `<ul class="timeline-list" style="margin-top:0.75rem;">
                    ${p.feedback
                      .map(
                        (fb) => {
                          const isSeen = Number(fb.seen_by_employee || 0) === 1;
                          return `
                      <li class="timeline-item">
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
                          <div style="font-size:0.72rem;color:var(--color-text-muted);">
                            Sent: ${TKM.esc(TKM.formatLocalTime(fb.created_at))}
                            <span title="${isSeen ? `Seen by team${fb.seen_at ? ` at ${TKM.formatLocalTime(fb.seen_at)}` : ""}` : "Sent (not seen yet)"}" style="margin-left:0.4rem;font-weight:700;font-size:0.82rem;letter-spacing:-0.08em;color:${isSeen ? "#0099FF" : "#98A2B3"};">${isSeen ? "&#10003;&#10003;" : "&#10003;"}</span>
                            ${isSeen && fb.seen_at ? `<span style="margin-left:0.35rem;color:#0099FF;font-weight:600;">Seen: ${TKM.esc(TKM.formatLocalTime(fb.seen_at))}</span>` : ""}
                          </div>
                          ${
                            !isSeen
                              ? `<div style="display:flex;gap:0.35rem;">
                                  ${fb.voice_data ? `<button type="button" class="btn btn-sm" data-del-fb-voice="${fb.id}" style="padding:0.15rem 0.45rem;font-size:0.72rem;">Delete Voice</button>` : ""}
                                  <button type="button" class="btn btn-sm" data-del-fb="${fb.id}" style="padding:0.15rem 0.45rem;font-size:0.72rem;color:#D92D20;">Delete</button>
                                </div>`
                              : ""
                          }
                        </div>
                        ${fb.comment_text ? `<p style="font-size:0.82rem;margin:0.2rem 0;">${TKM.esc(fb.comment_text)}</p>` : ""}
                        ${fb.voice_data ? `<audio controls src="${TKM.esc(fb.voice_data)}" style="margin-top:0.25rem;max-width:100%;height:34px;"></audio>` : ""}
                        ${
                          fb.employee_reply || fb.employee_reply_voice
                            ? `<div style="margin-top:0.4rem;padding:0.45rem 0.65rem;border-radius:6px;background:var(--color-bg-subtle, #f2f4f7);border-left:3px solid #0099FF;font-size:0.8rem;">
                                <strong>${TKM.esc(fb.replied_by_name || "Team")} replied:</strong> ${fb.employee_reply ? TKM.esc(fb.employee_reply) : ""}
                                ${fb.employee_reply_voice ? `<audio controls src="${TKM.esc(fb.employee_reply_voice)}" style="margin-top:0.35rem;max-width:100%;height:34px;display:block;"></audio>` : ""}
                                ${fb.replied_at ? `<div style="font-size:0.68rem;color:var(--color-text-muted);margin-top:0.15rem;">${TKM.esc(TKM.formatLocalTime(fb.replied_at))}</div>` : ""}
                              </div>`
                            : ""
                        }
                      </li>`;
                        }
                      )
                      .join("")}
                    </ul>`
                  : ""
              }
            </div>
          </div>`
                )
                .join("")
        }
      </div>
    `;

    TKM.els.contentArea.querySelectorAll("[data-del-fb-voice]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          await TKM.request(`/api/client/feedback/${btn.dataset.delFbVoice}/voice`, { method: "DELETE" });
          TKM.toast("Voice message deleted.");
          await loadData();
        })
      )
    );

    TKM.els.contentArea.querySelectorAll("[data-del-fb]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          await TKM.request(`/api/client/feedback/${btn.dataset.delFb}`, { method: "DELETE" });
          TKM.toast("Feedback deleted.");
          await loadData();
        })
      )
    );

    TKM.els.contentArea.querySelectorAll(".client-feedback-form").forEach((form) => {
      const projId = Number(form.dataset.fbProject);
      const recordBtn = form.querySelector(".cfb-record-btn");
      const clearBtn = form.querySelector(".cfb-clear-voice");
      const statusEl = form.querySelector(".cfb-voice-status");
      const audioPreview = form.querySelector(".cfb-audio-preview");
      const voiceInput = form.querySelector(".cfb-voice-data");
      let mediaRecorder = null;
      let chunks = [];

      const setVoiceData = (dataUrl, label) => {
        voiceInput.value = dataUrl || "";
        if (dataUrl) {
          audioPreview.src = dataUrl;
          audioPreview.hidden = false;
          clearBtn.hidden = false;
          statusEl.textContent = label || "Voice attached";
        } else {
          audioPreview.src = "";
          audioPreview.hidden = true;
          clearBtn.hidden = true;
          statusEl.textContent = "";
        }
      };

      clearBtn.addEventListener("click", () => setVoiceData("", ""));

      recordBtn.addEventListener("click", async () => {
        if (mediaRecorder && mediaRecorder.state === "recording") {
          mediaRecorder.stop();
          recordBtn.textContent = "Record Voice";
          return;
        }
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          TKM.toast("Voice recording is not supported in this browser. Use Upload Audio instead.");
          return;
        }
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          chunks = [];
          mediaRecorder = new MediaRecorder(stream);
          mediaRecorder.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) chunks.push(ev.data);
          };
          mediaRecorder.onstop = () => {
            stream.getTracks().forEach((t) => t.stop());
            const blob = new Blob(chunks, { type: mediaRecorder.mimeType || "audio/webm" });
            const reader = new FileReader();
            reader.onload = () => setVoiceData(String(reader.result || ""), "Voice message recorded");
            reader.readAsDataURL(blob);
          };
          mediaRecorder.start();
          recordBtn.textContent = "Stop Recording";
          statusEl.textContent = "Recording...";
        } catch (err) {
          TKM.toast(`Microphone error: ${err.message}`);
        }
      });

      form.addEventListener("submit", (e) => {
        e.preventDefault();
        TKM.safeRun(async () => {
          const commentText = form.querySelector(".cfb-comment").value.trim();
          const voiceData = voiceInput.value.trim();
          if (!commentText && !voiceData) {
            TKM.toast("Please enter a comment or record/attach a voice message.");
            return;
          }
          await TKM.request(`/api/client/projects/${projId}/feedback`, {
            method: "POST",
            body: JSON.stringify({ commentText, voiceData })
          });
          TKM.toast("Feedback sent to team!");
          await loadData();
        });
      });
    });

    TKM.els.contentArea.querySelectorAll("[data-wa-inv]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          const inv = invoices.find((x) => x.id === Number(btn.dataset.waInv));
          if (!inv) return;
          const docLabel = inv.invoice_type === "PROFORMA" ? "Pro Forma Invoice" : "Tax Invoice";
          await TKM.sharePdfViaWhatsApp({
            pdfUrl: `/api/billing/invoices/${inv.id}/download/pdf`,
            fileName: `${inv.invoice_number}.pdf`,
            title: `${docLabel} ${inv.invoice_number}`,
            text: `Please find attached ${docLabel} ${inv.invoice_number} for ${TKM.formatINR(inv.grand_total)}.`
          });
        })
      )
    );

    TKM.els.contentArea.querySelectorAll("[data-client-scroll]").forEach((card) => {
      card.addEventListener("click", () => {
        const grid = TKM.els.contentArea.querySelector(".projects-grid");
        if (grid) grid.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  function renderQuotations() {
    const { quotations = [] } = cache;
    const visibleQuotes = showAllClientQuotations ? quotations : quotations.slice(0, 3);
    const hasMoreQuotes = quotations.length > 3;

    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header"><h3>Your <span class="doc-type-quotation">Quotations</span></h3></div>
        <div class="quote-table-desktop">
          <div class="table-wrap task-table-scroll">
            <table class="data-table task-table-single">
              <thead>
                <tr>
                  <th><span class="doc-type-quotation">Quotation #</span></th>
                  <th>Date</th>
                  <th>Valid Until</th>
                  <th>Grand Total</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                ${
                  visibleQuotes.length === 0
                    ? `<tr><td colspan="6">No quotations found.</td></tr>`
                    : visibleQuotes
                        .map(
                          (q) => `
                  <tr>
                    <td><strong class="doc-type-quotation">${TKM.esc(q.quotation_number)}</strong></td>
                    <td>${TKM.esc(q.quotation_date)}</td>
                    <td>${TKM.esc(q.validity_date)}</td>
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

        <div class="quote-cards-mobile">
          ${
            visibleQuotes.length === 0
              ? `<p style="font-size:0.86rem;color:var(--color-text-muted);">No quotations found.</p>`
              : visibleQuotes
                  .map(
                    (q) => `
              <div class="quote-card">
                <div class="quote-card-head">
                  <div class="quote-card-title">
                    <strong class="doc-type-quotation">${TKM.esc(q.quotation_number)}</strong>
                    <small>Issued: ${TKM.esc(q.quotation_date || "—")}</small>
                  </div>
                  ${TKM.statusBadge(q.status)}
                </div>
                <div class="quote-card-grid">
                  <div class="quote-card-field">
                    <span>Valid Until</span>
                    <strong>${TKM.esc(q.validity_date || "—")}</strong>
                  </div>
                  <div class="quote-card-field is-total">
                    <span>Grand Total</span>
                    ${(() => {
                      let pb = null;
                      try { pb = q.plan_b_json ? JSON.parse(q.plan_b_json) : null; } catch { pb = null; }
                      if (pb && pb.enabled) {
                        return `<div><small style="color:#dc2626;font-weight:600;">Plan A:</small> <strong>${TKM.formatINR(q.grand_total)}</strong><br><small style="color:#2563eb;font-weight:600;">Plan B:</small> <strong style="color:#2563eb;">${TKM.formatINR(pb.grandTotal || 0)}</strong></div>`;
                      }
                      return `<strong>${TKM.formatINR(q.grand_total)}</strong>`;
                    })()}
                  </div>
                </div>
                <div class="quote-card-actions">
                  <button type="button" class="table-icon-btn" data-view-q="${q.id}" title="View Quotation" aria-label="View Quotation">${TKM.icons.eye}</button>
                  <button type="button" class="table-icon-btn" data-dl-menu data-pdf-url="/api/billing/quotations/${q.id}/download/pdf" data-docx-url="/api/billing/quotations/${q.id}/download/docx" title="Download" aria-label="Download" aria-haspopup="menu" aria-expanded="false">${TKM.icons.download}</button>
                  <button type="button" class="table-icon-btn is-whatsapp" data-wa-q="${q.id}" title="Share PDF on WhatsApp" aria-label="Share PDF on WhatsApp">${TKM.icons.whatsapp}</button>
                  ${
                    ["Sent", "Viewed"].includes(q.status)
                      ? `<button type="button" class="table-icon-btn" data-q-accept="${q.id}" title="Accept" aria-label="Accept">${TKM.icons.check}</button>
                         <button type="button" class="table-icon-btn is-danger" data-q-reject="${q.id}" title="Reject" aria-label="Reject">${TKM.icons.close}</button>`
                      : ""
                  }
                </div>
              </div>`
                  )
                  .join("")
          }
        </div>
        ${
          hasMoreQuotes
            ? `<div style="margin-top:0.85rem;display:flex;justify-content:center;">
                <button type="button" class="btn btn-outline btn-sm" id="client-toggle-all-quotes-btn">
                  ${showAllClientQuotations ? "Show Top 3 Quotations" : `View All Quotations (${quotations.length})`}
                </button>
              </div>`
            : ""
        }
      </div>
    `;

    const toggleBtn = document.getElementById("client-toggle-all-quotes-btn");
    if (toggleBtn) {
      toggleBtn.addEventListener("click", () => {
        showAllClientQuotations = !showAllClientQuotations;
        renderQuotations();
      });
    }

    TKM.els.contentArea.querySelectorAll("[data-view-q]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const q = quotations.find((x) => x.id === Number(btn.dataset.viewQ));
        if (!q) return;
        let items = [];
        let planB = null;
        let billTo = {};
        try { items = JSON.parse(q.items_json || "[]"); } catch { items = []; }
        try { planB = q.plan_b_json ? JSON.parse(q.plan_b_json) : null; } catch { planB = null; }
        try { billTo = q.bill_to_json ? JSON.parse(q.bill_to_json) : {}; } catch { billTo = {}; }
        const clientAddress = (billTo.address || (cache.client && cache.client.address) || "").trim();
        const clientPhone = (billTo.phone || (cache.client && cache.client.phone) || "").trim();
        const clientEmail = (billTo.email || (cache.client && cache.client.email) || "").trim();
        const hasPlanB = Boolean(planB && planB.enabled && Array.isArray(planB.items) && planB.items.length > 0);
        const renderTbl = (list, color) => `
          <div class="table-wrap" style="margin-bottom:0.7rem;">
            <table class="data-table">
              <thead><tr><th>#</th><th>Service</th><th>Deliverables</th><th>Qty</th><th>Price</th></tr></thead>
              <tbody>${list.map((it, i) => `<tr><td>${i + 1}</td><td><strong>${TKM.esc(it.name || "Service")}</strong></td><td>${TKM.esc(it.deliverables || it.description || "—")}</td><td>${Number(it.qty || 1)}</td><td><strong style="color:${color};">${TKM.formatINR(it.unitPrice || 0)}</strong></td></tr>`).join("")}</tbody>
            </table>
          </div>`;
        TKM.openModal(
          `Quotation — ${q.quotation_number}`,
          `
          <div style="margin-bottom:0.75rem;padding-bottom:0.65rem;border-bottom:1px solid var(--color-border-light);">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:nowrap;">
              <strong class="doc-type-quotation" style="white-space:nowrap;">${TKM.esc(q.quotation_number)}</strong>
              ${TKM.statusBadge(q.status)}
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:nowrap;font-size:0.8rem;color:var(--color-text-muted);margin-top:0.3rem;">
              <span style="white-space:nowrap;">Issued: ${TKM.esc(q.quotation_date || "—")}</span>
              <span style="white-space:nowrap;">Valid: ${TKM.esc(q.validity_date || "—")}</span>
            </div>
          </div>
          <div class="emp-profile-grid" style="margin-bottom:0.85rem;">
            <div class="emp-profile-field"><span>Client / Company</span><strong>${TKM.esc(billTo.companyName || (cache.client && cache.client.company_name) || "—")}</strong></div>
            <div class="emp-profile-field"><span>Contact Name</span><strong>${TKM.esc(billTo.clientName || (cache.client && cache.client.client_name) || "—")}</strong></div>
            <div class="emp-profile-field"><span>Phone</span><strong>${TKM.esc(clientPhone || "—")}</strong></div>
            <div class="emp-profile-field"><span>Email</span><strong>${TKM.esc(clientEmail || "—")}</strong></div>
            <div class="emp-profile-field" style="grid-column:1/-1;"><span>Address</span><strong>${TKM.esc(clientAddress || "—")}</strong></div>
          </div>
          ${hasPlanB ? `<h4 class="doc-type-quotation" style="margin-bottom:0.35rem;">Plan A</h4>` : ""}
          ${renderTbl(items, "#dc2626")}
          <div style="text-align:right;font-size:0.95rem;margin-bottom:0.75rem;">Total: <strong class="doc-type-quotation">${TKM.formatINR(q.grand_total)}</strong></div>
          ${hasPlanB ? `<h4 style="color:#2563eb;margin-bottom:0.35rem;">Plan B</h4>${renderTbl(planB.items, "#2563eb")}<div style="text-align:right;font-size:0.95rem;margin-bottom:0.75rem;">Plan B Total: <strong style="color:#2563eb;">${TKM.formatINR(planB.grandTotal || 0)}</strong></div>` : ""}
          <div class="table-actions-inline" style="margin-top:0.85rem;flex-wrap:nowrap;">
            <button type="button" class="table-icon-btn" data-dl-menu data-pdf-url="/api/billing/quotations/${q.id}/download/pdf" data-docx-url="/api/billing/quotations/${q.id}/download/docx" data-tooltip="Download" title="Download" aria-label="Download" aria-haspopup="menu" aria-expanded="false">${TKM.icons.download}</button>
            <button type="button" class="table-icon-btn is-whatsapp" id="cqp-whatsapp-btn" data-tooltip="Share PDF on WhatsApp" title="Share PDF on WhatsApp" aria-label="Share PDF on WhatsApp">${TKM.icons.whatsapp}</button>
          </div>`,
          { wide: true }
        );
        const cqpWaBtn = document.getElementById("cqp-whatsapp-btn");
        if (cqpWaBtn) {
          cqpWaBtn.addEventListener("click", () =>
            TKM.safeRun(() =>
              TKM.sharePdfViaWhatsApp({
                pdfUrl: `/api/billing/quotations/${q.id}/download/pdf`,
                fileName: `${q.quotation_number}.pdf`,
                title: `Quotation ${q.quotation_number}`,
                text: `Please find attached Quotation ${q.quotation_number} for ${TKM.formatINR(q.grand_total)}.`
              })
            )
          );
        }
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-wa-q]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          const q = quotations.find((x) => x.id === Number(btn.dataset.waQ));
          if (!q) return;
          await TKM.sharePdfViaWhatsApp({
            pdfUrl: `/api/billing/quotations/${q.id}/download/pdf`,
            fileName: `${q.quotation_number}.pdf`,
            title: `Quotation ${q.quotation_number}`,
            text: `Please find attached Quotation ${q.quotation_number} for ${TKM.formatINR(q.grand_total)}.`
          });
        })
      )
    );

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
    const proformaInvoices = invoices.filter((inv) => inv.invoice_type === "PROFORMA");
    const finalInvoices = invoices.filter((inv) => inv.invoice_type !== "PROFORMA");
    const renderRows = (list, emptyLabel) => {
      if (list.length === 0) {
        return `<tr><td colspan="6">${emptyLabel}</td></tr>`;
      }
      return list
        .map((inv) => {
          const isProforma = inv.invoice_type === "PROFORMA";
          return `
                <tr>
                  <td><strong class="${isProforma ? "doc-type-proforma" : "doc-type-invoice"}">${TKM.esc(inv.invoice_number)}</strong></td>
                  <td>${TKM.esc(inv.invoice_date)}</td>
                  <td><strong>${TKM.formatINR(inv.grand_total)}</strong></td>
                  <td>${TKM.formatINR(inv.paid_amount)}</td>
                  <td>${TKM.statusBadge(inv.status)}</td>
                  <td>
                    <div class="table-actions-inline">
                      <button type="button" class="table-icon-btn" data-view-inv="${inv.id}" data-tooltip="View ${isProforma ? "Pro Forma Invoice" : "Invoice"}" title="View ${isProforma ? "Pro Forma Invoice" : "Invoice"}" aria-label="View ${isProforma ? "Pro Forma Invoice" : "Invoice"}">${TKM.icons.eye}</button>
                      <button type="button" class="table-icon-btn" data-dl-menu data-pdf-url="/api/billing/invoices/${inv.id}/download/pdf" data-docx-url="/api/billing/invoices/${inv.id}/download/docx" data-tooltip="Download" title="Download" aria-label="Download" aria-haspopup="menu" aria-expanded="false">${TKM.icons.download}</button>
                      <button type="button" class="table-icon-btn is-whatsapp" data-wa-inv="${inv.id}" data-tooltip="Share PDF on WhatsApp" title="Share PDF on WhatsApp" aria-label="Share PDF on WhatsApp">${TKM.icons.whatsapp}</button>
                    </div>
                  </td>
                </tr>`;
        })
        .join("");
    };

    const renderCards = (list, emptyLabel) => {
      if (list.length === 0) {
        return `<p style="font-size:0.86rem;color:var(--color-text-muted);">${emptyLabel}</p>`;
      }
      return list
        .map((inv) => {
          const isProforma = inv.invoice_type === "PROFORMA";
          return `
            <div class="quote-card">
              <div class="quote-card-head">
                <div class="quote-card-title">
                  <strong class="${isProforma ? "doc-type-proforma" : "doc-type-invoice"}">${TKM.esc(inv.invoice_number)}</strong>
                  <small>${TKM.esc(inv.invoice_date || "—")}</small>
                </div>
                ${TKM.statusBadge(inv.status)}
              </div>
              <div class="quote-card-grid">
                <div class="quote-card-field">
                  <span>Paid</span>
                  <strong>${TKM.formatINR(inv.paid_amount)}</strong>
                </div>
                <div class="quote-card-field is-total">
                  <span>Total</span>
                  <strong>${TKM.formatINR(inv.grand_total)}</strong>
                </div>
              </div>
              <div class="quote-card-actions">
                <button type="button" class="table-icon-btn" data-view-inv="${inv.id}" title="View ${isProforma ? "Pro Forma Invoice" : "Invoice"}" aria-label="View ${isProforma ? "Pro Forma Invoice" : "Invoice"}">${TKM.icons.eye}</button>
                <button type="button" class="table-icon-btn" data-dl-menu data-pdf-url="/api/billing/invoices/${inv.id}/download/pdf" data-docx-url="/api/billing/invoices/${inv.id}/download/docx" title="Download" aria-label="Download" aria-haspopup="menu" aria-expanded="false">${TKM.icons.download}</button>
                <button type="button" class="table-icon-btn is-whatsapp" data-wa-inv="${inv.id}" title="Share PDF on WhatsApp" aria-label="Share PDF on WhatsApp">${TKM.icons.whatsapp}</button>
              </div>
            </div>`;
        })
        .join("");
    };

    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header"><h3><span class="doc-type-proforma">Pro Forma Invoices</span> (${proformaInvoices.length})</h3></div>
        <div class="quote-table-desktop">
          <div class="table-wrap task-table-scroll">
            <table class="data-table task-table-single">
              <thead>
                <tr>
                  <th>Pro Forma #</th>
                  <th>Date</th>
                  <th>Total</th>
                  <th>Paid</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>${renderRows(proformaInvoices, "No pro forma invoices generated yet.")}</tbody>
            </table>
          </div>
        </div>
        <div class="quote-cards-mobile">${renderCards(proformaInvoices, "No pro forma invoices generated yet.")}</div>
      </div>

      <div class="card">
        <div class="card-header"><h3><span class="doc-type-invoice">Invoices</span> (${finalInvoices.length})</h3></div>
        <div class="quote-table-desktop">
          <div class="table-wrap task-table-scroll">
            <table class="data-table task-table-single">
              <thead>
                <tr>
                  <th>Invoice #</th>
                  <th>Date</th>
                  <th>Total</th>
                  <th>Paid</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>${renderRows(finalInvoices, "No final invoices generated yet.")}</tbody>
            </table>
          </div>
        </div>
        <div class="quote-cards-mobile">${renderCards(finalInvoices, "No final invoices generated yet.")}</div>
      </div>
    `;

    const openInvoicePreviewModal = (inv) => {
      const safeParse = (val, fallback) => {
        try { return val ? JSON.parse(val) : fallback; } catch { return fallback; }
      };
      const isProforma = inv.invoice_type === "PROFORMA";
      const docLabel = isProforma ? "Pro Forma Invoice" : "Invoice";
      const accentClass = isProforma ? "doc-type-proforma" : "doc-type-invoice";
      const badgeClass = isProforma ? "doc-badge-proforma" : "doc-badge-invoice";
      const accentColor = isProforma ? "#d97706" : "#067647";
      const items = safeParse(inv.items_json, []);
      const termsList = safeParse(inv.terms_json, []);
      const bank = safeParse(inv.bank_details_json, null);
      const paidAmt = Number(inv.paid_amount || 0);
      const remainingAmt = Math.max(0, +(Number(inv.grand_total || 0) - paidAmt).toFixed(2));
      const cgstAmt = Number(inv.cgst_amount || 0);
      const sgstAmt = Number(inv.sgst_amount || 0);
      const gstAmt = Number(inv.gst_amount || 0);
      const taxAmt = Number(inv.tax_amount || 0);

      TKM.openModal(
        `${docLabel} — ${inv.invoice_number}`,
        `
        <div style="margin-bottom:0.85rem;padding-bottom:0.75rem;border-bottom:1px solid var(--color-border-light);">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:0.45rem;min-width:0;flex-wrap:wrap;">
              <strong class="${accentClass}" style="font-size:1.05rem;">${TKM.esc(inv.invoice_number)}</strong>
              <span class="badge ${badgeClass}">${isProforma ? "PROFORMA INVOICE" : "INVOICE"}</span>
            </div>
            ${TKM.statusBadge(inv.status)}
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;font-size:0.8rem;color:var(--color-text-muted);margin-top:0.35rem;">
            <span>Issued: ${TKM.esc(inv.invoice_date || "—")}</span>
            <span>Due: ${TKM.esc(inv.due_date || "—")}</span>
            ${inv.hsn_code ? `<span>HSN: ${TKM.esc(inv.hsn_code)}</span>` : ""}
          </div>
        </div>
        <div class="table-wrap" style="margin-bottom:0.75rem;">
          <table class="data-table">
            <thead><tr><th>#</th><th>Service</th><th>Deliverables</th><th>Qty</th><th>Price</th></tr></thead>
            <tbody>
              ${items.map((it, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td><strong>${TKM.esc(it.name || "Service")}</strong></td>
                  <td>${TKM.esc(it.deliverables || it.description || "—")}</td>
                  <td>${Number(it.qty || 1)}</td>
                  <td><strong style="color:${accentColor};">${TKM.formatINR(it.unitPrice || 0)}</strong></td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>
        <div style="margin-left:auto;max-width:300px;display:flex;flex-direction:column;gap:0.2rem;font-size:0.9rem;margin-bottom:0.85rem;">
          <div style="display:flex;justify-content:space-between;gap:1rem;"><span>Subtotal</span><strong>${TKM.formatINR(inv.subtotal)}</strong></div>
          ${cgstAmt > 0 ? `<div style="display:flex;justify-content:space-between;gap:1rem;"><span>CGST (${Number(inv.cgst_rate || 0)}%)</span><strong>${TKM.formatINR(cgstAmt)}</strong></div>` : ""}
          ${sgstAmt > 0 ? `<div style="display:flex;justify-content:space-between;gap:1rem;"><span>SGST (${Number(inv.sgst_rate || 0)}%)</span><strong>${TKM.formatINR(sgstAmt)}</strong></div>` : ""}
          ${gstAmt > 0 ? `<div style="display:flex;justify-content:space-between;gap:1rem;"><span>GST (${Number(inv.gst_rate || 0)}%)</span><strong>${TKM.formatINR(gstAmt)}</strong></div>` : ""}
          ${cgstAmt === 0 && sgstAmt === 0 && gstAmt === 0 && taxAmt > 0 ? `<div style="display:flex;justify-content:space-between;gap:1rem;"><span>GST (${Number(inv.tax_rate || 0)}%)</span><strong>${TKM.formatINR(taxAmt)}</strong></div>` : ""}
          ${Number(inv.discount || 0) > 0 ? `<div style="display:flex;justify-content:space-between;gap:1rem;"><span>Discount</span><strong>- ${TKM.formatINR(inv.discount)}</strong></div>` : ""}
          <div style="display:flex;justify-content:space-between;gap:1rem;"><span>Total</span><strong class="${accentClass}">${TKM.formatINR(inv.grand_total)}</strong></div>
          <div style="display:flex;justify-content:space-between;gap:1rem;"><span>Paid Amount</span><strong style="color:#067647;">${TKM.formatINR(paidAmt)}</strong></div>
          <div style="display:flex;justify-content:space-between;gap:1rem;"><span>Remaining Amount</span><strong style="color:${remainingAmt > 0 ? "#d92d20" : "#067647"};">${TKM.formatINR(remainingAmt)}</strong></div>
        </div>
        ${Array.isArray(termsList) && termsList.length > 0 ? `<div style="margin-top:0.6rem;"><strong>Terms &amp; Conditions</strong><ol style="padding-left:1.2rem;font-size:0.84rem;color:var(--color-text-muted);margin-top:0.25rem;">${termsList.map((t) => `<li>${TKM.esc(t)}</li>`).join("")}</ol></div>` : ""}
        ${bank && (bank.accountName || bank.accountNo || bank.bankName || bank.ifsc) ? `<div style="margin-top:0.65rem;font-size:0.84rem;color:var(--color-text-muted);"><strong>Bank Details</strong><div>${[bank.accountName && `Account: ${TKM.esc(bank.accountName)}`, bank.accountNo && `A/C No: ${TKM.esc(bank.accountNo)}`, bank.bankName && `Bank: ${TKM.esc(bank.bankName)}`, bank.ifsc && `IFSC: ${TKM.esc(bank.ifsc)}`].filter(Boolean).join(" • ")}</div></div>` : ""}
        <div class="table-actions-inline" style="margin-top:1rem;flex-wrap:wrap;">
          <button type="button" class="table-icon-btn" data-dl-menu data-pdf-url="/api/billing/invoices/${inv.id}/download/pdf" data-docx-url="/api/billing/invoices/${inv.id}/download/docx" data-tooltip="Download" title="Download" aria-label="Download" aria-haspopup="menu" aria-expanded="false">${TKM.icons.download}</button>
          <button type="button" class="table-icon-btn is-whatsapp" id="cip-whatsapp-btn" data-tooltip="Share PDF on WhatsApp" title="Share PDF on WhatsApp" aria-label="Share PDF on WhatsApp">${TKM.icons.whatsapp}</button>
        </div>`,
        { wide: true }
      );
      const cipWaBtn = document.getElementById("cip-whatsapp-btn");
      if (cipWaBtn) {
        cipWaBtn.addEventListener("click", () =>
          TKM.safeRun(() =>
            TKM.sharePdfViaWhatsApp({
              pdfUrl: `/api/billing/invoices/${inv.id}/download/pdf`,
              fileName: `${inv.invoice_number}.pdf`,
              title: `${docLabel} ${inv.invoice_number}`,
              text: `Please find attached ${docLabel} ${inv.invoice_number} for ${TKM.formatINR(inv.grand_total)}.`
            })
          )
        );
      }
    };

    TKM.els.contentArea.querySelectorAll("[data-view-inv]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const inv = invoices.find((x) => x.id === Number(btn.dataset.viewInv));
        if (inv) openInvoicePreviewModal(inv);
      })
    );

    TKM.els.contentArea.querySelectorAll("[data-wa-inv]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          const inv = invoices.find((x) => x.id === Number(btn.dataset.waInv));
          if (!inv) return;
          const docLabel = inv.invoice_type === "PROFORMA" ? "Pro Forma Invoice" : "Tax Invoice";
          await TKM.sharePdfViaWhatsApp({
            pdfUrl: `/api/billing/invoices/${inv.id}/download/pdf`,
            fileName: `${inv.invoice_number}.pdf`,
            title: `${docLabel} ${inv.invoice_number}`,
            text: `Please find attached ${docLabel} ${inv.invoice_number} for ${TKM.formatINR(inv.grand_total)}.`
          });
        })
      )
    );

    TKM.els.contentArea.querySelectorAll("[data-client-scroll]").forEach((card) => {
      card.addEventListener("click", () => {
        const grid = TKM.els.contentArea.querySelector(".projects-grid");
        if (grid) grid.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  window.TKM_CLIENT = {
    mount() {
      activeTab = TKM.restoreTab(TABS, "projects");
      TKM.state.onLiveRefresh = loadData;
      try {
        const uid = TKM.state.user ? TKM.state.user.id : "0";
        const raw = localStorage.getItem(`tkm_client_cache_${uid}`);
        if (raw) {
          cache = JSON.parse(raw);
          renderCurrent();
        }
      } catch {
        // Ignore cache parse errors
      }
      loadData().then(() => {
        try {
          const uid = TKM.state.user ? TKM.state.user.id : "0";
          if (cache) localStorage.setItem(`tkm_client_cache_${uid}`, JSON.stringify(cache));
        } catch {
          // Ignore storage errors
        }
      });
    }
  };
})();
