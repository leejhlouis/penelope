# Penelope

Penelope is a dark Android habit tracker with offline quick logging, Jakarta day boundaries, and optional prompts that offer a habit when you open a distracting app.

## Android build

Penelope requires Android 8.0 (API 26) or later. Activity sync requires Health Connect to be available on the device.

Use Node.js 22, JDK 17, Android SDK platform 37.0, and the Android NDK. Connect a phone with USB debugging enabled to install and test a development build.

```powershell
npm ci
npm run lint
npm run typecheck
npx expo prebuild --platform android --no-install --no-clean
npm run android
```

Build and run Android lint for the S25 Ultra from the generated project.

```powershell
Set-Location android
.\gradlew.bat :app:assembleRelease :app:lintRelease :penelope-drive:lintRelease :penelope-screen-time:lintRelease :penelope-widgets:lintRelease "-PreactNativeArchitectures=arm64-v8a"
```

The local release build uses the generated development signing key. Keep the same signing key for updates and provider registration.

## Provider setup

- Enable the Drive API in a Google Cloud project and register an Android OAuth client for `app.penelope.habits` with the APK signing certificate’s SHA-1. Add the Google account as a test user if the consent screen is in testing. Penelope requests `drive.appdata` in Settings when you tap **Back up now** or **Restore**. [Google Android authorization](https://developer.android.com/identity/authorization) · [Drive app data](https://developers.google.com/workspace/drive/api/guides/appdata)
- Enable Usage Access for passive measurement. In Settings select the apps to track. Enable Penelope in Android Accessibility settings only if you want an intervention, then configure **Pause on** for the selected apps. Widget configuration uses the same local habits.

## Sport activity sync

In Android Settings, open **Health Connect** and check that your workout app can write exercise sessions and distance. Penelope reads the records available in Health Connect.

In Penelope, open **Settings → Activity sync → Sync activities** and grant read access to exercise and distance. Penelope reads the most recent 29 days. A run with distance adds kilometers to **Running** and each strength or weightlifting session adds one to **Workout**. Imported entries use the workout start date in Jakarta and are included in the optional Google Drive backup.
