import { requireOptionalNativeModule } from 'expo';
import { randomUUID } from 'expo-crypto';
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { openDatabaseAsync, useSQLiteContext } from 'expo-sqlite';
import type { SQLiteDatabase } from 'expo-sqlite';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { createSnapshot, parseSnapshot, restoreSnapshot } from './backup';
import { initialize } from './storage';
import { ChevronRight, RefreshCw } from './icons';

const drive = requireOptionalNativeModule<{ authorize(interactive: boolean): Promise<string> }>('PenelopeDrive');
const api = 'https://www.googleapis.com/drive/v3/files';
const upload = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
const daily = 24 * 60 * 60 * 1000;
const task = 'penelope-drive-backup';

async function request(token: string, url: string, init?: RequestInit) {
  const response = await fetch(url, { ...init, headers: { ...init?.headers, Authorization: 'Bearer ' + token } });
  if (!response.ok) throw new Error(`Drive request returned ${response.status}`);
  return response;
}

async function backups(token: string) {
  const files: { id: string; createdTime: string }[] = [];
  let next = '';
  do {
    const query = new URLSearchParams([
      ['spaces', 'appDataFolder'],
      ['q', "trashed = false and name = 'penelope-backup.json'"],
      ['orderBy', 'createdTime desc'],
      ['fields', 'nextPageToken,files(id,createdTime)'],
    ]);
    if (next) query.append('pageToken', next);
    const payload = await (await request(token, api + '?' + query.toString())).json();
    files.push(...payload.files);
    next = payload.nextPageToken ?? '';
  } while (next);
  return files;
}

async function runBackup(db: SQLiteDatabase, interactive: boolean) {
  if (!drive) return;
  const lease = Date.now().toString();
  const claim = await db.runAsync(`
    INSERT INTO settings VALUES ('drive.lease', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
    WHERE CAST(settings.value AS INTEGER) < ?
  `, lease, Date.now() - 15 * 60 * 1000);
  if (!claim.changes) return;
  try {
    const last = await db.getFirstAsync<{ value: string }>("SELECT value FROM settings WHERE key = 'drive.backup'");
    if (!interactive && (!last || Date.now() - Date.parse(last.value) < daily)) return;
    const token = await drive.authorize(interactive);
    const snapshot = await createSnapshot(db);
    const boundary = 'penelope-' + randomUUID();
    const metadata = JSON.stringify({ name: 'penelope-backup.json', parents: ['appDataFolder'] });
    const body = [
      '--' + boundary, 'Content-Type: application/json; charset=UTF-8', '', metadata,
      '--' + boundary, 'Content-Type: application/json; charset=UTF-8', '', snapshot,
      '--' + boundary + '--', '',
    ].join('\r\n');
    await request(token, upload, { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body });
    const stamp = new Date().toISOString();
    await db.runAsync("INSERT OR REPLACE INTO settings VALUES ('drive.backup', ?)", stamp);
    try {
      const files = await backups(token);
      for (const file of files.slice(3)) await request(token, api + '/' + encodeURIComponent(file.id), { method: 'DELETE' });
    } catch {
      return { stamp, pruned: false };
    }
    return { stamp, pruned: true };
  } finally {
    await db.runAsync("DELETE FROM settings WHERE key = 'drive.lease' AND value = ?", lease).catch(() => {});
  }
}

TaskManager.defineTask(task, async () => {
  const db = await openDatabaseAsync('penelope.db', { useNewConnection: true });
  try {
    await initialize(db);
    await runBackup(db, false);
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  } finally {
    await db.closeAsync();
  }
});

