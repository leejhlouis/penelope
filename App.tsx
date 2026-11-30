import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { requireOptionalNativeModule } from 'expo';
import { AppState, BackHandler, Linking, Modal, Pressable, ScrollView, StatusBar, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { SQLiteProvider, useSQLiteContext } from 'expo-sqlite';
import { initialize, log, monday, readHistory, saveHabit, shift, today, undo } from './storage';
import type { Habit, Total } from './storage';
import { ScreenTime } from './screen-time';
import { DriveBackup } from './drive';
import { ActivitySync } from './activity-sync';

const colors = { bg: '#121212', panel: '#1E1E1E', field: '#2C2C2C', text: '#E6E1E5', muted: '#B8B2BF', accent: '#D0BCFF', line: '#49454F', good: '#79C77A', bad: '#F2B8B5' };
const tabs = ['Today', 'History', 'Settings'] as const;
const widgets = requireOptionalNativeModule<{ refresh(): Promise<void> }>('PenelopeWidgets');
type Tab = typeof tabs[number];
const settingsSections = ['Habits', 'Screen time', 'Activity sync', 'Google Drive'] as const;
type SettingsSection = typeof settingsSections[number];
type Notice = { text: string; label?: string; action?: () => void };
const blank: Habit = { id: '', title: '', unit: 'min', target: 30, quick: 15, direction: 'minimum', cadence: 'daily', archived: 0 };
const number = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('en', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });
const amount = (value: number, unit: string) => number.format(value) + ' ' + unit;

function Button({ label, onPress, selected = false }: { label: string; onPress: () => void; selected?: boolean }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={[s.button, selected && s.selected]}><Text style={[s.action, selected && s.dark]}>{label}</Text></Pressable>;
}

function Sheet({ title, close, children }: { title: string; close: () => void; children: React.ReactNode }) {
  return <Modal transparent animationType="slide" onRequestClose={close} statusBarTranslucent>
    <View style={s.scrim}><Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel="Close sheet" />
      <SafeAreaView edges={['bottom']} style={s.sheet}><ScrollView keyboardShouldPersistTaps="handled">
        <Text style={s.heading}>{title}</Text>{children}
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
  return <Sheet title={habit.id ? 'Edit habit' : 'New habit'} close={close}>
    <Text style={s.muted}>Name</Text><TextInput style={s.input} value={draft.title} onChangeText={title => setDraft({ ...draft, title })} accessibilityLabel="Name" />
    <Text style={s.muted}>Unit</Text><TextInput style={s.input} value={draft.unit} onChangeText={unit => setDraft({ ...draft, unit })} accessibilityLabel="Unit" />
    <Text style={s.muted}>Target</Text><TextInput style={s.input} value={target} onChangeText={setTarget} keyboardType="decimal-pad" accessibilityLabel="Target" />
    <Text style={s.muted}>One-tap amount</Text><TextInput style={s.input} value={quick} onChangeText={setQuick} keyboardType="decimal-pad" accessibilityLabel="One-tap amount" />
    <View style={s.actions}>{(['minimum', 'maximum'] as const).map(direction => <Button key={direction} label={direction === 'minimum' ? 'At least' : 'At most'} selected={draft.direction === direction} onPress={() => setDraft({ ...draft, direction })} />)}</View>
    <View style={s.actions}>{(['daily', 'weekly'] as const).map(cadence => <Button key={cadence} label={cadence === 'daily' ? 'Daily' : 'Weekly'} selected={draft.cadence === cadence} onPress={() => setDraft({ ...draft, cadence })} />)}</View>
    {error ? <Text style={s.error}>{error}</Text> : null}
    <View style={s.actions}><Button label="Save" selected onPress={() => { void save(draft.archived); }} />
      {habit.id ? <Button label={habit.archived ? 'Unarchive' : 'Archive'} onPress={() => { void save(habit.archived ? 0 : 1); }} /> : null}
    </View>
  </Sheet>;
}

