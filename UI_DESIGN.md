# Penelope UI Design

**Platform**: Android (Samsung S25 Ultra)  
**Design system**: Material Design 3 — dark mode primary  
**Typography**: Roboto  
**Light mode**: not supported in MVP (treat as friction)

---

## Design principles

1. **One action per moment.** Today screen does one thing: log. No competing CTAs.
2. **Flat lists, no nested cards.** Use spacing and color tokens — not elevation stacks.
3. **Android-native controls.** Bottom sheets, FABs, snackbars, chips — not custom modals.
4. **Dark-first tokens.** All colors specified in dark-mode values. No light fallback in MVP.
5. **Roboto only.** Display: 400/500/700 — no exotic weights or custom fonts.
6. **No decorative ink.** Borders, dividers, and shadows only where they carry meaning.

---

## Color tokens (dark)

| Token | Value | Use |
|---|---|---|
| `surface` | `#121212` | Screen background |
| `surface-container` | `#1E1E1E` | Cards, bottom sheets |
| `surface-variant` | `#2C2C2C` | Input fields, chips |
| `on-surface` | `#E6E1E5` | Primary text |
| `on-surface-variant` | `#A09BA8` | Secondary / muted text |
| `primary` | `#D0BCFF` | Accent, FAB, active chips |
| `on-primary` | `#381E72` | Text on primary |
| `secondary` | `#CCC2DC` | Secondary accent |
| `success` | `#79C77A` | Completed / on-track |
| `warning` | `#FFB86C` | At-risk (screen time) |
| `error` | `#F2B8B5` | Exceeded limit |
| `outline` | `#49454F` | Borders when needed |
| `scrim` | `rgba(0,0,0,0.6)` | Bottom sheet overlay |

---

## Typography scale

| Style | Size | Weight | Use |
|---|---|---|---|
| `title-large` | 22sp | 400 | Screen headers |
| `title-medium` | 16sp | 500 | Habit names |
| `body-medium` | 14sp | 400 | Secondary text, notes |
| `label-large` | 14sp | 500 | Buttons, chips |
| `label-small` | 11sp | 500 | Captions, metadata |
| `display-small` | 36sp | 400 | Big numeric totals |

---

## Navigation

Bottom navigation bar — 3 destinations only:

| Icon | Label | Route |
|---|---|---|
| Today icon | **Today** | `/today` |
| History icon | **History** | `/history` |
| Settings icon | **Settings** | `/settings` |

No side drawer. No tabs inside screens.

---

## Screens

### Today

**Purpose**: log the day's habits — this is the app's primary job.

```
┌─────────────────────────────────┐
│ ← (none)         Saturday 29 Nov│  ← top app bar: title-large, date right
│─────────────────────────────────│
│                                 │
│  Workout          0 / 1×   [ + ]│  ← flat list row
│  Running        0.0 / 5km  [ + ]│
│  Reading           0 / 30m [ + ]│
│  Mandarin          0 / 30m [ + ]│
│  Screen time    2h 10m / 2h [  ]│  ← at-risk color
│─────────────────────────────────│
│  [Today] [History] [Settings]   │  ← bottom nav
└─────────────────────────────────┘
```

**List row anatomy**:
- Height: 72dp
- Left: habit name (`title-medium`), progress below (`body-medium`, `on-surface-variant`)
- Right: quick-log chip or value
- Background: `surface` — no card, no elevation
- Completion: success tint on progress text; checkmark replaces "+" for binary habits

**Quick-log interaction**:
1. Tap `+` → bottom sheet slides up (Roboto, `surface-container`)
2. Sheet offers saved default chip + "Custom" chip
3. Custom: numeric input + unit label, confirm button
4. Sheet dismiss: swipe down or tap scrim
5. Result: Snackbar `"Workout logged  UNDO"` (8s timeout)

**Undo**: Snackbar action. Reverses the last entry. If write fails, snackbar shows `"Save failed  RETRY"` and prior total stays visible.

**Screen time row** (auto-tracked):
- No `+` button — value fills automatically
- Shows today's foreground total vs. daily limit
- Exceeds limit → `error` color; nearing → `warning` color

---

### Habit detail / quick-log sheet

Triggered from Today `+`. Full bottom sheet.

```
┌─────────────────────────────────┐  ← drag handle
│  Log running                    │  ← title-medium
│                                 │
│  [30 min]  [60 min]  [Custom]   │  ← chips (primary when selected)
│                                 │
│  ───────────────────────────────│
│  [          LOG          ]      │  ← filled button, primary
└─────────────────────────────────┘
```

