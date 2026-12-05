import { randomUUID } from 'expo-crypto';
import type { SQLiteDatabase } from 'expo-sqlite';

export type Habit = {
  id: string;
  title: string;
  unit: string;
  target: number;
  quick: number;
  direction: 'minimum' | 'maximum';
  cadence: 'daily' | 'weekly';
  archived: number;
  emoji?: string | null;
};

export type Total = { habitId: string; day: string; amount: number };
export type Entry = Total & { id: string; occurredAt: string };
const jakarta = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function today(instant = new Date()) {
  const parts = Object.fromEntries(jakarta.formatToParts(instant).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function shift(day: string, offset: number) {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export function monday(day: string) {
  const weekday = new Date(day + 'T00:00:00Z').getUTCDay();
  return shift(day, -((weekday + 6) % 7));
}

export async function initialize(db: SQLiteDatabase) {
  await db.execAsync('PRAGMA journal_mode = WAL;');
  await db.withExclusiveTransactionAsync(async tx => {
    await tx.execAsync(`
      CREATE TABLE IF NOT EXISTS habits (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, unit TEXT NOT NULL,
        target REAL NOT NULL, quick REAL NOT NULL, direction TEXT NOT NULL,
        cadence TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS entries (
        id TEXT PRIMARY KEY, habitId TEXT NOT NULL REFERENCES habits(id),
        amount REAL NOT NULL CHECK(amount >= 0), day TEXT NOT NULL,
        occurredAt TEXT NOT NULL, deletedAt TEXT
      );
      CREATE INDEX IF NOT EXISTS entries_by_day ON entries(day, habitId) WHERE deletedAt IS NULL;
      CREATE TABLE IF NOT EXISTS tracked_apps (packageName TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS pause_rules (
        packageName TEXT PRIMARY KEY, redirectHabitId TEXT, limitMinutes INTEGER
      );
      CREATE TABLE IF NOT EXISTS habit_apps (
        habitId TEXT PRIMARY KEY, packageName TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS daily_usage (
        day TEXT PRIMARY KEY, minutes REAL NOT NULL CHECK(minutes >= 0)
      );
      CREATE TABLE IF NOT EXISTS huawei_imports (
        account TEXT NOT NULL, externalId TEXT NOT NULL, entryId TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL, durationMinutes REAL NOT NULL, kilometers REAL,
        PRIMARY KEY (account, externalId)
      );
    `);
    const version = await tx.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
    if (version?.user_version === 0) {
      const defaults = [
        ['Workout', '×', 1, 1], ['Running', 'km', 5, 3], ['Reading', 'min', 30, 15],
        ['Classes', 'min', 30, 30], ['Mandarin', 'min', 30, 15], ['Screen time', 'min', 120, 15],
      ] as const;
      for (const [title, unit, target, quick] of defaults) {
        await tx.runAsync('INSERT INTO habits (id, title, unit, target, quick, direction, cadence, archived) VALUES (?, ?, ?, ?, ?, ?, ?, 0)',
          randomUUID(), title, unit, target, quick, title === 'Screen time' ? 'maximum' : 'minimum', 'daily');
      }
      await tx.execAsync('PRAGMA user_version = 1');
    }
    if ((version?.user_version ?? 0) < 2) {
      await tx.execAsync(`
        ALTER TABLE pause_rules ADD COLUMN repeatMinutes INTEGER;
        ALTER TABLE pause_rules ADD COLUMN unlockWithHabit INTEGER NOT NULL DEFAULT 0;
        PRAGMA user_version = 2;
      `);
    }
    if ((version?.user_version ?? 0) < 3) {
      await tx.execAsync('ALTER TABLE habits ADD COLUMN emoji TEXT; PRAGMA user_version = 3;');
    }
    await tx.execAsync(`
      INSERT OR IGNORE INTO settings
      SELECT 'usage.habit', id FROM habits WHERE title = 'Screen time' AND unit = 'min' LIMIT 1;
    `);
  });
}

export async function readHistory(db: SQLiteDatabase) {
  return db.getAllAsync<Total>(`
    WITH usage AS (
      SELECT value AS habitId, day, minutes AS amount
      FROM daily_usage JOIN settings ON settings.key = 'usage.habit'
    )
    SELECT habitId, day, SUM(amount) AS amount
    FROM entries WHERE deletedAt IS NULL GROUP BY habitId, day
    UNION ALL SELECT habitId, day, amount FROM usage WHERE NOT EXISTS (
      SELECT 1 FROM entries
      WHERE entries.habitId = usage.habitId AND entries.day = usage.day AND deletedAt IS NULL
    )
  `);
}

export function readEntries(db: SQLiteDatabase, firstDay: string) {
  return db.getAllAsync<Entry>(
    'SELECT id, habitId, day, amount, occurredAt FROM entries WHERE deletedAt IS NULL AND day >= ? ORDER BY occurredAt DESC',
    firstDay,
  );
}

export async function log(db: SQLiteDatabase, habitId: string, amount: number) {
  if (!Number.isFinite(amount) || amount < 0) throw new Error('Invalid amount');
  const id = randomUUID();
  const instant = new Date();
  const result = await db.runAsync(`
    INSERT INTO entries (id, habitId, amount, day, occurredAt)
    SELECT ?, id, ?, ?, ? FROM habits WHERE id = ? AND archived = 0
  `, id, amount, today(instant), instant.toISOString(), habitId);
  if (result.changes !== 1) throw new Error('Habit unavailable');
  return id;
}

export async function undo(db: SQLiteDatabase, id: string) {
  await db.runAsync('UPDATE entries SET deletedAt = ? WHERE id = ? AND deletedAt IS NULL',
    new Date().toISOString(), id);
}

export async function restoreEntry(db: SQLiteDatabase, id: string) {
  await db.runAsync('UPDATE entries SET deletedAt = NULL WHERE id = ?', id);
}

export async function saveHabit(db: SQLiteDatabase, habit: Habit) {
  await db.runAsync(`
    INSERT INTO habits (id, title, unit, target, quick, direction, cadence, archived, emoji) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET title=excluded.title, unit=excluded.unit,
      target=excluded.target, quick=excluded.quick, direction=excluded.direction,
      cadence=excluded.cadence, archived=excluded.archived, emoji=excluded.emoji
  `, habit.id || randomUUID(), habit.title, habit.unit, habit.target, habit.quick,
  habit.direction, habit.cadence, habit.archived, habit.emoji ?? null);
}
