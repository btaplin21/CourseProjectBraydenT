import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY,
      email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
      username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      favorite_id   TEXT REFERENCES games(id) ON DELETE SET NULL,
      created_at    TEXT NOT NULL
    );

    -- Only a hash of each session token is kept, so a leaked database can't be used to sign in.
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS games (
      id       TEXT PRIMARY KEY,
      user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title    TEXT NOT NULL,
      platform TEXT NOT NULL,
      status   TEXT NOT NULL CHECK (status IN ('playing', 'completed', 'dropped')),
      started  TEXT NOT NULL,
      finished TEXT NOT NULL,
      rating   INTEGER NOT NULL CHECK (rating BETWEEN 0 AND 5),
      review   TEXT NOT NULL,
      added    TEXT NOT NULL,
      info     TEXT             -- the game's id in the catalog, '' if it isn't there, NULL if not looked up yet
    );
    CREATE INDEX IF NOT EXISTS games_user ON games(user_id);

    -- The title is copied so history still reads correctly after a game is deleted.
    CREATE TABLE IF NOT EXISTS history (
      id      INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      game_id TEXT NOT NULL,
      title   TEXT NOT NULL,
      action  TEXT NOT NULL,
      at      TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS history_user ON history(user_id, id);
  `);
  // Databases made before posters were added.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('games') WHERE name = 'info'").get()) db.exec('ALTER TABLE games ADD COLUMN info TEXT');
  return db;
}
