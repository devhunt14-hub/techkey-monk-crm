const path = require("node:path");
const express = require("express");
const cookieParser = require("cookie-parser");
const config = require("./config");
const { db, getUiSettings } = require("./db");
const { verifyToken } = require("./security");
const { addSubscriber } = require("./events");
const { ensureFreshFromTurso, syncDirtyToTurso, invalidateLocalRevision, getTursoStatus } = require("./turso");

const authRoutes = require("./routes/auth");
const adminRoutes = require("./routes/admin");
const employeeRoutes = require("./routes/employee");
const clientRoutes = require("./routes/client");
const billingRoutes = require("./routes/billing");
const notificationRoutes = require("./routes/notifications");
const website = require("./routes/website");

const app = express();

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "geolocation=(self), microphone=(self)");
  next();
});

// Checked before the body is read or the database is touched
app.use("/api/c", website.requireWebsiteKey);

app.use(express.json({ limit: "2mb" }));
app.use(cookieParser());

// Changes run one at a time and reads never reload the data halfway through one.
// The wait is capped so a slow request cannot hold up a website lead.
let dbQueue = Promise.resolve();
function acquireDb() {
  let release;
  const previous = dbQueue;
  dbQueue = new Promise((resolve) => {
    release = resolve;
  });
  let timer;
  const cap = new Promise((resolve) => {
    timer = setTimeout(resolve, 2500);
  });
  return Promise.race([previous, cap]).then(() => {
    clearTimeout(timer);
    return release;
  });
}

// Turso (libSQL) is the primary database across all environments (local and Vercel).
// Hydrate before API requests and atomically persist dirty tables after mutations.
app.use(async (req, res, next) => {
  if (
    req.path.startsWith("/api/") &&
    req.path !== "/api/health" &&
    req.path !== "/api/turso/status"
  ) {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    const isMutation = ["POST", "PUT", "PATCH", "DELETE"].includes(req.method);
    const release = await acquireDb();
    if (isMutation) res.once("close", release);
    try {
      await ensureFreshFromTurso(db, isMutation);
      if (!isMutation) release();
    } catch (err) {
      release();
      return res.status(503).json({ error: `Turso database connection failed: ${err.message}` });
    }

    if (isMutation) {
      const origJson = res.json.bind(res);
      res.json = (body) => {
        if (res.statusCode >= 200 && res.statusCode < 400) {
          syncDirtyToTurso(db)
            .then(() => origJson(body))
            .catch((err) => {
              db.clearDirtyTables();
              invalidateLocalRevision();
              res.status(err.statusCode || 503);
              return origJson(
                err.statusCode === 409
                  ? { error: err.message, retry: true }
                  : { error: `Turso database save failed: ${err.message}` }
              );
            });
        } else {
          db.clearDirtyTables();
          origJson(body);
        }
        return res;
      };
    }
  }
  next();
});

// Health & Turso status
app.get("/api/health", (req, res) => {
  res.json({ status: "ok", service: "Techkey Monk Workspace", database: getTursoStatus() });
});

app.get("/api/turso/status", (req, res) => {
  res.json(getTursoStatus());
});

// Real-time SSE stream (cookie-authenticated, no token in URL query string)
app.get("/api/events", (req, res) => {
  const token = req.cookies && req.cookies.tkm_token;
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
app.use("/api/c", website.router);
app.use("/api/auth", authRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/employee", employeeRoutes);
app.use("/api/client", clientRoutes);
app.use("/api/billing", billingRoutes);
app.use("/api/notifications", notificationRoutes);
app.get("/api/settings/ui", (req, res) => {
  res.json(getUiSettings());
});

// Serve Frontend (clean routes + static files with no-cache headers)
const sendNoCacheHtml = (file) => (req, res) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  res.sendFile(path.join(config.PUBLIC_DIR, file));
};
app.get("/admin", sendNoCacheHtml("admin.html"));
app.get("/employee", sendNoCacheHtml("employee.html"));
app.get("/client", sendNoCacheHtml("client.html"));
app.get("/forgot-password", sendNoCacheHtml("forgot-password.html"));
app.use(
  express.static(config.PUBLIC_DIR, {
    etag: true,
    lastModified: true,
    maxAge: "1h",
    setHeaders: (res, filePath) => {
      if (filePath.endsWith(".html") || filePath.endsWith("sw.js")) {
        res.setHeader("Cache-Control", "no-cache, must-revalidate");
      } else {
        res.setHeader("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
      }
    }
  })
);

app.use((err, req, res, next) => {
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Invalid JSON payload." });
  }
  console.error("Unhandled error:", err && err.message ? err.message : err);
  res.status(500).json({ error: "Internal server error" });
});

if (require.main === module) {
  app.listen(config.PORT, () => {
    console.log(`Techkey Monk Workspace running on http://localhost:${config.PORT}`);
    ensureFreshFromTurso(db)
      .then(() => {
        const status = getTursoStatus();
        console.log("Turso libSQL primary connected:", status.databaseUrl);
      })
      .catch((err) => {
        console.error("Turso connection error:", err.message);
      });
  });
}

module.exports = app;
