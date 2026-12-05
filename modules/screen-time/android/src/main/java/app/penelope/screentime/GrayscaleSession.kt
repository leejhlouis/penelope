package app.penelope.screentime

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.Settings

internal class GrayscaleSession(private val context: Context) {
  private val preferences = context.getSharedPreferences("grayscale_recovery", Context.MODE_PRIVATE)
  private val keys = listOf("accessibility_display_daltonizer", "accessibility_display_daltonizer_enabled")
  private val grayscale = listOf("0", "1")

  fun isAvailable() =
    context.checkSelfPermission(Manifest.permission.WRITE_SECURE_SETTINGS) == PackageManager.PERMISSION_GRANTED

  fun start(): Boolean {
    if (!isAvailable()) return false
    return runCatching {
      restore()
      if (preferences.getBoolean("active", false)) return false
      val resolver = context.contentResolver
      val snapshot = preferences.edit().putBoolean("active", true)
      keys.forEach { key -> snapshot.putString(key, Settings.Secure.getString(resolver, key)) }
      check(snapshot.commit())
      keys.zip(grayscale).forEach { (key, value) -> check(Settings.Secure.putString(resolver, key, value)) }
      true
    }.getOrElse { restore(); false }
  }

  fun restore() {
    if (!preferences.getBoolean("active", false) || !isAvailable()) return
    runCatching {
      val resolver = context.contentResolver
      keys.zip(grayscale).asReversed().forEach { (key, applied) ->
        if (Settings.Secure.getString(resolver, key) == applied) {
          check(Settings.Secure.putString(resolver, key, preferences.getString(key, null)))
        }
      }
      preferences.edit().clear().commit()
    }
  }
}
