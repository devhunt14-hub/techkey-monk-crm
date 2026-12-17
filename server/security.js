const crypto = require("node:crypto");
const config = require("./config");

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(":")) return false;
  const [salt, keyHex] = storedHash.split(":");
  const keyBuf = Buffer.from(keyHex, "hex");
  const derivedBuf = crypto.scryptSync(String(password), salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

function encryptField(plainText) {
  if (plainText === null || plainText === undefined || plainText === "") return "";
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", config.ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(String(plainText), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

function decryptField(cipherText) {
  if (!cipherText || !cipherText.includes(":")) return "";
  try {
    const [ivHex, tagHex, dataHex] = cipherText.split(":");
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      config.ENCRYPTION_KEY,
      Buffer.from(ivHex, "hex")
    );
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, "hex")),
      decipher.final()
    ]);
    return decrypted.toString("utf8");
  } catch {
    return "";
  }
}

function getLazyDb() {
  return require("./db").db;
}

function getUserTokenVersion(userId) {
  const raw = getLazyDb().getSetting(`token_ver:${Number(userId)}`);
  const ver = Number(raw);
  return Number.isInteger(ver) && ver > 0 ? ver : 1;
}

function bumpUserTokenVersion(userId) {
  const next = getUserTokenVersion(userId) + 1;
  getLazyDb().setSetting(`token_ver:${Number(userId)}`, String(next));
  return next;
}

function signToken(payload) {
  const data = {
    ...payload,
    tv: payload.tv || getUserTokenVersion(payload.id),
    exp: Date.now() + config.TOKEN_TTL_MS
  };
  const encoded = Buffer.from(JSON.stringify(data), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", config.SESSION_SECRET)
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

function verifyToken(token) {
  if (!token || !token.includes(".")) return null;
  const [encoded, sig] = token.split(".");
  const expected = crypto
    .createHmac("sha256", config.SESSION_SECRET)
    .update(encoded)
    .digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!payload.exp || Date.now() > payload.exp) return null;
    if (payload.id) {
      const currentTv = getUserTokenVersion(payload.id);
      if (Number(payload.tv || 1) !== currentTv) return null;
      const activeUser = getLazyDb().find("users", (u) => u.id === Number(payload.id) && u.is_active === 1);
      if (!activeUser) return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function extractToken(req) {
  const authHeader = req.headers.authorization || "";
  if (authHeader.startsWith("Bearer ")) return authHeader.slice(7).trim();
  if (req.cookies && req.cookies.tkm_token) return req.cookies.tkm_token;
  return null;
}

function requireAuth(req, res, next) {
  const token = extractToken(req);
  const user = verifyToken(token);
  if (!user) {
    return res.status(401).json({ error: "Authentication required" });
  }
  req.user = user;
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: "Access denied for your role" });
    }
    next();
  };
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function normalizeIp(ip) {
  let clean = String(ip || "").trim();
  if (!clean) return "";
  if (clean.startsWith("::ffff:")) clean = clean.slice(7);
  if (clean === "::1") clean = "127.0.0.1";
  return clean;
}

function getClientIp(req) {
  const xff = req.headers["x-forwarded-for"];
  if (xff) {
    const first = String(xff).split(",")[0];
    if (first && first.trim()) return normalizeIp(first);
  }
  const candidates = [
    req.headers["x-vercel-forwarded-for"],
    req.headers["cf-connecting-ip"],
    req.headers["x-real-ip"],
    req.ip,
    req.socket && req.socket.remoteAddress
  ];
  for (const c of candidates) {
    const n = normalizeIp(c);
    if (n) return n;
  }
  return "";
}

function ipv4ToInt(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const oct = Number(part);
    if (oct < 0 || oct > 255) return null;
    num = (num << 8) + oct;
  }
  return num >>> 0;
}

function isIpInOfficeWifi(clientIp, allowedIps) {
  const ip = normalizeIp(clientIp);
  if (!ip || !Array.isArray(allowedIps) || allowedIps.length === 0) return false;
  const ipInt = ipv4ToInt(ip);

  for (const rawEntry of allowedIps) {
    const entry = normalizeIp(rawEntry);
    if (!entry) continue;
    if (entry === ip) return true;

    if (entry.includes("/") && ipInt !== null) {
      const [netStr, prefixStr] = entry.split("/");
      const netInt = ipv4ToInt(netStr);
      const prefix = Number(prefixStr);
      if (netInt !== null && Number.isInteger(prefix) && prefix >= 0 && prefix <= 32) {
        const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
        if ((ipInt & mask) === (netInt & mask)) return true;
      }
    } else if (entry.endsWith(".*")) {
      const prefix = entry.slice(0, -1);
      if (ip.startsWith(prefix)) return true;
    }
  }
  return false;
}

module.exports = {
  hashPassword,
  verifyPassword,
  encryptField,
  decryptField,
  signToken,
  verifyToken,
  getUserTokenVersion,
  bumpUserTokenVersion,
  requireAuth,
  requireRole,
  haversineMeters,
  getClientIp,
  isIpInOfficeWifi
};