Custom amount: replaces chips with a numeric TextField + unit suffix. Single confirm.

---

### History

**Purpose**: see how a habit has tracked over time.

```
┌─────────────────────────────────┐
│  History                        │
│─────────────────────────────────│
│  [Running ▾]                    │  ← habit selector chip (opens menu)
│─────────────────────────────────│
│       Nov 2026                  │  ← month label, body-medium
│  ┌──┬──┬──┬──┬──┬──┬──┐        │
│  │Mo│Tu│We│Th│Fr│Sa│Su│        │  ← heatmap grid
│  │  │  │██│██│  │  │  │        │
│  │██│  │  │  │██│██│  │        │
│  └──┴──┴──┴──┴──┴──┴──┘        │
│─────────────────────────────────│
│  Week of 25 Nov    5 / 5km      │  ← week summary, tapping a cell updates
│─────────────────────────────────│
│  [Today] [History] [Settings]   │
└─────────────────────────────────┘
```

**Heatmap cells**:
- Unlogged: `surface-variant`, no fill
- Zero (explicit): `outline`, faint fill
- Partial: `primary` at 40% opacity
- Met: `primary` full
- Exceeded (limit habit): `error` at 60%
- Future: transparent, no border

Tapping a cell shows a bottom sheet with that day's logged value and target.

**Week summary strip** below heatmap:
- Current week only by default
- Shows period total vs target
- No separate "stats" screen in MVP

---

### Habit management

Access from Settings → Habits (not a separate nav item).

```
┌─────────────────────────────────┐
│ ← Habits                        │
│─────────────────────────────────│
│  Workout               daily 1× │  ← flat list
│  Running            weekly 5 km │
│  Reading             daily 30 m │
│  Mandarin            daily 30 m │
│  Screen time          daily 2 h │  (auto-tracked)
│─────────────────────────────────│
│  Archived                      ▾│  ← collapsible section
│─────────────────────────────────│
│                            [  + ]│  ← FAB: add habit
└─────────────────────────────────┘
```

Tapping a habit opens an edit sheet (bottom sheet, not new screen):
- Name, unit, target direction (min/max), amount, cadence
- Archive action at bottom (destructive-outlined button)
- Archived habits hidden from Today but history preserved

---

### Settings

Flat list, no cards.

```
┌─────────────────────────────────┐
│  Settings                       │
│─────────────────────────────────│
│  Habits                      › │
│─────────────────────────────────│
│  Google Drive                   │
│  Last backup: 2h ago         › │
│─────────────────────────────────│
│  Screen time                    │
│  Tracking 3 apps             › │
│─────────────────────────────────│
│  [Today] [History] [Settings]   │
└─────────────────────────────────┘
```

**Drive sub-screen**:
- Shows last successful backup time
- `Back up now` outlined button
- `Restore` outlined button (disabled if no cloud data)
- Authorization status banner if re-auth needed

