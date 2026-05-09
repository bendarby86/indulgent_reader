import { Hono } from "hono";
import { books, annotations as annotationsDb, bookmarks as bookmarksDb } from "../db.js";
import { requireAuth, getUserId } from "./auth.js";
import { sseHub, formatSse } from "../sse.js";
import { join } from "node:path";
import { unlink, mkdir, writeFile } from "node:fs/promises";
import { readFileSync, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";

const router = new Hono();

const UPLOAD_DIR = join(process.cwd(), "storage", "epubs");

// Serve EPUB files without auth (epub.js can't send custom headers via CORS EventSource)
// URLs use UUIDs so they're not guessable
router.get("/:id/file", (c: any) => {
  const id = parseInt(c.req.param("id"));
  const book = books.get(id);
  if (!book) return c.json({ error: "Not found" }, 404);
  if (!existsSync(book.epub_path)) {
    return c.json({ error: "File not found on disk" }, 404);
  }
  const data = readFileSync(book.epub_path);
  return c.body(data, 200, {
    "Content-Type": "application/epub+zip",
  });
});

router.use("*", requireAuth);

router.post("/upload", async (c: any) => {
  await mkdir(UPLOAD_DIR, { recursive: true });

  const formData = await c.req.formData();
  const epubFile = formData.get("epub") as File | null;
  if (!epubFile) {
    return c.json({ error: "No file uploaded" }, 400);
  }

  const title = (formData.get("title") as string) || epubFile.name.replace(".epub", "") || "Untitled";
  const author = (formData.get("author") as string) || "Unknown";
  const userId = getUserId(c);

  const filename = `${randomUUID()}.epub`;
  const epubPath = join(UPLOAD_DIR, filename);
  const buffer = Buffer.from(await epubFile.arrayBuffer());
  await writeFile(epubPath, buffer);

  const info = books.add(title, author, epubPath, epubFile.name, buffer.length, String(userId));

  sseHub.broadcast("books", formatSse("book", {
    type: "uploaded", bookId: info.lastInsertRowid, title, filename: epubFile.name,
  }));

  return c.json({
    ok: true,
    book: {
      id: info.lastInsertRowid,
      title,
      author,
      filename: epubFile.name,
      size: buffer.length,
    },
  });
});

router.get("/", (c: any) => {
  const userId = getUserId(c);
  const all = books.getAll();
  const result = all.map((b) => ({
    ...b,
    annotationCount: annotationsDb.countByBook(b.id),
    bookmarkCount: bookmarksDb.countByBook(b.id),
    progress: books.progressOf(b.id, userId),
  }));
  return c.json({ books: result });
});

router.post("/:id/progress", async (c: any) => {
  const id = parseInt(c.req.param("id"));
  const book = books.get(id);
  if (!book) return c.json({ error: "Not found" }, 404);

  const userId = getUserId(c);
  const body = await c.req.json();

  books.saveProgress(id, userId, body.chapterHref, body.cfi, body.currentLocation, body.totalLocations);

  sseHub.broadcast("books", formatSse("progress", {
    bookId: id,
    userId,
    chapterHref: body.chapterHref,
    pctComplete: books.progressOf(id, userId)?.pct_complete ?? 0,
  }));

  return c.json({ ok: true });
});

router.get("/:id/progress", (c: any) => {
  const id = parseInt(c.req.param("id"));
  const book = books.get(id);
  if (!book) return c.json({ error: "Not found" }, 404);

  const allProgress = books.progressOfAll(id);
  return c.json({ progress: allProgress });
});

router.get("/:id", (c: any) => {
  const id = parseInt(c.req.param("id"));
  const book = books.get(id);
  if (!book) return c.json({ error: "Not found" }, 404);
  return c.json({ book });
});

router.delete("/:id", async (c: any) => {
  const id = parseInt(c.req.param("id"));
  const book = books.get(id);
  if (!book) return c.json({ error: "Not found" }, 404);

  try {
    await unlink(book.epub_path);
  } catch {}

  books.delete(id);

  sseHub.broadcast("books", formatSse("book", {
    type: "deleted", bookId: id,
  }));

  return c.json({ ok: true });
});

export { router as booksRouter };
