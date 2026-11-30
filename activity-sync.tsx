import { useRef, useState } from 'react';
import { requireOptionalNativeModule } from 'expo';
import { useSQLiteContext } from 'expo-sqlite';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { importActivities } from './activity-import';
import type { Activity } from './activity-import';

const native = requireOptionalNativeModule<{
  requestAccess(): Promise<void>;
  readActivities(start: string, end: string): Promise<Activity[] | null>;
}>('PenelopeActivitySync');

export function ActivitySync({ onUpdate }: { onUpdate: () => void }) {
  const db = useSQLiteContext();
  const busy = useRef(false);
  const [working, setWorking] = useState(false);
  const [status, setStatus] = useState('');

  async function sync() {
    if (!native || busy.current) return;
    busy.current = true;
    setWorking(true);
    try {
      const end = new Date();
      const start = new Date(end.getTime() - 29 * 24 * 60 * 60 * 1000).toISOString();
      const until = end.toISOString();
      let activities = await native.readActivities(start, until);
      if (activities === null) {
        await native.requestAccess();
        activities = await native.readActivities(start, until);
      }
      if (activities === null) {
        setStatus('Allow exercise and distance in Android Health Connect settings to sync activities.');
        return;
      }
      const matched = await importActivities(db, activities);
      onUpdate();
      setStatus(matched ? `Synced ${matched} activities.` : 'No matching activities in the last 29 days.');
    } catch {
      setStatus('Could not sync. Check Health Connect availability and permissions in Android settings.');
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }

  return <View style={styles.panel}>
    <Text style={styles.text}>Read running distance and strength workouts from Android Health Connect.</Text>
    <Pressable accessibilityRole="button" disabled={working || !native}
      onPress={() => { void sync(); }} style={styles.button}>
      <Text style={styles.action}>{working ? 'Syncing…' : 'Sync activities'}</Text>
    </Pressable>
    <Text accessibilityLiveRegion="polite" style={styles.text}>
      {native ? status : 'Activity sync requires the Android build.'}
    </Text>
  </View>;
}

const styles = StyleSheet.create({
  panel: { backgroundColor: '#1E1E1E', borderRadius: 16, padding: 16, gap: 12 },
  text: { color: '#E6E1E5' },
  button: { alignSelf: 'flex-start', backgroundColor: '#2C2C2C', borderRadius: 24, padding: 14 },
  action: { color: '#D0BCFF', fontWeight: '600' },
});