export function DriveBackup({ onRestore, mode, onOpen }: { onRestore: () => void; mode: 'hidden' | 'summary' | 'detail'; onOpen: () => void }) {
  const db = useSQLiteContext();
  const busy = useRef(false);
  const [status, setStatus] = useState('Connect to Google Drive to back up your habits.');
  const [working, setWorking] = useState(false);
  const [lastBackup, setLastBackup] = useState<string>();
  const [backupFailed, setBackupFailed] = useState(false);

  const backUp = useCallback(async (interactive: boolean) => {
    if (!drive || busy.current) return;
    busy.current = true;
    try {
      if (interactive) setWorking(true);
      const result = await runBackup(db, interactive);
      if (result) {
        setLastBackup(result.stamp);
        setBackupFailed(false);
      }
      if (result?.pruned) {
        setStatus('Last backup: ' + new Date(result.stamp).toLocaleString());
      } else if (result) {
        setStatus('Backup saved. Older backups will be cleaned up on a later sync.');
      }
      if (result && interactive) {
        await BackgroundTask.registerTaskAsync(task, { minimumInterval: 24 * 60 }).catch(() => {
          setStatus('Backup saved. Automatic scheduling is unavailable.');
        });
      }
    } catch {
      setBackupFailed(true);
      setStatus('Backup could not complete. Check your connection and Google Drive access.');
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }, [db]);

  useEffect(() => {
    let active = true;
    void db.getFirstAsync<{ value: string }>("SELECT value FROM settings WHERE key = 'drive.backup'").then(last => {
      if (!active || !last) return;
      setLastBackup(last.value);
      setStatus('Last backup: ' + new Date(last.value).toLocaleString());
      void backUp(false);
    }).catch(() => { if (active) setStatus('Could not read backup status.'); });
    const sub = AppState.addEventListener('change', state => { if (state === 'active') void backUp(false); });
    return () => { active = false; sub.remove(); };
  }, [db, backUp]);

  async function restore() {
    if (!drive || busy.current) return;
    busy.current = true;
    setWorking(true);
    try {
      const token = await drive.authorize(true);
      const [latest] = await backups(token);
      if (!latest) { setStatus('No backup found in Google Drive.'); return; }
      const json = await (await request(token, api + '/' + encodeURIComponent(latest.id) + '?alt=media')).text();
      parseSnapshot(json);
      const confirmed = await new Promise<boolean>(resolve => {
        Alert.alert('Replace local habits and logs?', 'A recovery copy will be kept on this phone.', [
          { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
          { text: 'Restore', style: 'destructive', onPress: () => resolve(true) },
        ], { cancelable: true, onDismiss: () => resolve(false) });
      });
      if (!confirmed) return;
      await restoreSnapshot(db, json, true);
      setStatus('Restored backup from ' + new Date(latest.createdTime).toLocaleString());
      onRestore();
    } catch {
      setStatus('Could not restore the backup. Existing habits and logs are still available.');
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }

  if (mode === 'hidden') return null;
  if (mode === 'summary') return <View style={styles.card}>
    <Pressable accessibilityRole="button" onPress={onOpen} style={styles.summary}>
      <RefreshCw size={20} color="#F3EFF5" />
      <View style={styles.summaryText}>
        <Text style={styles.title}>Google Drive backup</Text>
        <Text accessibilityLiveRegion="polite" style={backupFailed ? styles.error : styles.body}>
          {backupFailed ? 'Backup failed' : lastBackup ? 'Last successful backup · ' + new Date(lastBackup).toLocaleString() : 'Back up or restore your habit history'}
        </Text>
        {backupFailed && lastBackup && <Text style={styles.body}>Last successful backup · {new Date(lastBackup).toLocaleString()}</Text>}
      </View>
      <ChevronRight size={18} color="#B8B2BF" />
    </Pressable>
    {backupFailed && <Pressable accessibilityRole="button" disabled={working} style={styles.retry} onPress={() => { void backUp(true); }}>
      <Text style={styles.retryText}>{working ? 'Backing up…' : 'Retry backup'}</Text>
    </Pressable>}
  </View>;
  return <View style={styles.section}>
    <Text style={styles.body} accessibilityLiveRegion="polite">{drive ? status : 'Google Drive requires the Penelope Android build.'}</Text>
    {drive ? <View style={styles.actions}>
      <Pressable accessibilityRole="button" disabled={working} style={styles.button} onPress={() => { void backUp(true); }}><Text style={styles.action}>Back up now</Text></Pressable>
      <Pressable accessibilityRole="button" disabled={working} style={styles.button} onPress={() => { void restore(); }}><Text style={styles.action}>Restore</Text></Pressable>
    </View> : null}
  </View>;
}

const styles = StyleSheet.create({
  section: { marginTop: 24, gap: 8 },
  body: { color: '#B8B2BF' },
  actions: { flexDirection: 'row', gap: 12 },
  button: { minHeight: 48, paddingHorizontal: 16, justifyContent: 'center', borderRadius: 24, backgroundColor: '#2C2C2C' },
  action: { color: '#D0BCFF', fontWeight: '500' },
  card: { marginBottom: 5, paddingHorizontal: 12, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: '#3D3943', backgroundColor: '#232226' },
  summary: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 62, paddingVertical: 7 },
  summaryText: { flex: 1, gap: 4 },
  title: { color: '#F3EFF5', fontSize: 16, fontWeight: '500' },
  error: { color: '#F2B8B5' },
  retry: { minHeight: 48, margin: 6, marginLeft: 30, alignSelf: 'flex-start', borderRadius: 14, paddingHorizontal: 16, justifyContent: 'center', backgroundColor: '#D1B6FB' },
  retryText: { color: '#381E72', fontWeight: '600' },
});
