package app.penelope.widgets

import android.app.Activity
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.ArrayAdapter
import android.widget.ListView
import android.widget.RemoteViews
import android.widget.Toast
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.text.DateFormat
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.Executors

private const val LOG = "app.penelope.widgets.LOG"
private const val UNDO = "app.penelope.widgets.UNDO"
private const val ID = AppWidgetManager.EXTRA_APPWIDGET_ID
private val worker = Executors.newSingleThreadExecutor()
private val zone = TimeZone.getTimeZone("Asia/Jakarta")
private data class Habit(val id: String, val title: String, val unit: String, val quick: Double, val archived: Boolean)

private fun prefs(context: Context) = context.getSharedPreferences("penelope_widgets", Context.MODE_PRIVATE)
private fun formatDate(pattern: String): DateFormat =
  SimpleDateFormat(pattern, Locale.US).apply { timeZone = zone }
private fun day(date: Date = Date()) = formatDate("yyyy-MM-dd").format(date)
private fun stamp(date: Date) = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
  timeZone = TimeZone.getTimeZone("UTC")
}.format(date)
private fun amount(value: Double) = NumberFormat.getNumberInstance().apply { maximumFractionDigits = 2 }.format(value)

private fun openDatabase(context: Context, flags: Int = SQLiteDatabase.OPEN_READONLY): SQLiteDatabase =
  SQLiteDatabase.openDatabase(File(context.filesDir, "SQLite/penelope.db").path, null, flags)

private fun habits(db: SQLiteDatabase): List<Habit> =
  db.rawQuery("SELECT id, title, unit, quick, archived FROM habits ORDER BY rowid", null).use { cursor ->
    buildList {
      while (cursor.moveToNext()) {
        add(Habit(cursor.getString(0), cursor.getString(1), cursor.getString(2), cursor.getDouble(3), cursor.getInt(4) != 0))
      }
    }
  }

private fun history(db: SQLiteDatabase, habit: String): Map<String, Double> =
  db.rawQuery(
    """
      SELECT day, SUM(amount) FROM entries WHERE habitId = ? AND deletedAt IS NULL GROUP BY day
      UNION ALL SELECT daily_usage.day, minutes
      FROM daily_usage JOIN settings ON settings.key = 'usage.habit'
      WHERE settings.value = ? AND NOT EXISTS (
        SELECT 1 FROM entries WHERE entries.habitId = settings.value
          AND entries.day = daily_usage.day AND entries.deletedAt IS NULL
      )
    """.trimIndent(), arrayOf(habit, habit)
  ).use { cursor ->
    buildMap { while (cursor.moveToNext()) put(cursor.getString(0), cursor.getDouble(1)) }
  }

private fun appIntent(context: Context, id: Int, habit: String? = null): PendingIntent? {
  val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
  if (habit != null) launch.data = Uri.parse("penelope://history").buildUpon().appendQueryParameter("habit", habit).build()
  return PendingIntent.getActivity(context, id, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
}

private fun widgetIntent(context: Context, id: Int, action: String) = PendingIntent.getBroadcast(
  context, id, Intent(context, QuickLogWidget::class.java).setAction(action).putExtra(ID, id),
  PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
)

private fun drawGrid(history: Map<String, Double>): Bitmap {
  val bitmap = Bitmap.createBitmap(160, 140, Bitmap.Config.ARGB_8888)
  val canvas = Canvas(bitmap)
  val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  val date = Calendar.getInstance(zone)
  val mondayOffset = (date.get(Calendar.DAY_OF_WEEK) + 5) % 7
  date.add(Calendar.DATE, -mondayOffset - 49)
  val current = day()
  repeat(56) { index ->
    val key = day(date.time)
    paint.color = Color.parseColor(when {
      key > current -> "#121212"
      !history.containsKey(key) -> "#49454F"
      history[key] == 0.0 -> "#756098"
      else -> "#D0BCFF"
    })
    val x = (index / 7) * 20f + 2f
    val y = (index % 7) * 20f + 2f
    canvas.drawRoundRect(x, y, x + 16f, y + 16f, 3f, 3f, paint)
    date.add(Calendar.DATE, 1)
  }
  return bitmap
}

private fun update(context: Context, id: Int, heatmap: Boolean, error: String? = null) {
  val preferences = prefs(context)
  val selected = preferences.getString("habit.$id", null)
  val views = RemoteViews(context.packageName, if (heatmap) R.layout.heatmap_widget else R.layout.quick_log_widget)
  val data = runCatching {
    openDatabase(context).use { db ->
      val habit = habits(db).find { it.id == selected && (heatmap || !it.archived) }
      habit?.let { it to history(db, it.id) }
    }
  }.getOrNull()
  val habit = data?.first
  val values = data?.second.orEmpty()
  val total = values[day()]
  views.setTextViewText(R.id.title, habit?.title ?: "Penelope")
  views.setTextViewText(R.id.subtitle, error ?: when {
    habit == null -> "Choose a habit in widget settings"
    total == null -> "No record today"
    else -> "${amount(total)} ${habit.unit} today"
  })
  if (heatmap) {
    views.setImageViewBitmap(R.id.grid, drawGrid(values))
    views.setOnClickPendingIntent(R.id.heatmap, appIntent(context, id, habit?.id))
  } else {
    views.setTextViewText(R.id.log, habit?.let { "+ ${amount(it.quick)} ${it.unit}" } ?: "Open Penelope")
    views.setOnClickPendingIntent(R.id.log, if (habit == null) appIntent(context, id) else widgetIntent(context, id, LOG))
    views.setTextViewText(R.id.undo, "Undo")
    views.setViewVisibility(R.id.undo, if (habit != null && preferences.contains("undo.$id")) View.VISIBLE else View.GONE)
    views.setOnClickPendingIntent(R.id.undo, widgetIntent(context, id, UNDO))
  }
  AppWidgetManager.getInstance(context).updateAppWidget(id, views)
}

private fun refresh(context: Context) {
  val manager = AppWidgetManager.getInstance(context)
  for (id in manager.getAppWidgetIds(ComponentName(context, QuickLogWidget::class.java))) update(context, id, false)
  for (id in manager.getAppWidgetIds(ComponentName(context, HeatmapWidget::class.java))) update(context, id, true)
}

abstract class PenelopeWidget(private val heatmap: Boolean) : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    for (id in ids) update(context, id, heatmap)
  }

  override fun onDeleted(context: Context, ids: IntArray) {
    val editor = prefs(context).edit()
    for (id in ids) editor.remove("habit.$id").remove("undo.$id")
    editor.apply()
  }
}

