(() => {
  "use strict";

  const TKM_CACHE_VERSION = "2026-12-15-v2";
  try {
    if (localStorage.getItem("tkm_cache_v") !== TKM_CACHE_VERSION) {
      localStorage.removeItem("tkm_ui_font");
      localStorage.setItem("tkm_cache_v", TKM_CACHE_VERSION);
      if ("caches" in window) {
        window.caches.keys().then((keys) => keys.forEach((k) => window.caches.delete(k))).catch(() => {});
      }
    }
  } catch {
    // Ignore storage errors
  }

  const ROLE_HOME = {
    ADMIN: "/admin",
    EMPLOYEE: "/employee",
    CLIENT: "/client"
  };

  const FONT_MAP = {
    Figtree: "'Figtree', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    Poppins: "'Poppins', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    Inter: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
  };

  function applyFont(fontName) {
    const resolved = FONT_MAP[fontName] ? fontName : "Inter";
    document.documentElement.style.setProperty("--font-family-primary", FONT_MAP[resolved]);
    try {
      localStorage.setItem("tkm_ui_font", resolved);
    } catch {
      // Ignore storage errors
    }
    document.querySelectorAll(".font-option-btn").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.font === resolved);
    });
    return resolved;
  }

  try {
    const cachedFont = localStorage.getItem("tkm_ui_font");
    if (cachedFont && FONT_MAP[cachedFont]) {
      applyFont(cachedFont);
    }
  } catch {
    // Ignore storage errors
  }

  async function syncUiFont() {
    try {
      const data = await request("/api/settings/ui");
      if (data && data.fontFamily) {
        applyFont(data.fontFamily);
      }
    } catch {
      // Ignore transient errors
    }
  }

  const state = {
    user: null,
    activeTab: "",
    sse: null,
    onLiveRefresh: null
  };

  function getEls() {
    return {
      appShell: document.getElementById("app-shell"),
      sidebar: document.getElementById("sidebar"),
      sidebarNav: document.getElementById("sidebar-nav"),
      sidebarRole: document.getElementById("sidebar-role-badge"),
      userAvatar: document.getElementById("user-avatar"),
      userName: document.getElementById("user-name"),
      userSub: document.getElementById("user-sub"),
      topbarTitle: document.getElementById("topbar-title"),
      contentArea: document.getElementById("content-area"),
      liveText: document.getElementById("live-status-text"),
      notifBtn: document.getElementById("notif-btn"),
      notifBadge: document.getElementById("notif-badge"),
      notifDropdown: document.getElementById("notif-dropdown"),
      notifList: document.getElementById("notif-list"),
      markAllReadBtn: document.getElementById("mark-all-read-btn"),
      modal: document.getElementById("app-modal"),
      modalTitle: document.getElementById("modal-title"),
      modalBody: document.getElementById("modal-body"),
      modalCloseBtn: document.getElementById("modal-close-btn"),
      toast: document.getElementById("toast")
    };
  }

  const els = new Proxy(
    {},
    {
      get(_, prop) {
        return getEls()[prop];
      }
    }
  );

  function clearLegacyStoredToken() {
    try {
      localStorage.removeItem("tkm_token");
    } catch {
      // Ignore storage errors
    }
  }
  clearLegacyStoredToken();

  let mutatingCount = 0;

  async function request(url, options = {}, attempt = 1) {
    const method = String(options.method || "GET").toUpperCase();
    const isMutation = ["POST", "PUT", "PATCH", "DELETE"].includes(method);
    if (isMutation) mutatingCount += 1;
    try {
      const res = await fetch(url, {
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          ...(options.headers || {})
        },
        ...options
      });
      const data = await res.json().catch(() => ({}));
      // Someone else saved at the same moment and nothing was stored, so send it again.
      if (res.status === 409 && data.retry && attempt < 4) {
        return await request(url, options, attempt + 1);
      }
      if (!res.ok) {
        if (
          res.status === 401 &&
          state.user &&
          !String(url).includes("/api/auth/login") &&
          !String(url).includes("/api/auth/me")
        ) {
          clearLegacyStoredToken();
          setTimeout(() => window.location.replace("/"), 400);
        }
        const err = new Error(data.error || `Request failed (${res.status})`);
        err.data = data;
        throw err;
      }
      return data;
    } finally {
      if (isMutation) mutatingCount = Math.max(0, mutatingCount - 1);
    }
  }

  function esc(val) {
    return String(val ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatINR(num) {
    return `₹${Number(num || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  // Right-aligned totals block; amounts share one edge with the price column above.
  function renderTotals(rows) {
    return `<div class="doc-totals">${rows
      .map(
        (r) =>
          `<div class="doc-totals-row ${r.bold ? "is-total" : ""}"${r.color ? ` style="color:${r.color};"` : ""}><span>${esc(r.label)}</span><strong>${r.negative ? "- " : ""}${formatINR(r.amount)}</strong></div>`
      )
      .join("")}</div>`;
  }

  // Item table shared by every quotation and invoice preview.
  function renderDocItems(list, color) {
    const hasHsn = list.some((it) => it.hsn);
    return `
      <div class="table-wrap" style="margin-bottom:0.75rem;">
        <table class="data-table doc-items-table">
          <thead><tr><th>#</th><th>Service</th><th>Deliverables</th>${hasHsn ? "<th>HSN/SAC</th>" : ""}<th>Qty</th><th>Rate</th><th>Amount</th></tr></thead>
          <tbody>${list
            .map((it, i) => {
              const qty = Number(it.qty || 1);
              const rate = Number(it.unitPrice || 0);
              return `<tr><td>${i + 1}</td><td><strong>${esc(it.name || "Service")}</strong></td><td>${esc(it.deliverables || it.description || "—")}</td>${hasHsn ? `<td>${esc(it.hsn || "—")}</td>` : ""}<td>${qty}</td><td>${formatINR(rate)}</td><td><strong style="color:${color};">${formatINR(qty * rate)}</strong></td></tr>`;
            })
            .join("")}</tbody>
        </table>
      </div>`;
  }

  // Address and state printed on a document. A fixed copy never uses the client's current address.
  function billToAddress(billTo, fallback) {
    const address = String(billTo.address || (billTo.fixed ? "" : fallback) || "").trim();
    return [address, String(billTo.state || "").trim()].filter(Boolean).join(", ");
  }

  function gstLabel(rec) {
    const stateOf = (raw) => {
      try {
        return String((JSON.parse(raw || "{}") || {}).state || "").trim().toLowerCase();
      } catch {
        return "";
      }
    };
    const from = stateOf(rec.from_address_json);
    const to = stateOf(rec.bill_to_json);
    return from && to && from !== to ? "IGST" : "GST";
  }

  // Summary rows for a quotation or invoice record, in the same order as its PDF.
  function documentTotalRows(rec, { prefix = "", totalColor = "", withPaid = false } = {}) {
    const n = (v) => Number(v || 0);
    const rows = [{ label: `${prefix}Subtotal`, amount: rec.subtotal }];
    if (n(rec.discount) > 0) rows.push({ label: "Discount", amount: rec.discount, negative: true });
    if (n(rec.cgst_amount) > 0) rows.push({ label: `CGST (${n(rec.cgst_rate)}%)`, amount: rec.cgst_amount });
    if (n(rec.sgst_amount) > 0) rows.push({ label: `SGST (${n(rec.sgst_rate)}%)`, amount: rec.sgst_amount });
    if (n(rec.gst_amount) > 0) rows.push({ label: `${gstLabel(rec)} (${n(rec.gst_rate)}%)`, amount: rec.gst_amount });
    if (rows.every((r) => !/GST/.test(r.label)) && n(rec.tax_amount) > 0) {
      rows.push({ label: `${gstLabel(rec)} (${n(rec.tax_rate)}%)`, amount: rec.tax_amount });
    }
    rows.push({ label: `${prefix}Total Price`, amount: rec.grand_total, bold: true, color: totalColor });
    if (withPaid) {
      const remaining = Math.max(0, +(n(rec.grand_total) - n(rec.paid_amount)).toFixed(2));
      rows.push(
        { label: "Paid Amount", amount: rec.paid_amount, color: "#067647" },
        { label: "Remaining Amount", amount: remaining, bold: true, color: remaining > 0 ? "#d92d20" : "#067647" }
      );
    }
    return rows;
  }

  function planBTotalRows(planB, rec = {}) {
    return documentTotalRows(
      {
        from_address_json: rec.from_address_json,
        bill_to_json: rec.bill_to_json,
        subtotal: planB.subtotal,
        discount: planB.discount,
        cgst_rate: planB.cgstRate,
        cgst_amount: planB.cgstAmount,
        sgst_rate: planB.sgstRate,
        sgst_amount: planB.sgstAmount,
        gst_rate: planB.gstRate,
        gst_amount: planB.gstAmount,
        tax_rate: planB.taxRate,
        tax_amount: planB.taxAmount,
        grand_total: planB.grandTotal
      },
      { prefix: "Plan B ", totalColor: "#2563eb" }
    );
  }

  // Scrolling over a focused number field must scroll the page, not change the value.
  document.addEventListener(
    "wheel",
    () => {
      const el = document.activeElement;
      if (el && el.type === "number") el.blur();
    },
    { passive: true }
  );

  function formatLocalTime(ts) {
    if (!ts) return "";
    const raw = String(ts).trim();
    const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(raw)
      ? `${raw.replace(" ", "T")}Z`
      : raw;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return raw;
    return d.toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true
    });
  }

  function statusBadge(status) {
    const s = String(status || "");
    if (["Completed", "Paid", "Accepted", "Won"].includes(s)) return `<span class="badge badge-green">${esc(s)}</span>`;
    if (["In Progress", "Active", "Sent", "Partially Paid", "New Lead"].includes(s)) return `<span class="badge badge-red">${esc(s)}</span>`;
    if (["Under Review", "Client Review", "Viewed", "Pending Payment", "Contacted", "Qualified", "Quotation Sent"].includes(s)) return `<span class="badge badge-amber">${esc(s)}</span>`;
    if (["Cancelled", "Rejected", "Overdue", "Expired", "Lost"].includes(s)) return `<span class="badge badge-dark">${esc(s)}</span>`;
    return `<span class="badge badge-gray">${esc(s)}</span>`;
  }

  function renderSocialIcons(links) {
    if (!links || typeof links !== "object") return "—";
    const defs = [
      {
        key: "linkedin",
        label: "LinkedIn",
        svg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14m-.5 15.5v-5.3a3.26 3.26 0 0 0-3.26-3.26c-.85 0-1.84.52-2.28 1.3v-1.11h-2.79v8.37h2.79v-4.93c0-.77.62-1.4 1.39-1.4a1.4 1.4 0 0 1 1.4 1.4v4.93h2.75M6.88 8.56a1.68 1.68 0 0 0 1.68-1.68c0-.93-.75-1.69-1.68-1.69a1.69 1.69 0 0 0-1.69 1.69c0 .93.76 1.68 1.69 1.68m1.39 9.94v-8.37H5.5v8.37h2.77z"/></svg>`
      },
      {
        key: "instagram",
        label: "Instagram",
        svg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="5" ry="5"></rect><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"></path><line x1="17.5" y1="6.5" x2="17.51" y2="6.5"></line></svg>`
      },
      {
        key: "facebook",
        label: "Facebook",
        svg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M14 13.5h2.5l1-4H14v-2c0-1.03 0-2 2-2h1.5V2.14c-.326-.043-1.557-.14-2.857-.14C11.928 2 10 3.657 10 6.7v2.8H7v4h3V22h4v-8.5z"/></svg>`
      },
      {
        key: "threads",
        label: "Threads",
        svg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12.186 24h-.007c-3.581-.024-6.334-1.205-8.184-3.509C2.35 18.44 1.5 15.586 1.472 12.01v-.017c.03-3.579.879-6.43 2.525-8.482C5.845 1.205 8.6.024 12.18 0h.014c2.746.02 5.043.725 6.826 2.098 1.677 1.29 2.858 3.13 3.509 5.467l-2.04.569c-1.104-3.96-3.898-5.984-8.304-6.015-2.91.022-5.11.936-6.54 2.717C4.307 6.504 3.616 8.914 3.589 12c.027 3.086.718 5.496 2.057 7.164 1.43 1.783 3.631 2.698 6.54 2.717 2.623-.02 4.358-.631 5.8-2.045 1.647-1.613 1.618-3.593 1.09-4.798-.31-.71-.873-1.3-1.634-1.75-.192 1.352-.622 2.446-1.284 3.272-.886 1.102-2.14 1.704-3.73 1.79-1.202.065-2.361-.218-3.259-.801-1.063-.689-1.685-1.74-1.752-2.964-.065-1.19.408-2.285 1.33-3.082.88-.76 2.119-1.207 3.583-1.291a13.853 13.853 0 0 1 3.02.142c-.126-.742-.375-1.332-.75-1.757-.513-.586-1.308-.883-2.359-.89h-.029c-.844 0-1.992.232-2.721 1.32l-1.757-1.182c.98-1.454 2.568-2.256 4.478-2.256h.044c3.194.02 5.097 1.975 5.287 5.388.108.046.216.094.321.142 1.49.7 2.58 1.761 3.154 3.07.797 1.82.871 4.79-1.548 7.158-1.85 1.81-4.094 2.628-7.277 2.65Zm1.003-11.69c-.242 0-.487.007-.739.021-1.836.103-2.98.946-2.916 2.143.067 1.256 1.452 1.839 2.784 1.767 1.224-.065 2.818-.543 3.086-3.71a10.5 10.5 0 0 0-2.215-.221z"/></svg>`
      }
    ];

    const buttons = defs
      .filter((d) => links[d.key] && String(links[d.key]).trim())
      .map(
        (d) =>
          `<a href="${esc(links[d.key].trim())}" class="social-icon-btn" target="_blank" rel="noopener noreferrer" title="${d.label}" aria-label="${d.label}">${d.svg}</a>`
      )
      .join("");

    return buttons ? `<div class="social-links-row">${buttons}</div>` : "—";
  }

  let toastTimer = null;
  function toast(msg) {
    const toastEl = document.getElementById("toast");
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("is-visible"), 2800);
  }

  function getModalDraftKey(form, title) {
    if (!form) return null;
    const formKey = form.id || form.getAttribute("name") || "modal-form";
    const titleKey = String(title || document.getElementById("modal-title")?.textContent || "").trim();
    return `tkm_draft:${formKey}:${titleKey}`;
  }

  function saveModalDraft(form, title) {
    const key = getModalDraftKey(form, title);
    if (!key) return false;
    const data = {};
    let count = 0;
    form.querySelectorAll("input, select, textarea").forEach((el, idx) => {
      if (el.type === "password" || el.type === "file" || el.type === "submit" || el.type === "button") return;
      const fieldKey = el.id || el.name || `idx_${idx}`;
      if (el.type === "checkbox" || el.type === "radio") {
        data[fieldKey] = { checked: el.checked };
      } else {
        data[fieldKey] = { value: el.value };
      }
      count += 1;
    });
    if (count === 0) return false;
    try {
      localStorage.setItem(key, JSON.stringify(data));
      return true;
    } catch {
      return false;
    }
  }

  function clearModalDraft(form, title) {
    const key = getModalDraftKey(form, title);
    if (!key) return;
    try {
      localStorage.removeItem(key);
    } catch {
      // ignore
    }
  }

  function restoreModalDraft(form, title) {
    const key = getModalDraftKey(form, title);
    if (!key) return;
    let raw = null;
    try {
      raw = localStorage.getItem(key);
    } catch {
      return;
    }
    if (!raw) return;
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    if (!data || typeof data !== "object") return;

    let restored = 0;
    form.querySelectorAll("input, select, textarea").forEach((el, idx) => {
      if (el.type === "password" || el.type === "file" || el.type === "submit" || el.type === "button") return;
      const fieldKey = el.id || el.name || `idx_${idx}`;
      if (!(fieldKey in data)) return;
      const saved = data[fieldKey];
      if (el.type === "checkbox" || el.type === "radio") {
        el.checked = Boolean(saved.checked);
      } else if (saved.value !== undefined) {
        el.value = saved.value;
      }
      restored += 1;
    });

    if (restored > 0) {
      form.dataset.dirty = "1";
      const banner = document.createElement("div");
      banner.className = "modal-draft-banner";
      banner.style.cssText =
        "grid-column:1/-1;display:flex;justify-content:space-between;align-items:center;gap:0.5rem;padding:0.45rem 0.75rem;margin-bottom:0.5rem;border-radius:6px;background:rgba(243,58,58,0.08);border:1px solid rgba(243,58,58,0.25);font-size:0.78rem;";
      banner.innerHTML = `<span><strong>Draft restored</strong> from your previous session.</span><button type="button" class="btn btn-sm discard-draft-btn" style="padding:0.18rem 0.55rem;font-size:0.72rem;">Discard Draft</button>`;
      form.prepend(banner);
      banner.querySelector(".discard-draft-btn").addEventListener("click", () => {
        clearModalDraft(form, title);
        banner.remove();
        delete form.dataset.dirty;
        form.reset();
        toast("Draft discarded.");
      });
    }
  }

  function openModal(title, html, opts = {}) {
    document.getElementById("modal-title").textContent = title;
    const modalBody = document.getElementById("modal-body");
    const panel = document.querySelector("#app-modal .modal-panel");
    if (panel) panel.classList.toggle("is-wide", Boolean(opts && opts.wide));
    modalBody.innerHTML = html;
    modalBody.scrollTop = 0;
    document.getElementById("app-modal").hidden = false;
    document.documentElement.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    const form = modalBody.querySelector("form");
    if (form && opts && opts.noDraft) {
      clearModalDraft(form, title);
      form.dataset.noDraft = "1";
      const markDirty = () => {
        form.dataset.dirty = "1";
      };
      form.addEventListener("input", markDirty);
      form.addEventListener("change", markDirty);
    } else if (form) {
      restoreModalDraft(form, title);
      const markDirty = () => {
        form.dataset.dirty = "1";
        saveModalDraft(form, title);
      };
      form.addEventListener("input", markDirty);
      form.addEventListener("change", markDirty);
      form.addEventListener("submit", () => {
        delete form.dataset.dirty;
        if (opts && opts.clearDraftOnSubmit) {
          clearModalDraft(form, title);
        } else {
          saveModalDraft(form, title);
        }
      });
    }
  }

  function closeModal() {
    const modal = document.getElementById("app-modal");
    if (!modal) return;
    const modalBody = document.getElementById("modal-body");
    const form = modalBody ? modalBody.querySelector("form") : null;
    const title = document.getElementById("modal-title")?.textContent || "";
    if (form && form.dataset.dirty === "1" && !form.dataset.noDraft) {
      if (saveModalDraft(form, title)) {
        toast("Saved as draft.");
      }
    }
    modal.hidden = true;
    document.documentElement.style.overflow = "";
    document.body.style.overflow = "";
    const panel = modal.querySelector(".modal-panel");
    if (panel) panel.classList.remove("is-wide");
    if (modalBody) modalBody.innerHTML = "";
  }

  function preserveScroll(fn) {
    const winX = window.scrollX;
    const winY = window.scrollY;
    const contentEl = document.getElementById("content-area");
    const selector = ".table-wrap, .task-table-scroll, .emp-cards-grid, .client-cards-grid";
    const scrollers = contentEl
      ? Array.from(contentEl.querySelectorAll(selector)).map((el) => ({
          top: el.scrollTop,
          left: el.scrollLeft
        }))
      : [];
    fn();
    if (contentEl) {
      Array.from(contentEl.querySelectorAll(selector)).forEach((el, idx) => {
        if (scrollers[idx]) {
          el.scrollTop = scrollers[idx].top;
          el.scrollLeft = scrollers[idx].left;
        }
      });
    }
    window.scrollTo({ left: winX, top: winY, behavior: "instant" });
  }

  async function loadNotifications() {
    try {
      const { notifications, unreadCount } = await request("/api/notifications");
      const badge = document.getElementById("notif-badge");
      const list = document.getElementById("notif-list");
      if (!badge || !list) return;

      const count = Number(unreadCount || 0);
      badge.hidden = false;
      badge.textContent = count > 99 ? "99+" : String(count);
      badge.classList.toggle("is-zero", count === 0);

      list.innerHTML =
        notifications.length === 0
          ? `<div class="notif-item">No notifications yet.</div>`
          : notifications
              .map(
                (n) => `
              <div class="notif-item ${Number(n.is_read) ? "" : "is-unread"}" data-notif-id="${n.id}" data-notif-read="${Number(n.is_read) ? "1" : "0"}" data-notif-category="${esc(n.category || "")}">
                <div class="notif-item-body">
                  <strong>${esc(n.title)}</strong>
                  <span>${esc(n.message)}</span>
                  <time>${esc(n.created_at)} &bull; <em class="notif-status-note">${Number(n.is_read) ? "Read" : "Unread"}</em></time>
                </div>
                <button type="button" class="notif-del-btn" data-del-notif="${n.id}" title="Delete notification" aria-label="Delete notification">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                </button>
              </div>`
              )
              .join("");

      list.querySelectorAll("[data-del-notif]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          safeRun(async () => {
            await request(`/api/notifications/${btn.dataset.delNotif}`, { method: "DELETE" });
            await loadNotifications();
          });
        });
      });

      list.querySelectorAll("[data-notif-id]").forEach((item) => {
        item.addEventListener("click", (e) => {
          if (e.target.closest("[data-del-notif]")) return;
          e.stopPropagation();
          const id = item.dataset.notifId;
          const isRead = item.dataset.notifRead === "1";
          const isLead = item.dataset.notifCategory === "lead" && state.openLeads;
          if (isLead) {
            document.getElementById("notif-dropdown").hidden = true;
            state.openLeads();
          }
          if (isRead) return;
          safeRun(async () => {
            await request(`/api/notifications/${id}/read`, { method: "POST" });
            await loadNotifications();
            if (!isLead) toast("Marked as read.");
          });
        });
      });

      const notifItems = list.querySelectorAll(".notif-item[data-notif-id]");
      if (notifItems.length > 3) {
        let threeHeight = 0;
        for (let i = 0; i < 3; i += 1) {
          threeHeight += notifItems[i].offsetHeight;
        }
        if (threeHeight > 0) list.style.maxHeight = `${threeHeight}px`;
      } else {
        list.style.maxHeight = "";
      }
    } catch {
      // Ignore transient errors
    }
  }

  let pendingLiveRefresh = false;
  let hadDisconnected = false;
  let sseErrorCount = 0;
  let pollTimer = null;

  function isEditingInContentForm() {
    const modal = document.getElementById("app-modal");
    if (modal && !modal.hidden) return true;
    const content = document.getElementById("content-area");
    if (!content) return false;
    if (content.querySelector('form[data-dirty="1"]')) return true;
    const active = document.activeElement;
    if (!active || !content.contains(active)) return false;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName)) return true;
    return active.tagName === "BUTTON" && Boolean(active.closest("form"));
  }

  function triggerLiveRefresh(source = "manual") {
    if (typeof state.onLiveRefresh !== "function") return;
    if (mutatingCount > 0 || isEditingInContentForm()) {
      pendingLiveRefresh = true;
      return;
    }
    pendingLiveRefresh = false;
    state.onLiveRefresh(source);
  }

  function startPollingFallback() {
    if (pollTimer) return;
    const statusEl = document.getElementById("live-status-text");
    if (statusEl) statusEl.textContent = "Live Sync";
    pollTimer = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      loadNotifications();
      triggerLiveRefresh("poll");
    }, 8000);
  }

  function connectSSE() {
    if (state.sse) state.sse.close();
    sseErrorCount = 0;
    const sse = new EventSource("/api/events", { withCredentials: true });

    // Keep periodic polling active even when SSE is connected so serverless/mobile
    // clients always pick up updates made on other instances or while backgrounded.
    startPollingFallback();

    sse.addEventListener("connected", () => {
      sseErrorCount = 0;
      const statusEl = document.getElementById("live-status-text");
      if (statusEl) statusEl.textContent = "Live Sync";
      if (hadDisconnected) {
        hadDisconnected = false;
        triggerLiveRefresh();
      }
    });

    sse.onerror = () => {
      sseErrorCount += 1;
      hadDisconnected = true;
      if (sseErrorCount >= 2) {
        sse.close();
        state.sse = null;
        startPollingFallback();
        return;
      }
      const statusEl = document.getElementById("live-status-text");
      if (statusEl) statusEl.textContent = "Reconnecting...";
    };

    const eventLabels = {
      project_updated: "Project & completion logs updated",
      task_updated: "Task status updated",
      billing_updated: "Quotation / Invoice updated",
      attendance_updated: "Attendance updated",
      performance_updated: "RankPro performance updated",
      client_updated: "Client directory updated",
      employee_updated: "Employee directory updated",
      service_updated: "Services catalog updated",
      lead_updated: "Leads updated"
    };

    sse.addEventListener("notification_added", loadNotifications);

    Object.keys(eventLabels).forEach((ev) => {
      sse.addEventListener(ev, () => {
        loadNotifications();
        triggerLiveRefresh(ev);
        toast(`Live Sync: ${eventLabels[ev]}`);
      });
    });

    sse.addEventListener("ui_settings_updated", (e) => {
      try {
        const payload = JSON.parse(e.data || "{}");
        if (payload.fontFamily) {
          applyFont(payload.fontFamily);
          toast(`Live Sync: Workspace font set to ${payload.fontFamily}`);
          return;
        }
      } catch {
        // Fallback to fetching UI settings
      }
      syncUiFont();
    });

    state.sse = sse;
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.user) {
      loadNotifications();
      triggerLiveRefresh("visibility");
    }
  });

  window.addEventListener("online", () => {
    if (state.user) {
      loadNotifications();
      triggerLiveRefresh("online");
    }
  });

  document.addEventListener("focusout", () => {
    if (pendingLiveRefresh) {
      setTimeout(() => {
        if (pendingLiveRefresh && !isEditingInContentForm()) {
          triggerLiveRefresh();
        }
      }, 120);
    }
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".dropdown-slicer")) {
      document.querySelectorAll(".dropdown-slicer-menu").forEach((m) => (m.hidden = true));
      document.querySelectorAll(".dropdown-slicer-btn").forEach((b) => b.setAttribute("aria-expanded", "false"));
    }
  });

  async function safeRun(fn) {
    try {
      return await fn();
    } catch (err) {
      toast(err && err.message ? err.message : "Operation failed");
    }
  }

  const NAV_ICONS = {
    leads: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="8.5" cy="7" r="4"></circle><line x1="20" y1="8" x2="20" y2="14"></line><line x1="23" y1="11" x2="17" y2="11"></line></svg>`,
    settings: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="6" x2="20" y2="6"></line><line x1="4" y1="12" x2="20" y2="12"></line><line x1="4" y1="18" x2="20" y2="18"></line><circle cx="9" cy="6" r="2"></circle><circle cx="15" cy="12" r="2"></circle><circle cx="8" cy="18" r="2"></circle></svg>`,
    overview: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg>`,
    services: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 17 12 22 22 17"></polyline><polyline points="2 12 12 17 22 12"></polyline></svg>`,
    employees: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>`,
    clients: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 21h18"></path><path d="M5 21V7l8-4v18"></path><path d="M19 21V11l-6-4"></path><path d="M9 9v.01"></path><path d="M9 12v.01"></path><path d="M9 15v.01"></path></svg>`,
    tasks: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 11 12 14 22 4"></polyline><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path></svg>`,
    projects: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>`,
    "completion-logs": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line></svg>`,
    logs: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line></svg>`,
    attendance: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>`,
    leaves: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line><path d="m9 16 2 2 4-4"></path></svg>`,
    buffer: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8h1a4 4 0 0 1 0 8h-1"></path><path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z"></path><line x1="6" y1="1" x2="6" y2="4"></line><line x1="10" y1="1" x2="10" y2="4"></line><line x1="14" y1="1" x2="14" y2="4"></line></svg>`,
    performance: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"></path><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"></path><path d="M4 22h16"></path><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"></path><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"></path><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"></path></svg>`,
    breaks: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8h1a4 4 0 0 1 0 8h-1"></path><path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z"></path><line x1="6" y1="1" x2="6" y2="4"></line><line x1="10" y1="1" x2="10" y2="4"></line><line x1="14" y1="1" x2="14" y2="4"></line></svg>`,
    billing: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2"></rect><line x1="2" y1="10" x2="22" y2="10"></line></svg>`,
    quotations: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line></svg>`,
    invoices: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2"></rect><line x1="2" y1="10" x2="22" y2="10"></line></svg>`,
    profile: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>`
  };

  const navHistory = {
    stack: [],
    index: -1,
    onSelect: null,
    suppressPush: false,
    swipeBound: false
  };

  // The tab trail lives in history.state, which survives a refresh but not a
  // fresh navigation, so signing in again still starts on the default tab.
  function navHistoryState() {
    return {
      tkmTab: navHistory.stack[navHistory.index],
      tkmIdx: navHistory.index,
      tkmStack: navHistory.stack.slice()
    };
  }

  function restoreTab(tabs, defaultId) {
    const st = window.history.state;
    const known = (id) => tabs.some((t) => t.id === id);
    if (!st || !known(st.tkmTab)) return defaultId;
    if (Array.isArray(st.tkmStack) && st.tkmStack.every(known) && st.tkmStack[st.tkmIdx] === st.tkmTab) {
      navHistory.stack = st.tkmStack.slice();
      navHistory.index = st.tkmIdx;
    }
    return st.tkmTab;
  }

  function updateMobileHistoryButtons() {
    const backBtn = document.getElementById("mobile-nav-back");
    const fwdBtn = document.getElementById("mobile-nav-forward");
    if (backBtn) backBtn.disabled = navHistory.index <= 0;
    if (fwdBtn) fwdBtn.disabled = navHistory.index < 0 || navHistory.index >= navHistory.stack.length - 1;
  }

  function playSwipeSlideIn(delta) {
    const content = document.getElementById("content-area");
    if (!content) return;
    content.classList.remove("is-swiping", "is-swipe-settling", "is-slide-in-left", "is-slide-in-right");
    content.style.transform = "";
    content.style.opacity = "";
    void content.offsetWidth;
    content.classList.add(delta < 0 ? "is-slide-in-left" : "is-slide-in-right");
  }

  function navigateHistory(delta) {
    if (!navHistory.onSelect) return;
    const nextIdx = navHistory.index + delta;
    if (nextIdx < 0 || nextIdx >= navHistory.stack.length) return;
    navHistory.index = nextIdx;
    navHistory.suppressPush = true;
    updateMobileHistoryButtons();
    try {
      window.history.replaceState(navHistoryState(), "");
    } catch {
      // Ignore history errors
    }
    navHistory.onSelect(navHistory.stack[nextIdx]);
    if (window.innerWidth <= 900) {
      playSwipeSlideIn(delta);
    }
  }

  function bindMobileSwipeHistory() {
    if (navHistory.swipeBound) return;
    navHistory.swipeBound = true;

    const backBtn = document.getElementById("mobile-nav-back");
    const fwdBtn = document.getElementById("mobile-nav-forward");
    if (backBtn) backBtn.addEventListener("click", () => navigateHistory(-1));
    if (fwdBtn) fwdBtn.addEventListener("click", () => navigateHistory(1));

    window.addEventListener("popstate", (e) => {
      if (!navHistory.onSelect) return;
      const st = e.state;
      if (!st || typeof st.tkmIdx !== "number") return;
      // After a refresh, forward entries can hold a longer trail than the restored one.
      if (navHistory.stack[st.tkmIdx] !== st.tkmTab && Array.isArray(st.tkmStack)) {
        navHistory.stack = st.tkmStack.slice();
      }
      if (st.tkmIdx < 0 || st.tkmIdx >= navHistory.stack.length) return;
      const delta = st.tkmIdx - navHistory.index;
      navHistory.index = st.tkmIdx;
      navHistory.suppressPush = true;
      updateMobileHistoryButtons();
      navHistory.onSelect(navHistory.stack[st.tkmIdx]);
      if (window.innerWidth <= 900 && delta !== 0) {
        playSwipeSlideIn(delta);
      }
    });

    let indicatorEl = null;
    function getIndicator() {
      if (!indicatorEl) {
        indicatorEl = document.createElement("div");
        indicatorEl.className = "tkm-swipe-indicator";
        indicatorEl.setAttribute("aria-hidden", "true");
        document.body.appendChild(indicatorEl);
      }
      return indicatorEl;
    }

    function hideIndicator() {
      if (indicatorEl) {
        indicatorEl.classList.remove("is-visible", "is-left", "is-right");
      }
    }

    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let lastDx = 0;
    let lockAxis = null; // null | "horizontal" | "vertical"
    let activeTouch = false;
    let rafId = 0;

    function resetContentTransform(animate) {
      const content = document.getElementById("content-area");
      if (!content) return;
      content.classList.remove("is-swiping");
      if (animate) {
        content.classList.add("is-swipe-settling");
        content.style.transform = "translate3d(0, 0, 0)";
        content.style.opacity = "1";
        setTimeout(() => {
          content.classList.remove("is-swipe-settling");
          content.style.transform = "";
          content.style.opacity = "";
        }, 210);
      } else {
        content.classList.remove("is-swipe-settling");
        content.style.transform = "";
        content.style.opacity = "";
      }
    }

    document.addEventListener(
      "touchstart",
      (e) => {
        activeTouch = false;
        lockAxis = null;
        lastDx = 0;
        if (!e.touches || e.touches.length !== 1) return;
        if (window.innerWidth > 900) return;
        const modal = document.getElementById("app-modal");
        if (modal && !modal.hidden) return;
        const sidebar = document.getElementById("sidebar");
        if (sidebar && sidebar.classList.contains("is-open")) return;
        const target = e.target;
        if (target && target.closest("input, select, textarea, button:not(.kpi-card), a, [data-dl-menu]")) {
          return;
        }
        const hScroller = target && target.closest(".table-wrap, .task-table-scroll, .perf-bar-chart");
        if (hScroller && hScroller.scrollWidth > hScroller.clientWidth + 1) {
          return;
        }
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        startTime = Date.now();
        activeTouch = true;
      },
      { passive: true }
    );

    document.addEventListener(
      "touchmove",
      (e) => {
        if (!activeTouch || !e.touches || e.touches.length !== 1) return;
        const dx = e.touches[0].clientX - startX;
        const dy = e.touches[0].clientY - startY;

        if (!lockAxis) {
          if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
          if (Math.abs(dy) >= Math.abs(dx) * 0.85) {
            lockAxis = "vertical";
            activeTouch = false;
            return;
          }
          lockAxis = "horizontal";
        }

        if (lockAxis !== "horizontal") return;
        lastDx = dx;

        const canBack = navHistory.index > 0;
        const canForward = navHistory.index >= 0 && navHistory.index < navHistory.stack.length - 1;
        const goingBack = dx > 0;
        const allowed = goingBack ? canBack : canForward;

        if (rafId) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => {
          const content = document.getElementById("content-area");
          if (!content) return;
          content.classList.remove("is-swipe-settling", "is-slide-in-left", "is-slide-in-right");
          content.classList.add("is-swiping");

          const offset = allowed ? Math.max(-110, Math.min(110, dx * 0.55)) : Math.max(-18, Math.min(18, dx * 0.14));
          content.style.transform = `translate3d(${offset}px, 0, 0)`;
          content.style.opacity = allowed ? String(Math.max(0.82, 1 - Math.abs(offset) / 480)) : "1";

          const ind = getIndicator();
          if (allowed && Math.abs(dx) >= 28) {
            ind.className = `tkm-swipe-indicator is-visible ${goingBack ? "is-left" : "is-right"}`;
            ind.innerHTML = goingBack ? "&lsaquo; Back" : "Forward &rsaquo;";
          } else {
            hideIndicator();
          }
        });
      },
      { passive: true }
    );

    function finishSwipe() {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      hideIndicator();
      if (!activeTouch || lockAxis !== "horizontal") {
        activeTouch = false;
        lockAxis = null;
        return;
      }
      activeTouch = false;
      lockAxis = null;

      const dx = lastDx;
      const elapsed = Math.max(1, Date.now() - startTime);
      const velocity = Math.abs(dx) / elapsed;
      const isEdgeLeft = startX <= 36;
      const isEdgeRight = startX >= window.innerWidth - 36;
      const threshold = isEdgeLeft || isEdgeRight ? 50 : 68;
      const triggered = Math.abs(dx) >= threshold || (velocity > 0.45 && Math.abs(dx) >= 35);

      const canBack = navHistory.index > 0;
      const canForward = navHistory.index >= 0 && navHistory.index < navHistory.stack.length - 1;

      if (triggered && dx > 0 && canBack) {
        navigateHistory(-1);
      } else if (triggered && dx < 0 && canForward) {
        navigateHistory(1);
      } else {
        resetContentTransform(true);
      }
    }

    document.addEventListener("touchend", finishSwipe, { passive: true });
    document.addEventListener("touchcancel", () => {
      activeTouch = false;
      lockAxis = null;
      hideIndicator();
      resetContentTransform(true);
    }, { passive: true });
  }

  function renderNav(tabs, activeId, onSelect) {
    state.activeTab = activeId;
    navHistory.onSelect = onSelect;
    bindMobileSwipeHistory();

    if (navHistory.suppressPush) {
      navHistory.suppressPush = false;
    } else if (navHistory.stack.length === 0) {
      navHistory.stack = [activeId];
      navHistory.index = 0;
      try {
        window.history.replaceState(navHistoryState(), "");
      } catch {
        // Ignore history errors
      }
    } else if (navHistory.stack[navHistory.index] !== activeId) {
      navHistory.stack = navHistory.stack.slice(0, navHistory.index + 1);
      navHistory.stack.push(activeId);
      navHistory.index = navHistory.stack.length - 1;
      try {
        window.history.pushState(navHistoryState(), "");
      } catch {
        // Ignore history errors
      }
    }
    updateMobileHistoryButtons();

    const nav = document.getElementById("sidebar-nav");
    const sidebar = document.getElementById("sidebar");
    nav.innerHTML = tabs
      .map((t) => {
        const iconSvg = t.icon || NAV_ICONS[t.id] || NAV_ICONS.overview;
        return `<button type="button" class="nav-item ${t.id === activeId ? "is-active" : ""}" data-tab="${esc(t.id)}">${iconSvg}<span>${esc(t.label)}</span></button>`;
      })
      .join("");

    nav.querySelectorAll(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextId = btn.dataset.tab;
        sidebar.classList.remove("is-open");
        onSelect(nextId);
      });
    });
  }

  async function bootLoginPage() {
    syncUiFont();
    try {
      const { user } = await request("/api/auth/me");
      if (user && ROLE_HOME[user.role]) {
        window.location.replace(ROLE_HOME[user.role]);
        return;
      }
    } catch {
      // Not authenticated yet; stay on login page
    }

    const form = document.getElementById("login-form");
    const identifier = document.getElementById("login-identifier");
    const password = document.getElementById("login-password");
    const errorBox = document.getElementById("login-error");

    document.querySelectorAll(".demo-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        identifier.value = btn.dataset.user;
        password.value = btn.dataset.pass;
        form.requestSubmit();
      });
    });

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      errorBox.hidden = true;
      try {
        const { user } = await request("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({
            identifier: identifier.value,
            password: password.value
          })
        });
        try {
          sessionStorage.setItem("tkm_session_user", JSON.stringify(user));
        } catch {
          // Ignore storage errors
        }
        window.location.replace(ROLE_HOME[user.role] || "/");
      } catch (err) {
        errorBox.textContent = err.message;
        errorBox.hidden = false;
      }
    });
  }

  async function bootRolePage(expectedRole, onReady) {
    let cachedUser = null;
    try {
      const raw = sessionStorage.getItem("tkm_session_user");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.role === expectedRole) {
          cachedUser = parsed;
        }
      }
    } catch {
      cachedUser = null;
    }

    const applyUserShell = (user) => {
      state.user = user;
      const bootLoader = document.getElementById("app-boot-loader");
      if (bootLoader) bootLoader.hidden = true;
      document.getElementById("app-shell").hidden = false;
      const initials = (user.full_name || "TM")
        .split(" ")
        .map((p) => p[0])
        .join("")
        .slice(0, 2)
        .toUpperCase();
      document.getElementById("user-avatar").textContent = initials;
      document.getElementById("user-name").textContent = user.full_name;
      document.getElementById("user-sub").textContent =
        user.role === "EMPLOYEE"
          ? `${user.empId || ""} · ${user.designation || "Employee"}`
          : user.role === "CLIENT"
            ? `${user.clientCode || ""} · ${user.companyName || "Client"}`
            : "Administrator";
    };

    let bootedEarly = false;
    if (cachedUser) {
      applyUserShell(cachedUser);
      bootedEarly = true;
    }

    const mePromise = request("/api/auth/me")
      .then((res) => {
        const user = res.user;
        if (!user || user.role !== expectedRole) {
          try { sessionStorage.removeItem("tkm_session_user"); } catch {}
          window.location.replace(ROLE_HOME[user?.role] || "/");
          return null;
        }
        try { sessionStorage.setItem("tkm_session_user", JSON.stringify(user)); } catch {}
        applyUserShell(user);
        return user;
      })
      .catch(() => {
        try { sessionStorage.removeItem("tkm_session_user"); } catch {}
        clearLegacyStoredToken();
        window.location.replace("/");
        return null;
      });

    if (!bootedEarly) {
      const verifiedUser = await mePromise;
      if (!verifiedUser) return;
    }

    const user = state.user;
    initUserWebPush();

    document.getElementById("logout-btn").addEventListener("click", async () => {
      await request("/api/auth/logout", { method: "POST" }).catch(() => {});
      try { sessionStorage.removeItem("tkm_session_user"); } catch {}
      clearLegacyStoredToken();
      if (state.sse) state.sse.close();
      window.location.replace("/");
    });

    document.getElementById("menu-toggle-btn").addEventListener("click", () => {
      document.getElementById("sidebar").classList.add("is-open");
    });
    document.getElementById("sidebar-close-btn").addEventListener("click", () => {
      document.getElementById("sidebar").classList.remove("is-open");
    });

    document.getElementById("notif-btn").addEventListener("click", () => {
      const dd = document.getElementById("notif-dropdown");
      const fontDd = document.getElementById("font-settings-dropdown");
      if (fontDd) fontDd.hidden = true;
      dd.hidden = !dd.hidden;
    });
    document.getElementById("mark-all-read-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      safeRun(async () => {
        await request("/api/notifications/read-all", { method: "POST" });
        const badge = document.getElementById("notif-badge");
        if (badge) {
          badge.hidden = false;
          badge.textContent = "0";
          badge.classList.add("is-zero");
        }
        document.querySelectorAll("#notif-list .notif-item.is-unread").forEach((el) => {
          el.classList.remove("is-unread");
        });
        await loadNotifications();
        toast("All notifications marked as read.");
      });
    });

    const fontBtn = document.getElementById("font-settings-btn");
    const fontDd = document.getElementById("font-settings-dropdown");
    if (fontBtn && fontDd) {
      fontBtn.addEventListener("click", () => {
        const notifDd = document.getElementById("notif-dropdown");
        if (notifDd) notifDd.hidden = true;
        fontDd.hidden = !fontDd.hidden;
      });

      fontDd.querySelectorAll(".font-option-btn").forEach((btn) => {
        btn.addEventListener("click", () =>
          safeRun(async () => {
            const chosen = btn.dataset.font;
            applyFont(chosen);
            fontDd.hidden = true;
            await request("/api/admin/settings/font", {
              method: "PUT",
              body: JSON.stringify({ fontFamily: chosen })
            });
            toast(`Font changed to ${chosen}`);
          })
        );
      });
    }

    document.addEventListener("click", (e) => {
      if (!e.target.closest(".notif-wrap")) {
        const dd = document.getElementById("notif-dropdown");
        if (dd) dd.hidden = true;
      }
      if (!e.target.closest(".font-gear-wrap")) {
        const fd = document.getElementById("font-settings-dropdown");
        if (fd) fd.hidden = true;
      }
    });

    document.getElementById("modal-close-btn").addEventListener("click", () => {
      const form = document.querySelector("#modal-body form");
      const unsaved = form && form.dataset.noDraft && form.dataset.dirty === "1";
      if (unsaved && !window.confirm("Close without saving your changes?")) return;
      closeModal();
    });
    document.getElementById("app-modal").addEventListener("click", (e) => {
      if (e.target.id === "app-modal" && !document.querySelector("#modal-body form")) {
        closeModal();
      }
    });

    syncUiFont();
    connectSSE();
    loadNotifications();
    enhancePasswordInputs();
    const contentEl = document.getElementById("content-area");
    if (contentEl && !contentEl.dataset.dirtyBound) {
      contentEl.dataset.dirtyBound = "1";
      const markFormDirty = (e) => {
        const f = e.target && e.target.closest ? e.target.closest("form") : null;
        if (f) f.dataset.dirty = "1";
      };
      contentEl.addEventListener("input", markFormDirty);
      contentEl.addEventListener("change", markFormDirty);
      contentEl.addEventListener("click", (e) => {
        if (e.target && e.target.matches && e.target.matches('input[type="file"], label')) {
          markFormDirty(e);
        }
      });
      contentEl.addEventListener("submit", (e) => {
        if (e.target && e.target.tagName === "FORM") {
          delete e.target.dataset.dirty;
        }
      });
    }
    onReady();
  }

  const EYE_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>`;
  const EYE_OFF_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>`;

  function enhancePasswordInputs(root = document) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('input[type="password"]:not([data-pw-enhanced])').forEach((input) => {
      input.dataset.pwEnhanced = "1";
      const wasFocused = document.activeElement === input;
      const wrap = document.createElement("div");
      wrap.className = "password-field-wrap";
      input.parentNode.insertBefore(wrap, input);
      wrap.appendChild(input);
      if (wasFocused) input.focus();

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "password-toggle-btn";
      btn.setAttribute("aria-label", "Show password");
      btn.setAttribute("title", "Show password");
      btn.innerHTML = EYE_ICON;
      btn.addEventListener("click", () => {
        const isHidden = input.type === "password";
        input.type = isHidden ? "text" : "password";
        btn.innerHTML = isHidden ? EYE_OFF_ICON : EYE_ICON;
        btn.setAttribute("aria-label", isHidden ? "Hide password" : "Show password");
        btn.setAttribute("title", isHidden ? "Hide password" : "Show password");
      });
      wrap.appendChild(btn);
    });
  }

  if (typeof MutationObserver !== "undefined") {
    const startObserver = () => {
      enhancePasswordInputs(document);
      const observer = new MutationObserver(() => enhancePasswordInputs(document));
      observer.observe(document.body, { childList: true, subtree: true });
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", startObserver);
    } else {
      startObserver();
    }
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i += 1) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  async function initUserWebPush() {
    const btn = document.getElementById("push-toggle-btn");
    if (!btn) return;
    const isIos = /iPad|iPhone|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const isStandalone = Boolean(
      window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true
    );
    const pushSupported =
      "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

    if (!pushSupported) {
      if (isIos && !isStandalone) {
        btn.hidden = false;
        btn.title = "Install to Home Screen on iOS to enable Push Notifications";
        if (!btn.dataset.bound) {
          btn.dataset.bound = "1";
          btn.addEventListener("click", () => {
            toast("On iPhone/iPad: tap Share -> Add to Home Screen, then open the app to enable push notifications.");
          });
        }
      } else {
        btn.hidden = true;
      }
      return;
    }

    const setBtnState = (enabled) => {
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
      const { publicKey } = await request("/api/notifications/push/vapid-public-key");
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey)
        });
      }
      await request("/api/notifications/push/subscribe", {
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

    if (!btn.dataset.bound) {
      btn.dataset.bound = "1";
      btn.addEventListener("click", () =>
        safeRun(async () => {
          const currentSub = await reg.pushManager.getSubscription();
          if (currentSub) {
            await request("/api/notifications/push/unsubscribe", {
              method: "POST",
              body: JSON.stringify({ endpoint: currentSub.endpoint })
            });
            await currentSub.unsubscribe();
            setBtnState(false);
            toast("Background push notifications disabled.");
            return;
          }
          const perm = await Notification.requestPermission();
          if (perm !== "granted") {
            toast("Please allow notifications to receive background alerts.");
            return;
          }
          await subscribeAndSync();
          await request("/api/notifications/push/test", { method: "POST" }).catch(() => {});
          toast("Background push notifications enabled.");
        })
      );
    }
  }

  function normalizeWhatsAppPhone(phone) {
    const digits = String(phone || "").replace(/\D/g, "");
    if (!digits) return "";
    if (digits.length === 10) return `91${digits}`;
    if (digits.length === 11 && digits.startsWith("0")) return `91${digits.slice(1)}`;
    return digits;
  }

  function triggerBlobDownload(blob, fileName) {
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = fileName;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(blobUrl);
    }, 1500);
  }

  async function sharePdfViaWhatsApp({ pdfUrl, fileName, title, text, phone }) {
    const rawName = String(fileName || "document.pdf");
    const safeFileName = rawName.toLowerCase().endsWith(".pdf") ? rawName : `${rawName}.pdf`;

    toast("Preparing PDF for WhatsApp...");
    const res = await fetch(pdfUrl, {
      credentials: "same-origin",
      cache: "no-store"
    });
    if (!res.ok) {
      let errMsg = `Failed to generate PDF (${res.status})`;
      try {
        const errData = await res.json();
        if (errData && errData.error) errMsg = errData.error;
      } catch {
        // Ignore non-JSON error body
      }
      throw new Error(errMsg);
    }

    const blob = await res.blob();
    const pdfBlob = blob.type === "application/pdf" ? blob : new Blob([blob], { type: "application/pdf" });
    const file = typeof File === "function" ? new File([pdfBlob], safeFileName, { type: "application/pdf" }) : null;

    if (file && navigator.canShare && navigator.share && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          title: title || safeFileName,
          text: text || ""
        });
        toast("PDF shared.");
        return;
      } catch (err) {
        if (err && err.name === "AbortError") {
          return;
        }
        // Fall back to download + WhatsApp link if native share fails
      }
    }

    triggerBlobDownload(pdfBlob, safeFileName);
    const normalizedPhone = normalizeWhatsAppPhone(phone);
    const encodedText = encodeURIComponent(text || "");
    const waUrl = normalizedPhone
      ? `https://wa.me/${normalizedPhone}?text=${encodedText}`
      : `https://wa.me/?text=${encodedText}`;

    const popup = window.open(waUrl, "_blank", "noopener,noreferrer");
    if (!popup) {
      openModal(
        "Share PDF on WhatsApp",
        `
        <p style="font-size:0.9rem;margin-bottom:0.85rem;">
          <strong>${esc(safeFileName)}</strong> has been downloaded to your device. Open WhatsApp below and attach the downloaded PDF to the chat.
        </p>
        <div style="display:flex;gap:0.5rem;flex-wrap:wrap;">
          <a class="btn btn-whatsapp btn-sm" href="${esc(waUrl)}" target="_blank" rel="noopener noreferrer">Open WhatsApp</a>
          <button type="button" class="btn btn-outline btn-sm" id="wa-fallback-close">Close</button>
        </div>`
      );
      const closeBtn = document.getElementById("wa-fallback-close");
      if (closeBtn) closeBtn.addEventListener("click", closeModal);
    } else {
      toast(`PDF downloaded (${safeFileName}). Attach it in the opened WhatsApp chat.`);
    }
  }

  // Opens the print dialog for a document's PDF. Phones print from the PDF viewer instead.
  async function printPdf(url) {
    const viewer = navigator.pdfViewerEnabled ? null : window.open("", "_blank");
    toast("Preparing document...");
    const res = await fetch(url, { credentials: "same-origin", cache: "no-store" });
    if (!res.ok) {
      if (viewer) viewer.close();
      throw new Error(`Could not load the document (${res.status}).`);
    }
    const blobUrl = URL.createObjectURL(new Blob([await res.blob()], { type: "application/pdf" }));
    if (!navigator.pdfViewerEnabled) {
      if (viewer) viewer.location.href = blobUrl;
      else throw new Error("Please allow pop-ups to print, or download the PDF.");
      return;
    }
    const old = document.getElementById("print-frame");
    if (old) old.remove();
    const frame = document.createElement("iframe");
    frame.id = "print-frame";
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0;";
    frame.src = blobUrl;
    frame.addEventListener("load", () => {
      frame.contentWindow.focus();
      frame.contentWindow.print();
    });
    document.body.appendChild(frame);
  }

  let activeDownloadMenu = null;
  let activeDownloadTrigger = null;

  function closeDownloadMenu() {
    if (activeDownloadMenu) {
      activeDownloadMenu.remove();
      activeDownloadMenu = null;
    }
    if (activeDownloadTrigger) {
      activeDownloadTrigger.setAttribute("aria-expanded", "false");
      activeDownloadTrigger = null;
    }
  }

  async function downloadFileFromUrl(url, fallbackName) {
    toast("Downloading file...");
    const res = await fetch(url, {
      credentials: "same-origin",
      cache: "no-store"
    });
    if (!res.ok) {
      let errMsg = `Download failed (${res.status})`;
      try {
        const errData = await res.json();
        if (errData && errData.error) errMsg = errData.error;
      } catch {
        // Ignore non-JSON error body
      }
      throw new Error(errMsg);
    }

    const disp = res.headers.get("Content-Disposition") || "";
    const match = disp.match(/filename\*?=(?:UTF-8''|")?([^";\r\n"]+)/i);
    const fileName = match && match[1] ? decodeURIComponent(match[1].trim()) : fallbackName;
    const blob = await res.blob();
    triggerBlobDownload(blob, fileName);
  }

  function openDownloadMenu(triggerBtn) {
    const pdfUrl = triggerBtn.getAttribute("data-pdf-url") || "";
    const docxUrl = triggerBtn.getAttribute("data-docx-url") || "";
    if (!pdfUrl && !docxUrl) return;

    const isSameTrigger = activeDownloadTrigger === triggerBtn;
    closeDownloadMenu();
    if (isSameTrigger) return;

    const menu = document.createElement("div");
    menu.className = "tkm-dropdown-menu";
    menu.setAttribute("role", "menu");
    menu.innerHTML = `
      ${pdfUrl ? `<button type="button" class="tkm-dropdown-item" role="menuitem" data-dl-url="${esc(pdfUrl)}" data-dl-fallback="document.pdf">${window.TKM.icons.pdf}<span>Download as PDF</span></button>` : ""}
      ${docxUrl ? `<button type="button" class="tkm-dropdown-item" role="menuitem" data-dl-url="${esc(docxUrl)}" data-dl-fallback="document.docx">${window.TKM.icons.docx}<span>Download as DOCX</span></button>` : ""}
    `;
    document.body.appendChild(menu);

    const rect = triggerBtn.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let top = rect.bottom + 6;
    if (top + menuRect.height > vh - 8) {
      top = Math.max(8, rect.top - menuRect.height - 6);
    }
    let left = rect.right - menuRect.width;
    if (left < 8) left = Math.min(vw - menuRect.width - 8, rect.left);
    left = Math.max(8, Math.min(left, vw - menuRect.width - 8));

    menu.style.top = `${Math.round(top)}px`;
    menu.style.left = `${Math.round(left)}px`;

    triggerBtn.setAttribute("aria-expanded", "true");
    activeDownloadMenu = menu;
    activeDownloadTrigger = triggerBtn;

    menu.querySelectorAll("[data-dl-url]").forEach((itemBtn) => {
      itemBtn.addEventListener("click", (e) => {
        e.preventDefault();
        const url = itemBtn.getAttribute("data-dl-url");
        const fallback = itemBtn.getAttribute("data-dl-fallback") || "document.pdf";
        closeDownloadMenu();
        safeRun(() => downloadFileFromUrl(url, fallback));
      });
    });
  }

  document.addEventListener("click", (e) => {
    const trigger = e.target.closest("[data-dl-menu]");
    if (trigger) {
      e.preventDefault();
      e.stopPropagation();
      openDownloadMenu(trigger);
      return;
    }
    if (activeDownloadMenu && !activeDownloadMenu.contains(e.target)) {
      closeDownloadMenu();
    }
  });

  document.addEventListener("contextmenu", (e) => {
    e.preventDefault();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDownloadMenu();
  });

  window.addEventListener("scroll", closeDownloadMenu, true);

  async function bootForgotPasswordPage() {
    syncUiFont();
    try {
      const { user } = await request("/api/auth/me");
      if (user && user.role === "ADMIN") {
        window.location.replace("/admin");
        return;
      }
    } catch {
      // Not authenticated; continue with OTP login
    }

    const form = document.getElementById("otp-login-form");
    const otpInput = document.getElementById("otp-code");
    const statusSub = document.getElementById("otp-status-sub");
    const errorBox = document.getElementById("otp-error");
    const successBox = document.getElementById("otp-success");
    const submitBtn = document.getElementById("otp-submit-btn");
    const resendBtn = document.getElementById("otp-resend-btn");

    const sendOtp = async (isResend = false) => {
      errorBox.hidden = true;
      successBox.hidden = true;
      if (resendBtn) resendBtn.disabled = true;
      if (statusSub) {
        statusSub.textContent = isResend
          ? "Sending a new 6-digit OTP..."
          : "Sending a 6-digit OTP to the registered recovery email...";
      }
      try {
        const res = await request("/api/auth/forgot-password", {
          method: "POST",
          body: JSON.stringify({})
        });
        const msg = res.message || "A 6-digit OTP has been sent to the registered recovery email.";
        if (statusSub) statusSub.textContent = msg;
        successBox.textContent = msg;
        successBox.hidden = false;
        if (isResend) toast("New 6-digit OTP sent.");
      } catch (err) {
        const msg = err.message || "Failed to send OTP.";
        if (statusSub) statusSub.textContent = "Enter your 6-digit OTP to open the Admin Portal.";
        errorBox.textContent = msg;
        errorBox.hidden = false;
      } finally {
        if (resendBtn) resendBtn.disabled = false;
        if (otpInput) otpInput.focus();
      }
    };

    if (otpInput) {
      otpInput.addEventListener("input", () => {
        otpInput.value = otpInput.value.replace(/\D/g, "").slice(0, 6);
      });
    }

    if (resendBtn) {
      resendBtn.addEventListener("click", () => sendOtp(true));
    }

    if (form) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        errorBox.hidden = true;
        successBox.hidden = true;
        const otpVal = String(otpInput.value || "").trim();
        if (!/^\d{6}$/.test(otpVal)) {
          errorBox.textContent = "Please enter a valid 6-digit OTP.";
          errorBox.hidden = false;
          return;
        }
        const prevText = submitBtn.innerHTML;
        submitBtn.disabled = true;
        submitBtn.textContent = "Verifying...";
        try {
          const { user } = await request("/api/auth/verify-otp-login", {
            method: "POST",
            body: JSON.stringify({ otp: otpVal })
          });
          try {
            sessionStorage.setItem("tkm_session_user", JSON.stringify(user));
          } catch {
            // Ignore storage errors
          }
          window.location.replace("/admin");
        } catch (err) {
          errorBox.textContent = err.message || "Invalid OTP.";
          errorBox.hidden = false;
          submitBtn.disabled = false;
          submitBtn.innerHTML = prevText;
        }
      });
    }

    // Automatically send OTP when opening /forgot-password (no username prompt)
    sendOtp(false);
  }

  window.TKM = {
    state,
    els,
    request,
    esc,
    formatINR,
    renderTotals,
    renderDocItems,
    billToAddress,
    printPdf,
    documentTotalRows,
    planBTotalRows,
    formatLocalTime,
    statusBadge,
    renderSocialIcons,
    safeRun,
    toast,
    openModal,
    closeModal,
    preserveScroll,
    renderNav,
    restoreTab,
    loadNotifications,
    applyFont,
    sharePdfViaWhatsApp,
    icons: {
      eye: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>`,
      eyeOff: EYE_OFF_ICON,
      activity: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline></svg>`,
      edit: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>`,
      key: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"></path></svg>`,
      trash: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`,
      transfer: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="17 1 21 5 17 9"></polyline><path d="M3 11V9a4 4 0 0 1 4-4h14"></path><polyline points="7 23 3 19 7 15"></polyline><path d="M21 13v2a4 4 0 0 1-4 4H3"></path></svg>`,
      assign: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="8.5" cy="7" r="4"></circle><polyline points="17 11 19 13 23 9"></polyline></svg>`,
      logs: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line></svg>`,
      pdf: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><path d="M12 18v-6"></path><path d="M9 15l3 3 3-3"></path></svg>`,
      docx: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="8" y1="13" x2="16" y2="13"></line><line x1="8" y1="17" x2="13" y2="17"></line></svg>`,
      download: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>`,
      send: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>`,
      check: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>`,
      close: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`,
      rupee: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12"></path><path d="M6 8h12"></path><path d="M6 13l8.5 8"></path><path d="M6 13h3a5 5 0 0 0 0-10"></path></svg>`,
      arrowRight: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"></line><polyline points="12 5 19 12 12 19"></polyline></svg>`,
      whatsapp: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line></svg>`
    },
    bootLoginPage,
    bootForgotPasswordPage,
    bootRolePage
  };
})();
