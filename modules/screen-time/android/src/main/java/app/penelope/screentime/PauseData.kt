package app.penelope.screentime

import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import java.io.File
import java.util.Calendar
import java.util.TimeZone

internal data class Alternative(val id: String, val title: String, val destination: String?)
internal data class Unlock(val title: String, val remaining: Double, val unit: String, val day: String) {
  val logged get() = remaining <= 0
}
internal data class Rule(val default: String?, val limit: Int?, val repeat: Int?, val unlock: Unlock?)
internal data class DailyUsage(val duration: Long = 0, val opens: Int = 0)
internal data class Usage(val today: DailyUsage, val average: Double?)

internal class PauseData(private val context: Context) {
  fun readRule(current: String): Pair<Rule, List<Alternative>>? {
    val file = File(context.filesDir, "SQLite/penelope.db")
    return SQLiteDatabase.openDatabase(file.path, null, SQLiteDatabase.OPEN_READONLY).use database@{ db ->
      val rule = db.rawQuery(
        """
        SELECT redirectHabitId, limitMinutes, repeatMinutes, unlockWithHabit FROM pause_rules
        JOIN tracked_apps USING (packageName) WHERE packageName = ?
        """.trimIndent(), arrayOf(current)
      ).use cursor@{
        if (!it.moveToFirst()) return@cursor null
        val habit = it.getString(0)
        Rule(habit, if (it.isNull(1)) null else it.getInt(1),
          if (it.isNull(2)) null else it.getInt(2).takeIf { minutes -> minutes in 1..120 },
          if (it.getInt(3) == 1 && habit != null) readUnlock(db, habit) else null)
      } ?: return@database null
      val habits = db.rawQuery(
        "SELECT id, title, packageName FROM habits LEFT JOIN habit_apps ON habits.id = habit_apps.habitId WHERE archived = 0 ORDER BY habits.rowid", null
      ).use {
        buildList { while (it.moveToNext()) add(Alternative(it.getString(0), it.getString(1), it.getString(2))) }
      }
      rule to habits
    }
  }

  private fun readUnlock(db: SQLiteDatabase, habit: String): Unlock? {
    val day = java.time.LocalDate.now(java.time.ZoneId.of("Asia/Jakarta")).toString()
    return db.rawQuery(
      """
      SELECT title, unit, target, COALESCE((SELECT SUM(amount) FROM entries
        WHERE habitId = habits.id AND day = ? AND deletedAt IS NULL), 0)
      FROM habits WHERE id = ? AND archived = 0 AND direction = 'minimum' AND cadence = 'daily' AND target > 0
      """.trimIndent(), arrayOf(day, habit)
    ).use { if (it.moveToFirst()) Unlock(it.getString(0), it.getDouble(2) - it.getDouble(3), it.getString(1), day) else null }
  }

  fun loadUsage(current: String): Usage {
    val now = System.currentTimeMillis()
    val today = Calendar.getInstance(TimeZone.getTimeZone("Asia/Jakarta")).apply {
      set(Calendar.HOUR_OF_DAY, 0)
      set(Calendar.MINUTE, 0)
      set(Calendar.SECOND, 0)
      set(Calendar.MILLISECOND, 0)
    }
    val boundaries = LongArray(10)
    today.add(Calendar.DATE, -8)
    for (i in 0..8) {
      boundaries[i] = today.timeInMillis
      today.add(Calendar.DATE, 1)
    }
    boundaries[9] = now
    val stats = requireNotNull(context.getSystemService(UsageStatsManager::class.java))
    val events = requireNotNull(stats.queryEvents(boundaries[0], now))
    val values = Array(9) { DailyUsage() }
    var since: Long? = null
    var activity: String? = null
    fun stop(end: Long) {
      val start = since ?: return
      for (i in values.indices) {
        val elapsed = (minOf(end, boundaries[i + 1]) - maxOf(start, boundaries[i])).coerceAtLeast(0)
        values[i] = values[i].copy(duration = values[i].duration + elapsed)
      }
      since = null
    }
    val event = UsageEvents.Event()
    while (events.hasNextEvent()) {
      events.getNextEvent(event)
      if (event.eventType == UsageEvents.Event.SCREEN_NON_INTERACTIVE || event.eventType == UsageEvents.Event.DEVICE_SHUTDOWN) {
        stop(event.timeStamp)
      } else if (event.packageName == current) {
        when (event.eventType) {
          UsageEvents.Event.ACTIVITY_RESUMED -> {
            if (since == null) {
              since = event.timeStamp
              val index = (0..8).lastOrNull { i -> event.timeStamp >= boundaries[i] } ?: continue
              values[index] = values[index].copy(opens = values[index].opens + 1)
            }
            activity = event.className
          }
          UsageEvents.Event.ACTIVITY_PAUSED, UsageEvents.Event.ACTIVITY_STOPPED -> {
            if (activity == event.className) stop(event.timeStamp)
          }
        }
      }
    }
    val currentOpeningSeen = since != null
    stop(now)
    val previous = values.slice(1..7).filter { it.opens > 0 || it.duration > 0 }
    return Usage(
      values[8].let { if (currentOpeningSeen) it else it.copy(opens = it.opens + 1) },
      previous.map { it.duration }.takeIf { it.isNotEmpty() }?.average()
    )
  }

}
