package app.penelope.activity

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.ExerciseSessionRecord

internal val activityReadPermissions = setOf(
  HealthPermission.getReadPermission(ExerciseSessionRecord::class),
  HealthPermission.getReadPermission(DistanceRecord::class)
)

class ActivityPermission : ComponentActivity() {
  private val request = registerForActivityResult(
    PermissionController.createRequestPermissionResultContract()
  ) { finish() }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (savedInstanceState == null) request.launch(activityReadPermissions)
  }
}