function History({ habits, totals, day, initialHabit }: { habits: Habit[]; totals: Total[]; day: string; initialHabit: string }) {
  const [selection, select] = useState(initialHabit);
  const [picked, pick] = useState<string>();
  const [weekly, setWeekly] = useState(false);
  const filtered = selection ? habits.filter(h => h.id === selection) : habits;
  const values = useMemo(() => new Map(totals.map(t => [t.habitId + t.day, t.amount])), [totals]);
  const first = shift(monday(day), -49);
  const selected = picked ?? day;
  function observed(habit: Habit, cell: string) { return values.get(habit.id + cell); }
  function cellColor(cell: string) {
    if (cell > day) return '#181818';
    const active = filtered.filter(h => observed(h, cell) !== undefined);
    if (!active.length) return colors.field;
    if (!selection) return active.length === 1 ? '#756098' : active.length < 4 ? '#A58DCE' : colors.accent;
    const h = active[0];
    const value = observed(h, cell)!;
    if (h.cadence === 'weekly') return value === 0 ? '#60596A' : '#756098';
    if (h.direction === 'maximum') return value <= h.target ? colors.good : colors.bad;
    return value >= h.target ? colors.good : value === 0 ? '#60596A' : '#756098';
  }
  return <>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.actions}>
      <Button label="All habits" selected={!selection} onPress={() => select('')} />
      {habits.map(h => <Button key={h.id} label={h.title} selected={selection === h.id} onPress={() => select(h.id)} />)}
    </ScrollView>
    <View style={s.grid}>{Array.from({ length: 8 }, (_, column) => <View key={column} style={s.column}>
      {Array.from({ length: 7 }, (_, row) => {
        const cell = shift(first, column * 7 + row);
        const count = filtered.filter(h => observed(h, cell) !== undefined).length;
        return <Pressable key={cell} disabled={cell > day} accessibilityRole="button"
          accessibilityLabel={`${cell}, ${count ? count + ' habits with records' : 'no records'}`}
          accessibilityState={{ selected: cell === selected, disabled: cell > day }}
          onPress={() => pick(cell)} style={[s.cell, { backgroundColor: cellColor(cell) }, cell === selected && s.activeCell]} />;
      })}
    </View>)}</View>
    <View style={s.actions}><Button label="Day" selected={!weekly} onPress={() => setWeekly(false)} /><Button label="Week" selected={weekly} onPress={() => setWeekly(true)} /></View>
    <Text style={s.heading}>{date.format(new Date((weekly ? monday(selected) : selected) + 'T00:00:00Z'))}</Text>
    {filtered.map(h => {
      const days = weekly ? Array.from({ length: 7 }, (_, i) => shift(monday(selected), i)) : [selected];
      const recorded = days.map(d => observed(h, d)).filter((v): v is number => v !== undefined);
      const total = recorded.reduce((a, b) => a + b, 0);
      const matchesCadence = h.cadence === (weekly ? 'weekly' : 'daily');
      const met = h.direction === 'minimum' ? total >= h.target : total <= h.target;
      return <View key={h.id} style={s.row}><Text style={s.label}>{h.title}</Text>
        <Text style={s.muted}>{recorded.length ? amount(total, h.unit) + (matchesCadence ? (met ? ' · Target met' : ' · Target unmet') : '') : 'No record'}</Text></View>;
    })}
  </>;
}

