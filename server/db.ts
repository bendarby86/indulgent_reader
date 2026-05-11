import Database from "better-sqlite3";
import { mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const DB_DIR = join(ROOT, "storage", "db");

if (!existsSync(DB_DIR)) {
  mkdirSync(DB_DIR, { recursive: true });
}

const db = new Database(join(DB_DIR, "the-study.db")) as any;
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

// ── Schema ──

db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    color      TEXT NOT NULL DEFAULT '#8B7355',
    joined_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS books (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT NOT NULL,
    author      TEXT NOT NULL DEFAULT 'Unknown',
    epub_path   TEXT NOT NULL UNIQUE,
    filename    TEXT NOT NULL,
    size        INTEGER NOT NULL DEFAULT 0,
    added_by    TEXT,
    added_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

   CREATE TABLE IF NOT EXISTS annotations (
     id           INTEGER PRIMARY KEY AUTOINCREMENT,
     book_id      INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
     chapter_href TEXT NOT NULL,
     css_selector TEXT,
     text_excerpt TEXT NOT NULL,
     note         TEXT,
     start_offset INTEGER,
     end_offset   INTEGER,
     location_index INTEGER,
     user_id      INTEGER NOT NULL REFERENCES users(id),
     user_name    TEXT NOT NULL,
     user_color   TEXT NOT NULL,
     audio_path   TEXT,
     duration     REAL,
     parent_id    INTEGER REFERENCES annotations(id) ON DELETE CASCADE,
     created_at   TEXT NOT NULL DEFAULT (datetime('now'))
   );

  CREATE INDEX IF NOT EXISTS idx_annotations_book ON annotations(book_id);
  CREATE INDEX IF NOT EXISTS idx_annotations_chapter ON annotations(book_id, chapter_href);
  CREATE INDEX IF NOT EXISTS idx_annotations_parent ON annotations(parent_id);

  CREATE TABLE IF NOT EXISTS sessions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    token      TEXT NOT NULL UNIQUE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
`);

// Migrations for existing tables
try { db.exec("ALTER TABLE annotations ADD COLUMN note TEXT"); } catch {}
try { db.exec("ALTER TABLE annotations ADD COLUMN location_index INTEGER"); } catch {}

 // Reading progress table (created or migrated)
  db.exec(`
    CREATE TABLE IF NOT EXISTS reading_progress (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id          INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      chapter_href     TEXT NOT NULL,
      cfi              TEXT,
      locations_current INTEGER NOT NULL DEFAULT 0,
      locations_length  INTEGER NOT NULL DEFAULT 1,
      pct_complete     INTEGER NOT NULL DEFAULT 0,
      updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(book_id, user_id)
    );
  `);
  // Migrate: add cfi column if it doesn't exist
  try { db.exec("ALTER TABLE reading_progress ADD COLUMN cfi TEXT"); } catch {}

// ── Settings (shared passphrase) ──

const settings = {
  get(key: string): string | undefined {
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value;
  },
  set(key: string, value: string) {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(key, value);
  },
  getPassphrase(): string | undefined {
    return this.get("passphrase");
  },
  setPassphrase(hash: string) {
    this.set("passphrase", hash);
  },
};

// ── Users ──

const memberColors = [
  "#8B6F47", "#6B8E6B", "#7B6886", "#8B7355",
  "#5F7D8B", "#8B5E3C", "#6E7B8B", "#7D8B5F",
  "#8B5F7D", "#5F8B7D", "#8B7D5F", "#7D5F8B",
  "#5F6B8B", "#8B6B5F", "#6B5F8B",
];

function hashName(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) {
    h = ((h << 5) - h + name.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

function pickColorForName(name: string, existing: Array<{ name: string; color: string }>): string {
  const used = new Set(existing.map((u) => u.color));
  const start = hashName(name.toLowerCase()) % memberColors.length;
  for (let i = 0; i < memberColors.length; i++) {
    const c = memberColors[(start + i) % memberColors.length];
    if (!used.has(c)) return c;
  }
  return memberColors[start];
}

const users = {
  getAll() {
    return db.prepare("SELECT * FROM users ORDER BY joined_at").all() as Array<{
      id: number; name: string; color: string; joined_at: string;
    }>;
  },
  add(name: string) {
    const existing = this.getAll();
    const color = pickColorForName(name, existing);
    const info = db.prepare("INSERT INTO users (name, color) VALUES (?, ?)").run(name, color);
    return { id: Number(info.lastInsertRowid), name, color };
  },
  get(id: number) {
    return db.prepare("SELECT * FROM users WHERE id = ?").get(id) as {
      id: number; name: string; color: string;
    } | undefined;
  },
};

// ── Books ──

const books = {
  getAll() {
    return db.prepare("SELECT * FROM books ORDER BY added_at DESC").all() as Array<{
      id: number; title: string; author: string; epub_path: string; filename: string; size: number; added_by: string | null; added_at: string;
    }>;
  },
  get(id: number) {
    return db.prepare("SELECT * FROM books WHERE id = ?").get(id) as {
      id: number; title: string; author: string; epub_path: string; filename: string; size: number;
    } | undefined;
  },
  add(title: string, author: string, epubPath: string, filename: string, size: number, addedBy?: string) {
    const info = db.prepare(
      "INSERT INTO books (title, author, epub_path, filename, size, added_by) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(title, author, epubPath, filename, size, addedBy ?? null);
    return { lastInsertRowid: Number(info.lastInsertRowid) };
  },
  delete(id: number) {
    return db.prepare("DELETE FROM books WHERE id = ?").run(id);
  },

  // ── Reading Progress ──
  saveProgress(bookId: number, userId: number, chapterHref: string, cfi: string | null, currentLocation: number, totalLocations: number) {
    const pct = totalLocations > 0 ? Math.round((currentLocation / totalLocations) * 100) : 0;
    db.prepare(`
      INSERT INTO reading_progress (book_id, user_id, chapter_href, cfi, locations_current, locations_length, pct_complete)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(book_id, user_id) DO UPDATE SET
        chapter_href = excluded.chapter_href,
        cfi = excluded.cfi,
        locations_current = excluded.locations_current,
        locations_length = excluded.locations_length,
        pct_complete = excluded.pct_complete,
        updated_at = datetime('now')
    `).run(bookId, userId, chapterHref, cfi, currentLocation, totalLocations, pct);
  },
  progressOf(bookId: number, userId: number) {
    return db.prepare(
      "SELECT * FROM reading_progress WHERE book_id = ? AND user_id = ?"
    ).get(bookId, userId) as { chapter_href: string; cfi: string | null; locations_current: number; locations_length: number; pct_complete: number } | undefined;
  },
  progressOfAll(bookId: number) {
    return db.prepare(`
      SELECT rp.*, u.id as user_id, u.name as user_name, u.color as user_color
      FROM reading_progress rp
      JOIN users u ON rp.user_id = u.id
      WHERE rp.book_id = ?
      ORDER BY rp.pct_complete DESC
    `).all(bookId) as Array<{
      user_id: number; user_name: string; user_color: string;
      chapter_href: string; locations_current: number; locations_length: number; pct_complete: number;
    }>;
  },
};

// ── Bookmarks ──
db.exec(`
  CREATE TABLE IF NOT EXISTS bookmarks (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id      INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chapter_href TEXT NOT NULL,
    note         TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(book_id, user_id, chapter_href)
  );
`);

const bookmarks = {
  getByBook(bookId: number) {
    return db.prepare(`
      SELECT b.*, u.name as user_name, u.color as user_color
      FROM bookmarks b
      JOIN users u ON b.user_id = u.id
      WHERE b.book_id = ?
      ORDER BY b.created_at DESC
    `).all(bookId) as Array<BookmarkRow>;
  },
  has(bookId: number, userId: number, chapterHref: string) {
    const row = db.prepare(
      "SELECT * FROM bookmarks WHERE book_id = ? AND user_id = ? AND chapter_href = ?"
    ).get(bookId, userId, chapterHref) as BookmarkRow | undefined;
    return row;
  },
  add(params: { bookId: number; userId: number; chapterHref: string; note?: string }) {
    const info = db.prepare(`
      INSERT INTO bookmarks (book_id, user_id, chapter_href, note)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(book_id, user_id, chapter_href) DO UPDATE SET note = excluded.note
    `).run(params.bookId, params.userId, params.chapterHref, params.note ?? null);
    return Number(info.lastInsertRowid);
  },
  delete(id: number) {
    return db.prepare("DELETE FROM bookmarks WHERE id = ?").run(id);
  },
  countByBook(bookId: number) {
    const row = db.prepare("SELECT COUNT(*) as count FROM bookmarks WHERE book_id = ?").get(bookId) as { count: number };
    return row.count;
  },
};

type BookmarkRow = {
  id: number; book_id: number; user_id: number; chapter_href: string;
  note: string | null; created_at: string;
  user_name?: string; user_color?: string;
};

// ── Annotations ──

const annotations = {
  getByChapter(bookId: number, chapterHref: string) {
    return db.prepare(
      `SELECT * FROM annotations WHERE book_id = ? AND chapter_href = ? AND parent_id IS NULL ORDER BY created_at`
    ).all(bookId, chapterHref) as Array<AnnotationRow>;
  },
  getReplies(annotationId: number) {
    return db.prepare(
      `SELECT * FROM annotations WHERE parent_id = ? ORDER BY created_at`
    ).all(annotationId) as Array<AnnotationRow>;
  },
  getOne(id: number) {
    return db.prepare("SELECT * FROM annotations WHERE id = ?").get(id) as AnnotationRow | undefined;
  },
  add(params: {
    bookId: number; chapterHref: string; cssSelector?: string; textExcerpt: string;
    note?: string; startOffset?: number; endOffset?: number; locationIndex?: number;
    userId: number; userName: string; userColor: string;
    audioPath?: string; duration?: number; parentId?: number;
  }) {
    const info = db.prepare(`
      INSERT INTO annotations (book_id, chapter_href, css_selector, text_excerpt, note, start_offset, end_offset, location_index,
        user_id, user_name, user_color, audio_path, duration, parent_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      params.bookId, params.chapterHref, params.cssSelector ?? null, params.textExcerpt, params.note ?? null,
      params.startOffset ?? null, params.endOffset ?? null, params.locationIndex ?? null,
      params.userId, params.userName, params.userColor,
      params.audioPath ?? null, params.duration ?? null, params.parentId ?? null
    );
    return Number(info.lastInsertRowid);
  },
  countByBook(bookId: number) {
    const row = db.prepare("SELECT COUNT(*) as count FROM annotations WHERE book_id = ?").get(bookId) as { count: number };
    return row.count;
  },
  getByBook(bookId: number) {
    return db.prepare(
      `SELECT * FROM annotations WHERE book_id = ? ORDER BY chapter_href, created_at`
    ).all(bookId) as Array<AnnotationRow>;
  },
  update(id: number, note: string) {
    return db.prepare("UPDATE annotations SET note = ? WHERE id = ?").run(note, id);
  },
};

