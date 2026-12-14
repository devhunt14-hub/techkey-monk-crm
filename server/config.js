const path = require("node:path");
const crypto = require("node:crypto");

const ROOT_DIR = path.resolve(__dirname, "..");
const IS_VERCEL = Boolean(process.env.VERCEL);

module.exports = {
  PORT: Number(process.env.PORT) || 3000,
  DB_PATH:
    process.env.TKM_DB_PATH ||
    (IS_VERCEL
      ? path.join("/tmp", "techkeymonk.db")
      : path.join(ROOT_DIR, "data", "techkeymonk.db")),
  BACKUP_DIR: IS_VERCEL ? path.join("/tmp", "backups") : path.join(ROOT_DIR, "data", "backups"),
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
