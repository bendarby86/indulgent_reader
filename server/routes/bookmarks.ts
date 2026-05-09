import { Hono } from "hono";
import { bookmarks, users, books, db } from "../db.js";
import { requireAuth, getUserId } from "./auth.js";
import { sseHub, formatSse } from "../sse.js";

const router = new Hono();

router.use("*", requireAuth);

// Get all bookmarks for a book
router.get("/:bookId", (c: any) => {
  const bookId = parseInt(c.req.param("bookId"));
  const book = books.get(bookId);
  if (!book) return c.json({ error: "Book not found" }, 404);

  const list = bookmarks.getByBook(bookId);
  return c.json({ bookmarks: list });
});

// Create or update bookmark on current chapter
router.post("/", async (c: any) => {
  const userId = getUserId(c);
  const user = users.get(userId);
  if (!user) return c.json({ error: "User not found" }, 404);

  const body = (await c.req.json()) as {
    bookId: number; chapterHref: string; note?: string;
  };

  const book = books.get(body.bookId);
  if (!book) return c.json({ error: "Book not found" }, 404);

  const id = bookmarks.add({
    bookId: body.bookId,
    userId,
    chapterHref: body.chapterHref,
    note: body.note,
  });

  sseHub.broadcast(`annotations:${body.bookId}`, formatSse("bookmark", {
    type: "created", bookId: body.bookId, chapterId: body.chapterHref,
    bookmarkId: id, userId,
  }));

  const created = bookmarks.getByBook(body.bookId).find((b) => b.id === id);
  return c.json({ bookmark: created }, 201);
});

// Delete bookmark
router.delete("/:id", (c: any) => {
  const id = parseInt(c.req.param("id"));
  const bm = db.prepare("SELECT book_id FROM bookmarks WHERE id = ?").get(id) as { book_id: number } | undefined;
  bookmarks.delete(id);

  if (bm) {
    sseHub.broadcast(`annotations:${bm.book_id}`, formatSse("bookmark", {
      type: "deleted", bookId: bm.book_id, bookmarkId: id,
    }));
  }

  return c.json({ ok: true });
});

export { router as bookmarksRouter };
