import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { authRouter } from "./routes/auth.js";
import { booksRouter } from "./routes/books.js";
import { annotationsRouter } from "./routes/annotations.js";
import { bookmarksRouter } from "./routes/bookmarks.js";
import { sseEndpoints } from "./routes/sse.js";
import { sseHub } from "./sse.js";
import { sessions } from "./db.js";
import { join, extname } from "node:path";
import { readFileSync, existsSync } from "node:fs";

const app = new Hono({ strict: false });

// API routes
app.route("/api/auth", authRouter);
app.route("/api/books", booksRouter);
app.route("/api/annotations", annotationsRouter);
app.route("/api/bookmarks", bookmarksRouter);

app.route("/api/sse", sseEndpoints(sseHub));

// MIME types
const mimeTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".webm": "audio/webm",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".epub": "application/epub+zip",
};

// Helper to serve a file with path traversal protection
function serveFile(c: any, filePath: string, allowedDir: string) {
  const resolved = filePath.replace(/\\/g, '/');
  const allowed = allowedDir.replace(/\\/g, '/');
  if (!resolved.startsWith(allowed)) {
    return c.body("Not Found", 404);
  }
  if (!existsSync(filePath)) {
    return c.body("Not Found", 404);
  }
  const ext = extname(filePath).toLowerCase();
  const mime = mimeTypes[ext] || "application/octet-stream";
  const content = readFileSync(filePath);
  return c.body(content, 200, { "Content-Type": mime });
}

// Serve voice recordings
app.get("/api/voice/:filename", (c) => {
  const filename = c.req.param("filename");
  const voiceDir = join(process.cwd(), "storage", "voice");
  return serveFile(c, join(voiceDir, filename), voiceDir);
});

// Serve static frontend files
app.get("/", (c) => {
  return serveFile(c, join(process.cwd(), "public", "index.html"), join(process.cwd(), "public"));
});

app.get("/css/:file", (c) => {
  const file = c.req.param("file");
  const cssDir = join(process.cwd(), "public", "css");
  return serveFile(c, join(cssDir, file), cssDir);
});

app.get("/js/:file", (c) => {
  const file = c.req.param("file");
  const jsDir = join(process.cwd(), "public", "js");
  return serveFile(c, join(jsDir, file), jsDir);
});

// Serve other static files from public/ (manifest, icons, etc.)
app.get("/:file", (c) => {
  const file = c.req.param("file");
  const publicDir = join(process.cwd(), "public");
  const filePath = join(publicDir, file);
  if (!filePath.replace(/\\/g, "/").startsWith(publicDir.replace(/\\/g, "/"))) {
    return c.body("Not Found", 404);
  }
  return serveFile(c, filePath, publicDir);
});

const port = parseInt(process.env.PORT || "3456");

// Clean up expired sessions every hour
setInterval(() => sessions.cleanup(), 60 * 60 * 1000);

console.log(`
  ╭──────────────────────────────────────╮
  │                                      │
  │    The Study — Book Club Reader      │
  │                                      │
  │    http://localhost:${port}           │
  │                                      │
  │    Default passphrase: bookclub      │
  │                                      │
  ╰──────────────────────────────────────╯
`);

serve({ fetch: app.fetch, port });
