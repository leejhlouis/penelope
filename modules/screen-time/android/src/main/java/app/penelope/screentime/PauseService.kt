package app.penelope.screentime

import android.accessibilityservice.AccessibilityService
import android.app.AlertDialog
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import android.graphics.Color
import android.graphics.PixelFormat
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import java.io.File
import java.util.Calendar
import java.util.TimeZone
import java.util.concurrent.Executors

private data class Alternative(val id: String, val title: String, val destination: String?)
private data class Rule(val default: String?, val limit: Int?)
private data class DailyUsage(val duration: Long = 0, val opens: Int = 0)
private data class Usage(val today: DailyUsage, val average: Double?)

class PauseService : AccessibilityService() {
  private val worker = Executors.newSingleThreadExecutor()
  private val ui = Handler(Looper.getMainLooper())
  private val manager get() = getSystemService(WINDOW_SERVICE) as WindowManager
  private var foreground = ""
  private var recentlyContinued: String? = null
  private var overlay: LinearLayout? = null
  private var chooser: AlertDialog? = null
  private var revision = 0

  override fun onAccessibilityEvent(event: AccessibilityEvent) {
    if (event.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return
    val current = event.packageName?.toString() ?: return
    if (current == foreground || current == "com.android.systemui") return
    if (current == packageName && event.className?.endsWith("MainActivity") != true) return
    foreground = current
    val token = ++revision
    dismiss()
    if (current == recentlyContinued) return
    recentlyContinued = null
    worker.execute {
      val config = runCatching { readRule(current) }.getOrNull() ?: return@execute
      val usage = runCatching { loadUsage(current) }.getOrNull()
      ui.post {
        if (token == revision && foreground == current && recentlyContinued != current) {
          show(current, config.first, config.second, usage)
        }
      }
    }
  }

  private fun readRule(current: String): Pair<Rule, List<Alternative>>? {
    val file = File(filesDir, "SQLite/penelope.db")
    return SQLiteDatabase.openDatabase(file.path, null, SQLiteDatabase.OPEN_READONLY).use database@{ db ->
      val rule = db.rawQuery(
        """
        SELECT redirectHabitId, limitMinutes FROM pause_rules
        JOIN tracked_apps USING (packageName) WHERE packageName = ?
        """.trimIndent(), arrayOf(current)
      ).use cursor@{
        if (!it.moveToFirst()) return@cursor null
        Rule(it.getString(0), if (it.isNull(1)) null else it.getInt(1))
      } ?: return@database null
      val habits = db.rawQuery(
        "SELECT id, title, packageName FROM habits LEFT JOIN habit_apps ON habits.id = habit_apps.habitId WHERE archived = 0 ORDER BY habits.rowid", null
      ).use {
        buildList { while (it.moveToNext()) add(Alternative(it.getString(0), it.getString(1), it.getString(2))) }
      }
      rule to habits
    }
  }

  private fun loadUsage(current: String): Usage {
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
    val stats = requireNotNull(getSystemService(UsageStatsManager::class.java))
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

  private fun show(current: String, rule: Rule, habits: List<Alternative>, usage: Usage?) {
    val panel = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(24), dp(24), dp(24), dp(20))
      setBackgroundColor(Color.rgb(30, 30, 30))
    }
    val label = runCatching {
      packageManager.getApplicationLabel(packageManager.getApplicationInfo(current, 0)).toString()
    }.getOrDefault("This app")
    panel.addView(text(label, 23f))
    usage?.let {
      val minutes = it.today.duration / 60000
      panel.addView(text("${it.today.opens} opens · $minutes min today", 15f))
      it.average?.takeIf { average -> average > 0 }?.let { average ->
        val percentage = ((it.today.duration / average - 1) * 100).toInt()
        val delta = when {
          percentage > 0 -> "$percentage% more than average"
          percentage < 0 -> "${-percentage}% less than average"
          else -> "About the same as average"
        }
        panel.addView(text("$delta · previous 7 days with usage", 14f))
      }
    }
    val limit = rule.limit
    val daily = when {
      limit == null -> "No daily limit set"
      usage == null -> "$limit min daily limit"
      else -> {
        val remaining = limit - usage.today.duration / 60000
        "$limit min daily limit · " + if (remaining >= 0) "$remaining min left" else "${-remaining} min over"
      }
    }
    panel.addView(text(daily, 14f))
    val primary = habits.find { it.id == rule.default }
    if (primary != null) panel.addView(button(primary.title) { redirect(primary) })
    if (habits.isNotEmpty()) panel.addView(button("Other options") { showChoices(habits) })
    panel.addView(button("Leave") {
      recentlyContinued = current
      dismiss()
      performGlobalAction(GLOBAL_ACTION_HOME)
    })
    panel.addView(button("Continue") {
      recentlyContinued = current
      dismiss()
    })
    val params = WindowManager.LayoutParams(
      WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT,
      WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
      WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT
    ).apply { gravity = Gravity.BOTTOM }
    if (runCatching { manager.addView(panel, params) }.isSuccess) overlay = panel
  }

  private fun showChoices(habits: List<Alternative>) {
    val dialog = AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
      .setTitle("Choose a habit")
      .setItems(habits.map { it.title }.toTypedArray()) { _, index -> redirect(habits[index]) }
      .setNegativeButton("Cancel", null).create()
    dialog.window?.setType(WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY)
    if (runCatching { dialog.show() }.isSuccess) chooser = dialog
  }

  private fun redirect(habit: Alternative) {
    recentlyContinued = foreground
    dismiss()
    val destination = habit.destination
    if (destination != null && destination != foreground && destination != "@timer") {
      val linked = packageManager.getLaunchIntentForPackage(destination)
      if (linked != null && runCatching { startActivity(linked) }.isSuccess) return
    }
    val intent = packageManager.getLaunchIntentForPackage(packageName) ?: return
    intent.data = Uri.parse("penelope://today").buildUpon().appendQueryParameter("habit", habit.id).apply {
      if (destination == "@timer") appendQueryParameter("timer", "1")
    }.build()
    startActivity(intent)
  }

  private fun text(value: String, size: Float) = TextView(this).apply {
    text = value
    textSize = size
    setTextColor(Color.rgb(230, 225, 229))
    setPadding(0, dp(6), 0, dp(6))
  }

  private fun button(label: String, action: () -> Unit) = Button(this).apply {
    text = label
    isAllCaps = false
    minHeight = dp(48)
    setOnClickListener { action() }
  }

  private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
  private fun dismiss() {
    chooser?.dismiss()
    chooser = null
    overlay?.let { runCatching { manager.removeView(it) } }
    overlay = null
  }

  override fun onInterrupt() = dismiss()

  override fun onDestroy() {
    dismiss()
    worker.shutdownNow()
    ui.removeCallbacksAndMessages(null)
    super.onDestroy()
  }
}
