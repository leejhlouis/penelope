package app.penelope.activity

import android.app.Activity
import android.os.Bundle
import android.widget.TextView

class ActivityPrivacy : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setTitle(R.string.penelope_activity_access_title)
    setContentView(TextView(this).apply {
      val padding = (24 * resources.displayMetrics.density).toInt()
      setPadding(padding, padding, padding, padding)
      textSize = 18f
      setText(R.string.penelope_activity_access_description)
    })
  }
}
