import type { SQLiteDatabase } from 'expo-sqlite';
import type { Habit } from './storage';

type Entry = {
  id: string;
  habitId: string;
  amount: number;
  day: string;
  occurredAt: string;
  deletedAt: string | null;
};
type DailyUsage = { day: string; minutes: number };
type Snapshot = {
  version: 1; createdAt: string; habits: Habit[]; entries: Entry[];
  usageHabitId?: string; dailyUsage: DailyUsage[];
};

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function amount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function timestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function date(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function habit(value: unknown): value is Habit {
  return object(value) && text(value.id) && text(value.title) && text(value.unit)
    && amount(value.target) && amount(value.quick)
    && (value.direction === 'minimum' || value.direction === 'maximum')
    && (value.cadence === 'daily' || value.cadence === 'weekly')
    && (value.archived === 0 || value.archived === 1)
    && (value.emoji == null || (typeof value.emoji === 'string' && value.emoji.length <= 16));
}

function entry(value: unknown): value is Entry {
  return object(value) && text(value.id) && text(value.habitId) && amount(value.amount)
    && date(value.day) && timestamp(value.occurredAt)
    && (value.deletedAt === null || timestamp(value.deletedAt));
}

export function parseSnapshot(json: string): Snapshot {
  const raw: unknown = JSON.parse(json);
  if (!object(raw) || raw.version !== 1 || !timestamp(raw.createdAt)
    || !Array.isArray(raw.habits) || !raw.habits.every(habit)
    || !Array.isArray(raw.entries) || !raw.entries.every(entry)) {
    throw new Error('Invalid Penelope backup');
  }
  const habits: Habit[] = raw.habits;
  const entries: Entry[] = raw.entries;
  const habitIds = new Set(habits.map(row => row.id));
  const entryIds = new Set(entries.map(row => row.id));
  if (habitIds.size !== habits.length || entryIds.size !== entries.length
    || entries.some(row => !habitIds.has(row.habitId))) {
    throw new Error('Invalid backup references');
  }
  const usageHabitId = raw.usageHabitId;
  const dailyUsage = raw.dailyUsage ?? [];
  if ((usageHabitId !== undefined && (!text(usageHabitId) || !habitIds.has(usageHabitId)))
    || !Array.isArray(dailyUsage)
    || !dailyUsage.every(row => object(row) && date(row.day) && amount(row.minutes))
    || new Set(dailyUsage.map(row => row.day)).size !== dailyUsage.length
    || (dailyUsage.length && !usageHabitId)) {
    throw new Error('Invalid backup usage totals');
  }
  return { version: 1, createdAt: raw.createdAt, habits, entries, usageHabitId, dailyUsage };
}

async function capture(db: SQLiteDatabase, includeLocalImports: boolean): Promise<Snapshot> {
  const habits = await db.getAllAsync<Habit>('SELECT * FROM habits ORDER BY rowid');
  const entries = await db.getAllAsync<Entry>(`
    SELECT * FROM entries
    WHERE ? OR NOT EXISTS (SELECT 1 FROM huawei_imports WHERE huawei_imports.entryId = entries.id)
    ORDER BY rowid
  `, includeLocalImports ? 1 : 0);
  const usage = await db.getFirstAsync<{ value: string }>("SELECT value FROM settings WHERE key = 'usage.habit'");
  const usageHabitId = usage?.value;
  const dailyUsage = usageHabitId ? await db.getAllAsync<DailyUsage>('SELECT * FROM daily_usage ORDER BY day') : [];
  return { version: 1, createdAt: new Date().toISOString(), habits, entries, usageHabitId, dailyUsage };
}

export async function createSnapshot(db: SQLiteDatabase) {
  let json = '';
  await db.withExclusiveTransactionAsync(async tx => { json = JSON.stringify(await capture(tx, false)); });
  return json;
}

export async function restoreSnapshot(db: SQLiteDatabase, json: string, replaceExisting: boolean) {
  const snapshot = parseSnapshot(json);
  await db.withExclusiveTransactionAsync(async tx => {
    const previous = await capture(tx, true);
    if ((previous.habits.length || previous.entries.length) && !replaceExisting) {
      throw new Error('Confirm replacement to restore this backup');
    }
    await tx.execAsync(`
      CREATE TABLE IF NOT EXISTS local_recovery (id INTEGER PRIMARY KEY CHECK (id = 1), snapshot TEXT NOT NULL);
    `);
    await tx.runAsync('INSERT OR REPLACE INTO local_recovery VALUES (1, ?)', JSON.stringify(previous));
    await tx.execAsync(`
      DELETE FROM huawei_imports;
      DELETE FROM entries;
      DELETE FROM habits;
      DELETE FROM daily_usage;
      DELETE FROM settings WHERE key IN ('usage.habit', 'huawei.run', 'huawei.workout', 'huawei.lastSync');
    `);
    for (const h of snapshot.habits) {
      await tx.runAsync('INSERT INTO habits (id, title, unit, target, quick, direction, cadence, archived, emoji) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        h.id, h.title, h.unit, h.target, h.quick, h.direction, h.cadence, h.archived, h.emoji ?? null);
    }
    for (const e of snapshot.entries) {
      await tx.runAsync('INSERT INTO entries VALUES (?, ?, ?, ?, ?, ?)',
        e.id, e.habitId, e.amount, e.day, e.occurredAt, e.deletedAt);
    }
    if (snapshot.usageHabitId) {
      await tx.runAsync("INSERT INTO settings VALUES ('usage.habit', ?)", snapshot.usageHabitId);
      for (const usage of snapshot.dailyUsage) {
        await tx.runAsync('INSERT INTO daily_usage VALUES (?, ?)', usage.day, usage.minutes);
      }
    }
  });
}
