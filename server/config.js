const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const ROOT_DIR = path.resolve(__dirname, "..");
const ENV_PATH = path.join(ROOT_DIR, ".env");

if (fs.existsSync(ENV_PATH)) {
  const lines = fs.readFileSync(ENV_PATH, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

const IS_VERCEL = Boolean(process.env.VERCEL);

module.exports = {
  PORT: Number(process.env.PORT) || 3000,
  // Local SQLite is only an ephemeral query cache; Firebase RTDB is the primary database.
  DB_PATH:
    process.env.TKM_DB_PATH ||
    path.join(os.tmpdir(), "techkeymonk.db"),
  BACKUP_DIR: IS_VERCEL ? path.join("/tmp", "backups") : path.join(os.tmpdir(), "tkm-backups"),
  PUBLIC_DIR: path.join(ROOT_DIR, "public"),

  // Secrets (derive deterministic dev fallback only when env vars are unset)
  SESSION_SECRET:
    process.env.TKM_SESSION_SECRET ||
    crypto.createHash("sha256").update("tkm-workspace-session-dev-secret").digest("hex"),
  ENCRYPTION_KEY: crypto
    .createHash("sha256")
    .update(process.env.TKM_ENCRYPTION_KEY || "tkm-workspace-pii-aes256-dev-key")
    .digest(),

  TOKEN_TTL_MS: 1000 * 60 * 60 * 12, // 12 hours

  DEFAULT_OFFICE: {
    name: "Techkey Monk HQ — Coimbatore",
    address: "No-59/1, Second Floor, RKR Complex, BKR Road, New Siddhapudur, Coimbatore 641044",
    latitude: 11.0168,
    longitude: 76.9558,
    radiusMeters: 250
  }
};