class HeatmapWidget : PenelopeWidget(true)
class QuickLogWidget : PenelopeWidget(false) {
  override fun onReceive(context: Context, intent: Intent) {
    val action = intent.action
    if (action != LOG && action != UNDO) {
      super.onReceive(context, intent)
      return
    }
    val id = intent.getIntExtra(ID, AppWidgetManager.INVALID_APPWIDGET_ID)
    val result = goAsync()
    worker.execute {
      try {
        val preferences = prefs(context)
        if (action == LOG) {
          val habit = preferences.getString("habit.$id", null) ?: return@execute
          val entry = UUID.randomUUID().toString()
          val now = Date()
          openDatabase(context, SQLiteDatabase.OPEN_READWRITE).use { db ->
            db.compileStatement(
              """
                INSERT INTO entries (id, habitId, amount, day, occurredAt)
                SELECT ?, id, quick, ?, ? FROM habits WHERE id = ? AND archived = 0
              """.trimIndent()
            ).use { sql ->
              sql.bindString(1, entry)
              sql.bindString(2, day(now))
              sql.bindString(3, stamp(now))
              sql.bindString(4, habit)
              check(sql.executeInsert() != -1L)
            }
          }
          preferences.edit().putString("undo.$id", entry).apply()
        } else {
          val entry = preferences.getString("undo.$id", null) ?: return@execute
          openDatabase(context, SQLiteDatabase.OPEN_READWRITE).use { db ->
            db.execSQL("UPDATE entries SET deletedAt = ? WHERE id = ? AND deletedAt IS NULL", arrayOf(stamp(Date()), entry))
          }
          preferences.edit().remove("undo.$id").apply()
        }
        refresh(context)
      } catch (_: Exception) {
        update(context, id, false, "Could not save. Try again.")
      } finally {
        result.finish()
      }
    }
  }
}

class WidgetConfigActivity : Activity() {
  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    setResult(RESULT_CANCELED)
    val id = intent.getIntExtra(ID, AppWidgetManager.INVALID_APPWIDGET_ID)
    val provider = AppWidgetManager.getInstance(this).getAppWidgetInfo(id)?.provider
    if (provider == null || provider.packageName != packageName) {
      finish()
      return
    }
    val heatmap = provider.className == HeatmapWidget::class.java.name
    val options = runCatching { openDatabase(this).use(::habits) }.getOrDefault(emptyList())
      .filter { heatmap || !it.archived }
    if (options.isEmpty()) {
      Toast.makeText(this, "Open Penelope and add a habit first.", Toast.LENGTH_LONG).show()
      finish()
      return
    }
    title = "Choose a habit"
    setContentView(ListView(this).apply {
      adapter = ArrayAdapter(this@WidgetConfigActivity, android.R.layout.simple_list_item_1, options.map { it.title })
      setOnItemClickListener { _, _, position, _ ->
        prefs(this@WidgetConfigActivity).edit().putString("habit.$id", options[position].id).remove("undo.$id").apply()
        update(this@WidgetConfigActivity, id, heatmap)
        setResult(RESULT_OK, Intent().putExtra(ID, id))
        finish()
      }
    })
  }
}

class WidgetModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PenelopeWidgets")
    AsyncFunction("refresh") {
      appContext.reactContext?.let(::refresh)
    }
  }
}
