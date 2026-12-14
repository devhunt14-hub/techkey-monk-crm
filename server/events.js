// Real-time Server-Sent Events (SSE) hub + Firebase RTDB mirror for live updates across Admin, Employee, and Client portals
const { syncWorkspaceSnapshot } = require("./firebase");
const subscribers = new Set();

function addSubscriber(res, user) {
  const entry = { res, user };
  subscribers.add(entry);

  const heartbeat = setInterval(() => {
    try {
      res.write(`: ping\n\n`);
    } catch {
      clearInterval(heartbeat);
      subscribers.delete(entry);
    }
  }, 25000);

  res.on("close", () => {
    clearInterval(heartbeat);
    subscribers.delete(entry);
  });
}

function broadcastEvent(eventType, payload = {}, targetFilter = null) {
  const message = `event: ${eventType}\ndata: ${JSON.stringify({
    type: eventType,
    timestamp: new Date().toISOString(),
    ...payload
  })}\n\n`;

  for (const sub of subscribers) {
    if (typeof targetFilter === "function" && !targetFilter(sub.user)) {
      continue;
    }
    try {
      sub.res.write(message);
    } catch {
      subscribers.delete(sub);
    }
  }

  // Mirror latest workspace snapshot to Firebase Realtime Database asynchronously
  try {
    const { db } = require("./db");
    syncWorkspaceSnapshot(db).catch(() => {});
  } catch {
    // Ignore if db is still initializing
  }
}

module.exports = { addSubscriber, broadcastEvent };
