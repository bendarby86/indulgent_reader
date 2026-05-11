import { Hono } from "hono";
import { annotations, users, books, bookmarks, db } from "../db.js";
import { requireAuth, getUserId } from "./auth.js";
import { sseHub, formatSse } from "../sse.js";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const router = new Hono();

const VOICE_DIR = join(process.cwd(), "storage", "voice");

router.use("*", requireAuth);

// Get ALL annotations for a book (for scrollbar markers)
router.get("/book/:bookId", (c: any) => {
  const bookId = parseInt(c.req.param("bookId"));
  const book = books.get(bookId);
  if (!book) return c.json({ error: "Book not found" }, 404);

  const allAnnotations = annotations.getByBook(bookId);
  const result = allAnnotations
    .filter((a: any) => a.parent_id == null) // only root annotations
    .map((a: any) => ({
      id: a.id,
      chapter_href: a.chapter_href,
      css_selector: a.css_selector,
      location_index: a.location_index,
      audio_path: a.audio_path,
      duration: a.duration,
      text_excerpt: a.text_excerpt,
      user_name: a.user_name,
      user_color: a.user_color,
      created_at: a.created_at,
    }));

  return c.json({ annotations: result });
});

// Get annotations for a chapter
router.get("/book/:bookId/chapter/:chapterHref", (c: any) => {
  const bookId = parseInt(c.req.param("bookId"));
  const chapterHref = decodeURIComponent(c.req.param("chapterHref"));

  const book = books.get(bookId);
  if (!book) return c.json({ error: "Book not found" }, 404);

  const rootAnnotations = annotations.getByChapter(bookId, chapterHref);
  const result = rootAnnotations.map((a) => {
    const replies = annotations.getReplies(a.id);
    return { ...a, replies, replyCount: replies.length };
  });

  return c.json({ annotations: result });
});

// Export all annotations + bookmarks for a book as JSON
router.get("/export/:bookId", (c: any) => {
  const bookId = parseInt(c.req.param("bookId"));
  const book = books.get(bookId);
  if (!book) return c.json({ error: "Book not found" }, 404);

  const allAnnotations = annotations.getByBook(bookId);
  const allBookmarks = bookmarks.getByBook(bookId);

  // Group annotations by chapter
  const byChapter = new Map<string, Array<any>>();
  allAnnotations.forEach((a) => {
    if (a.parent_id != null) return; // skip replies — they'll be nested under parent
    const chapter = a.chapter_href;
    if (!byChapter.has(chapter)) byChapter.set(chapter, []);
    byChapter.get(chapter)!.push({
      id: a.id,
      textExcerpt: a.text_excerpt,
      note: a.note,
      cfi: a.css_selector,
      startOffset: a.start_offset,
      endOffset: a.end_offset,
      userName: a.user_name,
      userColor: a.user_color,
      audioPath: a.audio_path,
      duration: a.duration,
      createdAt: a.created_at,
      replies: annotations.getReplies(a.id).map((r) => ({
        id: r.id,
        note: r.note,
        userName: r.user_name,
        userColor: r.user_color,
        audioPath: r.audio_path,
        duration: r.duration,
        createdAt: r.created_at,
      })),
    });
  });

  const exportData = {
    book: {
      id: book.id,
      title: book.title,
      author: book.author,
    },
    exportedAt: new Date().toISOString(),
    chapters: Array.from(byChapter.entries()).map(([chapter, anns]) => ({
      chapter,
      annotations: anns,
    })),
    bookmarks: allBookmarks.map((b: any) => ({
      chapterHref: b.chapter_href,
      note: b.note,
      userName: b.user_name,
      createdAt: b.created_at,
    })),
  };

  return c.json(exportData);
});

// Get a single annotation with replies
router.get("/:id", (c: any) => {
  const id = parseInt(c.req.param("id"));
  const annotation = annotations.getOne(id);
  if (!annotation) return c.json({ error: "Not found" }, 404);

  return c.json({
    annotation: {
      ...annotation,
      replies: annotations.getReplies(id),
    },
  });
});

