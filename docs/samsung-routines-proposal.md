# Samsung Routines screen-time intervention

Status: experimental implementation. Samsung-specific behavior and Livin compatibility require testing on the target phone.

The implementation exposes a separate “Penelope pause” launcher activity for the Samsung routine and infers the most recently resumed app from Usage Access events in the last 15 seconds. It validates that app against the saved tracking and pause rules; identification can fail or be ambiguous. The routine must be configured by the user and may not offer the launcher activity on every One UI version. Continue dismisses the pause to reveal the app underneath; it does not relaunch it from the routine, avoiding a relaunch loop. Sessions persist until the configured interval (10 minutes when blank), but cannot interrupt an app that remains open. Routine mode does not implement grayscale or linked habit destinations. The saved-rule test exercises Penelope's screen, not Samsung's trigger. Accessibility remains a separate option, and selecting routine mode does not disable the Android service: disable it in Android settings yourself.

## Problem and goal

Penelope's optional app-pause feature currently uses an Android Accessibility service. Livin' by Mandiri has blocked access on the user's phone while accessibility is enabled. Explore a Samsung Modes and Routines entry point that can show Penelope's pause when a selected app opens, while keeping the existing Accessibility mode available.

## Proposed flow

```mermaid
flowchart TD
  A[Open Instagram] --> B[Samsung routine detects app opening]
  B --> C[Samsung opens Penelope's app-specific pause]
  C --> D{Choice}
  D -->|Read instead| E[Open configured habit]
  D -->|Leave| F[Return to home]
  D -->|Continue| G[Record temporary session]
  G --> H[Open Instagram]
  H --> I{Does the routine fire again?}
  I -->|No| J[Use Instagram]
  I -->|Yes| K[Penelope receives another entry]
  K --> L[Check session and prevent a loop if feasible]
  J --> M[Session expires]
  M --> N[Next app opening should show the pause]
```

The flow after Continue is a hypothesis. If reopening Instagram always retriggers Samsung's routine, merely reopening it again may produce an infinite loop. Prove a suppression mechanism on the target phone before claiming seamless sessions. Re-prompting during an already-open session also requires a separate trigger and is unverified.

## Technical approach

- Offer Samsung Routines as an intervention mode in screen-time settings, alongside the existing Accessibility option. Usage Access continues to provide usage history when granted.
- Ask the user to configure a Samsung routine for each selected app. Investigate whether its action picker can launch a Penelope shortcut or app action containing the selected package identifier. Android supports app shortcuts, but Samsung's discovery and delivery of those shortcuts is unverified. [Android shortcuts](https://developer.android.com/develop/ui/compose/system/shortcuts)
- Validate incoming package identifiers against installed apps and enabled pause rules. A plain launch of Penelope may not identify the triggering app. Test one-app setup first. Inferring a recent app from Usage Access is a possible fallback with timing ambiguity.
- Reuse the existing pause rules, configured habit, daily limit, repeat interval and unlock settings. Present Read instead, Continue and Leave. Maintain habit logging and earned-session behavior.
- Persist per-package session start and expiry so that a process restart does not lose state. Clear sessions when their rule is removed. Handle unavailable or uninstalled target apps visibly.
- Determine whether Samsung can suppress or condition its routine for an active session. If it cannot, surface the limitation and do not implement automatic repeated reopening as a loop workaround.
- Preserve existing Accessibility intervention behavior. Switching modes must make it clear that the user must disable Penelope's service in Android settings to test Livin compatibility.
- Grayscale remains subject to the existing experimental display permission and requires separate session and restoration testing in this mode.

## Setup and verification

Provide setup instructions and a test entry in Settings. Samsung routine creation and any suppression step remain user-managed unless an actual supported integration is established.

On the Samsung phone, with Penelope Accessibility disabled, verify:

1. Opening Instagram invokes the routine and opens the correct Penelope pause. Observe any visible delay or Instagram flash.
2. Leave returns home and Read instead opens the configured habit.
3. Continue opens Instagram without a repeated Penelope–Instagram loop. Record whether Samsung can temporarily suppress the routine.
4. Session state survives a Penelope restart and a subsequent opening after expiry pauses again.
5. Multiple app routines identify their target correctly, including when Penelope is already running.
6. Habit unlock and grayscale restoration work where supported. Test session expiry while Instagram remains open separately.
7. Check Livin separately with Penelope Accessibility disabled, without making a banking transaction. The outcome and any other permissions Livin detects are unknown until tested.

## Current code and boundaries

The existing pause service handles Accessibility window events and displays a native overlay. Screen-time settings and SQLite hold app rules, and the React Native app handles habit deep links. This proposal requires a new routine entry point and session handling, and should reuse the existing rule and habit behavior where feasible. The standard emulator does not include Samsung Modes and Routines, so it can test Penelope's entry and state handling but not the Samsung handoff.
