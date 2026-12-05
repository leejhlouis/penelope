package app.penelope.screentime

import android.app.Activity
import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.content.res.ColorStateList
import android.app.AlertDialog
import android.net.Uri
import android.os.Bundle
import android.os.Process
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.ScrollView
import android.widget.TextView
import java.io.File

/** Entry point for a user-created Samsung routine. Samsung integration is device dependent. */
class RoutinePauseActivity : Activity() {
  private val data by lazy { PauseData(this) }
  private val grayscale by lazy { GrayscaleSession(this) }
  private var promptedTarget: String? = null
  private val sessions by lazy { getSharedPreferences("routine_sessions", MODE_PRIVATE) }
  private val panel by lazy { LinearLayout(this).apply {
    orientation = LinearLayout.VERTICAL; setPadding(dp(24), dp(28), dp(24), dp(28))
  } }

  companion object {
    /** Samsung may launch the package's main activity even when its picker names this activity. */
    @JvmStatic fun routeLauncher(activity: Activity): Boolean {
      if (activity.intent?.action != Intent.ACTION_MAIN || activity.intent?.getBooleanExtra("skip_routine_pause", false) == true ||
        activity.getSharedPreferences("intervention", MODE_PRIVATE).getString("mode", "accessibility") != "routine") return false
      val ops = activity.getSystemService(AppOpsManager::class.java)
      @Suppress("DEPRECATION")
      if (ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), activity.packageName) != AppOpsManager.MODE_ALLOWED) return false
      val now = System.currentTimeMillis()
      val events = activity.getSystemService(UsageStatsManager::class.java).queryEvents(now - 5_000, now) ?: return false
      val event = UsageEvents.Event()
      var target: String? = null
      while (events.hasNextEvent()) {
        events.getNextEvent(event)
        if (event.eventType == UsageEvents.Event.ACTIVITY_RESUMED && event.packageName != activity.packageName && event.packageName != "com.android.systemui") target = event.packageName
      }
      val selected = target ?: return false
      val enabled = runCatching {
        SQLiteDatabase.openDatabase(File(activity.filesDir, "SQLite/penelope.db").path, null, SQLiteDatabase.OPEN_READONLY).use { db ->
          db.rawQuery("SELECT 1 FROM pause_rules JOIN tracked_apps USING (packageName) WHERE packageName = ?", arrayOf(selected)).use { it.moveToFirst() }
        }
      }.getOrDefault(false)
      if (!enabled) return false
      activity.startActivity(Intent(activity, RoutinePauseActivity::class.java).putExtra("routine_package", selected))
      activity.finish()
      return true
    }
  }

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    RoutineGrayscaleRecovery.restoreIfExpired(this)
    setContentView(ScrollView(this).apply {
      isFillViewport = true
      setBackgroundColor(Color.parseColor("#141317"))
      addView(FrameLayout(context).apply { addView(panel, FrameLayout.LayoutParams(-1, -2, Gravity.CENTER)) })
    })
    if (getSharedPreferences("intervention", MODE_PRIVATE).getString("mode", "accessibility") != "routine") {
      message("Samsung Routines mode is off. Enable it in Penelope screen time settings.")
      return
    }
    val testPackage = intent.getStringExtra("test_package")
    val target = testPackage ?: intent.getStringExtra("routine_package") ?: recentApp()
    if (target == null || packageManager.getLaunchIntentForPackage(target) == null) {
      message("Could not identify a recently opened app with a pause rule. Enable Usage Access and check your Samsung routine.")
      return
    }
    if (testPackage == null && sessions.getLong(target, 0) > System.currentTimeMillis()) {
      finish()
      return
    }
    titleText("Loading…", 16f)
    Thread {
      val config = runCatching { data.readRule(target) }.getOrNull()
      val usage = runCatching { data.loadUsage(target) }.getOrNull()
      runOnUiThread {
        if (isFinishing || isDestroyed) return@runOnUiThread
        panel.removeAllViews()
        if (config == null) message("Could not find a saved pause rule for this app.")
        else showPause(target, config.first, config.second, usage, testPackage != null)
      }
    }.start()
  }

  private fun showPause(target: String, rule: Rule, habits: List<Alternative>, usage: Usage?, test: Boolean) {
    promptedTarget = target
    // The preview must not erase an active session.
    if (!test) sessions.edit().remove(target).apply()
    val label = runCatching { packageManager.getApplicationLabel(packageManager.getApplicationInfo(target, 0)).toString() }.getOrDefault("This app")
    val primary = habits.find { it.id == rule.default }
    val unlock = rule.unlock
    val earned = unlock != null && unlock.logged && sessions.getString("earned:$target", null) != unlock.day
    val needsGoal = unlock != null && !unlock.logged
    val close = makeButton("×") { goHome() }.apply { contentDescription = "Leave $label" }
    panel.addView(close, LinearLayout.LayoutParams(dp(48), dp(48)).apply { gravity = Gravity.END; bottomMargin = dp(10) })
    runCatching { packageManager.getApplicationIcon(target) }.getOrNull()?.let { icon ->
      panel.addView(ImageView(this).apply { setImageDrawable(icon) }, LinearLayout.LayoutParams(dp(56), dp(56)).apply { gravity = Gravity.CENTER_HORIZONTAL })
    }
    val goal = unlock?.let { java.text.NumberFormat.getNumberInstance().format(it.remaining) + " " + it.unit }
    val heading = when {
      earned -> "${unlock?.title} goal logged"
      needsGoal && unlock?.title.equals("Reading", true) && unlock?.unit == "min" -> "Read for $goal"
      needsGoal -> "Log ${unlock?.title}"
      else -> label
    }
    panel.addView(text(heading, 34f).apply { setTypeface(typeface, Typeface.BOLD); gravity = Gravity.CENTER })
    val description = when {
      earned -> "You earned a ${rule.repeat ?: 10}-minute session in $label."
      needsGoal -> "Log $goal to finish today’s goal and unlock $label."
      else -> "$label is paused. Choose what to do next."
    }
    panel.addView(text(description, 16f).apply { gravity = Gravity.CENTER })
    val stats = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(14), dp(5), dp(14), dp(5))
      background = GradientDrawable().apply { setColor(Color.parseColor("#232226")); setStroke(dp(1), Color.parseColor("#3D3943")); cornerRadius = dp(16).toFloat() }
    }
    usage?.let { item ->
      stats.addView(text("${item.today.opens} opens · ${item.today.duration / 60000} min today", 16f))
      item.average?.takeIf { it > 0 }?.let { avg ->
        val percentage = ((item.today.duration / avg - 1) * 100).toInt()
        val delta = when { percentage > 0 -> "$percentage% more than average"; percentage < 0 -> "${-percentage}% less than average"; else -> "About the same as average" }
        stats.addView(text("$delta · previous 7 days with usage", 14f))
      }
    }
    val limit = rule.limit
    val daily = when {
      limit == null -> "No daily limit set"
      usage == null -> "$limit min daily limit"
      else -> { val remaining = limit - usage.today.duration / 60000; "$limit min daily limit · " + if (remaining >= 0) "$remaining min left" else "${-remaining} min over" }
    }
    stats.addView(text(daily, 14f))
    panel.addView(stats, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(12); bottomMargin = dp(16) })
    if (unlock != null) {
      val minutes = rule.repeat ?: 10
      panel.addView(text(when { earned -> "${unlock.title} goal logged · $minutes min available"; unlock.logged -> "Today’s earned session has ended."; else -> "Log today’s ${unlock.title} goal to earn $minutes min." }, 16f))
      if (needsGoal && primary != null) addButton("Log ${primary.title}", true) { redirect(primary.copy(destination = null), target) }
      if (!earned) addButton("Open Penelope") { openPenelope(); finish() }
    } else if (primary != null) {
      addButton(if (primary.title.equals("Reading", true)) "Read instead" else primary.title, true) { redirect(primary) }
    } else if (habits.isNotEmpty()) {
      addButton("Choose an activity", true) { showChoices(habits) }
    }
    if (unlock == null || earned) {
      addButton(if (earned) "Open $label · ${rule.repeat ?: 10} min" else "Continue", false) {
        val edit = sessions.edit().putLong(target, System.currentTimeMillis() + (rule.repeat ?: 10) * 60_000L)
        if (unlock != null) edit.putString("earned:$target", unlock.day)
        edit.apply()
        if (test || intent.hasExtra("routine_package")) packageManager.getLaunchIntentForPackage(target)?.let { startActivity(it) }
        finish()
      }
      val grayscaleAvailable = grayscale.isAvailable()
      panel.addView(makeButton("Continue in grayscale", action = {
        val minutes = rule.repeat ?: 10
        if (RoutineGrayscaleRecovery.start(this, minutes)) {
          val edit = sessions.edit().putLong(target, System.currentTimeMillis() + minutes * 60_000L)
          if (unlock != null) edit.putString("earned:$target", unlock.day)
          edit.apply()
          if (test || intent.hasExtra("routine_package")) packageManager.getLaunchIntentForPackage(target)?.let { startActivity(it) }
          finish()
        } else android.widget.Toast.makeText(this, "Could not turn on grayscale.", android.widget.Toast.LENGTH_LONG).show()
      }).apply { isEnabled = grayscaleAvailable; if (!grayscaleAvailable) alpha = 0.55f })
      panel.addView(text(if (grayscaleAvailable) "The whole display turns grayscale for this session; color returns after the session (possibly later if the phone is idle)." else "Grayscale requires a local build with Android display access enabled using ADB.", 14f))
    }
    addButton("Leave") { goHome() }
    if (unlock == null && primary != null && habits.isNotEmpty()) addButton("Other options") { showChoices(habits) }
    panel.addView(text("A reminder while the app stays open is not available in Samsung Routines mode.", 14f))
  }

  private fun showChoices(habits: List<Alternative>) {
    AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert).setTitle("Choose a habit")
      .setItems(habits.map { it.title }.toTypedArray()) { _, index -> redirect(habits[index]) }
      .setNegativeButton("Cancel", null).show()
  }

  private fun openPenelope() { packageManager.getLaunchIntentForPackage(packageName)?.putExtra("skip_routine_pause", true)?.let { startActivity(it) } }
  private fun redirect(habit: Alternative, unlockApp: String? = null) {
    val destination = habit.destination
    if (destination != null && destination != "@timer" && destination != promptedTarget) {
      val linked = packageManager.getLaunchIntentForPackage(destination)
      if (linked != null && runCatching { startActivity(linked) }.isSuccess) { finish(); return }
    }
    val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return
    launch.action = Intent.ACTION_VIEW
    launch.data = Uri.parse("penelope://today").buildUpon().appendQueryParameter("habit", habit.id).apply {
      if (destination == "@timer") appendQueryParameter("timer", "1")
      if (unlockApp != null) appendQueryParameter("unlockApp", unlockApp)
    }.build()
    startActivity(launch)
    finish()
  }

  @Suppress("DEPRECATION")
  private fun recentApp(): String? {
    val ops = getSystemService(AppOpsManager::class.java)
    if (ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), packageName) != AppOpsManager.MODE_ALLOWED) return null
    val now = System.currentTimeMillis()
    val events = getSystemService(UsageStatsManager::class.java).queryEvents(now - 15_000, now) ?: return null
    val event = UsageEvents.Event()
    var recent: String? = null
    while (events.hasNextEvent()) {
      events.getNextEvent(event)
      if (event.eventType == UsageEvents.Event.ACTIVITY_RESUMED && event.packageName != packageName && event.packageName != "com.android.systemui") recent = event.packageName
    }
    return recent
  }

  private fun text(value: String, size: Float) = TextView(this).apply {
    text = value; textSize = size; setTextColor(Color.rgb(230, 225, 229)); setPadding(0, dp(6), 0, dp(6))
  }
  private fun titleText(value: String, size: Float) { panel.addView(text(value, size).apply { gravity = Gravity.CENTER }) }
  private fun makeButton(label: String, primary: Boolean = false, action: (() -> Unit)? = null) = Button(this).apply {
    text = label; isAllCaps = false; minHeight = dp(48)
    backgroundTintList = ColorStateList.valueOf(Color.parseColor(if (primary) "#D0BCFF" else "#39343F"))
    setTextColor(Color.parseColor(if (primary) "#381E72" else "#E6E1E5"))
    if (action != null) setOnClickListener { action() }
  }
  private fun addButton(label: String, primary: Boolean = false, action: () -> Unit) { panel.addView(makeButton(label, primary, action)) }
  private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
  private fun message(value: String) { titleText(value, 16f); addButton("Close") { goHome() } }
  private fun goHome() { startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); finish() }
  @Deprecated("Deprecated in Android") override fun onBackPressed() { goHome() }
}
