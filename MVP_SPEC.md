# Penelope MVP

## Outcome

Install a personal Android build on the S25 Ultra. Log workouts, running, reading, classes, Mandarin study, and screen time offline. Recover that history from Google Drive if the phone is replaced.

## User stories and acceptance

- I can open Today and record common amounts with one tap. A custom amount is available for duration and count habits, including explicit zero for screen time.
- I can undo a mistaken quick log. A failed save leaves the prior total intact and offers retry. Confirm logging and undo in airplane mode and verify the result after restarting.
- I can create and archive habits, set a daily or weekly minimum or maximum, and inspect recent daily and weekly totals. Archived habits leave Today and retain their history. A missing observation appears separately from explicit zero. Use Jakarta dates and Monday week boundaries.
- I can connect Google Drive when ready, see the latest successful backup, back up manually, and restore on a fresh install. Backup targets a daily cadence with foreground catch-up. Restore validates the snapshot before applying it. Existing data requires explicit replacement confirmation and a local recovery copy.

## Technical decisions

Use an Expo development build and SQLite, with local transactions as the source of truth. Quick logging does not depend on sign-in. Use versioned Drive app-data snapshots and serialize upload attempts. See the [technical design](TECHNICAL_DESIGN.md) for storage and backup details and the [glossary](GLOSSARY.md) for terminology.

Verify date boundaries, undo, and backup validation through their public behavior with a temporary database. Verify the release build on the S25 Ultra, including offline restart, feedback within the 100 ms target, delayed backup recovery, and a Drive restore on a clean install.

## Follow-up

Explore NFC for Kindle reading and Anki automation after manual logging is in use. Validate optional workout and running imports through Android Health Connect on the S25 Ultra. Live multi-device editing and public distribution are outside the MVP.

## Automatic tracking and home-screen access

- **Configurable redirects.** Pick a default alternative for each distracting app from the current active habit list. “Other options” shows the same list so you can choose a different habit in the moment. Each habit can optionally launch a configured installed app (such as Anki or Sudoku), start a timer, or open its habit view. The default action is one tap and does not automatically log completion. Newly created habits appear in the picker. If a default is archived or its linked app is unavailable, offer the remaining active habits or the habit view. Keep Leave and Continue available even when no habits are configured.

- **Screen time.** Choose apps once and grant Android Usage Access. Penelope records foreground time for those apps, shows today's total against the limit, and fills in available data after reopening. No daily entry is required. Show setup, tracking, and access-lost states. Keep a manual fallback and choose one source per day to avoid double counting. Keep app-level usage on-device and include only daily totals in Drive backups.
- **Multi-app pause.** Support any number of selected apps without a subscription. Each app can use tracking only or tracking with a short, opt-in Accessibility pause. Offer Leave and Continue. Treat switches between selected apps as new decisions and avoid repeated prompts on transient events or immediately after Continue. Usage Access measures time independently. Verify this on the S25 Ultra before declaring the screen-time feature complete.
- **Comparison.** one sec Free supports interventions for one app. Its Android Pro comparison lists unlimited apps, time tracking, and intentional app switching. Penelope prioritizes those capabilities across multiple apps and adds a shared daily budget and habit heatmap. Schedule rules and timed re-prompts during a session are follow-ups. [one sec plan comparison](https://feedback.one-sec.app/en/help/articles/5084131-whats-included-in-one-sec-pro)
- **Intervention content.** Suggest the user's configured alternative activity as the primary action. Open its habit view so the activity can be logged after completion. Keep Leave and Continue available. Show the selected app's open count including the current attempt, foreground time today, and its optional per-app daily limit with time remaining or exceeded. The shared screen-time budget remains available in the overview. Compare today's usage with the mean of up to seven previous complete observed days and label the period. Omit the percentage for an unavailable or zero baseline. For a missing limit, show “No daily limit set.”
- **Heatmap.** Show a GitHub-style grid in History, one cell per date, with a habit selector. Tapping a cell shows its value and target status. Visually distinguish unlogged dates, observed zero, and future dates. For limit habits, use target status so lower screen time reads as progress.
- **Widgets.** Provide a configurable Quick Log widget and a separate Heatmap widget. Quick Log writes the saved amount offline with one tap, updates the widget, and offers Undo without opening Penelope. Heatmap shows the selected habit and opens its History view. Both use the app's local data and refresh after a successful write and on date rollover.

## Build order

1. Offline quick logging
2. Habit setup and history
3. Drive backup and recovery
4. Automatic screen time
5. Habit heatmap
6. Home-screen widgets