**Deferred Huawei Health design** (Figma reference):
- [Connect](https://www.figma.com/design/Spcp7JvOXQZcNv7XNjSxC3/Penelope?node-id=28-2) from Settings to grant read-only exercise access.
- [Connected](https://www.figma.com/design/Spcp7JvOXQZcNv7XNjSxC3/Penelope?node-id=28-9) shows the last successful sync, Sync now, and recent imports. The [import preview](https://www.figma.com/design/Spcp7JvOXQZcNv7XNjSxC3/Penelope?node-id=28-16) shows an example run with time, distance, and duration.
- [Offline](https://www.figma.com/design/Spcp7JvOXQZcNv7XNjSxC3/Penelope?node-id=30-2) preserves the last successful sync and offers Try again. [Reconnect](https://www.figma.com/design/Spcp7JvOXQZcNv7XNjSxC3/Penelope?node-id=28-23) handles lost authorization. Manual logging stays available.

**Screen time sub-screen**:
- App list with toggle: Track only / Track + pause
- Daily budget input
- Status: Tracking / Access lost (with deep-link to system settings)

---

## Interaction patterns

| Situation | Pattern |
|---|---|
| Success | Snackbar (bottom, 8s, with UNDO action where applicable) |
| Destructive confirm | Bottom sheet confirmation (not Alert dialog) |
| Input | Bottom sheet with numeric field |
| Navigation within settings | New screen (back arrow) |
| Error / retry | Snackbar with RETRY action |
| Long press a habit row | Context menu: Edit, Archive |

---

## Component constraints

- **No nested cards.** `surface-container` only for bottom sheets and modal surfaces.
- **No custom animations** beyond MD3 defaults (sheet slide, snackbar fade).
- **No system font override** — Roboto is Android's default; use system default.
- **Minimum tap target**: 48dp × 48dp on all interactive elements.
- **Status bar**: edge-to-edge, `surface` color, light icons.

---

## Screen time — dark-mode states

| State | Indicator |
|---|---|
| Setup required | Info banner, `primary` tint, link to Usage Access |
| Tracking active | Shows foreground total, no indicator |
| At-risk (>80% of limit) | Progress text in `warning` |
| Exceeded | Progress text in `error`, row tinted |
| Access lost | Warning icon in row, settings deep-link |

---

## Widgets (home screen)

**Quick Log widget**:
- Dark background: `surface` or `surface-container`
- Habit name + current amount
- Tap: logs default amount, shows system toast "Logged"
- Long press: opens Penelope at Today

**Heatmap widget**:
- Dark background, 7×N grid
- Current habit name above grid
- Tap: opens History for that habit

Widget colors follow the same dark tokens — no separate light layout.

---

## Accessibility

- All icons have content descriptions
- Chip groups use `Role.RadioGroup` where mutually exclusive
- Snackbars announced to TalkBack
- Color is never the sole differentiator (shape/icon backup on heatmap cells)

## Icon-first navigation mockups

- [Polished activity screens](docs/design/penelope-activity-polished.png) show Today, History, Settings, quick logging, and habit editing.
- [Polished screen-time flow](docs/design/penelope-screen-time-polished.png) shows settings, the initial pause, an active grayscale session, the timed re-prompt, and the optional reading unlock.

In the screen-time concept, the daily budget gives usage feedback. The optional per-app timer counts foreground use after either Continue choice and brings back the pause when time expires. The grayscale choice applies to the whole display for that session. The active state shows a text status and time remaining. If grayscale is unavailable, show why and keep the regular Continue action available. The separate unlock experiment gives one timed session after the user manually logs the configured habit. The 10-minute session and 20-minute reading target in the mockups are examples.

Automatic grayscale is available in local Android builds generated with `PENELOPE_EXPERIMENTAL_GRAYSCALE=1` during Expo prebuild. Grant the permission on the test device with `adb shell pm grant app.penelope.habits android.permission.WRITE_SECURE_SETTINGS`. The session restores the prior display settings when it ends, and the accessibility service recovers a saved display state when it restarts. Standard builds show the unavailable state.

- [Activity and navigation](docs/design/penelope-activity-redesign.png) covers Home, History, Settings, the activity sheet, and Edit activity.
- [Screen time](docs/design/penelope-screen-time-redesign.png) covers setup, session length, timer, time’s up, breathing, and activity unlock.

The mockups use the dark palette above. Bottom tabs pair icons with short labels. An X dismisses a sheet or exits a preview, and a left arrow goes back one step.

## Mockup polish task

Polish the two linked mockups in `docs/design` before implementation. Keep this task at the design level. Update the screen-time flow to make its relationship with the existing habit redirect and optional pause clear, and resolve these states and decisions in the mockup:

- Add an optional timed re-prompt after Continue. Show how the user chooses the duration, how remaining time is communicated, and what appears when time expires. Keep Leave, Continue, and the configured activity available at the prompt. Make the timing and interruption opt-in and understandable.
- Add **Continue in grayscale** wherever the pause already offers **Continue**, including the timed re-prompt. Explain that it temporarily turns the whole phone display grayscale while the selected app is in use. The existing session timer applies to either Continue choice. Restore the previous display setting when the user leaves or switches apps, locks the phone, or reaches the next prompt. Show the active grayscale state with a text label, and show an unavailable state if the device cannot apply it. Confirm system-wide grayscale support on the target Android device before committing to implementation.
- Clarify the timed session and daily budget relationship. The current setup shows a daily budget and a maximum session length, while the timer says the app will be blocked when time is up. Show which limit governs each outcome and what the user can do when either limit is reached.
- Refine the habit-to-unlock proposal as an optional experiment for one app and one manually logged habit. Show the setup and completion path, the earned access window, and a clear escape choice. Do not imply automatic habit verification.
- Check the screen-time setup, session timer, time’s-up, breathing, activity-unlock, and activity/navigation screens for consistent labels, navigation, and Android dark-theme styling.

Deliverable: refreshed mockup images and matching screen-flow notes in this design section. No application or native-module implementation is included in this task.
