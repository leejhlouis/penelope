package app.penelope.screentime

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Restores the saved display settings even if the pause activity has finished. */
class RoutineGrayscaleRecovery : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == Intent.ACTION_BOOT_COMPLETED) restore(context)
    else restoreIfExpired(context)
  }

  companion object {
    private const val PREFS = "routine_grayscale"
    private const val EXPIRY = "expiry"

    fun start(context: Context, minutes: Int): Boolean {
      val grayscale = GrayscaleSession(context)
      if (!grayscale.start()) return false
      val expiry = System.currentTimeMillis() + minutes * 60_000L
      return runCatching {
        check(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong(EXPIRY, expiry).commit())
        val alarm = context.getSystemService(AlarmManager::class.java)
        val pending = PendingIntent.getBroadcast(context, 0, Intent(context, RoutineGrayscaleRecovery::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        alarm.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, expiry, pending)
        true
      }.getOrElse { restore(context); false }
    }

    fun restoreIfExpired(context: Context) {
      val expiry = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong(EXPIRY, 0)
      if (expiry != 0L && System.currentTimeMillis() >= expiry) restore(context)
    }

    private fun restore(context: Context) {
      GrayscaleSession(context).restore()
      context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(EXPIRY).commit()
    }
  }
}
