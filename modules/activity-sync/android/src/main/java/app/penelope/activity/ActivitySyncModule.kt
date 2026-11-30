package app.penelope.activity

import androidx.health.connect.client.HealthConnectClient
import android.content.Intent
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.time.Instant

class ActivitySyncModule : Module() {
  private val requestCode = 4208
  private var pending: Promise? = null

  override fun definition() = ModuleDefinition {
    Name("PenelopeActivitySync")

    AsyncFunction("requestAccess") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject("NO_ACTIVITY", "Open Penelope to connect Health Connect.", null)
        return@AsyncFunction
      }
      if (HealthConnectClient.getSdkStatus(activity) != HealthConnectClient.SDK_AVAILABLE) {
        promise.reject("UNAVAILABLE", "Install or update Health Connect in Android settings.", null)
        return@AsyncFunction
      }
      if (pending != null) {
        promise.reject("BUSY", "Health Connect authorization is already open.", null)
        return@AsyncFunction
      }
      try {
        pending = promise
        activity.startActivityForResult(Intent(activity, ActivityPermission::class.java), requestCode)
      } catch (error: Exception) {
        pending = null
        promise.reject("AUTH_FAILED", "Could not open Health Connect permissions.", error)
      }
    }.runOnQueue(Queues.MAIN)

    OnActivityResult { _, result ->
      if (result.requestCode == requestCode) {
        val promise = pending
        pending = null
        promise?.resolve(null)
      }
    }

    AsyncFunction("readActivities") Coroutine { start: String, end: String ->
      val context = requireNotNull(appContext.reactContext)
      check(HealthConnectClient.getSdkStatus(context) == HealthConnectClient.SDK_AVAILABLE) {
        "Install or update Health Connect in Android settings."
      }
      val client = HealthConnectClient.getOrCreate(context)
      if (!client.permissionController.getGrantedPermissions().containsAll(activityReadPermissions)) {
        null
      } else {
        val activities = mutableListOf<Map<String, Any>>()
        var pageToken: String? = null
        do {
          val page = client.readRecords(ReadRecordsRequest(
            recordType = ExerciseSessionRecord::class,
            timeRangeFilter = TimeRangeFilter.between(Instant.parse(start), Instant.parse(end)),
            pageToken = pageToken
          ))
          for (session in page.records) {
            val kind = when (session.exerciseType) {
              ExerciseSessionRecord.EXERCISE_TYPE_RUNNING,
              ExerciseSessionRecord.EXERCISE_TYPE_RUNNING_TREADMILL -> "run"
              ExerciseSessionRecord.EXERCISE_TYPE_STRENGTH_TRAINING,
              ExerciseSessionRecord.EXERCISE_TYPE_WEIGHTLIFTING -> "strength"
              else -> continue
            }
            if (session.startTime >= session.endTime) continue
            val distance = if (kind == "run") {
              client.aggregate(AggregateRequest(
                metrics = setOf(DistanceRecord.DISTANCE_TOTAL),
                timeRangeFilter = TimeRangeFilter.between(session.startTime, session.endTime),
                dataOriginFilter = setOf(session.metadata.dataOrigin)
              ))[DistanceRecord.DISTANCE_TOTAL]?.inKilometers ?: continue
            } else 0.0
            if (!distance.isFinite() || (kind == "run" && distance <= 0.0)) continue
            activities.add(mapOf(
              "id" to session.metadata.id,
              "source" to session.metadata.dataOrigin.packageName,
              "kind" to kind,
              "start" to session.startTime.toString(),
              "end" to session.endTime.toString(),
              "distance" to distance
            ))
          }
          pageToken = page.pageToken
        } while (pageToken != null)
        activities
      }
    }
  }
}
