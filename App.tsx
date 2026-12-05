import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { requireOptionalNativeModule } from 'expo';
import { AppState, BackHandler, Linking, Modal, Pressable, ScrollView, StatusBar, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { SQLiteProvider, useSQLiteContext } from 'expo-sqlite';
import { ArrowLeft, BookOpen, CalendarDays, ChevronLeft, ChevronRight, Dumbbell, Flag, Footprints, GraduationCap, History as HistoryIcon, House, Languages, Plus, Settings as SettingsIcon, Smartphone, Trash2, X } from './icons';
import { initialize, log, monday, readEntries, readHistory, restoreEntry, saveHabit, shift, today, undo } from './storage';
import type { Entry, Habit, Total } from './storage';
import { ScreenTime } from './screen-time';
import { DriveBackup } from './drive';
import { ActivitySync } from './activity-sync';

const colors = { bg: '#141317', panel: '#232226', field: '#343238', text: '#F3EFF5', muted: '#C8C1CD', accent: '#D1B6FB', line: '#3D3943', good: '#8AD77C', bad: '#F2B8B5' };
const tabs = ['Today', 'History', 'Settings'] as const;
const widgets = requireOptionalNativeModule<{ refresh(): Promise<void> }>('PenelopeWidgets');
const screenTime = requireOptionalNativeModule<{ openApp(packageName: string): Promise<void> }>('PenelopeScreenTime');
type Tab = typeof tabs[number];
type SettingsSection = 'Habits' | 'Screen time' | 'Activity sync' | 'Google Drive';
type Notice = { text: string; label?: string; action?: () => void; returnToApp?: () => void };
const blank: Habit = { id: '', title: '', unit: 'min', target: 30, quick: 15, direction: 'minimum', cadence: 'daily', archived: 0 };
const number = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('en', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });
const monthLabel = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const time = new Intl.DateTimeFormat('en', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Jakarta' });
const amount = (value: number, unit: string) => number.format(value) + ' ' + unit;
const periods = ['Today', 'Week', 'Month'] as const;
const tabIcons = { Today: House, History: HistoryIcon, Settings: SettingsIcon };
const habitIconProps = { size: 21, color: colors.text };
const habitIcons = new Map(Object.entries({
  reading: <BookOpen {...habitIconProps} />,
  workout: <Dumbbell {...habitIconProps} />,
  running: <Footprints {...habitIconProps} />,
  classes: <GraduationCap {...habitIconProps} />,
  mandarin: <Languages {...habitIconProps} />,
  'screen time': <Smartphone {...habitIconProps} />,
}));

function HabitIcon({ habit }: { habit: Habit }) {
  const glyph = habitIcons.get(habit.title.trim().toLowerCase()) ?? <Flag {...habitIconProps} />;
  return <View importantForAccessibility="no-hide-descendants" style={s.habitIcon}>
    {habit.emoji ? <Text style={s.icon}>{habit.emoji}</Text> : glyph}
  </View>;
}

function AddHabit({ onPress }: { onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel="Add habit" style={s.iconTarget} onPress={onPress}>
    <View style={[s.smallIcon, s.selected]}><Plus size={19} color="#381E72" /></View>
  </Pressable>;
}

function DateControl({ day, latest, onChange }: { day: string; latest: string; onChange: (day: string) => void }) {
  const [month, setMonth] = useState<string>();
  const earliest = shift(monday(latest), -77);
  const firstCell = month ? monday(month) : latest;
  const previousMonth = month ? shift(month, -1).slice(0, 8) + '01' : '';
  const nextMonth = month ? shift(month, 31).slice(0, 8) + '01' : '';
  return <>
    <View style={s.sectionHeading}>
      <Text style={s.heading}>{date.format(new Date(day + 'T00:00:00Z'))}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Choose date" style={s.iconTarget} onPress={() => setMonth(day.slice(0, 8) + '01')}>
        <View style={s.smallIcon}><CalendarDays size={19} color={colors.text} /></View>
      </Pressable>
    </View>
    {month && <Sheet title="Choose date" close={() => setMonth(undefined)}>
      <View style={s.sectionHeading}>
        <Pressable accessibilityRole="button" accessibilityLabel="Previous month" style={s.iconTarget}
          disabled={month <= earliest.slice(0, 8) + '01'} onPress={() => setMonth(previousMonth)}><ChevronLeft color={colors.text} size={20} /></Pressable>
        <Text style={s.label}>{monthLabel.format(new Date(month + 'T00:00:00Z'))}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Next month" style={s.iconTarget}
          disabled={nextMonth > latest} onPress={() => setMonth(nextMonth)}><ChevronRight color={colors.text} size={20} /></Pressable>
      </View>
      <View style={s.calendar}>
        {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(label => <Text key={label} style={s.weekday}>{label}</Text>)}
        {Array.from({ length: 42 }, (_, i) => {
          const cell = shift(firstCell, i);
          const inMonth = cell.slice(0, 7) === month.slice(0, 7);
          const disabled = !inMonth || cell < earliest || cell > latest;
          return <Pressable key={cell} accessibilityRole="button" accessibilityLabel={date.format(new Date(cell + 'T00:00:00Z'))}
            importantForAccessibility={disabled ? 'no' : 'auto'}
            accessibilityState={{ disabled, selected: cell === day }} disabled={disabled}
            style={[s.dateCell, cell === day && s.selected, disabled && s.disabled]}
            onPress={() => { onChange(cell); setMonth(undefined); }}>
            <Text style={[s.label, cell === day && s.dark]}>{inMonth ? Number(cell.slice(-2)) : ''}</Text>
          </Pressable>;
        })}
      </View>
    </Sheet>}
  </>;
}

function EntryList({ entries, habits, onDelete, showDay }: { entries: Entry[]; habits: Habit[]; onDelete: (id: string) => void; showDay: boolean }) {
  const byId = new Map(habits.map(habit => [habit.id, habit]));
  return entries.length ? entries.map(entry => {
    const habit = byId.get(entry.habitId);
    if (!habit) return null;
    const occurredAt = new Date(entry.occurredAt);
    const timestamp = Number.isFinite(occurredAt.getTime()) ? time.format(occurredAt) : entry.day;
    return <View key={entry.id} style={s.cardRow}>
      <HabitIcon habit={habit} />
      <View style={s.grow}><Text style={s.label}>{habit.title}</Text>
        <Text style={s.muted}>{showDay ? date.format(new Date(entry.day + 'T00:00:00Z')) + ' · ' : ''}{timestamp} · {amount(entry.amount, habit.unit)}</Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={`Delete ${habit.title} entry at ${timestamp}`} style={s.iconTarget} onPress={() => onDelete(entry.id)}>
        <Trash2 size={19} color={colors.bad} />
      </Pressable>
    </View>;
  }) : <Text style={s.muted}>No activity logged for this period.</Text>;
}

function Button({ label, onPress, selected = false }: { label: string; onPress: () => void; selected?: boolean }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={[s.button, selected && s.selected]}><Text style={[s.action, selected && s.dark]}>{label}</Text></Pressable>;
}

function Sheet({ title, icon, close, children }: { title: string; icon?: React.ReactNode; close: () => void; children: React.ReactNode }) {
  return <Modal transparent animationType="slide" onRequestClose={close} statusBarTranslucent>
    <View style={s.scrim}><Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel="Close sheet" />
      <SafeAreaView edges={['bottom']} style={s.sheet}><ScrollView keyboardShouldPersistTaps="handled">
        <View style={s.handle} />
        <View style={s.sectionHeading}>{icon}<Text style={[s.heading, s.flex]}>{title}</Text>
          <Pressable onPress={close} accessibilityRole="button" accessibilityLabel="Close" style={s.iconTarget}><View style={s.smallIcon}><X size={19} color={colors.text} /></View></Pressable>
        </View>
        {children}
      </ScrollView></SafeAreaView>
    </View>
  </Modal>;
}

function Timer({ start, save }: { start: number; save: (minutes: number) => void }) {
  const [seconds, setSeconds] = useState(() => Math.floor((Date.now() - start) / 1000));
  useEffect(() => {
    const interval = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(interval);
  }, [start]);
  const minutes = Math.floor(seconds / 60);
  const remaining = String(seconds % 60).padStart(2, '0');
  return <View style={s.row}><Text style={s.heading}>{minutes}:{remaining}</Text>
    <Button label="Stop and log" onPress={() => save(Math.round((Date.now() - start) / 600) / 100)} />
  </View>;
}

function Editor({ habit, close, submit }: { habit: Habit; close: () => void; submit: (h: Habit) => Promise<void> }) {
  const [draft, setDraft] = useState(habit);
  const [target, setTarget] = useState(String(habit.target));
  const [quick, setQuick] = useState(String(habit.quick));
  const [error, setError] = useState('');
  async function save(archived: number) {
    if (!draft.title.trim() || !draft.unit.trim() || !target.trim() || !quick.trim()
      || ![Number(target), Number(quick)].every(value => Number.isFinite(value) && value >= 0)) {
      setError('Enter a name, unit, and valid amounts.');
      return;
    }
    await submit({ ...draft, archived, title: draft.title.trim(), unit: draft.unit.trim(), target: Number(target), quick: Number(quick) });
  }
  return <Modal animationType="slide" onRequestClose={close}>
    <SafeAreaView style={s.root}>
    <View style={[s.header, s.headerTitle]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back" style={s.iconTarget} onPress={close}>
        <View style={s.smallIcon}><ArrowLeft size={20} color={colors.text} /></View>
      </Pressable>
      <View><Text accessibilityRole="header" style={s.title}>{habit.id ? 'Edit habit' : 'New habit'}</Text>
        <Text style={s.muted}>{habit.id ? 'Update habit details' : 'Set a goal and quick log amount'}</Text></View>
    </View>
    <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
    <Text style={s.muted}>Name</Text><TextInput style={s.input} value={draft.title} onChangeText={title => setDraft({ ...draft, title })} accessibilityLabel="Name" />
    <Text style={s.muted}>Emoji (optional)</Text><TextInput style={s.input} value={draft.emoji ?? ''} maxLength={16} onChangeText={emoji => setDraft({ ...draft, emoji: emoji.trim() || null })} accessibilityLabel="Emoji (optional)" />
    <Text style={s.muted}>Unit</Text><TextInput style={s.input} value={draft.unit} onChangeText={unit => setDraft({ ...draft, unit })} accessibilityLabel="Unit" />
    <Text style={s.muted}>Target</Text><TextInput style={s.input} value={target} onChangeText={setTarget} keyboardType="decimal-pad" accessibilityLabel="Target" />
    <Text style={s.muted}>One-tap amount</Text><TextInput style={s.input} value={quick} onChangeText={setQuick} keyboardType="decimal-pad" accessibilityLabel="One-tap amount" />
    <View style={s.actions}>{(['minimum', 'maximum'] as const).map(direction => <Button key={direction} label={direction === 'minimum' ? 'At least' : 'At most'} selected={draft.direction === direction} onPress={() => setDraft({ ...draft, direction })} />)}</View>
    <View style={s.actions}>{(['daily', 'weekly'] as const).map(cadence => <Button key={cadence} label={cadence === 'daily' ? 'Daily' : 'Weekly'} selected={draft.cadence === cadence} onPress={() => setDraft({ ...draft, cadence })} />)}</View>
    {error ? <Text style={s.error}>{error}</Text> : null}
    <View style={s.cardRow}><HabitIcon habit={draft} /><View style={s.grow}><Text style={s.muted}>Activity preview</Text><Text style={s.label}>{draft.title.trim() || 'New habit'}</Text></View></View>
    <Pressable accessibilityRole="button" style={[s.button, s.selected, s.logButton]} onPress={() => { void save(draft.archived); }}>
      <Text style={[s.label, s.dark]}>{habit.id ? 'Save changes' : 'Add habit'}</Text>
    </Pressable>
    {habit.id ? <Button label={habit.archived ? 'Unarchive' : 'Archive'} onPress={() => { void save(habit.archived ? 0 : 1); }} /> : null}
    </ScrollView>
    </SafeAreaView>
  </Modal>;
}

function History({ habits, totals, entries, day, initialHabit, onDelete }: { habits: Habit[]; totals: Total[]; entries: Entry[]; day: string; initialHabit: string; onDelete: (id: string) => void }) {
  const [selection, select] = useState(initialHabit);
  const [picked, pick] = useState<string>();
  const [weekly, setWeekly] = useState(false);
  const filtered = selection ? habits.filter(h => h.id === selection) : habits;
  const values = useMemo(() => new Map(totals.map(t => [t.habitId + t.day, t.amount])), [totals]);
  const first = shift(monday(day), -77);
  const selected = picked ?? day;
  function observed(habit: Habit, cell: string) { return values.get(habit.id + cell); }
  return <>
    <DateControl day={selected} latest={day} onChange={value => { pick(value); setWeekly(false); }} />
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.actions}>
      <Button label="All habits" selected={!selection} onPress={() => select('')} />
      {habits.map(h => <Button key={h.id} label={h.title} selected={selection === h.id} onPress={() => select(h.id)} />)}
    </ScrollView>
    <View style={[s.card, s.heatmap]}><Text style={s.label}>Habit heatmap <Text style={s.muted}>· Last 12 weeks</Text></Text>
    {filtered.map(habit => <View key={habit.id} style={s.heatmapRow}>
      <HabitIcon habit={habit} />
      <Text style={[s.muted, s.heatmapLabel]} numberOfLines={1}>{habit.title}</Text>
      <View style={s.heatmapCells} importantForAccessibility="no-hide-descendants">
        {Array.from({ length: 12 }, (_, week) => {
          const weekStart = shift(first, week * 7);
          const count = Array.from({ length: 7 }, (_, i) => observed(habit, shift(weekStart, i)))
            .filter(value => value !== undefined && value > 0).length;
          return <View key={weekStart} style={[s.heatmapCell, { backgroundColor: count >= 4 ? colors.good : count ? '#4B813F' : colors.field },
            weekStart === monday(selected) && s.activeCell]} />;
        })}
      </View>
    </View>)}</View>
    <View style={s.actions}><Button label="Day" selected={!weekly} onPress={() => setWeekly(false)} /><Button label="Week" selected={weekly} onPress={() => setWeekly(true)} /></View>
    <Text style={s.heading}>Entry history</Text>
    <Text style={s.muted}>{date.format(new Date((weekly ? monday(selected) : selected) + 'T00:00:00Z'))}</Text>
    <EntryList habits={habits} onDelete={onDelete} showDay={weekly} entries={entries.filter(entry => (!selection || entry.habitId === selection)
      && (weekly ? entry.day >= monday(selected) && entry.day < shift(monday(selected), 7) : entry.day === selected))} />
    <Text style={s.heading}>Activity totals</Text>
    {filtered.map(h => {
      const days = weekly ? Array.from({ length: 7 }, (_, i) => shift(monday(selected), i)) : [selected];
      const recorded = days.map(d => observed(h, d)).filter((v): v is number => v !== undefined);
      const total = recorded.reduce((a, b) => a + b, 0);
      const matchesCadence = h.cadence === (weekly ? 'weekly' : 'daily');
      const met = h.direction === 'minimum' ? total >= h.target : total <= h.target;
      return <View key={h.id} style={s.cardRow}><HabitIcon habit={h} /><Text style={[s.label, s.flex]}>{h.title}</Text>
        <Text style={s.muted}>{recorded.length ? amount(total, h.unit) + (matchesCadence ? (met ? ' · Target met' : ' · Target unmet') : '') : 'No record'}</Text></View>;
    })}
  </>;
}

function Penelope() {
  const db = useSQLiteContext();
  const [tab, setTab] = useState<Tab>('Today');
  const [period, setPeriod] = useState<typeof periods[number]>('Today');
  const [settings, setSettings] = useState<SettingsSection>();
  const [historyHabit, setHistoryHabit] = useState('');
  const [habits, setHabits] = useState<Habit[]>([]);
  const [totals, setTotals] = useState<Total[]>([]);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [day, setDay] = useState(today);
  const [homeDay, setHomeDay] = useState<string>();
  const [editor, edit] = useState<Habit>();
  const [custom, setCustom] = useState<Habit>();
  const [unlockApp, setUnlockApp] = useState<string>();
  const [timerStart, setTimerStart] = useState<number>();
  const [input, setInput] = useState('');
  const [notice, show] = useState<Notice>();
  const [ready, setReady] = useState(false);
  const busy = useRef(false);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  useEffect(() => { scroll.current?.scrollTo({ y: 0, animated: false }); }, [tab, settings]);
  const refresh = useCallback(async () => {
    const firstMonth = shift(monday(today()), -77).slice(0, 8) + '01';
    const [nextHabits, nextTotals, nextEntries] = await Promise.all([
      db.getAllAsync<Habit>('SELECT * FROM habits ORDER BY rowid'), readHistory(db), readEntries(db, firstMonth),
    ]);
    setHabits(nextHabits);
    setTotals(nextTotals);
    setEntries(nextEntries);
    setReady(true);
  }, [db]);
  const reload = useCallback(function reload() {
    void refresh().catch(() => show({ text: 'Could not load habits', label: 'Retry', action: reload }));
  }, [refresh]);
  const reloadAndRefreshWidgets = useCallback(() => {
    reload();
    void widgets?.refresh().catch(() => {});
  }, [reload]);
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) reload();
    });
    return () => { active = false; };
  }, [reload]);
  useEffect(() => {
    const update = () => setDay(today());
    const sub = AppState.addEventListener('change', state => {
      update();
      if (state === 'active') reload();
    });
    const interval = setInterval(update, 15000);
    return () => { sub.remove(); clearInterval(interval); };
  }, [reload]);
  useEffect(() => {
    let active = true;
    function open(url: string | null | undefined) {
      if (!active || !url) return;
      const [path, search = ''] = url.split('?', 2);
      const route = path.replace(/\/$/, '');
      const params = new URLSearchParams(search);
      const habitId = params.get('habit');
      if (route === 'penelope://history') {
        setHistoryHabit(habitId ?? '');
        setTab('History');
      } else if (route === 'penelope://today' && habitId) {
        setTab('Today');
        setHomeDay(undefined);
        setPeriod('Today');
        void db.getFirstAsync<Habit>('SELECT * FROM habits WHERE id = ? AND archived = 0', habitId)
          .then(habit => {
            if (!active || !habit) return;
            setInput('');
            setUnlockApp(params.get('unlockApp') ?? undefined);
            setTimerStart(params.get('timer') === '1' && habit.unit === 'min' ? Date.now() : undefined);
            setCustom(habit);
          }).catch(() => {});
      }
    }
    void Linking.getInitialURL().then(open).catch(() => {});
    const listener = Linking.addEventListener('url', event => open(event.url));
    return () => { active = false; listener.remove(); };
  }, [db]);
  useEffect(() => {
    if (tab !== 'Settings' || !settings) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setSettings(undefined); return true; });
    return () => sub.remove();
  }, [tab, settings]);
  useEffect(() => {
    if (!notice || notice.label === 'Retry') return;
    const timer = setTimeout(() => show(undefined), 8000);
    return () => clearTimeout(timer);
  }, [notice]);

  async function mutate(write: () => Promise<void>, retry: () => void) {
    if (!ready || busy.current) return;
    busy.current = true;
    try { await write(); }
    catch {
      setCustom(undefined);
      edit(undefined);
      show({ text: 'Could not save', label: 'Retry', action: retry });
    }
    finally { busy.current = false; }
  }
  function record(habit: Habit, value: number, sourceApp?: string) {
    void mutate(async () => {
      const id = await log(db, habit.id, value);
      const revert = () => { void mutate(async () => {
        await undo(db, id); show({ text: 'Entry removed' }); reloadAndRefreshWidgets();
      }, revert); };
      setDay(today());
      setCustom(undefined);
      const result = sourceApp ? await db.getFirstAsync<{ reached: number }>(`
        SELECT COALESCE(SUM(entries.amount), 0) >= habits.target AS reached
        FROM habits JOIN pause_rules ON pause_rules.redirectHabitId = habits.id
        JOIN tracked_apps USING (packageName)
        LEFT JOIN entries ON entries.habitId = habits.id AND entries.day = ? AND entries.deletedAt IS NULL
        WHERE habits.id = ? AND pause_rules.packageName = ? AND pause_rules.unlockWithHabit = 1
        GROUP BY habits.id
      `, today(), habit.id, sourceApp).catch(() => null) : null;
      show({
        text: habit.title + ' logged', label: 'Undo', action: revert,
        returnToApp: result?.reached && sourceApp && screenTime ? () => {
          void screenTime.openApp(sourceApp).catch(() => show({ text: 'Could not reopen the app.' }));
        } : undefined,
      });
      reloadAndRefreshWidgets();
    }, () => record(habit, value, sourceApp));
  }
  function updateHabit(habit: Habit) {
    return mutate(async () => {
      await saveHabit(db, habit); edit(undefined); show(undefined); reloadAndRefreshWidgets();
    }, () => { void updateHabit(habit); });
  }
  function deleteEntry(id: string) {
    const restore = () => { void mutate(async () => {
      await restoreEntry(db, id); show({ text: 'Entry restored' }); reloadAndRefreshWidgets();
    }, restore); };
    void mutate(async () => {
      await undo(db, id); show({ text: 'Entry removed', label: 'Undo', action: restore }); reloadAndRefreshWidgets();
    }, () => deleteEntry(id));
  }
  const active = habits.filter(h => !h.archived);
  const anchor = homeDay ?? day;
  const periodStart = period === 'Week' ? monday(anchor) : period === 'Month' ? anchor.slice(0, 8) + '01' : anchor;
  const periodEnd = period === 'Week' ? shift(periodStart, 6) : period === 'Month' ? shift(shift(periodStart, 31).slice(0, 8) + '01', -1) : anchor;
  const currentPeriod = day >= periodStart && day <= periodEnd;
  const periodTotals = totals.filter(t => t.day >= periodStart && t.day <= periodEnd && t.day <= day);
  const loggedDays = new Map<string, number>();
  for (const entry of totals) loggedDays.set(entry.day, (loggedDays.get(entry.day) ?? 0) + 1);
  const quickValue = custom && input.trim() ? Number(input) : custom?.quick ?? 0;
  const validQuickValue = Number.isFinite(quickValue) && quickValue >= 0;
  return <SafeAreaView style={s.root}><StatusBar barStyle="light-content" />
    <View style={s.header}><View style={s.headerTitle}>
      {tab === 'Settings' && settings ? <Button label="‹ Back" onPress={() => setSettings(undefined)} /> : <View accessibilityElementsHidden importantForAccessibility="no" style={s.brand} />}
      <View style={s.grow}>
        <Text accessibilityRole="header" style={s.title}>{tab === 'Settings' ? settings ?? tab : tab === 'Today' ? 'Penelope' : tab}</Text>
        {!settings || tab !== 'Settings' ? <Text style={s.muted}>{tab === 'Today' ? 'Activity board' : tab === 'History' ? 'Activity history and habit heatmap' : 'Penelope preferences and data'}</Text> : null}
      </View>
    </View></View>
    <ScrollView ref={scroll} style={s.body} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      {!ready ? <Text style={s.muted}>Loading habits…</Text> : null}
      {ready && tab === 'Today' && <>
        <View style={s.segment}><View style={s.segmentRail} />{periods.map(item => <Pressable key={item} accessibilityRole="button"
          accessibilityState={{ selected: item === period }} onPress={() => setPeriod(item)}
          style={s.segmentTarget}>
          <View style={[s.segmentItem, item === period && s.selected]}><Text style={[s.segmentLabel, item === period && s.dark]}>{item}</Text></View>
        </Pressable>)}</View>
        <DateControl day={anchor} latest={day} onChange={value => setHomeDay(value === day ? undefined : value)} />
        <View style={s.sectionHeading}><Text style={s.heading}>Habits</Text>
          <AddHabit onPress={() => edit(blank)} />
        </View>
        {!active.length && <Text style={s.muted}>Add a habit to begin logging activity.</Text>}
        {active.map(h => {
          const days = period === 'Today' && h.cadence === 'weekly'
            ? totals.filter(t => t.habitId === h.id && t.day >= monday(anchor) && t.day <= (currentPeriod ? day : shift(monday(anchor), 6)))
            : periodTotals.filter(t => t.habitId === h.id);
          const total = days.reduce((sum, item) => sum + item.amount, 0);
          const met = h.direction === 'minimum' ? total >= h.target : total <= h.target;
          const showGoal = period === 'Today' || (period === 'Week' && h.cadence === 'weekly');
          return <View key={h.id} style={s.cardRow}>
            <Pressable accessibilityRole={currentPeriod ? 'button' : undefined} accessibilityLabel={currentPeriod ? `Log a custom amount for ${h.title}` : undefined} disabled={!currentPeriod} style={[s.grow, s.inline]}
              onPress={() => { setInput(''); setUnlockApp(undefined); setTimerStart(undefined); setCustom(h); }}>
              <HabitIcon habit={h} />
              <View style={s.grow}>
              <Text style={s.label}>{h.title}</Text>
              <Text style={[s.muted, showGoal && days.length > 0 && { color: met ? colors.good : h.direction === 'maximum' ? colors.bad : colors.muted }]}>
                {days.length ? amount(total, h.unit) + ' logged' : 'No activity'}
                {showGoal ? ` · ${h.direction === 'maximum' ? 'Limit' : 'Goal'} ${amount(h.target, h.unit)}${h.cadence === 'weekly' ? ' / week' : ''}` : ''}
              </Text>
              {showGoal && days.length > 0 && h.target > 0 && <View importantForAccessibility="no" style={s.progress}>
                <View style={[s.progressFill, { flex: Math.min(1, total / h.target), backgroundColor: h.direction === 'maximum' && !met ? colors.bad : colors.accent }]} />
                <View style={{ flex: Math.max(0, 1 - total / h.target) }} />
              </View>}
              </View>
            </Pressable>
            {currentPeriod && <Pressable accessibilityRole="button" accessibilityLabel={`Log ${amount(h.quick, h.unit)} for ${h.title}`} onPress={() => record(h, h.quick)} style={s.button} android_ripple={{ color: '#D0BCFF28' }}>
              <Text style={s.action}>+ {amount(h.quick, h.unit)}</Text>
            </Pressable>}
          </View>;
        })}
        <Pressable accessibilityRole="button" accessibilityLabel="View 12 weeks of activity in History" style={s.card}
          onPress={() => { setHistoryHabit(''); setTab('History'); }}>
          <Text style={s.label}>Progress <Text style={s.muted}>· Last 12 weeks</Text></Text>
          <View importantForAccessibility="no-hide-descendants" style={s.grid}>
            {Array.from({ length: 12 }, (_, week) => <View key={week} style={s.column}>
              {Array.from({ length: 7 }, (_, weekday) => {
                const cell = shift(monday(day), (week - 11) * 7 + weekday);
                const count = loggedDays.get(cell) ?? 0;
                return <View key={cell} style={[s.miniCell, { backgroundColor: count > 1 ? colors.good : count ? '#4B813F' : cell > day ? colors.panel : colors.field }]} />;
              })}
            </View>)}
          </View>
        </Pressable>
        <Text style={s.heading}>{period === 'Today' && currentPeriod ? 'Today’s entries' : 'Entry history'}</Text>
        <EntryList habits={habits} onDelete={deleteEntry} showDay={period !== 'Today'}
          entries={entries.filter(entry => entry.day >= periodStart && entry.day <= periodEnd && entry.day <= day)} />
      </>}
      {ready && tab === 'History' && <History key={historyHabit} habits={habits} totals={totals} entries={entries} day={day} onDelete={deleteEntry}
        initialHabit={habits.some(h => h.id === historyHabit) ? historyHabit : ''} />}
      {ready && tab === 'Settings' && !settings && <Pressable accessibilityRole="button" style={s.cardRow} onPress={() => setSettings('Screen time')}>
          <Smartphone size={21} color={colors.text} />
          <View style={s.grow}>
            <Text style={s.label}>Screen time</Text>
            <Text style={s.muted}>Track apps and set pause rules</Text>
          </View>
          <ChevronRight size={18} color={colors.muted} />
        </Pressable>}
      {ready && tab === 'Settings' && !settings && <Pressable accessibilityRole="button" style={s.cardRow} onPress={() => setSettings('Activity sync')}>
        <Dumbbell size={21} color={colors.text} /><View style={s.grow}><Text style={s.label}>Activity sync</Text><Text style={s.muted}>Connect Health Connect</Text></View><ChevronRight size={18} color={colors.muted} />
      </Pressable>}
      {ready && <DriveBackup onRestore={reloadAndRefreshWidgets} onOpen={() => setSettings('Google Drive')}
        mode={tab !== 'Settings' ? 'hidden' : settings === 'Google Drive' ? 'detail' : settings ? 'hidden' : 'summary'} />}
      {ready && tab === 'Settings' && !settings && <>
        <Pressable accessibilityRole="button" style={s.cardRow} onPress={() => setSettings('Habits')}>
          <Flag size={21} color={colors.text} />
          <View style={s.grow}><Text style={s.label}>Habits</Text><Text style={s.muted}>Edit goals and quick log amounts</Text></View>
          <ChevronRight size={18} color={colors.muted} />
        </Pressable>
        <View style={s.sectionHeading}><Text style={s.heading}>Habits</Text><AddHabit onPress={() => edit(blank)} /></View>
        {active.map(h => <Pressable key={h.id} accessibilityRole="button" style={s.cardRow} onPress={() => edit(h)}>
          <HabitIcon habit={h} /><Text style={[s.label, s.flex]}>{h.title}</Text><ChevronRight size={18} color={colors.muted} />
        </Pressable>)}
      </>}
      {ready && tab === 'Settings' && settings === 'Habits' && <>
        <View style={s.row}><Button label="Add habit" onPress={() => edit(blank)} /></View>
        {habits.map(h => <Pressable key={h.id} style={s.row} accessibilityRole="button" onPress={() => edit(h)}>
          <Text style={s.label}>{h.title}</Text><Text style={s.muted}>{h.archived ? 'Archived' : 'Edit'}</Text>
        </Pressable>)}
      </>}
      {ready ? <View style={tab === 'Settings' && settings === 'Screen time' ? undefined : s.hidden}>
        <ScreenTime limit={active.find(h => h.title === 'Screen time' && h.cadence === 'daily' && h.unit === 'min')?.target}
          onUpdate={reloadAndRefreshWidgets} habits={active} />
      </View> : null}
      {ready && tab === 'Settings' && settings === 'Activity sync' && <ActivitySync onUpdate={reloadAndRefreshWidgets} />}
    </ScrollView>
    {notice && <View accessibilityLiveRegion="polite" style={s.snackbar}>
      <Text style={[s.label, s.flex]}>{notice.text}</Text>
      {notice.label && notice.action ? <Button label={notice.label} onPress={notice.action} /> : null}
      {notice.returnToApp && <Button label="Return to app" selected onPress={notice.returnToApp} />}
    </View>}
    <View style={s.nav}>{tabs.map(item => {
      const Glyph = tabIcons[item];
      return <Pressable key={item} accessibilityRole="tab" accessibilityState={{ selected: item === tab }}
      onPress={() => {
        if (item === 'History') setHistoryHabit('');
        if (item === 'Settings') setSettings(undefined);
        setTab(item);
      }} style={s.tab}><View style={[s.tabIndicator, item === tab && s.tabActive]}>
        <Glyph size={22} strokeWidth={1.8} color={item === tab ? '#381E72' : colors.text} />
      </View><Text style={[s.navLabel, item === tab && s.navLabelActive]}>{item === 'Today' ? 'Home' : item}</Text></Pressable>;
    })}</View>
    {editor && <Editor habit={editor} close={() => edit(undefined)} submit={updateHabit} />}
    {custom && <Sheet title={custom.title} icon={<HabitIcon habit={custom} />} close={() => setCustom(undefined)}>
      {timerStart !== undefined ? <Timer start={timerStart} save={value => record(custom, value, unlockApp)} /> : null}
      <Text style={s.muted}>{date.format(new Date(day + 'T00:00:00Z'))} · Quick log</Text>
      <Text style={[s.label, s.fieldLabel]}>{custom.unit === 'min' ? 'Duration' : 'Amount'} ({custom.unit})</Text>
      <View style={s.stepper}>
        <Pressable accessibilityLabel="Decrease amount" accessibilityRole="button" style={s.square}
          onPress={() => setInput(String(Math.max(0, (validQuickValue ? quickValue : custom.quick) - (custom.unit === 'min' ? 5 : 1))))}>
          <Text style={s.icon}>−</Text>
        </Pressable>
        <TextInput style={s.amountInput} accessibilityLabel="Amount" value={input} placeholder={String(custom.quick)}
          placeholderTextColor={colors.text} onChangeText={setInput} keyboardType="decimal-pad" />
        <Pressable accessibilityLabel="Increase amount" accessibilityRole="button" style={s.square}
          onPress={() => setInput(String((validQuickValue ? quickValue : custom.quick) + (custom.unit === 'min' ? 5 : 1)))}>
          <Text style={s.icon}>+</Text>
        </Pressable>
      </View>
      {custom.unit === 'min' && <View style={[s.actions, s.presets]}>
        {[...new Set([10, custom.quick, 30, 60])].sort((a, b) => a - b).map(value =>
          <Button key={value} label={amount(value, custom.unit)} selected={quickValue === value} onPress={() => setInput(String(value))} />)}
      </View>}
      <Pressable accessibilityRole="button" accessibilityState={{ disabled: !validQuickValue }} disabled={!validQuickValue}
        style={[s.button, s.selected, s.logButton, !validQuickValue && s.disabled]} onPress={() => record(custom, quickValue, unlockApp)}>
        <Text style={[s.label, s.dark]}>Log activity</Text>
      </Pressable>
    </Sheet>}
  </SafeAreaView>;
}

