package app.penelope.screentime

import android.accessibilityservice.AccessibilityService
import android.app.AlertDialog
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Intent
import android.content.IntentFilter
import android.content.BroadcastReceiver
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.content.res.ColorStateList
import android.net.Uri
import android.os.Handler
import android.os.Build
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.view.Gravity
import android.view.KeyEvent
import android.widget.FrameLayout
import android.widget.ImageView
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.io.File
import java.util.Calendar
import java.util.TimeZone
import java.util.concurrent.Executors

private data class Alternative(val id: String, val title: String, val destination: String?)
private data class Unlock(val title: String, val remaining: Double, val unit: String, val day: String) {
  val logged get() = remaining <= 0
}
private data class Rule(val default: String?, val limit: Int?, val repeat: Int?, val unlock: Unlock?)
private data class DailyUsage(val duration: Long = 0, val opens: Int = 0)
private data class Usage(val today: DailyUsage, val average: Double?)

class PauseService : AccessibilityService() {
  private val worker = Executors.newSingleThreadExecutor()
  private val ui = Handler(Looper.getMainLooper())
  private val manager get() = getSystemService(WINDOW_SERVICE) as WindowManager
  private var foreground = ""
  private var recentlyContinued: String? = null
  private var overlay: ScrollView? = null
  private var chooser: AlertDialog? = null
  private var revision = 0
  private var reminder: Runnable? = null
  private var grayscaleBanner: TextView? = null
  private var grayscaleTick: Runnable? = null
  private val grayscale by lazy { GrayscaleSession(this) }
  private val access by lazy { getSharedPreferences("earned_screen_time", MODE_PRIVATE) }
  private val screenOff = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      resetForeground()
    }
  }

  override fun onCreate() {
    super.onCreate()
    grayscale.restore()
    val filter = IntentFilter(Intent.ACTION_SCREEN_OFF)
    if (Build.VERSION.SDK_INT >= 33) {
      registerReceiver(screenOff, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      registerReceiver(screenOff, filter)
    }
  }

  private fun resetForeground() {
    ++revision
    foreground = ""
    recentlyContinued = null
    reminder?.let(ui::removeCallbacks)
    reminder = null
    stopGrayscale()
    dismiss()
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent) {
    if (getSharedPreferences("intervention", MODE_PRIVATE).getString("mode", "accessibility") != "accessibility") return
    if (event.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return
    val current = event.packageName?.toString() ?: return
    if (current == foreground || current == "com.android.systemui") return
    if (current == packageName && event.className?.endsWith("MainActivity") != true) return
    if (getSystemService(PowerManager::class.java)?.isInteractive != true) return
    resetForeground()
    foreground = current
    loadPrompt(current)
  }

  private fun loadPrompt(current: String, endedMinutes: Int? = null) {
    val token = revision
    worker.execute {
      val config = runCatching { readRule(current) }.getOrNull() ?: return@execute
      val usage = runCatching { loadUsage(current) }.getOrNull()
      ui.post {
        if (token == revision && foreground == current && recentlyContinued != current) {
          show(current, config.first, config.second, usage, endedMinutes)
        }
      }
    }
  }

  private fun readRule(current: String): Pair<Rule, List<Alternative>>? {
    val file = File(filesDir, "SQLite/penelope.db")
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

  private fun show(current: String, rule: Rule, habits: List<Alternative>, usage: Usage?, endedMinutes: Int?) {
    val expired = endedMinutes != null
    val panel = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(24), dp(28), dp(24), dp(28))
    }
    val label = runCatching {
      packageManager.getApplicationLabel(packageManager.getApplicationInfo(current, 0)).toString()
    }.getOrDefault("This app")
    val primary = habits.find { it.id == rule.default }
    val unlock = rule.unlock
    val earned = unlock != null && unlock.logged && access.getString(current, null) != unlock.day
    val needsGoal = unlock != null && !unlock.logged
    val leave = {
      recentlyContinued = current
      dismiss()
      performGlobalAction(GLOBAL_ACTION_HOME)
      Unit
    }
    panel.addView(button("×", action = leave).apply { contentDescription = "Leave $label" },
      LinearLayout.LayoutParams(dp(48), dp(48)).apply { gravity = Gravity.END; bottomMargin = dp(10) })
    val appIcon = runCatching { packageManager.getApplicationIcon(current) }.getOrNull()
    if (!expired && appIcon != null) {
      panel.addView(ImageView(this).apply { setImageDrawable(appIcon) },
        LinearLayout.LayoutParams(dp(56), dp(56)).apply { gravity = Gravity.CENTER_HORIZONTAL })
    }
    val goalAmount = unlock?.let { java.text.NumberFormat.getNumberInstance().format(it.remaining) + " " + it.unit }
    val heading = when {
      expired -> "Time’s up"
      earned -> "${unlock?.title} goal logged"
      needsGoal && unlock?.title.equals("Reading", true) && unlock?.unit == "min" -> "Read for $goalAmount"
      needsGoal -> "Log ${unlock?.title}"
      else -> label
    }
    panel.addView(text(heading, 34f).apply {
      setTypeface(typeface, android.graphics.Typeface.BOLD)
      if (!expired) gravity = Gravity.CENTER
    })
    val description = when {
      expired -> "Your $endedMinutes-minute session in $label ended."
      earned -> "You earned a ${rule.repeat ?: 10}-minute session in $label."
      needsGoal -> "Log $goalAmount to finish today’s goal and unlock $label."
      else -> "$label is paused. Choose what to do next."
    }
    panel.addView(text(description, 16f).apply {
      if (!expired) gravity = Gravity.CENTER
    })
    val stats = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(14), dp(5), dp(14), dp(5))
      background = GradientDrawable().apply {
        setColor(Color.parseColor("#232226"))
        setStroke(dp(1), Color.parseColor("#3D3943"))
        cornerRadius = dp(16).toFloat()
      }
    }
    usage?.let {
      val minutes = it.today.duration / 60000
      stats.addView(text("${it.today.opens} opens · $minutes min today", 16f))
      it.average?.takeIf { average -> average > 0 }?.let { average ->
        val percentage = ((it.today.duration / average - 1) * 100).toInt()
        val delta = when {
          percentage > 0 -> "$percentage% more than average"
          percentage < 0 -> "${-percentage}% less than average"
          else -> "About the same as average"
        }
        stats.addView(text("$delta · previous 7 days with usage", 14f))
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
    stats.addView(text(daily, 14f))
    panel.addView(stats, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(12); bottomMargin = dp(16) })
    if (unlock != null) {
      val minutes = rule.repeat ?: 10
      val message = when {
        earned -> "${unlock.title} goal logged · $minutes min available"
        unlock.logged -> "Today’s earned session has ended."
        else -> "Log today’s ${unlock.title} goal to earn $minutes min."
      }
      panel.addView(text(message, 16f))
      if (needsGoal && primary != null) {
        panel.addView(button("Log ${primary.title}", primary = true) { redirect(primary.copy(destination = null), unlockApp = current) })
      }
      if (!earned) panel.addView(button("Open Penelope") {
        dismiss()
        packageManager.getLaunchIntentForPackage(packageName)?.let { startActivity(it) }
      })
    } else {
      if (primary != null) panel.addView(button(if (primary.title.equals("Reading", true)) "Read instead" else primary.title, primary = true) { redirect(primary) })
    }
    if (unlock == null || earned) {
      val minutes = if (unlock == null) rule.repeat else rule.repeat ?: 10
      panel.addView(button(if (earned) "Open $label · $minutes min" else "Continue", primary = primary == null || earned) {
        if (unlock != null) access.edit().putString(current, unlock.day).apply()
        continueSession(current, minutes)
      })
      val grayscaleAvailable = grayscale.isAvailable()
      val grayscaleMinutes = minutes ?: 10
      val grayscaleAction = button("Continue in grayscale") {
        if (grayscale.start()) {
          if (unlock != null) access.edit().putString(current, unlock.day).apply()
          continueSession(current, grayscaleMinutes)
          showGrayscaleBanner(label, grayscaleMinutes)
        } else {
          android.widget.Toast.makeText(this, "Could not turn on grayscale.", android.widget.Toast.LENGTH_SHORT).show()
        }
      }.apply { isEnabled = grayscaleAvailable; if (!grayscaleAvailable) alpha = 0.55f }
      panel.addView(grayscaleAction)
      panel.addView(text(if (grayscaleAvailable) "Grayscale applies to the whole display during this session."
        else "Grayscale requires a local build with Android display access.", 14f))
    }
    panel.addView(button("Leave", action = leave))
    if (unlock == null && habits.isNotEmpty()) panel.addView(button("Other options") { showChoices(habits) })
    val scroll = object : ScrollView(this) {
      override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode != KeyEvent.KEYCODE_BACK) return super.dispatchKeyEvent(event)
        if (event.action == KeyEvent.ACTION_UP) leave()
        return true
      }
    }.apply {
      isFillViewport = true
      setBackgroundColor(Color.parseColor("#141317"))
      addView(FrameLayout(context).apply {
        addView(panel, FrameLayout.LayoutParams(-1, -2, Gravity.CENTER))
      })
    }
    val params = WindowManager.LayoutParams(
      WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
      WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
      0, PixelFormat.TRANSLUCENT
    )
    if (runCatching { manager.addView(scroll, params) }.isSuccess) overlay = scroll
  }

  private fun continueSession(current: String, minutes: Int?) {
    recentlyContinued = current
    dismiss()
    if (minutes == null) return
    val callback = Runnable {
      reminder = null
      stopGrayscale()
      if (foreground == current && getSystemService(PowerManager::class.java)?.isInteractive == true) {
        recentlyContinued = null
        loadPrompt(current, endedMinutes = minutes)
      }
    }
    reminder = callback
    ui.postDelayed(callback, minutes * 60_000L)
  }

  private fun showGrayscaleBanner(label: String, minutes: Int) {
    val ends = SystemClock.elapsedRealtime() + minutes * 60_000L
    val banner = text("", 14f).apply {
      setPadding(dp(14), dp(9), dp(14), dp(9))
      background = GradientDrawable().apply {
        setColor(Color.parseColor("#232226"))
        cornerRadius = dp(14).toFloat()
      }
    }
    val params = WindowManager.LayoutParams(
      WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
      WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE,
      PixelFormat.TRANSLUCENT
    ).apply { gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL; y = dp(12) }
    if (runCatching { manager.addView(banner, params) }.isFailure) return
    grayscaleBanner = banner
    val tick = object : Runnable {
      override fun run() {
        val remaining = ((ends - SystemClock.elapsedRealtime() + 59_999) / 60_000).coerceAtLeast(0)
        banner.text = "Grayscale on · $remaining min left in $label"
        if (remaining > 0) ui.postDelayed(this, 1_000)
      }
    }
    grayscaleTick = tick
    tick.run()
  }

  private fun stopGrayscale() {
    grayscaleTick?.let(ui::removeCallbacks)
    grayscaleTick = null
    grayscaleBanner?.let { runCatching { manager.removeView(it) } }
    grayscaleBanner = null
    grayscale.restore()
  }

  private fun showChoices(habits: List<Alternative>) {
    val dialog = AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
      .setTitle("Choose a habit")
      .setItems(habits.map { it.title }.toTypedArray()) { _, index -> redirect(habits[index]) }
      .setNegativeButton("Cancel", null).create()
    dialog.window?.setType(WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY)
    if (runCatching { dialog.show() }.isSuccess) chooser = dialog
  }

  private fun redirect(habit: Alternative, unlockApp: String? = null) {
    recentlyContinued = foreground
    dismiss()
    val destination = habit.destination
    if (destination != null && destination != foreground && destination != "@timer") {
      val linked = packageManager.getLaunchIntentForPackage(destination)
      if (linked != null && runCatching { startActivity(linked) }.isSuccess) return
    }
    val intent = packageManager.getLaunchIntentForPackage(packageName) ?: return
    intent.action = Intent.ACTION_VIEW
    intent.data = Uri.parse("penelope://today").buildUpon().appendQueryParameter("habit", habit.id).apply {
      if (destination == "@timer") appendQueryParameter("timer", "1")
      if (unlockApp != null) appendQueryParameter("unlockApp", unlockApp)
    }.build()
    startActivity(intent)
  }

  private fun text(value: String, size: Float) = TextView(this).apply {
    text = value
    textSize = size
    setTextColor(Color.rgb(230, 225, 229))
    setPadding(0, dp(6), 0, dp(6))
  }

  private fun button(label: String, primary: Boolean = false, action: (() -> Unit)? = null) = Button(this).apply {
    text = label
    isAllCaps = false
    minHeight = dp(48)
    backgroundTintList = ColorStateList.valueOf(Color.parseColor(if (primary) "#D0BCFF" else "#39343F"))
    setTextColor(Color.parseColor(if (primary) "#381E72" else "#E6E1E5"))
    if (action != null) setOnClickListener { action() }
  }

  private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
  private fun dismiss() {
    chooser?.dismiss()
    chooser = null
    overlay?.let { runCatching { manager.removeView(it) } }
    overlay = null
  }

  override fun onInterrupt() = resetForeground()

  override fun onDestroy() {
    unregisterReceiver(screenOff)
    resetForeground()
    worker.shutdownNow()
    ui.removeCallbacksAndMessages(null)
    super.onDestroy()
  }
}
