import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const dataDir = resolve(process.env.DATA_DIR || './data');
export const dbPath = resolve(dataDir, 'wildstay.sqlite');

export function openDatabase() {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      PRAGMA busy_timeout = 1500;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS boarding_requests (
        reference TEXT NOT NULL PRIMARY KEY,
        submission_key TEXT NOT NULL UNIQUE,
        owner_name TEXT NOT NULL,
        email TEXT NOT NULL,
        pet_name TEXT NOT NULL,
        species TEXT NOT NULL,
        arrival TEXT NOT NULL,
        departure TEXT NOT NULL CHECK (departure > arrival),
        care_notes TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'Pending staff review',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
