(() => {
  "use strict";

  const TABS = [
    { id: "overview", label: "Dashboard & Timer" },
    { id: "breaks", label: "Breaks" },
    { id: "leaves", label: "My Leaves" },
    { id: "performance", label: "My Performance" },
    { id: "tasks", label: "My Tasks" },
    { id: "logs", label: "Project Completion Logs" },
    { id: "profile", label: "My Profile" }
  ];

  let activeTab = "overview";
  let empPerfPeriod = "all";
  let empPerfCache = null;
  let lastEmpPerfSignature = "";
  let cache = null;
  let loadSeq = 0;
  let timerInterval = null;
  let breakTimerInterval = null;
  let heartbeatInterval = null;
  let heartbeatWorker = null;
  let sleepWatcherInterval = null;
  let lastTickMs = Date.now();
  let lastPerfMs = performance.now();
  let monitorsBound = false;

  function isMobileClient() {
    return /Mobile|Android|iPhone|iPad|iPod|Opera Mini|IEMobile|WPDesktop/i.test(navigator.userAgent);
  }

  async function loadData() {
    const seq = ++loadSeq;
    const next = await TKM.request("/api/employee/dashboard");
    if (seq !== loadSeq) return;
    cache = next;
    const avatarEl = TKM.els.userAvatar;
    if (avatarEl && cache.profile && cache.profile.photo_url) {
      avatarEl.innerHTML = `<img src="${TKM.esc(cache.profile.photo_url)}" alt="${TKM.esc(cache.profile.full_name)}" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">`;
    }
    TKM.preserveScroll(renderCurrent);
  }

  function clearWorkTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
    if (breakTimerInterval) {
      clearInterval(breakTimerInterval);
      breakTimerInterval = null;
    }
    if (heartbeatInterval) {
      clearInterval(heartbeatInterval);
      heartbeatInterval = null;
    }
    if (heartbeatWorker) {
      heartbeatWorker.terminate();
      heartbeatWorker = null;
    }
    if (sleepWatcherInterval) {
      clearInterval(sleepWatcherInterval);
      sleepWatcherInterval = null;
    }
  }

  function startSessionMonitors(punchInIso) {
    clearWorkTimer();
    lastTickMs = Date.now();
    lastPerfMs = performance.now();

    const update = () => {
      const el = document.getElementById("emp-live-timer");
      if (!el) return;
      const diffSec = Math.max(0, Math.floor((Date.now() - new Date(punchInIso).getTime()) / 1000));
      const h = String(Math.floor(diffSec / 3600)).padStart(2, "0");
      const m = String(Math.floor((diffSec % 3600) / 60)).padStart(2, "0");
      const s = String(diffSec % 60).padStart(2, "0");
      el.textContent = `${h}:${m}:${s}`;
    };
    update();
    timerInterval = setInterval(update, 1000);

    const sendHeartbeat = () => {
      TKM.request("/api/employee/attendance/heartbeat", { method: "POST" }).catch(() => {});
    };

    // Unthrottled Web Worker heartbeat every 20s so background tabs never falsely trigger System Off
    try {
      const workerBlob = new Blob(
        ['setInterval(() => postMessage("tick"), 20000);'],
        { type: "application/javascript" }
      );
      const workerUrl = URL.createObjectURL(workerBlob);
      heartbeatWorker = new Worker(workerUrl);
      URL.revokeObjectURL(workerUrl);
      heartbeatWorker.onmessage = sendHeartbeat;
    } catch {
      heartbeatInterval = setInterval(sendHeartbeat, 20000);
    }

    const checkRealSleep = async () => {
      const nowWall = Date.now();
      const nowPerf = performance.now();
      const wallDelta = nowWall - lastTickMs;
      const perfDelta = nowPerf - lastPerfMs;
      lastTickMs = nowWall;
      lastPerfMs = nowPerf;
      // Only trigger when OS wall clock jumps >= 30s ahead of monotonic performance clock (true device sleep/hibernate/lock)
      if (wallDelta - perfDelta > 30000) {
        clearWorkTimer();
        await TKM.request("/api/employee/attendance/incident", {
          method: "POST",
          body: JSON.stringify({ incidentType: "SLEEP_OR_SUSPEND" })
        }).catch(() => {});
        await loadData();
      }
    };

    if (!monitorsBound) {
      monitorsBound = true;
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && heartbeatWorker) {
          sendHeartbeat();
          checkRealSleep();
        }
      });
      window.addEventListener("focus", () => {
        if (heartbeatWorker) sendHeartbeat();
      });
      window.addEventListener("online", () => {
        if (heartbeatWorker) sendHeartbeat();
      });
    }

    // Check every 10s for real OS sleep/suspend (clock jump vs monotonic clock)
    sleepWatcherInterval = setInterval(checkRealSleep, 10000);
  }

  function requestSinglePosition() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject(new Error("GPS unavailable: Geolocation is not supported by this browser."));
        return;
      }
      if (!window.isSecureContext) {
        reject(new Error("GPS requires a secure HTTPS connection on mobile and desktop browsers."));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) =>
          resolve({
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
            timestamp: pos.timestamp || Date.now()
          }),
        (err) => {
          if (err && err.code === 1) {
            reject(new Error("Location permission denied. Please enable location access in browser settings and try again."));
          } else if (err && err.code === 2) {
            reject(new Error("GPS unavailable. Please turn on device location/GPS and try again."));
          } else if (err && err.code === 3) {
            reject(new Error("Location detection timed out. Please move to an area with clearer GPS signal and try again."));
          } else {
            reject(new Error(`GPS access denied or unavailable (${err ? err.message : "Unknown error"}).`));
          }
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
      );
    });
  }

  async function getGpsCoords() {
    const mobile = isMobileClient();
    const MAX_ATTEMPTS = mobile ? 3 : 2;
    const MAX_ACCURACY_METERS = mobile ? 50 : 500;
    let lastCoords = null;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const coords = await requestSinglePosition();
      lastCoords = coords;
      if (typeof coords.accuracy === "number" && Number.isFinite(coords.accuracy) && coords.accuracy <= MAX_ACCURACY_METERS) {
        return coords;
      }
      if (attempt < MAX_ATTEMPTS) {
        TKM.toast(`Improving location accuracy (${Math.round(coords.accuracy || 0)}m)... Retrying (${attempt}/${MAX_ATTEMPTS})`);
        await new Promise((r) => setTimeout(r, 1200));
      }
    }

    const reportedAcc = lastCoords && typeof lastCoords.accuracy === "number" ? `${Math.round(lastCoords.accuracy)}m` : "unknown";
    throw new Error(
      `Insufficient location accuracy (${reportedAcc}; must be within ${MAX_ACCURACY_METERS}m). Enable High-Accuracy Location and try again.`
    );
  }

  async function handlePunch(type) {
    try {
      const wifiConnected = Boolean(cache && cache.officeGeofence && cache.officeGeofence.wifiConnected);
      let payload = {};
      if (wifiConnected) {
        TKM.toast("Verifying Office Wi-Fi...");
      } else if (type === "punch-in") {
        const codeInput = document.getElementById("emp-punch-code");
        const punchCode = codeInput ? codeInput.value.trim() : "";
        if (!punchCode) {
          TKM.toast("Office Wi-Fi not connected. Please enter the Admin Punch-In Code.");
          if (codeInput) codeInput.focus();
          return;
        }
        payload = { punchCode };
      }
      const res = await TKM.request(`/api/employee/attendance/${type}`, {
        method: "POST",
        body: JSON.stringify(payload)
      });
      TKM.toast(
        type === "punch-in"
          ? res.mode === "OFFICE_WIFI"
            ? "Punched in (Office Wi-Fi verified)"
            : "Punched in (Admin Code verified)"
          : `Punched out (${res.totalMinutes} mins recorded)`
      );
      await loadData();
    } catch (err) {
      TKM.toast(err.message);
    }
  }

  async function handleUnlockRepunch(reason) {
    try {
      const wifiConnected = Boolean(cache && cache.officeGeofence && cache.officeGeofence.wifiConnected);
      let payload = { reason };
      if (wifiConnected) {
        TKM.toast("Verifying Office Wi-Fi & unlocking punch-in...");
      } else {
        const punchCode = window.prompt("Office Wi-Fi is not connected. Enter Admin Punch-In Code:");
        if (!punchCode || !punchCode.trim()) return;
        payload.punchCode = punchCode.trim();
      }
      await TKM.request("/api/employee/attendance/unlock-repunch", {
        method: "POST",
        body: JSON.stringify(payload)
      });
      TKM.toast("Reason recorded & re-punched in!");
      await loadData();
    } catch (err) {
      TKM.toast(err.message);
    }
  }

  function renderCurrent() {
    clearWorkTimer();
    TKM.renderNav(TABS, activeTab, (tab) => {
      activeTab = tab;
      renderCurrent();
    });

    document.getElementById("topbar-title").textContent =
      `Employee Workspace — ${TABS.find((t) => t.id === activeTab).label}`;

    if (activeTab === "overview") renderOverview();
    else if (activeTab === "breaks") renderBreaks();
    else if (activeTab === "leaves") renderLeaves();
    else if (activeTab === "performance") renderPerformance();
    else if (activeTab === "tasks") renderTasks();
    else if (activeTab === "logs") renderCompletionLogs();
    else renderProfile();
  }

  function formatMmSs(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds));
    const mm = String(Math.floor(s / 60)).padStart(2, "0");
    const ss = String(s % 60).padStart(2, "0");
    return `${mm}:${ss}`;
  }

  function formatTime12h(hhmm) {
    const [hStr, mStr] = String(hhmm || "00:00").split(":");
    const h24 = Number(hStr);
    const m = Number(mStr);
    if (!Number.isFinite(h24) || !Number.isFinite(m)) return String(hhmm || "");
    const suffix = h24 >= 12 ? "PM" : "AM";
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${String(h12).padStart(2, "0")}:${String(m).padStart(2, "0")}${suffix}`;
  }

  function startBreakCountdownMonitor() {
    const tb = cache.todayBreak;
    if (!tb || !tb.activeBreakType || !tb.activeBreakStart) return;
    const allowedMins =
      tb.activeBreakType === "morning"
        ? Number(tb.morningAllowedMinutes ?? 15)
        : tb.activeBreakType === "lunch"
          ? Number(tb.lunchAllowedMinutes ?? 45)
          : Number(tb.eveningAllowedMinutes ?? 15);
    const endMs = new Date(tb.activeBreakStart).getTime() + allowedMins * 60000;

    const tick = () => {
      const remSec = Math.max(0, Math.ceil((endMs - Date.now()) / 1000));
      const formatted = formatMmSs(remSec);
      const activeTimerEl = document.getElementById(`break-rem-${tb.activeBreakType}`);
      if (activeTimerEl) activeTimerEl.textContent = formatted;
      const cdEl = document.getElementById("break-countdown");
      if (cdEl) cdEl.textContent = formatted;
      const pBtn = document.getElementById("punch-in-btn");
      if (pBtn && remSec > 0) {
        pBtn.disabled = true;
        pBtn.textContent = `Break (${formatted})`;
      }
      if (remSec <= 0) {
        clearInterval(breakTimerInterval);
        breakTimerInterval = null;
        TKM.request("/api/employee/breaks/end", { method: "POST" })
          .catch(() => {})
          .finally(() => {
            TKM.toast("Break finished. Punch-In is now active.");
            loadData();
          });
      }
    };
    tick();
    breakTimerInterval = setInterval(tick, 1000);
  }

  function renderOverview() {
    const { tasks, projects = [], todayAttendance, monthlySummary, profile, officeGeofence, lockedIncident } = cache;
    const assigned = tasks.length;
    const accepted = tasks.filter((t) => t.status === "Accepted" || t.status === "In Progress").length;
    const pending = tasks.filter((t) => t.status !== "Completed").length;
    const completed = tasks.filter((t) => t.status === "Completed").length;
    const assignedProjects = projects.length;
    const acceptedProjects = projects.filter((p) =>
      ["Accepted", "In Progress", "Under Review", "Client Review"].includes(p.status)
    ).length;
    const pendingProjects = projects.filter((p) => p.status !== "Completed").length;
    const completedProjects = projects.filter((p) => p.status === "Completed").length;
    const isPunchedIn = todayAttendance && todayAttendance.status === "Active";

    TKM.els.contentArea.innerHTML = `
      ${
        lockedIncident
          ? `
        <div class="timer-banner is-locked">
          <div style="flex:1 1 320px;">
            <span class="eyebrow" style="color:#FECACA;">PUNCH-IN LOCKED &bull; ${TKM.esc(lockedIncident.incident_type)}</span>
            <h3 style="color:#fff;margin-bottom:0.25rem;">System Off / Sleep / Signout Detected</h3>
            <p style="font-size:0.84rem;color:rgba(255,255,255,0.85);">
              Detected at ${new Date(lockedIncident.detected_at).toLocaleString()}. Provide a reason below to unlock and re-punch in.
            </p>
          </div>
          <form id="unlock-repunch-form" style="display:flex;gap:0.6rem;flex-wrap:wrap;flex:1 1 320px;align-items:center;">
            <input type="text" id="unlock-reason" placeholder="Reason for system off / sleep / signout..." required
              style="flex:1 1 200px;padding:0.62rem 0.9rem;border-radius:999px;background:#fff;color:#121620;font-size:0.86rem;">
            <button type="submit" class="btn btn-dark">Submit Reason &amp; Re-Punch In</button>
          </form>
        </div>`
          : `
        <div class="timer-banner">
          <div>
            <div style="font-size:0.95rem;font-weight:700;color:#fff;margin-bottom:0.15rem;">${
              isPunchedIn
                ? "Active Work Session"
                : todayAttendance
                  ? "Punched Out — Ready to Re-Punch In"
                  : "Ready to Punch In"
            } <span style="font-size:0.74rem;font-weight:600;color:${
              officeGeofence.wifiConnected ? "#86EFAC" : "#FDE68A"
            };margin-left:0.35rem;">(${
              officeGeofence.wifiConnected
                ? "Office Wi-Fi Connected"
                : "Wi-Fi Unavailable — Admin Code Required"
            })</span></div>
            <p style="font-size:0.76rem;color:rgba(255,255,255,0.72);">
              ${TKM.esc(officeGeofence.name)} &bull; In: ${
                todayAttendance ? new Date(todayAttendance.punch_in_at).toLocaleTimeString() : "--"
              } &bull; Out: ${
                todayAttendance && todayAttendance.punch_out_at
                  ? new Date(todayAttendance.punch_out_at).toLocaleTimeString()
                  : "--"
              }${
                cache.bufferSettings
                  ? ` &bull; Shift ${TKM.esc(formatTime12h(cache.bufferSettings.shiftStartTime || "09:30"))} - ${TKM.esc(formatTime12h(cache.bufferSettings.shiftEndTime || "18:30"))}`
                  : ""
              }
            </p>
          </div>
          <div style="display:flex;align-items:center;gap:0.85rem;flex-wrap:wrap;">
            <div class="timer-clock" id="emp-live-timer">${
              todayAttendance && todayAttendance.total_minutes
                ? `${Math.floor(todayAttendance.total_minutes / 60)}h ${todayAttendance.total_minutes % 60}m`
                : "00:00:00"
            }</div>
            ${
              isPunchedIn
                ? `<button class="btn btn-primary btn-sm" id="punch-out-btn">Punch Out</button>`
                : `${
                    !officeGeofence.wifiConnected
                      ? `<input type="text" id="emp-punch-code" placeholder="Admin Code" style="padding:0.38rem 0.65rem;border-radius:var(--radius-sm);border:1px solid rgba(255,255,255,0.28);background:rgba(255,255,255,0.12);color:#fff;font-size:0.82rem;width:130px;" ${cache.todayBreak && cache.todayBreak.activeBreakType ? "disabled" : ""}>`
                      : ""
                  }<button class="btn btn-primary btn-sm" id="punch-in-btn" ${cache.todayBreak && cache.todayBreak.activeBreakType ? "disabled" : ""}>${
                    cache.todayBreak && cache.todayBreak.activeBreakType
                      ? "Break Active..."
                      : todayAttendance
                        ? "Re-Punch In"
                        : "Punch In"
                  }</button>`
            }
          </div>
        </div>`
      }

      <div class="kpi-grid">
        <button type="button" class="kpi-card is-clickable" data-nav-tab="tasks"><span>Assigned Tasks</span><strong>${assigned}</strong></button>
        <button type="button" class="kpi-card is-clickable" data-nav-tab="tasks"><span>Accepted / Active</span><strong>${accepted}</strong></button>
        <button type="button" class="kpi-card is-accent is-clickable" data-nav-tab="tasks"><span>Pending Tasks</span><strong>${pending}</strong></button>
        <button type="button" class="kpi-card is-clickable" data-nav-tab="tasks"><span>Completed Tasks</span><strong>${completed}</strong></button>
        <button type="button" class="kpi-card is-clickable" data-nav-tab="logs"><span>Assigned Projects</span><strong>${assignedProjects}</strong></button>
        <button type="button" class="kpi-card is-clickable" data-nav-tab="logs"><span>Accepted Projects</span><strong>${acceptedProjects}</strong></button>
        <button type="button" class="kpi-card is-accent is-clickable" data-nav-tab="logs"><span>Pending Projects</span><strong>${pendingProjects}</strong></button>
        <button type="button" class="kpi-card is-clickable" data-nav-tab="logs"><span>Completed Projects</span><strong>${completedProjects}</strong></button>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>My Assigned Projects (${assignedProjects})</h3>
          <button type="button" class="btn btn-dark btn-sm" data-nav-tab="logs">Log Project Work</button>
        </div>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead>
              <tr><th>Project</th><th>Category</th><th>Client</th><th>Progress</th><th>Status</th><th>Due Date</th><th>Live Link</th></tr>
            </thead>
            <tbody>
              ${
                projects.length === 0
                  ? `<tr><td colspan="7">No projects assigned yet.</td></tr>`
                  : projects
                      .map((p) => {
                        const pct = Math.max(0, Math.min(100, Number(p.progress_percent || 0)));
                        const liveHref = p.live_link
                          ? /^https?:\/\//i.test(p.live_link)
                            ? p.live_link
                            : `https://${p.live_link}`
                          : "";
                        return `
                  <tr>
                    <td><div class="task-cell-ellipsis" title="${TKM.esc(p.project_name)}"><strong>${TKM.esc(p.project_name)}</strong></div></td>
                    <td>${TKM.esc(p.category || "—")}</td>
                    <td><div class="task-cell-ellipsis" title="${TKM.esc(p.company_name || "Internal Project")}">${TKM.esc(p.company_name || "Internal Project")}</div></td>
                    <td>${pct}%</td>
                    <td>${TKM.statusBadge(p.status)}</td>
                    <td>${TKM.esc(p.expected_completion_date || "—")}</td>
                    <td>${liveHref ? `<a href="${TKM.esc(liveHref)}" target="_blank" rel="noopener noreferrer" style="color:var(--color-accent);">Open &nearr;</a>` : "—"}</td>
                  </tr>`;
                      })
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>My Assigned Clients (${(cache.assignedClients || []).length})</h3>
        </div>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead>
              <tr><th>Client ID</th><th>Client</th><th>Company</th><th>Services</th><th>Phone</th><th>Email</th></tr>
            </thead>
            <tbody>
              ${
                (cache.assignedClients || []).length === 0
                  ? `<tr><td colspan="6">No clients assigned yet.</td></tr>`
                  : cache.assignedClients
                      .map(
                        (c) => `
                  <tr>
                    <td><span class="badge badge-dark">${TKM.esc(c.client_code)}</span></td>
                    <td><div class="task-cell-ellipsis" title="${TKM.esc(c.client_name)}"><strong>${TKM.esc(c.client_name)}</strong></div></td>
                    <td><div class="task-cell-ellipsis" title="${TKM.esc(c.company_name)}">${TKM.esc(c.company_name)}</div></td>
                    <td><div class="task-cell-ellipsis" title="${TKM.esc(c.services || "—")}">${TKM.esc(c.services || "—")}</div></td>
                    <td>${TKM.esc(c.phone)}</td>
                    <td><div class="task-cell-ellipsis" title="${TKM.esc(c.email)}">${TKM.esc(c.email)}</div></td>
                  </tr>`
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    if (isPunchedIn && !lockedIncident) startSessionMonitors(todayAttendance.punch_in_at);

    TKM.els.contentArea.querySelectorAll("[data-nav-tab]").forEach((card) => {
      card.addEventListener("click", () => {
        activeTab = card.dataset.navTab;
        renderCurrent();
      });
    });

    const unlockForm = document.getElementById("unlock-repunch-form");
    if (unlockForm) {
      unlockForm.addEventListener("submit", (e) => {
        e.preventDefault();
        handleUnlockRepunch(document.getElementById("unlock-reason").value);
      });
    }

    const punchInBtn = document.getElementById("punch-in-btn");
    if (punchInBtn) punchInBtn.addEventListener("click", () => handlePunch("punch-in"));
    const punchOutBtn = document.getElementById("punch-out-btn");
    if (punchOutBtn) punchOutBtn.addEventListener("click", () => handlePunch("punch-out"));
    startBreakCountdownMonitor();
  }

  function renderBreaks() {
    const tb = cache.todayBreak || {
      morningAllowedMinutes: 15,
      lunchAllowedMinutes: 45,
      eveningAllowedMinutes: 15,
      morningTaken: false,
      lunchTaken: false,
      eveningTaken: false,
      morningClaimedToEvening: false,
      eveningClaimedToMorning: false,
      activeBreakType: null,
      activeBreakStart: null
    };

    const morningTotalMins = Number(tb.morningAllowedMinutes ?? 15);
    const eveningTotalMins = Number(tb.eveningAllowedMinutes ?? 15);
    const combinedMorningEveningMins = morningTotalMins + eveningTotalMins;

    const breaks = [
      {
        key: "morning",
        title: "Morning Break",
        subtitle: tb.eveningClaimedToMorning
          ? `${morningTotalMins} minutes (Evening claimed)`
          : `${morningTotalMins} minutes`,
        allowedMins: morningTotalMins,
        taken: Boolean(tb.morningTaken),
        usedMins: Number(tb.morningMinutesUsed || 0),
        claimed: Boolean(tb.morningClaimedToEvening),
        claimedTo: "Moved to Evening Break"
      },
      {
        key: "lunch",
        title: "Lunch Break",
        subtitle: "45 minutes (Anytime)",
        allowedMins: Number(tb.lunchAllowedMinutes ?? 45),
        taken: Boolean(tb.lunchTaken),
        usedMins: Number(tb.lunchMinutesUsed || 0),
        claimed: false,
        claimedTo: ""
      },
      {
        key: "evening",
        title: "Evening Break",
        subtitle: tb.morningClaimedToEvening
          ? `${eveningTotalMins} minutes (Morning claimed)`
          : `${eveningTotalMins} minutes`,
        allowedMins: eveningTotalMins,
        taken: Boolean(tb.eveningTaken),
        usedMins: Number(tb.eveningMinutesUsed || 0),
        claimed: Boolean(tb.eveningClaimedToMorning),
        claimedTo: "Moved to Morning Break"
      }
    ];

    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h3>Breaks &amp; Remaining Timers</h3>
            <small style="color:var(--color-text-muted);">Starting any break automatically punches out your active session and activates Punch-In once the break timer completes.</small>
          </div>
          <div style="display:flex;gap:0.45rem;flex-wrap:wrap;align-items:center;">
            ${
              !tb.morningTaken && !tb.morningClaimedToEvening && !tb.eveningClaimedToMorning && !tb.activeBreakType
                ? `<button type="button" class="btn btn-outline btn-sm" id="claim-evening-break-btn">Claim Morning Break to Evening (${combinedMorningEveningMins}m)</button>`
                : ""
            }
            ${
              !tb.eveningTaken && !tb.eveningClaimedToMorning && !tb.morningClaimedToEvening && !tb.activeBreakType
                ? `<button type="button" class="btn btn-outline btn-sm" id="claim-morning-break-btn">Claim Evening Break to Morning (${combinedMorningEveningMins}m)</button>`
                : ""
            }
            ${
              tb.morningClaimedToEvening
                ? `<span class="badge badge-green">Morning Claimed to Evening (${eveningTotalMins}m)</span>`
                : tb.eveningClaimedToMorning
                  ? `<span class="badge badge-green">Evening Claimed to Morning (${morningTotalMins}m)</span>`
                  : ""
            }
          </div>
        </div>

        <div class="emp-cards-grid">
          ${breaks
            .map((b) => {
              const isActive = tb.activeBreakType === b.key;
              const initialRemaining = b.claimed || b.taken ? "00:00" : formatMmSs(b.allowedMins * 60);
              return `
            <div class="emp-card">
              <div class="emp-card-head" style="justify-content:space-between;">
                <div class="emp-card-meta">
                  <strong>${TKM.esc(b.title)}</strong>
                  <small>${TKM.esc(b.subtitle)}</small>
                </div>
                ${
                  isActive
                    ? `<span class="badge badge-amber">Active</span>`
                    : b.claimed
                      ? `<span class="badge badge-gray">Claimed</span>`
                      : b.taken
                        ? `<span class="badge badge-green">Completed</span>`
                        : `<span class="badge badge-dark">Available</span>`
                }
              </div>
              <div>
                <span style="font-size:0.72rem;text-transform:uppercase;letter-spacing:0.06em;color:var(--color-text-muted);font-weight:700;display:block;">Remaining Time</span>
                <strong id="break-rem-${b.key}" style="font-size:1.65rem;color:var(--color-text-main);">${initialRemaining}</strong>
              </div>
              <div class="emp-card-footer">
                ${
                  isActive
                    ? `<button type="button" class="btn btn-primary btn-sm btn-full" id="end-break-btn">End Break Early</button>`
                    : b.claimed
                      ? `<small style="color:var(--color-text-muted);">${TKM.esc(b.claimedTo || "Moved")}</small>`
                      : b.taken
                        ? `<small style="color:var(--color-text-muted);">Used ${b.usedMins} min(s) today</small>`
                        : `<button type="button" class="btn btn-dark btn-sm btn-full" data-start-break="${b.key}" ${tb.activeBreakType ? "disabled" : ""}>Start ${TKM.esc(b.title)}</button>`
                }
              </div>
            </div>`;
            })
            .join("")}
        </div>
      </div>
    `;

    const claimBreakBtn = document.getElementById("claim-evening-break-btn");
    if (claimBreakBtn) {
      claimBreakBtn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          const res = await TKM.request("/api/employee/breaks/claim-evening", { method: "POST" });
          const total = res?.todayBreak?.eveningAllowedMinutes || combinedMorningEveningMins;
          TKM.toast(`Morning break claimed to Evening (${total}m available).`);
          await loadData();
        })
      );
    }

    const claimMorningBreakBtn = document.getElementById("claim-morning-break-btn");
    if (claimMorningBreakBtn) {
      claimMorningBreakBtn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          const res = await TKM.request("/api/employee/breaks/claim-morning", { method: "POST" });
          const total = res?.todayBreak?.morningAllowedMinutes || combinedMorningEveningMins;
          TKM.toast(`Evening break claimed to Morning (${total}m available).`);
          await loadData();
        })
      );
    }

    TKM.els.contentArea.querySelectorAll("[data-start-break]").forEach((btn) =>
      btn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          const res = await TKM.request("/api/employee/breaks/start", {
            method: "POST",
            body: JSON.stringify({ type: btn.dataset.startBreak })
          });
          TKM.toast(res.punchedOut ? "Punched out for break. Punch-In will activate after break." : "Break started.");
          await loadData();
        })
      )
    );

    const endBreakBtn = document.getElementById("end-break-btn");
    if (endBreakBtn) {
      endBreakBtn.addEventListener("click", () =>
        TKM.safeRun(async () => {
          await TKM.request("/api/employee/breaks/end", { method: "POST" });
          TKM.toast("Break ended. Punch-In is now active.");
          await loadData();
        })
      );
    }

    startBreakCountdownMonitor();
  }

  function renderLeaves() {
    const myLeaves = cache.employeeLeaves || [];
    const companyLeaves = cache.companyLeaves || [];
    const monthPrefix = new Date().toISOString().slice(0, 7);
    const thisMonthCount = myLeaves.filter((l) => String(l.date || "").startsWith(monthPrefix)).length;

    TKM.els.contentArea.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card"><span>My Total Leaves</span><strong>${myLeaves.length}</strong></div>
        <div class="kpi-card is-accent"><span>Leaves This Month</span><strong>${thisMonthCount}</strong></div>
        <div class="kpi-card"><span>Company Holidays</span><strong>${companyLeaves.length}</strong></div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3>My Leave History (${myLeaves.length})</h3>
            <small style="color:var(--color-text-muted);">Leaves marked by Admin. Marked leave dates do not trigger late or salary deductions.</small>
          </div>
        </div>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead><tr><th>Date</th><th>Leave Type</th><th>Reason</th><th>Marked By</th></tr></thead>
            <tbody>
              ${
                myLeaves.length === 0
                  ? `<tr><td colspan="4">No leaves marked for you yet.</td></tr>`
                  : myLeaves
                      .map(
                        (l) => `
                  <tr>
                    <td><strong>${TKM.esc(l.date)}</strong></td>
                    <td><span class="badge badge-dark">${TKM.esc(l.leaveType || "Leave")}</span></td>
                    <td>${TKM.esc(l.reason || "—")}</td>
                    <td>${TKM.esc(l.markedBy || "Admin")}</td>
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
            <h3>Company Leaves &amp; Holidays (${companyLeaves.length})</h3>
            <small style="color:var(--color-text-muted);">Every Sunday is automatically a weekly holiday.</small>
          </div>
        </div>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead><tr><th>Date</th><th>Holiday / Reason</th></tr></thead>
            <tbody>
              ${
                companyLeaves.length === 0
                  ? `<tr><td colspan="2">No company holidays added yet. Sundays are always holidays.</td></tr>`
                  : companyLeaves
                      .map(
                        (l) => `
                  <tr>
                    <td><strong>${TKM.esc(l.date)}</strong></td>
                    <td>${TKM.esc(l.reason || "Company Holiday")}</td>
                  </tr>`
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function empPerfIconSvg(type) {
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

  function renderEmpPerfBadgeChip(badge) {
    const label = String(badge || "").replace(/^[^\w]+/, "").trim();
    return `<span class="perf-badge-chip">${empPerfIconSvg(label)} ${TKM.esc(label)}</span>`;
  }

  function renderEmpPerfBarChart(title, series) {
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

  async function renderPerformance() {
    if (!empPerfCache) {
      TKM.els.contentArea.innerHTML = `<div class="card"><p style="color:var(--color-text-muted);">Loading performance dashboard...</p></div>`;
    }
    let data;
    try {
      data = await TKM.request(`/api/employee/performance?period=${encodeURIComponent(empPerfPeriod)}`);
      empPerfCache = data;
    } catch (err) {
      TKM.els.contentArea.innerHTML = `<div class="card"><p class="form-error">${TKM.esc(err.message)}</p></div>`;
      return;
    }

    const nextSignature = JSON.stringify({ period: empPerfPeriod, data });
    if (nextSignature === lastEmpPerfSignature && document.getElementById("emp-perf-period")) {
      return;
    }
    lastEmpPerfSignature = nextSignature;

    const me = data.myReport;
    const lb = data.leaderboard || [];
    const medalInfo = [
      { cls: "gold", label: `${empPerfIconSvg("medal")} #1` },
      { cls: "silver", label: `${empPerfIconSvg("medal")} #2` },
      { cls: "bronze", label: `${empPerfIconSvg("medal")} #3` }
    ];

    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header" style="flex-wrap:wrap;gap:0.75rem;">
          <div>
            <h3>${empPerfIconSvg("trophy")} My Performance Dashboard</h3>
            <small style="color:var(--color-text-muted);">Points are calculated automatically by the server upon manager approval.</small>
          </div>
          <select id="emp-perf-period" style="padding:0.45rem 0.7rem;border:1px solid var(--color-border-light);border-radius:var(--radius-sm);font-size:0.84rem;">
            <option value="all" ${empPerfPeriod === "all" ? "selected" : ""}>All Time</option>
            <option value="today" ${empPerfPeriod === "today" ? "selected" : ""}>Today</option>
            <option value="week" ${empPerfPeriod === "week" ? "selected" : ""}>This Week</option>
            <option value="month" ${empPerfPeriod === "month" ? "selected" : ""}>This Month</option>
            <option value="year" ${empPerfPeriod === "year" ? "selected" : ""}>This Year</option>
          </select>
        </div>
        ${
          me.badges && me.badges.length > 0
            ? `<div class="perf-badges-wrap" style="margin-top:0.5rem;">${me.badges.map(renderEmpPerfBadgeChip).join("")}</div>`
            : ""
        }
      </div>

      <div class="kpi-grid">
        <div class="kpi-card is-accent"><span>My Current Rank</span><strong>${me.rank ? `#${me.rank} <small style="font-size:0.78rem;font-weight:500;">/ ${me.totalEmployeesRanked}</small>` : "Unranked"}</strong></div>
        <div class="kpi-card is-accent"><span>My Total Points</span><strong>${me.totalPoints}</strong></div>
        <div class="kpi-card"><span>Completed Tasks</span><strong>${me.totalCompletedTasks}</strong></div>
        <div class="kpi-card"><span>Completed Projects</span><strong>${me.totalCompletedProjects}</strong></div>
        <div class="kpi-card"><span>Early Completions</span><strong>${me.earlyCompletions}</strong></div>
        <div class="kpi-card"><span>On-Time Completions</span><strong>${me.onTimeCompletions}</strong></div>
        <div class="kpi-card"><span>Late Completions</span><strong>${me.lateCompletions}</strong></div>
        <div class="kpi-card"><span>Deadline Adherence</span><strong>${me.deadlineAdherencePercent}%</strong></div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:0.75rem;margin-bottom:1.25rem;">
        ${renderEmpPerfBarChart("Daily Performance", me.dailyPerformance)}
        ${renderEmpPerfBarChart("Weekly Performance", me.weeklyPerformance)}
        ${renderEmpPerfBarChart("Monthly Performance", me.monthlyPerformance)}
      </div>

      <div class="card">
        <div class="card-header"><h3>My Performance History (${me.transactions.length})</h3></div>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead><tr><th>Type</th><th>Title</th><th>Assigned</th><th>Due</th><th>Completed</th><th>Time Saved</th><th>Tier</th><th>Points</th></tr></thead>
            <tbody>
              ${
                me.transactions.length === 0
                  ? `<tr><td colspan="8">No approved performance points in this period yet.</td></tr>`
                  : me.transactions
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

      ${
        data.showLeaderboard
          ? `<div class="card">
              <div class="card-header"><h3>Company Leaderboard (${lb.length})</h3></div>
              <div class="table-wrap task-table-scroll">
                <table class="data-table task-table-single">
                  <thead><tr><th>Rank</th><th>Employee</th><th>Department</th><th>Completed Tasks</th><th>Projects</th><th>Early / On-Time / Late</th><th>Points</th><th>Badges</th></tr></thead>
                  <tbody>
                    ${lb
                      .map(
                        (r) => `
                      <tr style="${Number(r.employeeId) === Number(me.employeeId) ? "background:rgba(15,23,42,0.05);" : ""}">
                        <td>${r.rank === null ? `<span style="color:var(--color-text-muted);">—</span>` : r.rank <= 3 ? `<span class="perf-rank-pill ${medalInfo[r.rank - 1].cls}">${medalInfo[r.rank - 1].label}</span>` : `<strong>#${r.rank}</strong>`}</td>
                        <td><strong>${TKM.esc(r.fullName)}</strong> ${Number(r.employeeId) === Number(me.employeeId) ? `<span class="badge badge-dark">You</span>` : ""}</td>
                        <td>${TKM.esc(r.department)}</td>
                        <td>${r.totalCompletedTasks}</td>
                        <td>${r.totalCompletedProjects}</td>
                        <td>${r.earlyCompletions} / ${r.onTimeCompletions} / ${r.lateCompletions}</td>
                        <td><strong>${r.totalPoints}</strong></td>
                        <td><div class="perf-badges-wrap">${(r.badges || []).slice(0, 2).map(renderEmpPerfBadgeChip).join("") || "—"}</div></td>
                      </tr>`
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>
            </div>`
          : ""
      }
    `;

    document.getElementById("emp-perf-period").addEventListener("change", (e) => {
      empPerfPeriod = e.target.value;
      renderPerformance();
    });
  }

  function renderTasks() {
    const { tasks } = cache;
    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h3>Assigned Tasks</h3>
          <button type="button" class="btn btn-primary btn-sm" id="emp-create-task-btn">+ Create Task</button>
        </div>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead>
              <tr>
                <th>Task</th>
                <th>Project</th>
                <th>Priority</th>
                <th>Progress</th>
                <th>Status</th>
                <th>Due</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                tasks.length === 0
                  ? `<tr><td colspan="7">No tasks assigned.</td></tr>`
                  : tasks
                      .map(
                        (t) => `
                <tr>
                  <td><div class="task-cell-ellipsis" title="${TKM.esc(t.title)}"><strong>${TKM.esc(t.title)}</strong></div></td>
                  <td><div class="task-cell-ellipsis" title="${TKM.esc(t.project_name)} (${TKM.esc(t.company_name)})">${TKM.esc(t.project_name)}</div></td>
                  <td><span class="badge badge-gray">${TKM.esc(t.priority)}</span></td>
                  <td>${t.progress_percent}%</td>
                  <td>${TKM.statusBadge(t.status)}</td>
                  <td>${TKM.esc(t.due_date || "—")}</td>
                  <td>
                    <div class="table-actions-inline">
                      ${
                        t.status === "Pending"
                          ? `<button type="button" class="table-icon-btn" data-task-accept="${t.id}" data-tooltip="Accept" title="Accept" aria-label="Accept">${TKM.icons.check}</button>
                             <button type="button" class="table-icon-btn" data-task-transfer="${t.id}" data-tooltip="Ask to Transfer" title="Ask to Transfer" aria-label="Ask to Transfer">${TKM.icons.transfer}</button>`
                          : t.status !== "Completed" && t.status !== "Cancelled" && t.status !== "Rejected"
                            ? `<button type="button" class="table-icon-btn" data-task-update="${t.id}" data-tooltip="Update / Submit" title="Update / Submit" aria-label="Update / Submit">${TKM.icons.edit}</button>
                               <button type="button" class="table-icon-btn" data-task-transfer="${t.id}" data-tooltip="Ask to Transfer" title="Ask to Transfer" aria-label="Ask to Transfer">${TKM.icons.transfer}</button>`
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

    TKM.els.contentArea.querySelectorAll("[data-task-accept]").forEach((btn) =>
      btn.addEventListener("click", () => taskAction(btn.dataset.taskAccept, { action: "accept" }))
    );
    TKM.els.contentArea.querySelectorAll("[data-task-transfer]").forEach((btn) =>
      btn.addEventListener("click", () => openAskTransferModal(Number(btn.dataset.taskTransfer)))
    );
    TKM.els.contentArea.querySelectorAll("[data-task-update]").forEach((btn) =>
      btn.addEventListener("click", () => openTaskUpdateModal(Number(btn.dataset.taskUpdate)))
    );

    document.getElementById("emp-create-task-btn").addEventListener("click", () => {
      const projects = cache.projects || [];
      TKM.openModal(
        "Create Task",
        `
        <form id="emp-create-task-form" class="form-grid">
          <div class="form-group"><label>Project (Optional)</label>
            <select id="et-proj">
              <option value="">No Project (Standalone Task)</option>
              ${projects.map((p) => `<option value="${p.id}">${TKM.esc(p.project_name)}</option>`).join("")}
            </select>
          </div>
          <div class="form-group"><label>Priority</label>
            <select id="et-priority">
              <option>Low</option>
              <option selected>Medium</option>
              <option>High</option>
              <option>Urgent</option>
            </select>
          </div>
          <div class="form-group full"><label>Task Title</label><input id="et-title" required></div>
          <div class="form-group"><label>Due Date</label><input type="date" id="et-due"></div>
          <div class="form-group full"><label>Description</label><textarea id="et-desc" rows="3" placeholder="Describe the task..."></textarea></div>
          <div class="form-group full"><button type="submit" class="btn btn-primary btn-full">Create Task</button></div>
        </form>`
      );
      document.getElementById("emp-create-task-form").addEventListener("submit", (e) => {
        e.preventDefault();
        TKM.safeRun(async () => {
          const projVal = document.getElementById("et-proj").value;
          await TKM.request("/api/employee/tasks", {
            method: "POST",
            body: JSON.stringify({
              projectId: projVal ? Number(projVal) : null,
              priority: document.getElementById("et-priority").value,
              title: document.getElementById("et-title").value,
              dueDate: document.getElementById("et-due").value,
              description: document.getElementById("et-desc").value
            })
          });
          TKM.closeModal();
          TKM.toast("Task created.");
          await loadData();
        });
      });
    });
  }

  function openAskTransferModal(taskId) {
    const t = cache.tasks.find((item) => item.id === taskId);
    if (!t) return;
    TKM.openModal(
      `Ask to Transfer: ${t.title}`,
      `
      <form id="ask-transfer-form" class="stack-form">
        <div class="form-group">
          <label>Reason for Transfer Request</label>
          <textarea id="at-reason" rows="3" placeholder="Explain why you want this task transferred to another team member..." required></textarea>
        </div>
        <button type="submit" class="btn btn-primary btn-full">Send Transfer Request to Admin</button>
      </form>`
    );
    document.getElementById("ask-transfer-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      await taskAction(taskId, {
        action: "ask_transfer",
        completionNotes: document.getElementById("at-reason").value
      });
      TKM.closeModal();
      TKM.toast("Transfer request sent to Admin.");
    });
  }

  async function taskAction(id, payload) {
    try {
      await TKM.request(`/api/employee/tasks/${id}/respond`, {
        method: "POST",
        body: JSON.stringify(payload)
      });
      TKM.toast("Task updated.");
      await loadData();
    } catch (err) {
      TKM.toast(err.message);
    }
  }

  function isDigitalMarketingContext(projectId) {
    const pattern = /digital\s*marketing|marketing|video\s*edit/i;
    const p = cache && cache.profile ? cache.profile : {};
    if (pattern.test(p.department || "") || pattern.test(p.designation || "")) {
      return true;
    }
    if (projectId && cache && Array.isArray(cache.projects)) {
      const proj = cache.projects.find((x) => Number(x.id) === Number(projectId));
      if (proj && pattern.test(proj.category || "")) return true;
    }
    return false;
  }

  function bindPhotoFileToInput(fileInputId, urlInputId) {
    const fileEl = document.getElementById(fileInputId);
    const urlEl = document.getElementById(urlInputId);
    if (!fileEl || !urlEl) return;
    fileEl.addEventListener("change", () => {
      const file = fileEl.files && fileEl.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        urlEl.value = String(reader.result || "");
      };
      reader.readAsDataURL(file);
    });
  }

  function openTaskUpdateModal(taskId) {
    const t = cache.tasks.find((item) => item.id === taskId);
    if (!t) return;
    const showDmAssets = isDigitalMarketingContext(t.project_id);
    TKM.openModal(
      `Update Task: ${t.title}`,
      `
      <form id="task-update-form" class="stack-form">
        <div class="form-group">
          <label>Progress (%)</label>
          <input type="number" id="tu-progress" min="0" max="100" value="${t.progress_percent}" required>
        </div>
        <div class="form-group">
          <label>Submission / Work Link</label>
          <input type="url" id="tu-link" value="${TKM.esc(t.submission_link || "")}" placeholder="https://...">
        </div>
        ${
          showDmAssets
            ? `
          <div class="form-group">
            <label>Video Asset (Google Drive Link)</label>
            <input type="url" id="tu-video-link" value="${TKM.esc(t.asset_video_link || "")}" placeholder="https://drive.google.com/...">
          </div>
          <div class="form-group">
            <label>Photo Asset (Link or Upload Image)</label>
            <input type="text" id="tu-photo-url" value="${TKM.esc(t.asset_photo_url || "")}" placeholder="https://... or choose file below">
            <input type="file" id="tu-photo-file" accept="image/*" style="margin-top:0.4rem;padding:0.35rem;">
          </div>`
            : ""
        }
        <div class="form-group">
          <label>Completion Notes / Comments</label>
          <textarea id="tu-notes" rows="3">${TKM.esc(t.completion_notes || "")}</textarea>
        </div>
        <div style="display:flex;gap:0.6rem;justify-content:flex-end;">
          <button type="submit" class="btn btn-dark">Save Progress</button>
          <button type="button" id="tu-submit-done" class="btn btn-primary">Submit Completed</button>
        </div>
      </form>`
    );

    if (showDmAssets) bindPhotoFileToInput("tu-photo-file", "tu-photo-url");

    const getAssetPayload = () =>
      showDmAssets
        ? {
            assetVideoLink: document.getElementById("tu-video-link").value.trim(),
            assetPhotoUrl: document.getElementById("tu-photo-url").value.trim()
          }
        : {};

    document.getElementById("task-update-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      await taskAction(taskId, {
        action: "progress",
        progressPercent: Number(document.getElementById("tu-progress").value),
        submissionLink: document.getElementById("tu-link").value,
        completionNotes: document.getElementById("tu-notes").value,
        ...getAssetPayload()
      });
      TKM.closeModal();
    });

    document.getElementById("tu-submit-done").addEventListener("click", async () => {
      await taskAction(taskId, {
        action: "submit",
        submissionLink: document.getElementById("tu-link").value,
        completionNotes: document.getElementById("tu-notes").value,
        ...getAssetPayload()
      });
      TKM.closeModal();
    });
  }

  function renderCompletionLogs() {
    const { projects, recentLogs, projectFeedback = [] } = cache;
    const today = new Date().toISOString().slice(0, 10);
    const firstProjId = projects[0] ? projects[0].id : null;
    const initialShowDm = isDigitalMarketingContext(firstProjId);

    if (projectFeedback.some((fb) => Number(fb.seen_by_employee || 0) === 0)) {
      const seenNowIso = new Date().toISOString();
      projectFeedback.forEach((fb) => {
        if (Number(fb.seen_by_employee || 0) === 0) {
          fb.seen_by_employee = 1;
          fb.seen_at = fb.seen_at || seenNowIso;
        }
      });
      TKM.request("/api/employee/feedback/mark-seen", { method: "POST" }).catch(() => {});
    }

    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h3>Update Project Completion Log</h3>
            <p style="font-size:0.84rem;color:var(--color-text-muted);">Every update is immediately visible in the client's individual portal.</p>
          </div>
        </div>
        <form id="completion-log-form" class="form-grid">
          <div class="form-group">
            <label>Assigned Project</label>
            <select id="cl-project" required>
              ${
                projects.length === 0
                  ? `<option value="">No assigned projects</option>`
                  : projects.map((p) => `<option value="${p.id}">${TKM.esc(p.project_name)} (${TKM.esc(p.company_name)})</option>`).join("")
              }
            </select>
          </div>
          <div class="form-group">
            <label>Current Status</label>
            <select id="cl-status" required>
              <option>In Progress</option>
              <option>Under Review</option>
              <option>Client Review</option>
              <option>Completed</option>
              <option>On Hold</option>
              <option>Assigned</option>
              <option>Not Started</option>
            </select>
          </div>
          <div class="form-group">
            <label>Work Completed</label>
            <input type="text" id="cl-work" placeholder="e.g. Payment gateway & checkout deployed" required>
          </div>
          <div class="form-group">
            <label>Completion Date</label>
            <input type="date" id="cl-date" value="${today}" required>
          </div>
          <div class="form-group">
            <label>Project Link / Preview Link</label>
            <input type="text" id="cl-link" placeholder="https://staging.techkeymonk.com/...">
          </div>
          <div class="form-group">
            <label>Overall Completion %</label>
            <input type="number" id="cl-progress" min="0" max="100" value="80">
          </div>
          <div class="form-group full">
            <label>Work Description</label>
            <textarea id="cl-desc" rows="2" placeholder="Describe the completed milestone..." required></textarea>
          </div>
          <div class="form-group full">
            <label>Additional Notes</label>
            <input type="text" id="cl-notes" placeholder="Optional client notes">
          </div>
          <div class="form-group full" id="cl-dm-assets" ${initialShowDm ? "" : "hidden"} style="border-top:1px solid var(--color-border);padding-top:0.75rem;">
            <strong style="font-size:0.85rem;display:block;margin-bottom:0.5rem;">Upload Assets (Digital Marketing &amp; Video Editing)</strong>
            <div class="form-grid">
              <div class="form-group">
                <label>Video (Google Drive Link)</label>
                <input type="url" id="cl-video-link" placeholder="https://drive.google.com/...">
              </div>
              <div class="form-group">
                <label>Photo (Link or Upload Image)</label>
                <input type="text" id="cl-photo-url" placeholder="https://... or choose file below">
                <input type="file" id="cl-photo-file" accept="image/*" style="margin-top:0.4rem;padding:0.35rem;">
              </div>
            </div>
          </div>
          <div class="form-group full">
            <button type="submit" class="btn btn-primary" ${projects.length === 0 ? "disabled" : ""}>
              Publish Completion Log to Client Portal
            </button>
          </div>
        </form>
      </div>

      <div class="card">
        <div class="card-header"><h3>Your Submitted Logs</h3></div>
        <div class="table-wrap task-table-scroll">
          <table class="data-table task-table-single">
            <thead><tr><th>Project</th><th>Work Completed</th><th>Link / Assets</th><th>Status</th><th>Date</th></tr></thead>
            <tbody>
              ${
                recentLogs.length === 0
                  ? `<tr><td colspan="5">No logs yet.</td></tr>`
                  : recentLogs
                      .map(
                        (l) => `
                <tr>
                  <td><strong>${TKM.esc(l.project_name)}</strong></td>
                  <td>${TKM.esc(l.work_completed)}</td>
                  <td>
                    ${l.project_link ? `<a href="${TKM.esc(l.project_link)}" target="_blank" style="color:var(--color-accent);">Project &nearr;</a>` : "—"}
                    ${l.asset_video_link ? `<br><a href="${TKM.esc(l.asset_video_link)}" target="_blank" style="color:var(--color-accent);font-size:0.8rem;">Video Drive &nearr;</a>` : ""}
                    ${l.asset_photo_url ? `<br><a href="${TKM.esc(l.asset_photo_url)}" target="_blank" style="color:var(--color-accent);font-size:0.8rem;">Photo Asset &nearr;</a>` : ""}
                  </td>
                  <td>${TKM.statusBadge(l.status)}</td>
                  <td>${TKM.esc(l.completion_date)}</td>
                </tr>`
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h3>Client Project Feedback (${projectFeedback.length})</h3></div>
        ${
          projectFeedback.length === 0
            ? `<p style="font-size:0.85rem;color:var(--color-text-muted);">No client feedback received yet.</p>`
            : `<ul class="timeline-list">
              ${projectFeedback
                .map(
                  (fb) => `
                <li class="timeline-item">
                  <div style="display:flex;justify-content:space-between;gap:0.5rem;align-items:center;flex-wrap:wrap;">
                    <strong>${TKM.esc(fb.project_name)} — ${TKM.esc(fb.client_name)}</strong>
                    <div style="display:flex;align-items:center;gap:0.45rem;">
                      <span style="font-weight:700;font-size:0.8rem;color:#0099FF;">&#10003;&#10003; Seen${fb.seen_at ? ` (${TKM.esc(TKM.formatLocalTime(fb.seen_at))})` : ""}</span>
                      <small style="color:var(--color-text-muted);">${TKM.esc(TKM.formatLocalTime(fb.created_at))}</small>
                    </div>
                  </div>
                  ${fb.comment_text ? `<p style="margin:0.25rem 0;font-size:0.86rem;">${TKM.esc(fb.comment_text)}</p>` : ""}
                  ${fb.voice_data ? `<audio controls src="${TKM.esc(fb.voice_data)}" style="margin-top:0.35rem;max-width:100%;height:34px;"></audio>` : ""}
                  ${
                    fb.employee_reply || fb.employee_reply_voice
                      ? `<div style="margin-top:0.45rem;padding:0.45rem 0.65rem;border-radius:6px;background:var(--color-bg-subtle, #f2f4f7);border-left:3px solid #0099FF;font-size:0.82rem;">
                          ${fb.employee_reply ? `<div><strong>Your Reply:</strong> ${TKM.esc(fb.employee_reply)}</div>` : `<div><strong>Your Voice Reply:</strong></div>`}
                          ${fb.employee_reply_voice ? `<audio controls src="${TKM.esc(fb.employee_reply_voice)}" style="margin-top:0.35rem;max-width:100%;height:34px;"></audio>` : ""}
                        </div>`
                      : ""
                  }
                  <form class="emp-fb-reply-form" data-reply-fb="${fb.id}" style="display:flex;flex-direction:column;gap:0.45rem;margin-top:0.5rem;">
                    <div style="display:flex;gap:0.45rem;flex-wrap:wrap;align-items:center;">
                      <input type="text" class="emp-fb-reply-input" placeholder="${fb.employee_reply || fb.employee_reply_voice ? "Update your reply..." : "Reply to client feedback..."}" style="flex:1;min-width:180px;">
                      <button type="button" class="btn btn-outline btn-sm emp-fb-record-btn">Record Voice</button>
                      <button type="button" class="btn btn-sm emp-fb-clear-voice" hidden>Clear Voice</button>
                      <button type="submit" class="btn btn-dark btn-sm">Reply</button>
                    </div>
                    <span class="emp-fb-voice-status" style="font-size:0.76rem;color:var(--color-text-muted);"></span>
                    <audio class="emp-fb-audio-preview" controls hidden style="width:100%;height:34px;"></audio>
                    <input type="hidden" class="emp-fb-voice-data">
                  </form>
                </li>`
                )
                .join("")}
            </ul>`
        }
      </div>
    `;

    TKM.els.contentArea.querySelectorAll(".emp-fb-reply-form").forEach((replyForm) => {
      const recordBtn = replyForm.querySelector(".emp-fb-record-btn");
      const clearBtn = replyForm.querySelector(".emp-fb-clear-voice");
      const statusEl = replyForm.querySelector(".emp-fb-voice-status");
      const audioPreview = replyForm.querySelector(".emp-fb-audio-preview");
      const voiceInput = replyForm.querySelector(".emp-fb-voice-data");
      let mediaRecorder = null;
      let chunks = [];

      const setVoiceData = (dataUrl, label) => {
        voiceInput.value = dataUrl || "";
        if (dataUrl) {
          audioPreview.src = dataUrl;
          audioPreview.hidden = false;
          clearBtn.hidden = false;
          statusEl.textContent = label || "Voice reply attached";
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
          TKM.toast("Voice recording is not supported in this browser.");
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
            if (blob.size > 3 * 1024 * 1024) {
              TKM.toast("Voice reply must be under 3 MB.");
              return;
            }
            const reader = new FileReader();
            reader.onload = () => setVoiceData(String(reader.result || ""), "Voice reply recorded");
            reader.readAsDataURL(blob);
          };
          mediaRecorder.start();
          recordBtn.textContent = "Stop Recording";
          statusEl.textContent = "Recording... click Stop Recording when done.";
        } catch (err) {
          TKM.toast(`Microphone error: ${err.message}`);
        }
      });

      replyForm.addEventListener("submit", (e) => {
        e.preventDefault();
        TKM.safeRun(async () => {
          const fbId = Number(replyForm.dataset.replyFb);
          const replyText = replyForm.querySelector(".emp-fb-reply-input").value.trim();
          const replyVoiceData = voiceInput.value.trim();
          if (!replyText && !replyVoiceData) {
            TKM.toast("Please enter a reply or record a voice message.");
            return;
          }
          await TKM.request(`/api/employee/feedback/${fbId}/reply`, {
            method: "POST",
            body: JSON.stringify({ replyText, replyVoiceData })
          });
          delete replyForm.dataset.dirty;
          TKM.toast("Reply sent to client!");
          await loadData();
        });
      });
    });

    bindPhotoFileToInput("cl-photo-file", "cl-photo-url");
    const clProjectSelect = document.getElementById("cl-project");
    if (clProjectSelect) {
      clProjectSelect.addEventListener("change", () => {
        const dmBox = document.getElementById("cl-dm-assets");
        if (dmBox) dmBox.hidden = !isDigitalMarketingContext(clProjectSelect.value);
      });
    }

    const form = document.getElementById("completion-log-form");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const dmBox = document.getElementById("cl-dm-assets");
        const includeDm = dmBox && !dmBox.hidden;
        const res = await TKM.request("/api/employee/completion-logs", {
          method: "POST",
          body: JSON.stringify({
            projectId: Number(document.getElementById("cl-project").value),
            status: document.getElementById("cl-status").value,
            workCompleted: document.getElementById("cl-work").value,
            completionDate: document.getElementById("cl-date").value,
            projectLink: document.getElementById("cl-link").value,
            progressPercent: Number(document.getElementById("cl-progress").value),
            workDescription: document.getElementById("cl-desc").value,
            additionalNotes: document.getElementById("cl-notes").value,
            assetVideoLink: includeDm ? document.getElementById("cl-video-link").value.trim() : "",
            assetPhotoUrl: includeDm ? document.getElementById("cl-photo-url").value.trim() : ""
          })
        });
        if (res && res.log) {
          cache.recentLogs = [res.log, ...(cache.recentLogs || [])].slice(0, 15);
        }
        delete form.dataset.dirty;
        TKM.toast("Completion log published & synced to Client Portal!");
        await loadData();
      } catch (err) {
        TKM.toast(err.message);
      }
    });
  }

  function renderProfile() {
    const p = cache.profile;
    const initials = (p.full_name || "EM")
      .split(" ")
      .map((x) => x[0])
      .join("")
      .slice(0, 2)
      .toUpperCase();

    TKM.els.contentArea.innerHTML = `
      <div class="card">
        <div class="card-header"><h3>Employee Profile (${TKM.esc(p.emp_id)})</h3></div>

        <div class="profile-photo-wrap">
          ${
            p.photo_url
              ? `<img src="${TKM.esc(p.photo_url)}" alt="${TKM.esc(p.full_name)}" class="profile-avatar-lg">`
              : `<div class="profile-avatar-lg">${TKM.esc(initials)}</div>`
          }
          <form id="photo-update-form" style="display:flex;gap:0.6rem;flex-wrap:wrap;align-items:flex-end;flex:1;">
            <div class="form-group" style="flex:1 1 220px;">
              <label>Update Profile Photo (URL or Upload Image)</label>
              <input type="text" id="ep-photo-url" value="${TKM.esc(p.photo_url || "")}" placeholder="https://... or choose file below">
            </div>
            <div class="form-group">
              <label>Upload File</label>
              <input type="file" id="ep-photo-file" accept="image/*" style="padding:0.45rem;">
            </div>
            <button type="submit" class="btn btn-primary btn-sm">Save Photo</button>
          </form>
        </div>

        <div class="form-grid" style="pointer-events:none;user-select:none;" aria-readonly="true">
          <div class="form-group"><label>Full Name</label><input value="${TKM.esc(p.full_name)}" disabled tabindex="-1"></div>
          <div class="form-group"><label>Designation &amp; Department</label><input value="${TKM.esc(p.designation)} — ${TKM.esc(p.department)}" disabled tabindex="-1"></div>
          <div class="form-group"><label>Email</label><input value="${TKM.esc(p.email)}" disabled tabindex="-1"></div>
          <div class="form-group"><label>Phone</label><input value="${TKM.esc(p.phone)}" disabled tabindex="-1"></div>
          <div class="form-group"><label>Joining Date</label><input value="${TKM.esc(p.joining_date)}" disabled tabindex="-1"></div>
          <div class="form-group"><label>Blood Group</label><input value="${TKM.esc(p.blood_group || "—")}" disabled tabindex="-1"></div>
          <div class="form-group"><label>Aadhaar (Encrypted / Masked)</label><input value="${TKM.esc(p.aadhaar_masked)}" disabled tabindex="-1"></div>
          <div class="form-group"><label>PAN (Encrypted / Masked)</label><input value="${TKM.esc(p.pan_masked)}" disabled tabindex="-1"></div>
          <div class="form-group full">
            <label>Social Links</label>
            <div style="padding:0.45rem 0;pointer-events:none;">${TKM.renderSocialIcons(p.social_links)}</div>
          </div>
        </div>
      </div>
    `;

    const fileInput = document.getElementById("ep-photo-file");
    const urlInput = document.getElementById("ep-photo-url");
    fileInput.addEventListener("change", () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        urlInput.value = String(reader.result || "");
      };
      reader.readAsDataURL(file);
    });

    document.getElementById("photo-update-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await TKM.request("/api/employee/profile/photo", {
          method: "PATCH",
          body: JSON.stringify({ photoUrl: urlInput.value })
        });
        TKM.toast("Profile photo updated.");
        await loadData();
      } catch (err) {
        TKM.toast(err.message);
      }
    });
  }

  window.TKM_EMPLOYEE = {
    mount() {
      activeTab = "overview";
      TKM.state.onLiveRefresh = (source) => {
        if (activeTab === "performance" && !["performance_updated", "task_updated", "project_updated"].includes(source)) {
          return;
        }
        loadData();
      };
      try {
        const uid = TKM.state.user ? TKM.state.user.id : "0";
        const raw = localStorage.getItem(`tkm_emp_cache_${uid}`);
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
          if (cache) localStorage.setItem(`tkm_emp_cache_${uid}`, JSON.stringify(cache));
        } catch {
          // Ignore storage errors
        }
      });
    }
  };
})();
