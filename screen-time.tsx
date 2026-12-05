import { requireOptionalNativeModule } from 'expo';
import { AppState, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { Search, Smartphone, X } from './icons';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useCallback, useEffect, useState } from 'react';
import { useSQLiteContext } from 'expo-sqlite';
import { shift, today } from './storage';
import type { Habit } from './storage';

type InstalledApp = { packageName: string; label: string };
type UsageEvent = { kind: 'resume' | 'pause' | 'end'; at: number; packageName: string; activity: string };
type Usage = { milliseconds: number; opens: number };
type Rule = { packageName: string; redirectHabitId: string | null; limitMinutes: number | null; repeatMinutes: number | null; unlockWithHabit: number };
type Native = {
  hasAccess(): Promise<boolean>;
  openAccessSettings(): Promise<void>;
  openPauseSettings(): Promise<void>;
  getInterventionMode(): Promise<string>;
  setInterventionMode(mode: string): Promise<void>;
  testRoutinePause(packageName: string): Promise<void>;
  clearRoutineSession(packageName: string): Promise<void>;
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
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [usage, setUsage] = useState<Map<string, Usage>>(new Map());
  const [status, setStatus] = useState('Checking usage access…');
  const [hasAccess, setHasAccess] = useState(false);
  const [mode, setMode] = useState('accessibility');
  const [rules, setRules] = useState<Rule[]>([]);
  const [editing, setEditing] = useState<InstalledApp>();
  const [pauseOnOpen, setPauseOnOpen] = useState(false);
  const [redirectHabit, setRedirectHabit] = useState<string | null>(null);
  const [appLimit, setAppLimit] = useState('');
  const [repeat, setRepeat] = useState('');
  const [unlock, setUnlock] = useState(false);
  const unlockHabit = habits.find(habit => habit.id === redirectHabit && habit.direction === 'minimum' && habit.cadence === 'daily' && habit.target > 0);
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
      const [access, installed, interventionMode] = await Promise.all([native.hasAccess(), native.listApps(), native.getInterventionMode()]);
      setMode(interventionMode);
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
      else {
        await db.runAsync('DELETE FROM tracked_apps WHERE packageName = ?', packageName);
        await native?.clearRoutineSession(packageName);
      }
      await refresh();
    } catch {
      setStatus('Could not save app selection.');
    }
  }

  function editRule(app: InstalledApp) {
    const rule = rules.find(item => item.packageName === app.packageName);
    setEditing(app);
    setPauseOnOpen(!!rule);
    setRedirectHabit(rule?.redirectHabitId ?? null);
    setAppLimit(rule?.limitMinutes == null ? '' : String(rule.limitMinutes));
    setRepeat(rule?.repeatMinutes == null ? '' : String(rule.repeatMinutes));
    setUnlock(rule?.unlockWithHabit === 1);
  }

  async function saveRule(enabled: boolean) {
    if (!editing) return;
    const minutes = appLimit.trim() ? Number(appLimit) : null;
    const interval = repeat.trim() ? Number(repeat) : null;
    if (enabled && (interval !== null && (!Number.isInteger(interval) || interval < 1 || interval > 120))) {
      setStatus('Enter a re-prompt interval between 1 and 120 minutes.');
      return;
    }
    if (enabled && minutes !== null && (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440)) {
      setStatus('Enter a daily limit between 0 and 1440 minutes.');
      return;
    }
    try {
      if (enabled) {
        await db.runAsync(
          'INSERT OR REPLACE INTO pause_rules (packageName, redirectHabitId, limitMinutes, repeatMinutes, unlockWithHabit) VALUES (?, ?, ?, ?, ?)',
          editing.packageName, redirectHabit, minutes, interval, unlock && unlockHabit ? 1 : 0,
        );
      } else {
        await db.runAsync('DELETE FROM pause_rules WHERE packageName = ?', editing.packageName);
        await native?.clearRoutineSession(editing.packageName);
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
  const usedMinutes = Math.floor(total / 60000);
  const search = query.trim().toLocaleLowerCase();
  const visibleApps = apps.filter(app => !search
    || app.label.toLocaleLowerCase().includes(search) || app.packageName.toLocaleLowerCase().includes(search));
  return <View style={styles.section}>
    <View style={styles.summary}>
      <View style={styles.appLabel}>
        <Text style={styles.label}>Daily budget</Text>
        <Text style={styles.heading}>{limit === undefined ? 'Not set' : `${limit} min`}</Text>
      </View>
      <View style={styles.usage}>
        <Text style={styles.label}>Today’s tracked usage</Text>
        <Text style={styles.heading}>{hasAccess ? `${usedMinutes} min` : '—'}</Text>
        {hasAccess && limit !== undefined ? <Text style={styles.action}>{Math.abs(limit - usedMinutes)} min {usedMinutes > limit ? 'over' : 'left'}</Text> : null}
      </View>
    </View>
    <Text accessibilityLiveRegion="polite" style={styles.label}>{status}</Text>
    {native && !hasAccess ? <Pressable accessibilityRole="button" style={styles.control}
      onPress={() => { void native.openAccessSettings().catch(() => setStatus('Could not open Usage Access settings.')); }}>
      <Text style={styles.action}>Open Usage Access settings</Text>
    </Pressable> : null}
    {hasAccess ? <Pressable accessibilityRole="button" style={styles.control} onPress={() => { void refresh(); }}>
      <Text style={styles.action}>Refresh</Text>
    </Pressable> : null}
    {native && <View style={styles.ruleCard}>
      <Text style={styles.ruleTitle}>App pause method</Text>
      {(['accessibility', 'routine'] as const).map(option => <Pressable key={option} accessibilityRole="radio"
        accessibilityState={{ checked: mode === option }} style={styles.control} onPress={() => {
          void native.setInterventionMode(option).then(() => setMode(option)).catch(() => setStatus('Could not change app pause method.'));
        }}><Text style={mode === option ? styles.action : styles.label}>{mode === option ? '✓ ' : ''}{option === 'accessibility' ? 'Accessibility' : 'Samsung Routines (experimental)'}</Text></Pressable>)}
      {mode === 'routine' && <Text style={styles.label}>Turn off Penelope in Android Accessibility settings. Enable Usage Access, then create a Samsung routine for each app: when the app opens, open Penelope. Availability and timing depend on your Samsung device. Opening Penelope manually immediately after a paused app may also show the pause. Continue returns to the app; no reminder appears while it stays open. Grayscale requires a local build and Android display access granted using ADB; color is restored after the session, possibly later when the phone is idle.</Text>}
    </View>}
    {native ? <Pressable accessibilityRole="button" style={styles.control}
      onPress={() => { void native.openPauseSettings().catch(() => setStatus('Could not open Accessibility settings.')); }}>
      <Text style={styles.action}>Open Accessibility settings for app pauses</Text>
    </Pressable> : null}
    {!editing && <>
      <Text accessibilityRole="header" style={styles.heading}>Apps</Text>
      <View style={styles.search}>
        <Search size={20} color="#B8B2BF" />
        <TextInput accessibilityLabel="Search installed apps" placeholder="Search apps" placeholderTextColor="#B8B2BF"
          style={styles.searchInput} value={query} onChangeText={setQuery} autoCorrect={false}
          autoCapitalize="none" returnKeyType="search" />
        {!!query && <Pressable accessibilityRole="button" accessibilityLabel="Clear app search" style={styles.searchClear} onPress={() => setQuery('')}>
          <X size={19} color="#F3EFF5" />
        </Pressable>}
      </View>
      {search && !visibleApps.length ? <Text accessibilityLiveRegion="polite" style={styles.label}>No apps match your search.</Text> : null}
    </>}
    {editing ? <View style={styles.section}>
      <Text style={styles.heading}>{editing.label} rules</Text>
      <View style={[styles.appRow, styles.ruleCard]}>
        <View style={styles.appLabel}>
          <Text style={styles.ruleTitle}>Pause on open</Text>
          <Text style={styles.label}>Show a choice before using {editing.label}.</Text>
        </View>
        <Switch accessibilityLabel="Pause on open" value={pauseOnOpen} onValueChange={setPauseOnOpen}
          trackColor={{ true: '#D0BCFF', false: '#49454F' }} />
      </View>
      {pauseOnOpen && <View style={styles.ruleCard}>
      <Text style={styles.ruleTitle}>Ask again after (minutes)</Text>
      <TextInput style={styles.input} accessibilityLabel="Ask again after (minutes)" value={repeat} onChangeText={setRepeat} keyboardType="number-pad" />
      <Text style={styles.label}>Leave blank to pause only when the app opens.</Text>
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
      </View>}
      {pauseOnOpen && unlockHabit ? <>
      <Text style={styles.heading}>Optional unlock</Text>
      <View style={[styles.appRow, styles.ruleCard]}>
        <View style={styles.appLabel}>
          <Text style={styles.ruleTitle}>{unlockHabit.title} unlock</Text>
          <Text style={styles.label}>Log today’s goal to earn one {repeat.trim() || '10'}-minute session.</Text>
        </View>
        <Switch accessibilityLabel={`Require ${unlockHabit.title} to unlock`} value={unlock} onValueChange={setUnlock} />
      </View></> : null}
      <Text accessibilityLiveRegion="polite" style={styles.label}>{status === 'Today' ? '' : status}</Text>
      <Pressable accessibilityRole="button" style={styles.save} onPress={() => { void saveRule(pauseOnOpen); }}>
        <Text style={styles.saveLabel}>Save settings</Text>
      </Pressable>
      {pauseOnOpen && <Pressable accessibilityRole="button" style={styles.previewButton} onPress={() => setPreview(true)}>
        <Text style={styles.ruleTitle}>Preview app block</Text>
      </Pressable>}
      {mode === 'routine' && rules.some(rule => rule.packageName === editing.packageName) && <Pressable accessibilityRole="button" style={styles.control}
        onPress={() => { void native?.testRoutinePause(editing.packageName).catch(() => setStatus('Could not open the routine test.')); }}>
        <Text style={styles.action}>Test saved routine pause</Text>
      </Pressable>}
      <Pressable accessibilityRole="button" style={styles.control} onPress={() => setEditing(undefined)}>
        <Text style={styles.action}>Cancel</Text>
      </Pressable>
    </View> : null}
    {!editing && visibleApps.map(app => {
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
    {preview && editing && <Modal animationType="fade" onRequestClose={() => setPreview(false)}>
      <SafeAreaView style={styles.previewScreen}>
        <ScrollView contentContainerStyle={styles.previewContent}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close preview" style={styles.previewClose} onPress={() => setPreview(false)}>
            <X size={22} color="#F3EFF5" />
          </Pressable>
          <Smartphone color="#D0BCFF" size={50} />
          <Text style={styles.heading}>{editing.label}</Text>
          <Text style={styles.label}>Preview · {editing.label} is paused.</Text>
          <View style={styles.ruleCard}>
            <Text style={styles.ruleTitle}>{appLimit.trim() ? `${appLimit} min daily limit` : 'No daily limit set'}</Text>
            <Text style={styles.label}>{repeat.trim() ? `Ask again after ${repeat} min` : 'Pause when the app opens'}</Text>
          </View>
          <View accessibilityRole="text" style={styles.previewActions}>
            {(unlock && unlockHabit
              ? [`Log ${unlockHabit.title}`, 'Open Penelope', 'Leave']
              : [habits.find(habit => habit.id === redirectHabit)?.title ?? 'Other options', 'Continue', 'Continue in grayscale', 'Leave']
            ).map((label, index) => <View key={label} style={index === 0 ? styles.save : styles.previewButton}>
              <Text style={index === 0 ? styles.saveLabel : styles.ruleTitle}>{label}</Text>
            </View>)}
          </View>
          <Text style={styles.label}>Preview actions are inactive.</Text>
          <Pressable accessibilityRole="button" style={styles.save} onPress={() => setPreview(false)}><Text style={styles.saveLabel}>Done</Text></Pressable>
        </ScrollView>
      </SafeAreaView>
    </Modal>}
  </View>;
}

const styles = StyleSheet.create({
  section: { marginTop: 24, gap: 8 },
  summary: { flexDirection: 'row', padding: 16, gap: 12, borderRadius: 16, backgroundColor: '#232226', borderWidth: StyleSheet.hairlineWidth, borderColor: '#49454F' },
  usage: { flex: 1, paddingLeft: 12, borderLeftWidth: StyleSheet.hairlineWidth, borderColor: '#766E7B' },
  heading: { fontSize: 22, fontWeight: '700', color: '#F3EFF5' },
  label: { fontSize: 14, color: '#B8B2BF' },
  action: { fontSize: 14, color: '#D0BCFF' },
  control: { minHeight: 48, justifyContent: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#49454F' },
  appRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  appLabel: { flex: 1 },
  ruleCard: { gap: 8, borderRadius: 16, padding: 14, backgroundColor: '#232226' },
  ruleTitle: { color: '#F3EFF5', fontSize: 16, fontWeight: '600' },
  save: { minHeight: 48, borderRadius: 16, backgroundColor: '#D0BCFF', alignItems: 'center', justifyContent: 'center' },
  saveLabel: { color: '#381E72', fontSize: 15, fontWeight: '700' },
  options: { gap: 16 },
  input: { color: '#E6E1E5', minHeight: 48, backgroundColor: '#2C2C2C', paddingHorizontal: 12 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 14, paddingRight: 4, borderRadius: 14, backgroundColor: '#232226' },
  searchInput: { flex: 1, minHeight: 48, color: '#F3EFF5', fontSize: 16 },
  searchClear: { minHeight: 48, minWidth: 48, alignItems: 'center', justifyContent: 'center' },
  previewButton: { minHeight: 48, borderRadius: 16, backgroundColor: '#343238', alignItems: 'center', justifyContent: 'center' },
  previewScreen: { flex: 1, backgroundColor: '#141317' },
  previewContent: { flexGrow: 1, justifyContent: 'center', padding: 24, gap: 16 },
  previewClose: { minWidth: 48, minHeight: 48, alignSelf: 'flex-end', alignItems: 'center', justifyContent: 'center' },
  previewActions: { gap: 8 },
});
