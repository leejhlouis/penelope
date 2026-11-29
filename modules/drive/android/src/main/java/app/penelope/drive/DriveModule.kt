package app.penelope.drive

import android.app.Activity
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.Scope
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class DriveModule : Module() {
  private val requestCode = 4207
  private var pending: Promise? = null

  override fun definition() = ModuleDefinition {
    Name("PenelopeDrive")

    AsyncFunction("authorize") { interactive: Boolean, promise: Promise ->
      val activity = appContext.currentActivity
      val context = appContext.reactContext
      if (context == null || (interactive && activity == null)) {
        promise.reject("NO_ACTIVITY", "Open Penelope before connecting Drive", null)
        return@AsyncFunction
      }
      if (pending != null) {
        promise.reject("AUTH_BUSY", "Drive authorization is already running", null)
        return@AsyncFunction
      }
      pending = promise
      val request = AuthorizationRequest.builder()
        .setRequestedScopes(listOf(Scope("https://www.googleapis.com/auth/drive.appdata")))
        .build()
      Identity.getAuthorizationClient(context).authorize(request)
        .addOnSuccessListener { result ->
          val resolution = result.pendingIntent
          if (!result.hasResolution() || resolution == null) {
            finish(result)
          } else if (!interactive || activity == null) {
            fail("CONNECT_REQUIRED", "Connect Google Drive to continue")
          } else {
            try {
              activity.startIntentSenderForResult(resolution.intentSender, requestCode, null, 0, 0, 0)
            } catch (error: Exception) {
              fail("AUTH_FAILED", "Could not open Google authorization", error)
            }
          }
        }
        .addOnFailureListener { error -> fail("AUTH_FAILED", "Google authorization failed", error) }
    }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)

    OnActivityResult { activity, result ->
      if (result.requestCode == requestCode && pending != null) {
        if (result.resultCode != Activity.RESULT_OK) {
          fail("AUTH_CANCELLED", "Google authorization was cancelled")
        } else {
          try {
            finish(Identity.getAuthorizationClient(activity).getAuthorizationResultFromIntent(result.data))
          } catch (error: Exception) {
            fail("AUTH_FAILED", "Google authorization failed", error)
          }
        }
      }
    }
  }

  private fun finish(result: AuthorizationResult) {
    val promise = pending ?: return
    pending = null
    val token = result.accessToken
    if (token.isNullOrBlank()) promise.reject("NO_TOKEN", "Google did not return Drive access", null)
    else promise.resolve(token)
  }

  private fun fail(code: String, message: String, error: Throwable? = null) {
    val promise = pending ?: return
    pending = null
    promise.reject(code, message, error)
  }
}