type AnnotationRow = {
  id: number; book_id: number; chapter_href: string; css_selector: string | null;
  text_excerpt: string; note: string | null;
  start_offset: number | null; end_offset: number | null;
  location_index: number | null;
  user_id: number; user_name: string; user_color: string;
  audio_path: string | null; duration: number | null;
  parent_id: number | null; created_at: string;
};

// --- Sessions ---

const sessions = {
  create(token: string, userId: number, ttlMs: number) {
    const expires = new Date(Date.now() + ttlMs).toISOString();
    db.prepare(
      "INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)"
    ).run(token, userId, expires);
  },
  get(token: string) {
    return db.prepare("SELECT * FROM sessions WHERE token = ?").get(token) as {
      id: number; token: string; user_id: number; expires_at: string;
    } | undefined;
  },
  delete(token: string) {
    db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
  },
  cleanup() {
    db.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')").run();
  },
};

// ── Deduplicate existing user colors on startup ──

function deduplicateUserColors() {
  const all = users.getAll();
  const currentColors = new Map(all.map((u) => [u.id, u.color]));
  for (const u of all) {
    const others = all
      .filter((v) => v.id !== u.id)
      .map((v) => ({ name: v.name, color: currentColors.get(v.id) ?? v.color }));
    const desired = pickColorForName(u.name, others);
    if (u.color !== desired) {
      currentColors.set(u.id, desired);
      db.prepare("UPDATE users SET color = ? WHERE id = ?").run(desired, u.id);
      db.prepare("UPDATE annotations SET user_color = ? WHERE user_id = ?").run(desired, u.id);
    }
  }
}

deduplicateUserColors();

export { db, settings, users, books, bookmarks, annotations, sessions };
export type { AnnotationRow, BookmarkRow };