function Penelope() {
  const db = useSQLiteContext();
  const [tab, setTab] = useState<Tab>('Today');
  const [settings, setSettings] = useState<SettingsSection>();
  const [historyHabit, setHistoryHabit] = useState('');
  const [habits, setHabits] = useState<Habit[]>([]);
  const [totals, setTotals] = useState<Total[]>([]);
  const [day, setDay] = useState(today);
  const [editor, edit] = useState<Habit>();
  const [custom, setCustom] = useState<Habit>();
  const [timerStart, setTimerStart] = useState<number>();
  const [input, setInput] = useState('');
  const [notice, show] = useState<Notice>();
  const [ready, setReady] = useState(false);
  const busy = useRef(false);
  const refresh = useCallback(async () => {
    const [nextHabits, nextTotals] = await Promise.all([
      db.getAllAsync<Habit>('SELECT * FROM habits ORDER BY rowid'), readHistory(db),
    ]);
    setHabits(nextHabits);
    setTotals(nextTotals);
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
      const [route, search = ''] = url.split('?', 2);
      const params = new URLSearchParams(search);
      const habitId = params.get('habit');
      if (route === 'penelope://history') {
        setHistoryHabit(habitId ?? '');
        setTab('History');
      } else if (route === 'penelope://today' && habitId) {
        setTab('Today');
        void db.getFirstAsync<Habit>('SELECT * FROM habits WHERE id = ? AND archived = 0', habitId)
          .then(habit => {
            if (!active || !habit) return;
            setInput('');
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
  function record(habit: Habit, value: number) {
    void mutate(async () => {
      const id = await log(db, habit.id, value);
      const revert = () => { void mutate(async () => {
        await undo(db, id); show({ text: 'Entry removed' }); reloadAndRefreshWidgets();
      }, revert); };
      setDay(today());
      setCustom(undefined);
      show({ text: habit.title + ' logged', label: 'Undo', action: revert });
      reloadAndRefreshWidgets();
    }, () => record(habit, value));
  }
  function updateHabit(habit: Habit) {
    return mutate(async () => {
      await saveHabit(db, habit); edit(undefined); show(undefined); reloadAndRefreshWidgets();
    }, () => { void updateHabit(habit); });
  }
  const active = habits.filter(h => !h.archived);
  return <SafeAreaView style={s.root}><StatusBar barStyle="light-content" />
    <View style={s.header}><View style={s.headerTitle}>
      {tab === 'Settings' && settings ? <Button label="Back" onPress={() => setSettings(undefined)} /> : null}
      <Text accessibilityRole="header" style={s.heading}>{tab === 'Settings' ? settings ?? tab : tab}</Text>
    </View>
      {tab === 'Today' && <Text style={s.muted}>{date.format(new Date(day + 'T00:00:00Z'))}</Text>}</View>
    <ScrollView style={s.body} contentContainerStyle={s.content}>
      {!ready ? <Text style={s.muted}>Loading habits…</Text> : null}
      {ready && tab === 'Today' && <>
        {!active.length && <Button label="Add a habit" onPress={() => edit(blank)} />}
        {active.map(h => {
          const days = totals.filter(t => t.habitId === h.id && (h.cadence === 'daily' ? t.day === day : t.day >= monday(day) && t.day <= day));
          const total = days.reduce((sum, item) => sum + item.amount, 0);
          const met = h.direction === 'minimum' ? total >= h.target : total <= h.target;
          return <View key={h.id} style={s.row}>
            <Pressable accessibilityRole="button" accessibilityLabel={`Log a custom amount for ${h.title}`} style={s.grow}
              onPress={() => { setInput(''); setTimerStart(undefined); setCustom(h); }}>
              <Text style={s.label}>{h.title}</Text>
              <Text style={[s.muted, days.length > 0 && { color: met ? colors.good : h.direction === 'maximum' ? colors.bad : colors.muted }]}>
                {days.length ? amount(total, h.unit) : 'No record'} · {h.direction === 'maximum' ? 'Limit ' : 'Goal '}{amount(h.target, h.unit)}{h.cadence === 'weekly' ? ' / week' : ''}
              </Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={`Log ${amount(h.quick, h.unit)} for ${h.title}`} onPress={() => record(h, h.quick)} style={s.button}>
              <Text style={s.action}>+ {amount(h.quick, h.unit)}</Text>
            </Pressable>
          </View>;
        })}
      </>}
      {ready && tab === 'History' && <History key={historyHabit} habits={habits} totals={totals} day={day}
        initialHabit={habits.some(h => h.id === historyHabit) ? historyHabit : ''} />}
      {ready && tab === 'Settings' && !settings && settingsSections.map(section =>
        <Pressable key={section} accessibilityRole="button" style={s.row} onPress={() => setSettings(section)}>
          <Text style={s.label}>{section}</Text><Text style={s.muted}>›</Text>
        </Pressable>
      )}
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
      {ready ? <View style={tab === 'Settings' && settings === 'Google Drive' ? undefined : s.hidden}><DriveBackup onRestore={reloadAndRefreshWidgets} /></View> : null}
      {ready && tab === 'Settings' && settings === 'Activity sync' && <ActivitySync onUpdate={reloadAndRefreshWidgets} />}
    </ScrollView>
    {notice && <View accessibilityLiveRegion="polite" style={s.snackbar}><Text style={s.label}>{notice.text}</Text>
      {notice.label && notice.action ? <Button label={notice.label} onPress={notice.action} /> : null}</View>}
    <View style={s.nav}>{tabs.map(item => <Pressable key={item} accessibilityRole="tab" accessibilityState={{ selected: item === tab }}
      onPress={() => {
        if (item === 'History') setHistoryHabit('');
        if (item === 'Settings') setSettings(undefined);
        setTab(item);
      }} style={s.tab}><Text style={[s.label, item === tab && s.action]}>{item}</Text></Pressable>)}</View>
    {editor && <Editor habit={editor} close={() => edit(undefined)} submit={updateHabit} />}
    {custom && <Sheet title={custom.title} close={() => setCustom(undefined)}>
      {timerStart !== undefined ? <Timer start={timerStart} save={value => record(custom, value)} /> : null}
      <Text style={s.muted}>Amount ({custom.unit})</Text>
      <TextInput style={s.input} accessibilityLabel="Amount" value={input} onChangeText={setInput} keyboardType="decimal-pad" />
      <View style={s.actions}><Button label={`Log ${amount(custom.quick, custom.unit)}`} onPress={() => record(custom, custom.quick)} />
        {input.trim() && Number.isFinite(Number(input)) && Number(input) >= 0 ?
          <Button label="Log amount" selected onPress={() => record(custom, Number(input))} /> : null}</View>
    </Sheet>}
  </SafeAreaView>;
}

export default function App() {
  return <SafeAreaProvider><SQLiteProvider databaseName="penelope.db" onInit={initialize}><Penelope /></SQLiteProvider></SafeAreaProvider>;
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  hidden: { display: 'none' },
  header: { minHeight: 60, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerTitle: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  body: { flex: 1 },
  content: { paddingHorizontal: 20, paddingBottom: 20 },
  heading: { fontSize: 22, color: colors.text, paddingVertical: 10 },
  label: { fontSize: 16, color: colors.text, fontWeight: '500' },
  muted: { fontSize: 14, color: colors.muted },
  action: { fontSize: 14, color: colors.accent, fontWeight: '500' },
  dark: { color: '#381E72' },
  error: { color: colors.bad },
  row: { minHeight: 72, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.line, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  grow: { flex: 1, gap: 4, minHeight: 56, justifyContent: 'center' },
  button: { minHeight: 48, borderRadius: 24, backgroundColor: colors.field, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  selected: { backgroundColor: colors.accent },
  actions: { flexDirection: 'row', gap: 8, paddingVertical: 8 },
  nav: { flexDirection: 'row', backgroundColor: colors.panel },
  tab: { minHeight: 62, flex: 1, alignItems: 'center', justifyContent: 'center' },
  snackbar: { margin: 8, paddingLeft: 16, paddingRight: 6, minHeight: 56, backgroundColor: colors.panel, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  scrim: { flex: 1, backgroundColor: '#0009', justifyContent: 'flex-end' },
  sheet: { maxHeight: '90%', paddingHorizontal: 20, paddingTop: 12, backgroundColor: colors.panel, borderTopLeftRadius: 24, borderTopRightRadius: 24 },
  input: { color: colors.text, fontSize: 16, backgroundColor: colors.field, borderRadius: 8, paddingHorizontal: 12, minHeight: 48, marginVertical: 6 },
  grid: { flexDirection: 'row', gap: 4, paddingVertical: 12 },
  column: { flex: 1, gap: 4 },
  cell: { aspectRatio: 1, borderRadius: 4 },
  activeCell: { borderColor: colors.text, borderWidth: 2 },
});
