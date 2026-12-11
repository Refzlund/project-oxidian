package com.uidini.oxidian.companion

import android.content.Intent
import android.os.Bundle
import android.view.View
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.uidini.oxidian.companion.core.LaunchInbox

/**
 * The app's one screen: the Tauri webview with the SvelteKit app.
 *
 * → A widget or notification tap arrives here with a Launch extra. A cold start keeps it for `takeLaunch`;
 *   a tap while the app is open reaches the plugin's `onNewIntent`, which sends it as a `launch` event.
 */
class MainActivity : TauriActivity() {
  /** @description Keeps the Launch the app was opened with, before the webview exists to ask for it. */
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // → GOTCHA: Android 15+ draws the app under the system bars, but the WebView reports
    //   env(safe-area-inset-*) as 0 (measured on Chrome 133), so bottom controls sat under the gesture
    //   bar and the keyboard covered the focused field. Pad the WebView's parent by the bars and the
    //   keyboard instead; the pages' own safe-area padding then stays 0 and nothing is counted twice.
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }
    // Not again after a rotation or a process restore: that intent's Launch was already handled.
    if (savedInstanceState == null) LaunchInbox.offer(intent)
  }

  /** @description Makes `getIntent()` the latest tap's intent, then lets the plugins see it. */
  override fun onNewIntent(intent: Intent) {
    setIntent(intent)
    super.onNewIntent(intent)
  }
}