// Create annotation (text-only)
router.post("/", async (c: any) => {
  const userId = getUserId(c);
  const user = users.get(userId);
  if (!user) return c.json({ error: "User not found" }, 404);

  const body = (await c.req.json()) as {
    bookId: number; chapterHref: string; textExcerpt: string;
    cssSelector?: string; startOffset?: number; endOffset?: number;
    parentId?: number; audioPath?: string; duration?: number; note?: string; cfi?: string; locationIndex?: number;
  };

  const book = books.get(body.bookId);
  if (!book) return c.json({ error: "Book not found" }, 404);

  const id = annotations.add({
    bookId: body.bookId,
    chapterHref: body.chapterHref,
    cssSelector: body.cfi || body.cssSelector,
    textExcerpt: body.textExcerpt,
    note: body.note,
    startOffset: body.startOffset,
    endOffset: body.endOffset,
    locationIndex: body.locationIndex,
    userId: user.id,
    userName: user.name,
    userColor: user.color,
    audioPath: body.audioPath,
    duration: body.duration,
    parentId: body.parentId,
  });

  sseHub.broadcast(`annotations:${body.bookId}`, formatSse("annotation", {
    type: "created", bookId: body.bookId, chapterId: body.chapterHref,
    annotationId: id, userId: user.id,
  }));

  const created = annotations.getOne(Number(id));
  return c.json({ annotation: created }, 201);
});

// Create annotation with voice recording
router.post("/with-voice", async (c: any) => {
  await mkdir(VOICE_DIR, { recursive: true });

  const userId = getUserId(c);
  const user = users.get(userId);
  if (!user) return c.json({ error: "User not found" }, 404);

  const formData = await c.req.formData();
  const audioFile = formData.get("audio") as File | null;
  const bookId = parseInt(formData.get("bookId") as string);
  const chapterHref = formData.get("chapterHref") as string;
  const textExcerpt = formData.get("textExcerpt") as string;
  const duration = parseFloat(formData.get("duration") as string) || undefined;
  const parentId = formData.get("parentId") ? parseInt(formData.get("parentId") as string) : undefined;
  const cfi = formData.get("cfi") as string | undefined;
  const locationIndex = formData.get("locationIndex") ? parseInt(formData.get("locationIndex") as string) : undefined;

  const book = books.get(bookId);
  if (!book) return c.json({ error: "Book not found" }, 404);

  let audioPath: string | undefined;
  if (audioFile) {
    const filename = `${randomUUID()}.webm`;
    const path = join(VOICE_DIR, filename);
    const buffer = Buffer.from(await audioFile.arrayBuffer());
    await writeFile(path, buffer);
    audioPath = filename;
  }

  const id = annotations.add({
    bookId,
    chapterHref,
    textExcerpt,
    cssSelector: cfi || undefined,
    locationIndex,
    userId: user.id,
    userName: user.name,
    userColor: user.color,
    audioPath,
    duration,
    parentId,
  });

  sseHub.broadcast(`annotations:${bookId}`, formatSse("annotation", {
    type: "created", bookId, chapterId: chapterHref,
    annotationId: id, userId: user.id,
  }));

  const created = annotations.getOne(Number(id));
  return c.json({ annotation: created }, 201);
});

// Update annotation
router.put("/:id", async (c: any) => {
  const id = parseInt(c.req.param("id"));
  const annotation = annotations.getOne(id);
  if (!annotation) return c.json({ error: "Not found" }, 404);

  const body = (await c.req.json()) as { note?: string };
  if (body.note === undefined || body.note === null) return c.json({ error: "note is required" }, 400);

  annotations.update(id, body.note);

  sseHub.broadcast(`annotations:${annotation.book_id}`, formatSse("annotation", {
    type: "updated", bookId: annotation.book_id, chapterId: annotation.chapter_href,
    annotationId: id, userId: annotation.user_id,
  }));

  const updated = annotations.getOne(id);
  return c.json({ annotation: updated });
});

// Delete annotation
router.delete("/:id", (c: any) => {
  const id = parseInt(c.req.param("id"));
  const annotation = annotations.getOne(id);
  if (!annotation) return c.json({ error: "Not found" }, 404);

  const bookId = annotation.book_id;
  const chapterHref = annotation.chapter_href;
  const userId = annotation.user_id;

  db.prepare("DELETE FROM annotations WHERE id = ?").run(id);

  sseHub.broadcast(`annotations:${bookId}`, formatSse("annotation", {
    type: "deleted", bookId, chapterId: chapterHref,
    annotationId: id, userId,
  }));

  return c.json({ ok: true });
});

export { router as annotationsRouter };
