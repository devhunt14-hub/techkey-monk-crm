const { db, createNotification } = require("./db");

const VAPID_KEY = "web_push_vapid";
const SUBS_KEY = "admin_push_subscriptions";

let webpushPromise = null;
async function loadWebPush() {
  if (!webpushPromise) {
    webpushPromise = import("web-push").then((mod) => mod.default || mod);
  }
  return webpushPromise;
}

async function getVapidKeys() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    return {
      publicKey: process.env.VAPID_PUBLIC_KEY,
      privateKey: process.env.VAPID_PRIVATE_KEY
    };
  }
  try {
    const raw = db.getSetting(VAPID_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.publicKey && parsed.privateKey) return parsed;
    }
  } catch {
    // regenerate below
  }
  const wp = await loadWebPush();
  const generated = wp.generateVAPIDKeys();
  db.setSetting(VAPID_KEY, JSON.stringify(generated));
  return generated;
}

async function getConfiguredWebPush() {
  const wp = await loadWebPush();
  const keys = await getVapidKeys();
  wp.setVapidDetails("mailto:admin@techkeymonk.com", keys.publicKey, keys.privateKey);
  return { webpush: wp, publicKey: keys.publicKey };
}

function getAdminSubscriptions() {
  try {
    const raw = db.getSetting(SUBS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveAdminSubscription(userId, subscription) {
  if (!subscription || !subscription.endpoint) return [];
  const list = getAdminSubscriptions().filter((s) => s.endpoint !== subscription.endpoint);
  list.push({
    userId: Number(userId),
    endpoint: subscription.endpoint,
    keys: subscription.keys || {},
    expirationTime: subscription.expirationTime ?? null,
    updatedAt: new Date().toISOString()
  });
  db.setSetting(SUBS_KEY, JSON.stringify(list));
  return list;
}

function removeAdminSubscription(endpoint) {
  if (!endpoint) return [];
  const next = getAdminSubscriptions().filter((s) => s.endpoint !== endpoint);
  db.setSetting(SUBS_KEY, JSON.stringify(next));
  return next;
}

async function sendAdminPushNotification(title, body, { tag = "attendance", url = "/admin" } = {}) {
  const subs = getAdminSubscriptions();
  if (subs.length === 0) return { sent: 0, removed: 0 };

  const { webpush: wp } = await getConfiguredWebPush();
  const payload = JSON.stringify({
    title,
    body,
    tag,
    url,
    timestamp: Date.now()
  });

  const expiredEndpoints = [];
  let sent = 0;

  await Promise.allSettled(
    subs.map(async (sub) => {
      try {
        await wp.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: sub.keys,
            expirationTime: sub.expirationTime
          },
          payload,
          { TTL: 3600, urgency: "high" }
        );
        sent += 1;
      } catch (err) {
        if (err && (err.statusCode === 404 || err.statusCode === 410)) {
          expiredEndpoints.push(sub.endpoint);
        }
      }
    })
  );

  if (expiredEndpoints.length > 0) {
    const expiredSet = new Set(expiredEndpoints);
    const cleaned = getAdminSubscriptions().filter((s) => !expiredSet.has(s.endpoint));
    db.setSetting(SUBS_KEY, JSON.stringify(cleaned));
  }

  return { sent, removed: expiredEndpoints.length };
}

async function notifyAdminsWithPush(title, message, category = "attendance", url = "/admin") {
  const admins = db.all("users", (u) => u.role === "ADMIN" && u.is_active === 1);
  admins.forEach((a) => createNotification(a.id, title, message, category));
  try {
    await Promise.race([
      sendAdminPushNotification(title, message, { tag: category, url }),
      new Promise((resolve) => setTimeout(resolve, 3500))
    ]);
  } catch {
    // Ignore transient push errors so attendance action still succeeds
  }
}

module.exports = {
  getVapidKeys,
  getAdminSubscriptions,
  saveAdminSubscription,
  removeAdminSubscription,
  sendAdminPushNotification,
  notifyAdminsWithPush
};
