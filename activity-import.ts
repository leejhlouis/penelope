import type { SQLiteDatabase } from 'expo-sqlite';
import { today } from './storage';

export type Activity = {
  id: string;
  source: string;
  kind: 'run' | 'strength';
  start: string;
  end: string;
  distance: number;
};

const prefix = 'health-connect:';
const healthSync = 'nl.appyhapps.healthsync';
const strava = 'com.strava';
const hevy = 'com.hevy';

function priority(activity: Activity) {
  if (activity.kind === 'run' && activity.source === healthSync) return 0;
  if (activity.kind === 'strength' && activity.source === hevy) return 0;
  return 1;
}

function duplicate(a: Activity, b: Activity) {
  if (a.kind !== b.kind || a.source === b.source) return false;
  const startDifference = Math.abs(Date.parse(a.start) - Date.parse(b.start));
  const endDifference = Math.abs(Date.parse(a.end) - Date.parse(b.end));
  if (a.kind === 'run') {
    return [a.source, b.source].includes(healthSync) && [a.source, b.source].includes(strava)
      && startDifference <= 60_000 && endDifference <= 120_000
      && Math.abs(a.distance - b.distance) <= Math.max(a.distance, b.distance) * 0.1;
  }
  return [a.source, b.source].includes(hevy) && [a.source, b.source].includes(healthSync)
    && startDifference <= 120_000 && endDifference <= 120_000;
}

export async function importActivities(db: SQLiteDatabase, activities: Activity[]) {
  const ordered = [...activities].sort((a, b) => priority(a) - priority(b) || a.id.localeCompare(b.id));
  const selected: Activity[] = [];
  for (const activity of ordered) {
    if (!selected.some(other => duplicate(activity, other))) selected.push(activity);
  }

  let matched = 0;
  await db.withExclusiveTransactionAsync(async tx => {
    const running = await tx.getFirstAsync<{ id: string }>(
      "SELECT id FROM habits WHERE archived = 0 AND title = 'Running' AND unit = 'km' ORDER BY rowid LIMIT 1",
    );
    const workout = await tx.getFirstAsync<{ id: string }>(
      "SELECT id FROM habits WHERE archived = 0 AND title = 'Workout' AND unit = '×' ORDER BY rowid LIMIT 1",
    );
    const kept = new Set(selected.map(activity => activity.id));
    for (const activity of activities) {
      if (!kept.has(activity.id)) {
        await tx.runAsync('DELETE FROM entries WHERE id = ? AND deletedAt IS NULL', prefix + activity.id);
      }
    }

    for (const activity of selected) {
      const habit = activity.kind === 'run' ? running : workout;
      if (!habit) continue;
      const instant = new Date(activity.start);
      const amount = activity.kind === 'run' ? activity.distance : 1;
      const result = await tx.runAsync(`
        INSERT INTO entries (id, habitId, amount, day, occurredAt) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET amount = excluded.amount, day = excluded.day,
          occurredAt = excluded.occurredAt, habitId = excluded.habitId
        WHERE entries.deletedAt IS NULL
      `, prefix + activity.id, habit.id, amount, today(instant), instant.toISOString());
      matched += result.changes;
    }
  });
  return matched;
}
