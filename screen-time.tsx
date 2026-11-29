import { requireOptionalNativeModule } from 'expo';
import { AppState, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useCallback, useEffect, useState } from 'react';
import { useSQLiteContext } from 'expo-sqlite';
import { shift, today } from './storage';
import type { Habit } from './storage';

type InstalledApp = { packageName: string; label: string };
type UsageEvent = { kind: 'resume' | 'pause' | 'end'; at: number; packageName: string; activity: string };
type Usage = { milliseconds: number; opens: number };
type Rule = { packageName: string; redirectHabitId: string | null; limitMinutes: number | null };
type Native = {
  hasAccess(): Promise<boolean>;
  openAccessSettings(): Promise<void>;
  openPauseSettings(): Promise<void>;
  listApps(): Promise<InstalledApp[]>;
  readEvents(from: number, to: number, packages: string[]): Promise<UsageEvent[]>;
};

const native = requireOptionalNativeModule<Native>('PenelopeScreenTime');
const startOfDay = (day: string) => Date.parse(day + 'T00:00:00+07:00');

export function summarizeUsage(events: UsageEvent[], packages: string[], from: number, to: number) {
  const totals = new Map(packages.map(p => [p, { milliseconds: 0, opens: 0 }]));
  const active = new Map<string, { at: number; activity: string }>();
  function stop(packageName: string, at: number) {
    const session = active.get(packageName);
    if (!session) return;
    active.delete(packageName);
    const total = totals.get(packageName)!;
    total.milliseconds += Math.max(0, Math.min(at, to) - Math.max(session.at, from));
  }
  for (const event of events) {
    if (event.at >= to) break;
    if (event.kind === 'end') {
      for (const p of active.keys()) stop(p, event.at);
      continue;
    }
    const total = totals.get(event.packageName);
    if (!total) continue;
    const session = active.get(event.packageName);
    if (event.kind === 'resume') {
      if (session) {
        session.activity = event.activity;
      } else {
        active.set(event.packageName, { at: event.at, activity: event.activity });
        if (event.at >= from) total.opens++;
      }
    } else if (session?.activity === event.activity) {
      stop(event.packageName, event.at);
    }
  }
  for (const p of active.keys()) stop(p, to);
  return totals;
}

