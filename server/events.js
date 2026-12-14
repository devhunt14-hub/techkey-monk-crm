// Real-time Server-Sent Events (SSE) hub for live updates across Admin, Employee, and Client portals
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
}

module.exports = { addSubscriber, broadcastEvent };
