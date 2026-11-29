# Penelope technical design

> See [UI_DESIGN.md](UI_DESIGN.md) for the full screen spec, dark-mode token palette, and interaction patterns.

Draft. This proposes an Android-first personal habit tracker for one user and one active device. The product brief also asks for a market benchmark. That research is pending and can inform the later reading and screen-time experiments.

The [MVP spec](MVP_SPEC.md) defines the release gate.

## UI

Defined fully in [UI_DESIGN.md](UI_DESIGN.md). Key decisions binding on implementation:

- **Dark only** in MVP. `preferredColorScheme: 'dark'` locked. No light theme required.
- **Material Design 3** token system; primary accent `#D0BCFF`.
- **Roboto** via system default — no font import needed on Android.
- **Bottom sheet** for all quick-log flows; no navigation pushes from Today.
- **Snackbar with UNDO** as the sole confirmation pattern for logged entries.
- **Flat lists** throughout — no nested cards, no elevation stacking.
- **Bottom nav**: 3 destinations only — Today / History / Settings.

## Platform

Start with TypeScript, React Native, Expo development builds, and SQLite. The Samsung S25 Ultra is the first target. A PWA is a viable alternative for manual logging, especially given existing web experience. Android background backup, device usage data, and future NFC experiments favor starting with a native runtime. Keep Android-specific code behind small adapters and validate the development build on the phone before committing to the stack.

## Local logging and history

- **Today** shows configured habits and offers one-tap completion or a saved default duration. Reading, classes, and language study also accept a custom duration. Negative habits accept a count or duration against a maximum target. A zero entered by the user and a day with no observation carry different meanings.
- **Habit** stores a UUID, title, unit, target direction and amount, cadence, and optional archive timestamp. **Entry** stores a UUID, habit ID, amount, occurrence timestamp in UTC, local habit date, source, optional note, and optional deletion timestamp. Use `Asia/Jakarta` as the initial habit timezone and persist the derived local date so travel does not move past entries. Compute daily and weekly totals from entries, with weeks starting Monday.
- SQLite is authoritative. Write each action in one local transaction, then show the result and offer Undo. If the write fails, show a retry action and keep the total consistent with storage. Derive the UI and history from the same local queries. No account setup or network request sits on the logging path.
- For imported entries, enforce uniqueness on provider, provider account ID, and external activity ID. Store the provider's values separately from user edits and dismissal so retries preserve both. Start with one mapped habit per imported activity. Entries from different sources can be reconciled by the user until matching rules are validated.

## Google Drive backup and restore

For the first release, interpret daily Drive sync as backup and restore for one active writer. A versioned JSON snapshot contains habits, entries, and settings. Create it from a consistent database read and exclude credentials. Write a new snapshot before pruning older ones and retain the latest three successful snapshots. Record the last successful upload and expose Back up now and Restore. Use Drive's hidden `appDataFolder` with the `drive.appdata` scope. [Google Drive app data documentation](https://developers.google.com/workspace/drive/api/guides/appdata)

Schedule daily backup with Android WorkManager and a network constraint. On foreground entry, catch up if the backup is due. Serialize foreground and background attempts. Show the age of the last successful backup and surface when Google authorization needs attention. Android can defer scheduled work, so daily is a target. Test unattended authorization and scheduling on the Samsung before calling this feature complete. [Android WorkManager periodic work reference](https://developer.android.com/reference/androidx/work/PeriodicWorkRequest)

Validate snapshot version, structure, and references before restoring. With existing local data, require explicit confirmation before replacing it and preserve a local recovery copy. Apply restore in a transaction and leave local data intact on failure. For a phone replacement, pause uploads on the old device before restoring on the new device. Concurrent editing from multiple devices would require a merge protocol and is an open product decision.

## Fitness integrations

Exercise habits use manual logging in this MVP.

| Area | First path | Follow-up experiment |
| --- | --- | --- |
| Gym | One-tap workout log | Manual |
| Running | One-tap run log | Manual |
| Anki and classes | One-tap completion or minutes | Verify a stable local or export-based source from the user's Anki setup |
| Kindle and physical books | One-tap reading or session timer | Compare the app shortcut with an NFC sticker on the Kindle case. Test tap reliability on the actual hardware and whether it saves time |
| Screen time | Manual minutes or counts | Spike Android usage access, verify aggregates against Samsung's display, then evaluate whether an interruption is worth its permission and UX costs |

## Build order and release checks

1. **Offline logging.** Build Today and history on SQLite. Confirm logging in airplane mode, undo, relaunch persistence, and correct day assignment around midnight. Target visible feedback within 100 ms after tapping a quick-log action on the S25 Ultra and measure it in a release build.
2. **Drive.** Prove unattended OAuth and background execution on the phone early. Ship versioned backup after verifying offline retry, expired authorization, interrupted uploads, corrupt snapshots, and restore into a fresh install.
3. **Screen time and redirects.** Verify Android Usage Access against controlled sessions, then validate the optional Accessibility intervention independently. Show today's openings, usage duration, the configured daily budget, and the percentage difference from the daily average when a baseline exists. Pick redirects from configured habits, with an optional destination app. Launch it only after the user's tap. Test that disabling intervention leaves tracking active.
4. **Heatmaps and widgets.** Build individual and All habits heatmaps from local history. Use the same logging and aggregation rules for the one-tap widget and the heatmap widget. Verify widget logging and refresh on the target launcher.

The first implementation milestone is offline logging through a restart on the target phone. The MVP supports one active device and daily Drive backup and restore. The MVP spec defines automatic screen-time tracking and the optional intervention.