export default function App() {
  return <SafeAreaProvider><SQLiteProvider databaseName="penelope.db" onInit={initialize}><Penelope /></SQLiteProvider></SafeAreaProvider>;
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  hidden: { display: 'none' },
  header: { paddingHorizontal: 20, paddingVertical: 12 },
  headerTitle: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  title: { fontSize: 27, color: colors.text, fontWeight: '700' },
  brand: { width: 29, height: 23, backgroundColor: colors.accent, borderTopLeftRadius: 20, borderBottomRightRadius: 20, transform: [{ rotate: '-20deg' }], marginHorizontal: 4 },
  body: { flex: 1 },
  content: { paddingHorizontal: 20, paddingBottom: 20 },
  heading: { fontSize: 21, color: colors.text, paddingVertical: 10, fontWeight: '700' },
  label: { fontSize: 16, color: colors.text, fontWeight: '500' },
  muted: { fontSize: 14, color: colors.muted },
  action: { fontSize: 14, color: colors.accent, fontWeight: '500' },
  dark: { color: '#381E72' },
  error: { color: colors.bad },
  row: { minHeight: 72, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.line, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  card: { marginTop: 10, paddingHorizontal: 14, paddingTop: 12, borderRadius: 16, backgroundColor: colors.panel, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  cardRow: { minHeight: 56, paddingHorizontal: 12, paddingVertical: 3, marginBottom: 5, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line, backgroundColor: colors.panel, flexDirection: 'row', alignItems: 'center', gap: 10 },
  sectionHeading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginVertical: 4, gap: 12 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  flex: { flex: 1 },
  icon: { width: 26, textAlign: 'center', color: colors.text, fontSize: 22 },
  square: { minHeight: 48, minWidth: 48, justifyContent: 'center', alignItems: 'center', borderRadius: 14, backgroundColor: colors.field },
  habitIcon: { width: 28, alignItems: 'center', justifyContent: 'center' },
  iconTarget: { minWidth: 48, minHeight: 48, justifyContent: 'center', alignItems: 'center' },
  smallIcon: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 11, backgroundColor: colors.field },
  segment: { flexDirection: 'row' },
  segmentRail: { position: 'absolute', left: 0, right: 0, top: 7, bottom: 7, borderRadius: 12, backgroundColor: colors.panel },
  segmentTarget: { flex: 1, minHeight: 48, justifyContent: 'center' },
  segmentItem: { minHeight: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
  segmentLabel: { fontSize: 14, fontWeight: '600', color: colors.text },
  calendar: { flexDirection: 'row', flexWrap: 'wrap', paddingBottom: 12 },
  weekday: { width: '14.28%', textAlign: 'center', paddingVertical: 6, color: colors.muted },
  dateCell: { width: '14.28%', minHeight: 44, borderRadius: 10, justifyContent: 'center', alignItems: 'center' },
  grow: { flex: 1, gap: 4, minHeight: 56, justifyContent: 'center' },
  progress: { height: 3, borderRadius: 2, backgroundColor: colors.line, flexDirection: 'row', overflow: 'hidden', marginTop: 3, maxWidth: 160 },
  progressFill: { borderRadius: 2 },
  button: { minHeight: 48, borderRadius: 24, backgroundColor: colors.field, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, overflow: 'hidden' },
  selected: { backgroundColor: colors.accent },
  actions: { flexDirection: 'row', gap: 8, paddingVertical: 8 },
  nav: { flexDirection: 'row', backgroundColor: colors.panel },
  tab: { minHeight: 68, flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3 },
  tabIndicator: { borderRadius: 18, width: 62, height: 32, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  tabActive: { backgroundColor: colors.accent, borderWidth: 1, borderColor: colors.accent },
  navLabel: { fontSize: 13, color: colors.text },
  navLabelActive: { fontWeight: '600', color: colors.accent },
  snackbar: { margin: 8, paddingLeft: 16, paddingRight: 6, minHeight: 56, backgroundColor: colors.panel, flexDirection: 'row', gap: 6, alignItems: 'center' },
  scrim: { flex: 1, backgroundColor: '#0009', justifyContent: 'flex-end' },
  sheet: { maxHeight: '90%', paddingHorizontal: 20, paddingTop: 12, backgroundColor: colors.panel, borderTopLeftRadius: 24, borderTopRightRadius: 24 },
  handle: { width: 32, height: 4, borderRadius: 3, alignSelf: 'center', backgroundColor: colors.muted, marginBottom: 8 },
  fieldLabel: { marginTop: 20, marginBottom: 6 },
  stepper: { flexDirection: 'row', alignItems: 'center', padding: 4, borderWidth: 1, borderColor: colors.line, borderRadius: 16 },
  amountInput: { flex: 1, minWidth: 0, minHeight: 48, fontSize: 22, fontWeight: '700', color: colors.text, textAlign: 'center' },
  presets: { flexWrap: 'wrap' },
  logButton: { marginTop: 12, marginBottom: 18 },
  disabled: { opacity: 0.45 },
  input: { color: colors.text, fontSize: 16, backgroundColor: colors.field, borderRadius: 8, paddingHorizontal: 12, minHeight: 48, marginVertical: 6 },
  grid: { flexDirection: 'row', gap: 4, paddingVertical: 12 },
  column: { flex: 1, gap: 4 },
  heatmap: { paddingBottom: 10, gap: 6 },
  heatmapRow: { flexDirection: 'row', alignItems: 'center', minHeight: 30, gap: 6 },
  heatmapLabel: { width: 74 },
  heatmapCells: { flex: 1, flexDirection: 'row', gap: 3 },
  heatmapCell: { flex: 1, height: 10, borderRadius: 3 },
  miniCell: { height: 6, borderRadius: 2 },
  activeCell: { borderColor: colors.text, borderWidth: 2 },
});
