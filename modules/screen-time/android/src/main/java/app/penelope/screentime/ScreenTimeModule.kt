package app.penelope.screentime

import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.os.Process
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ScreenTimeModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext)

  @Suppress("DEPRECATION")
  private fun hasAccess(): Boolean {
    val ops = requireNotNull(context.getSystemService(AppOpsManager::class.java))
    return ops.checkOpNoThrow(
      AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.packageName
    ) == AppOpsManager.MODE_ALLOWED
  }

  override fun definition() = ModuleDefinition {
    Name("PenelopeScreenTime")

    AsyncFunction("hasAccess") { hasAccess() }

    AsyncFunction("openAccessSettings") {
      context.startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    AsyncFunction("openPauseSettings") {
      context.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    AsyncFunction("getInterventionMode") {
      context.getSharedPreferences("intervention", Context.MODE_PRIVATE).getString("mode", "accessibility") ?: "accessibility"
    }

    AsyncFunction("setInterventionMode") { mode: String ->
      require(mode == "accessibility" || mode == "routine")
      check(context.getSharedPreferences("intervention", Context.MODE_PRIVATE).edit().putString("mode", mode).commit())
    }

    AsyncFunction("testRoutinePause") { packageName: String ->
      context.startActivity(Intent(context, RoutinePauseActivity::class.java)
        .putExtra("test_package", packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    AsyncFunction("clearRoutineSession") { packageName: String ->
      context.getSharedPreferences("routine_sessions", Context.MODE_PRIVATE).edit()
        .remove(packageName).remove("earned:$packageName").apply()
    }

    AsyncFunction("openApp") { packageName: String ->
      val intent = requireNotNull(context.packageManager.getLaunchIntentForPackage(packageName)) { "App is unavailable" }
      context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    AsyncFunction("listApps") {
      val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
      val manager = context.packageManager
      manager.queryIntentActivities(intent, 0)
        .filter { it.activityInfo.packageName != context.packageName }
        .distinctBy { it.activityInfo.packageName }
        .map { mapOf("packageName" to it.activityInfo.packageName, "label" to it.loadLabel(manager).toString()) }
        .sortedBy { it["label"]?.lowercase() }
    }

    AsyncFunction("readEvents") { from: Double, to: Double, packages: List<String> ->
      check(hasAccess()) { "Usage access is disabled" }
      require(from >= 0 && to > from) { "Invalid usage interval" }
      val selected = packages.toHashSet()
      val service = requireNotNull(context.getSystemService(UsageStatsManager::class.java))
      val events = checkNotNull(service.queryEvents(from.toLong(), to.toLong())) {
        "Usage data is unavailable while the device is locked"
      }
      val event = UsageEvents.Event()
      val result = mutableListOf<Map<String, Any>>()
      while (events.hasNextEvent()) {
        events.getNextEvent(event)
        val kind = when (event.eventType) {
          UsageEvents.Event.ACTIVITY_RESUMED -> "resume"
          UsageEvents.Event.ACTIVITY_PAUSED, UsageEvents.Event.ACTIVITY_STOPPED -> "pause"
          UsageEvents.Event.SCREEN_NON_INTERACTIVE, UsageEvents.Event.DEVICE_SHUTDOWN -> "end"
          else -> continue
        }
        if (kind != "end" && event.packageName !in selected) continue
        result.add(mapOf(
          "kind" to kind, "at" to event.timeStamp,
          "packageName" to (event.packageName ?: ""), "activity" to (event.className ?: "")
        ))
      }
      result
    }
  }
}
