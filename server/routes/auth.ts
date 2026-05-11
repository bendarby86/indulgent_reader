import { Hono } from "hono";
import { settings, users, sessions } from "../db.js";
import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";

const router = new Hono();

const defaultPassphrase = "bookclub";
const sessionTtl = 7 * 24 * 60 * 60 * 1000; // 7 days

router.post("/setup", async (c) => {
  const existing = settings.getPassphrase();
  if (existing) {
    return c.json({ error: "Already configured" }, 409);
  }
  const body = (await c.req.json()) as { passphrase?: string };
  const passphrase = body?.passphrase || defaultPassphrase;
  const hash = createHash("sha256").update(passphrase).digest("hex");
  settings.setPassphrase(hash);
  return c.json({ ok: true });
});

router.post("/login", async (c) => {
  const body = (await c.req.json()) as { passphrase: string; name?: string };
  const passphrase = (body.passphrase || "").trim();
  if (!passphrase) {
    return c.json({ error: "Passphrase is required" }, 400);
  }
  let stored = settings.getPassphrase();

  if (!stored) {
    const hash = createHash("sha256").update(defaultPassphrase).digest("hex");
    settings.setPassphrase(hash);
    stored = hash;
  }

  const hash = createHash("sha256").update(passphrase).digest("hex");
  if (hash !== stored) {
    return c.json({ error: "Wrong passphrase" }, 401);
  }

  let userId: number;
  let userName: string;
  let userColor: string;

  if (body.name?.trim()) {
    const existing = users.getAll().find((u) => u.name === body.name?.trim());
    if (existing) {
      userId = existing.id;
      userName = existing.name;
      userColor = existing.color;
    } else {
      const added = users.add(body.name.trim());
      userId = added.id;
      userName = added.name;
      userColor = added.color;
    }
  } else {
    const added = users.add("Reader");
    userId = added.id;
    userName = added.name;
    userColor = added.color;
  }

  const token = randomUUID();
  sessions.create(token, userId, sessionTtl);

  // Set cookie for SSE connections (EventSource can't send custom headers)
  c.header("Set-Cookie",
    `sessionToken=${token}; Path=/; HttpOnly; SameSite=Strict`
  );

  return c.json({
    ok: true,
    token,
    user: { id: userId, name: userName, color: userColor },
  });
});

router.get("/status", (c) => {
  const configured = !!settings.getPassphrase();
  return c.json({ configured });
});

router.get("/members", (c) => {
  return c.json({ members: users.getAll() });
});

// Auth middleware
export function requireAuth(c: any, next: () => void) {
  // Try custom header first, then cookie (for SSE EventSource connections)
  let token = c.req.header("x-session-token");
  if (!token) {
    try { token = c.req.cookie("sessionToken"); } catch {}
  }
  // Fallback: parse Cookie header directly
  if (!token) {
    const cookieHeader = c.req.header("Cookie") || "";
    const match = cookieHeader.match(/sessionToken=([^;]+)/);
    token = match ? match[1] : null;
  }
  if (!token) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  const row = sessions.get(token);
  if (!row) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  // Renew session if less than 24h remaining
  const remaining = new Date(row.expires_at).getTime() - Date.now();
  if (remaining < 24 * 60 * 60 * 1000) {
    sessions.delete(token);
    sessions.create(token, row.user_id, sessionTtl);
  }
  c.set("userId", row.user_id);
  return next();
}

export function getUserId(c: any): number {
  return c.get("userId");
}

export { router as authRouter, defaultPassphrase };
