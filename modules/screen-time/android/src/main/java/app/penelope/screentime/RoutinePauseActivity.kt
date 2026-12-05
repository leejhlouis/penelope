package app.penelope.screentime

import android.app.Activity
import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Process
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import java.io.File

/** Entry point for a user-created Samsung routine. Samsung integration is device dependent. */
class RoutinePauseActivity : Activity() {
  private data class Rule(val habitId: String?, val habitTitle: String?, val repeat: Int?, val unlock: Boolean, val remaining: Double?, val unit: String?)
  private val sessions by lazy { getSharedPreferences("routine_sessions", MODE_PRIVATE) }
  private val panel by lazy { LinearLayout(this).apply {
    orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER; setPadding(32, 32, 32, 32)
    setBackgroundColor(Color.rgb(20, 19, 23))
  } }

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    setContentView(panel)
    if (getSharedPreferences("intervention", MODE_PRIVATE).getString("mode", "accessibility") != "routine") {
      message("Samsung Routines mode is off. Enable it in Penelope screen time settings.")
      return
    }
    val testPackage = intent.getStringExtra("test_package")
    val target = testPackage ?: recentApp()
    val rule = target?.let { readRule(it) }
    if (target == null || rule == null || packageManager.getLaunchIntentForPackage(target) == null) {
      message("Could not identify a recently opened app with a pause rule. Enable Usage Access and check your Samsung routine.")
      return
    }
    if (testPackage == null && sessions.getLong(target, 0) > System.currentTimeMillis()) {
      finish() // The target is already underneath this activity; never relaunch it in a loop.
      return
    }
    sessions.edit().remove(target).apply()
    val label = runCatching { packageManager.getApplicationLabel(packageManager.getApplicationInfo(target, 0)).toString() }.getOrDefault(target)
    titleText(label, 30f)
    titleText("Take a moment before opening $label.", 16f)
    val day = java.time.LocalDate.now(java.time.ZoneId.of("Asia/Jakarta")).toString()
    val earned = rule.unlock && rule.remaining != null && rule.remaining <= 0 && sessions.getString("earned:$target", null) != day
    if (rule.habitId != null && rule.habitTitle != null) {
      if (rule.unlock && !earned) titleText(if ((rule.remaining ?: 0.0) > 0) "Log ${rule.remaining} ${rule.unit ?: ""} to unlock." else "Today's earned session has been used.", 16f)
      button(if (rule.habitTitle.equals("Reading", true)) "Read instead" else "Log ${rule.habitTitle}") {
        val launch = packageManager.getLaunchIntentForPackage(packageName)
        if (launch != null) {
          launch.action = Intent.ACTION_VIEW
          launch.data = Uri.parse("penelope://today").buildUpon().appendQueryParameter("habit", rule.habitId)
            .apply { if (rule.unlock) appendQueryParameter("unlockApp", target) }.build()
          startActivity(launch)
        }
        finish()
      }
    }
    if (!rule.unlock || earned) button("Continue") {
      val minutes = rule.repeat ?: 10
      sessions.edit().putLong(target, System.currentTimeMillis() + minutes * 60_000L).apply {
        if (earned) putString("earned:$target", day)
      }.apply()
      // A routine launch normally sits over the target. The test entry must launch it explicitly.
      if (testPackage != null) packageManager.getLaunchIntentForPackage(target)?.let { startActivity(it) }
      finish()
    }
    titleText("Routine sessions last ${rule.repeat ?: 10} minutes. A reminder while the app stays open is not available in this mode.", 14f)
    button("Leave") { goHome() }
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

  private fun readRule(target: String): Rule? = runCatching {
    SQLiteDatabase.openDatabase(File(filesDir, "SQLite/penelope.db").path, null, SQLiteDatabase.OPEN_READONLY).use { db ->
      val day = java.time.LocalDate.now(java.time.ZoneId.of("Asia/Jakarta")).toString()
      db.rawQuery("""
        SELECT p.redirectHabitId, h.title, p.repeatMinutes, p.unlockWithHabit,
          h.target - COALESCE((SELECT SUM(amount) FROM entries WHERE habitId=h.id AND day=? AND deletedAt IS NULL),0), h.unit
        FROM pause_rules p JOIN tracked_apps t ON t.packageName=p.packageName
        LEFT JOIN habits h ON h.id=p.redirectHabitId AND h.archived=0
        WHERE p.packageName=?
      """.trimIndent(), arrayOf(day, target)).use { c ->
        if (!c.moveToFirst()) null else Rule(c.getString(0), c.getString(1), if (c.isNull(2)) null else c.getInt(2).coerceIn(1, 120), c.getInt(3) == 1 && !c.isNull(1), if (c.isNull(4)) null else c.getDouble(4), c.getString(5))
      }
    }
  }.getOrNull()

  private fun titleText(value: String, size: Float) { panel.addView(TextView(this).apply {
    text = value; textSize = size; gravity = Gravity.CENTER; setTextColor(Color.WHITE); setPadding(0, 16, 0, 16)
  }) }
  private fun button(label: String, action: () -> Unit) { panel.addView(Button(this).apply {
    text = label; setOnClickListener { action() }
  }, LinearLayout.LayoutParams(-1, -2)) }
  private fun message(value: String) { titleText(value, 16f); button("Close") { goHome() } }
  private fun goHome() { startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); finish() }
  @Deprecated("Deprecated in Android") override fun onBackPressed() { goHome() }
}
