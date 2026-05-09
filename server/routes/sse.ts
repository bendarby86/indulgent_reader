import { Hono } from "hono";
import { requireAuth } from "./auth.js";
import { SseHub } from "../sse.js";

export const sseEndpoints = (hub: SseHub) => {
  const router = new Hono();

  router.use("*", requireAuth);

  router.get("/annotations", async (c) => {
    const bookId = c.req.query("bookId");
    if (!bookId) {
      return c.json({ error: "bookId required" }, 400);
    }

    const readable = hub.subscribe(`annotations:${bookId}`, c.req.raw.signal);

    return new Response(readable, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  });

  router.get("/books", async (c) => {
    const readable = hub.subscribe("books", c.req.raw.signal);

    return new Response(readable, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  });

  return router;
};