export function ScreenTime({ limit, onUpdate, habits }: { limit?: number; onUpdate: () => void; habits: Habit[] }) {
  const db = useSQLiteContext();
  const [apps, setApps] = useState<InstalledApp[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [usage, setUsage] = useState<Map<string, Usage>>(new Map());
  const [status, setStatus] = useState('Checking usage access…');
  const [hasAccess, setHasAccess] = useState(false);
  const [rules, setRules] = useState<Rule[]>([]);
  const [editing, setEditing] = useState<InstalledApp>();
  const [redirectHabit, setRedirectHabit] = useState<string | null>(null);
  const [appLimit, setAppLimit] = useState('');
  const [destinations, setDestinations] = useState<Record<string, string>>({});

  const refresh = useCallback(async () => {
    if (!native) {
      setStatus('Screen time requires the Penelope Android build.');
      return;
    }
    try {
      const records = await db.getAllAsync<{ packageName: string }>('SELECT packageName FROM tracked_apps');
      const [nextRules, links] = await Promise.all([
        db.getAllAsync<Rule>('SELECT * FROM pause_rules'),
        db.getAllAsync<{ habitId: string; packageName: string }>('SELECT * FROM habit_apps'),
      ]);
      setRules(nextRules);
      setDestinations(Object.fromEntries(links.map(link => [link.habitId, link.packageName])));
      const packages = records.map(record => record.packageName);
      setSelected(packages);
      const [access, installed] = await Promise.all([native.hasAccess(), native.listApps()]);
      setApps(installed);
      setHasAccess(access);
      if (!access) {
        setUsage(new Map());
        setStatus('Enable Usage Access to measure selected apps.');
        return;
      }
      if (!packages.length) {
        setUsage(new Map());
        setStatus('Choose the apps you want to track.');
        return;
      }
      const day = today();
      const end = Date.now();
      const from = startOfDay(day);
      const events = await native.readEvents(startOfDay(shift(day, -8)), end, packages);
      const summary = summarizeUsage(events, packages, from, end);
      setUsage(summary);
      await db.withExclusiveTransactionAsync(async tx => {
        const write = async (date: string, values: Map<string, Usage>) => {
          const minutes = [...values.values()].reduce((sum, item) => sum + item.milliseconds, 0) / 60000;
          await tx.runAsync('INSERT OR REPLACE INTO daily_usage VALUES (?, ?)', date, minutes);
        };
        await write(day, summary);
        for (let offset = 1; offset <= 7; offset++) {
          const date = shift(day, -offset);
          const values = summarizeUsage(events, packages, startOfDay(date), startOfDay(shift(date, 1)));
          if ([...values.values()].some(item => item.opens || item.milliseconds)) await write(date, values);
        }
      });
      onUpdate();
      setStatus('Today');
    } catch {
      setUsage(new Map());
      setStatus('Could not load screen time. Try refreshing.');
    }
  }, [db, onUpdate]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => { if (active) void refresh(); });
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => { active = false; subscription.remove(); };
  }, [refresh]);

  async function toggle(packageName: string, enabled: boolean) {
    try {
      if (enabled) await db.runAsync('INSERT OR IGNORE INTO tracked_apps VALUES (?)', packageName);
      else await db.runAsync('DELETE FROM tracked_apps WHERE packageName = ?', packageName);
      await refresh();
    } catch {
      setStatus('Could not save app selection.');
    }
  }

  function editRule(app: InstalledApp) {
    const rule = rules.find(item => item.packageName === app.packageName);
    setEditing(app);
    setRedirectHabit(rule?.redirectHabitId ?? null);
    setAppLimit(rule?.limitMinutes == null ? '' : String(rule.limitMinutes));
  }

  async function saveRule(enabled: boolean) {
    if (!editing) return;
    const minutes = appLimit.trim() ? Number(appLimit) : null;
    if (enabled && minutes !== null && (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440)) {
      setStatus('Enter a daily limit between 0 and 1440 minutes.');
      return;
    }
    try {
      if (enabled) {
        await db.runAsync('INSERT OR REPLACE INTO pause_rules VALUES (?, ?, ?)', editing.packageName, redirectHabit, minutes);
      } else {
        await db.runAsync('DELETE FROM pause_rules WHERE packageName = ?', editing.packageName);
      }
      setEditing(undefined);
      await refresh();
    } catch {
      setStatus('Could not save the pause rule.');
    }
  }

  async function linkDestination(habitId: string, destination?: string) {
    try {
      if (destination) {
        await db.runAsync('INSERT OR REPLACE INTO habit_apps VALUES (?, ?)', habitId, destination);
      } else {
        await db.runAsync('DELETE FROM habit_apps WHERE habitId = ?', habitId);
      }
      setDestinations(previous => ({ ...previous, [habitId]: destination ?? '' }));
    } catch {
      setStatus('Could not save the linked app.');
    }
  }

  const total = [...usage.values()].reduce((sum, item) => sum + item.milliseconds, 0);
  return <View style={styles.section}>
    <Text style={styles.label}>{status}</Text>
    {native && !hasAccess ? <Pressable accessibilityRole="button" style={styles.control}
      onPress={() => { void native.openAccessSettings().catch(() => setStatus('Could not open Usage Access settings.')); }}>
      <Text style={styles.action}>Open Usage Access settings</Text>
    </Pressable> : null}
    {hasAccess && usage.size ? <Text style={styles.label}>
      {Math.floor(total / 60000)} min{limit === undefined ? '' : ' / ' + limit + ' min daily limit'}
    </Text> : null}
    {hasAccess ? <Pressable accessibilityRole="button" style={styles.control} onPress={() => { void refresh(); }}>
      <Text style={styles.action}>Refresh</Text>
    </Pressable> : null}
    {native ? <Pressable accessibilityRole="button" style={styles.control}
      onPress={() => { void native.openPauseSettings().catch(() => setStatus('Could not open Accessibility settings.')); }}>
      <Text style={styles.action}>Enable optional app pause in Accessibility settings</Text>
    </Pressable> : null}
    {editing ? <View style={styles.section}>
      <Text style={styles.heading}>{editing.label} pause</Text>
      <Text style={styles.label}>Default habit</Text>
      <ScrollView horizontal contentContainerStyle={styles.options}>
        <Pressable accessibilityRole="button" style={styles.control} onPress={() => setRedirectHabit(null)}>
          <Text style={redirectHabit === null ? styles.action : styles.label}>Choose at the pause</Text>
        </Pressable>
        {habits.map(habit => <Pressable key={habit.id} accessibilityRole="button" style={styles.control} onPress={() => setRedirectHabit(habit.id)}>
          <Text style={redirectHabit === habit.id ? styles.action : styles.label}>{habit.title}</Text>
        </Pressable>)}
      </ScrollView>
      {redirectHabit && habits.some(habit => habit.id === redirectHabit) ? <>
        <Text style={styles.label}>Linked app for this habit</Text>
        <ScrollView horizontal contentContainerStyle={styles.options}>
          <Pressable accessibilityRole="button" style={styles.control} onPress={() => { void linkDestination(redirectHabit); }}>
            <Text style={!destinations[redirectHabit] ? styles.action : styles.label}>Penelope habit</Text>
          </Pressable>
          {habits.some(habit => habit.id === redirectHabit && habit.unit === 'min') ? <Pressable accessibilityRole="button"
            style={styles.control} onPress={() => { void linkDestination(redirectHabit, '@timer'); }}>
            <Text style={destinations[redirectHabit] === '@timer' ? styles.action : styles.label}>Start timer</Text>
          </Pressable> : null}
          {apps.filter(app => app.packageName !== editing.packageName)
            .map(app => <Pressable key={app.packageName} accessibilityRole="button" style={styles.control}
              onPress={() => { void linkDestination(redirectHabit, app.packageName); }}>
              <Text style={destinations[redirectHabit] === app.packageName ? styles.action : styles.label}>{app.label}</Text>
            </Pressable>)}
        </ScrollView>
      </> : null}
      <Text style={styles.label}>Daily limit in minutes (optional)</Text>
      <TextInput style={styles.input} accessibilityLabel="Daily limit in minutes" value={appLimit} onChangeText={setAppLimit} keyboardType="number-pad" />
      <Pressable accessibilityRole="button" style={styles.control} onPress={() => { void saveRule(true); }}>
        <Text style={styles.action}>Save and pause</Text>
      </Pressable>
      <Pressable accessibilityRole="button" style={styles.control} onPress={() => { void saveRule(false); }}>
        <Text style={styles.action}>Track only</Text>
      </Pressable>
    </View> : null}
    {apps.map(app => {
      const enabled = selected.includes(app.packageName);
      const item = usage.get(app.packageName);
      return <View key={app.packageName} style={styles.appRow}>
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: enabled }} style={[styles.control, styles.appLabel]}
          onPress={() => { void toggle(app.packageName, !enabled); }}>
          <Text style={enabled ? styles.action : styles.label}>{enabled ? '✓ ' : ''}{app.label}</Text>
          {item ? <Text style={styles.label}>{item.opens} opens · {Math.floor(item.milliseconds / 60000)} min</Text> : null}
        </Pressable>
        {enabled ? <Pressable accessibilityRole="button" style={styles.control} onPress={() => editRule(app)}>
          <Text style={styles.action}>{rules.some(rule => rule.packageName === app.packageName) ? 'Pause on' : 'Track only'}</Text>
        </Pressable> : null}
      </View>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  section: { marginTop: 24, gap: 8 },
  heading: { fontSize: 22, color: '#E6E1E5' },
  label: { fontSize: 14, color: '#B8B2BF' },
  action: { fontSize: 14, color: '#D0BCFF' },
  control: { minHeight: 48, justifyContent: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#49454F' },
  appRow: { flexDirection: 'row', gap: 16 },
  appLabel: { flex: 1 },
  options: { gap: 16 },
  input: { color: '#E6E1E5', minHeight: 48, backgroundColor: '#2C2C2C', paddingHorizontal: 12 },
});
