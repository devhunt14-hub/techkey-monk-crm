const fs = require("node:fs");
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
const IS_PRODUCTION = IS_VERCEL || process.env.NODE_ENV === "production";

if (IS_PRODUCTION && (!process.env.TKM_SESSION_SECRET || !process.env.TKM_ENCRYPTION_KEY)) {
  throw new Error(
    "TKM_SESSION_SECRET and TKM_ENCRYPTION_KEY environment variables are required in production."
  );
}

module.exports = {
  PORT: Number(process.env.PORT) || 3000,
  IS_VERCEL,
  IS_PRODUCTION,
  PUBLIC_DIR: path.join(ROOT_DIR, "public"),

  TURSO_DATABASE_URL: process.env.TURSO_DATABASE_URL || "",
  TURSO_AUTH_TOKEN: process.env.TURSO_AUTH_TOKEN || "",

  SMTP_USER: (process.env.SMTP_USER || "").trim(),
  SMTP_PASS: (process.env.SMTP_PASS || "").replace(/\s+/g, ""),
  SMTP_FROM_NAME: (process.env.SMTP_FROM_NAME || "LeadNote").trim(),
  RESET_OTP_RECIPIENT: (process.env.RESET_OTP_RECIPIENT || "techkeymonk@gmail.com").trim(),

  // Secrets (dev fallback only allowed outside production)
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
    latitude: 11.0519611,
    longitude: 77.0146456,
    mobileLatitude: 11.0519611,
    mobileLongitude: 77.0146456,
    desktopLatitude: 11.0519611,
    desktopLongitude: 77.0146456,
    radiusMeters: 100,
    officeWifiIps: [],
    punchInCode: "TKM-2026"
  }
};
