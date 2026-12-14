const path = require("node:path");
const express = require("express");
const cookieParser = require("cookie-parser");
const config = require("./config");
const { db } = require("./db"); // Initialize & seed SQLite DB
const { verifyToken } = require("./security");
const { addSubscriber } = require("./events");
const { syncWorkspaceSnapshot, ensureFreshFromFirebase, getFirebaseStatus } = require("./firebase");

const authRoutes = require("./routes/auth");
const adminRoutes = require("./routes/admin");
const employeeRoutes = require("./routes/employee");
const clientRoutes = require("./routes/client");
const billingRoutes = require("./routes/billing");
const notificationRoutes = require("./routes/notifications");

const app = express();

app.use(express.json({ limit: "2mb" }));
app.use(cookieParser());

// Firebase RTDB is the primary database across all environments (local and Vercel).
// Hydrate the ephemeral SQLite cache before handling API requests and persist mutations back to RTDB.
app.use(async (req, res, next) => {
  if (
    req.path.startsWith("/api/") &&
    req.path !== "/api/health" &&
    req.path !== "/api/firebase/status"
  ) {
    await ensureFreshFromFirebase(db).catch(() => false);

    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      const origJson = res.json.bind(res);
      res.json = (body) => {
        if (res.statusCode >= 200 && res.statusCode < 400) {
          syncWorkspaceSnapshot(db)
            .catch(() => false)
            .finally(() => origJson(body));
        } else {
          origJson(body);
        }
        return res;
      };
    }
  }
  next();
});

// Health & Firebase RTDB sync status
app.get("/api/health", (req, res) => {
  res.json({ status: "ok", service: "Techkey Monk Workspace", firebase: getFirebaseStatus() });
});

app.get("/api/firebase/status", (req, res) => {
  res.json(getFirebaseStatus());
});

// Real-time SSE stream
app.get("/api/events", (req, res) => {
  const token = (req.cookies && req.cookies.tkm_token) || req.query.token;
  const user = verifyToken(token);
  if (!user) return res.status(401).end();

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") res.flushHeaders();
  res.write(`event: connected\ndata: ${JSON.stringify({ role: user.role })}\n\n`);

  addSubscriber(res, user);
});

// API Routes
app.use("/api/auth", authRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/employee", employeeRoutes);
app.use("/api/client", clientRoutes);
app.use("/api/billing", billingRoutes);
app.use("/api/notifications", notificationRoutes);

// Serve Frontend (clean routes + static files)
app.get("/admin", (req, res) => res.sendFile(path.join(config.PUBLIC_DIR, "admin.html")));
app.get("/employee", (req, res) => res.sendFile(path.join(config.PUBLIC_DIR, "employee.html")));
app.get("/client", (req, res) => res.sendFile(path.join(config.PUBLIC_DIR, "client.html")));
app.use(express.static(config.PUBLIC_DIR));

app.use((err, req, res, next) => {
  console.error("Unhandled error:", err);
  res.status(500).json({ error: "Internal server error" });
});

if (require.main === module) {
  app.listen(config.PORT, () => {
    console.log(`Techkey Monk Workspace running on http://localhost:${config.PORT}`);
    ensureFreshFromFirebase(db).then(() => {
      const status = getFirebaseStatus();
      if (status.connected) {
        console.log("Firebase RTDB primary connected:", status.databaseURL);
      } else {
        console.log("Firebase RTDB status:", status.lastStatus, status.error || "");
      }
    });
  });
}

module.exports = app;
