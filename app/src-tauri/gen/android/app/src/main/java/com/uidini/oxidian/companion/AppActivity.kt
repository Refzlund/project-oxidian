package com.uidini.oxidian.companion

import android.content.Intent
import android.os.Bundle
import android.view.View
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.uidini.oxidian.companion.core.LaunchInbox
import com.uidini.oxidian.companion.widgets.Widgets

/**
 * The app's one screen: the Tauri webview with the SvelteKit app.
 *
 * → A widget or notification tap arrives here with a Launch extra, and a join link (`oxidian://join?…`, the
 *   manifest's VIEW filter) as the intent's address. A cold start keeps it for `takeLaunch`; one while the app
 *   is open reaches the plugin's `onNewIntent`, which sends it as a `launch` event.
 */
class AppActivity : TauriActivity() {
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
    // Back with no page to go back to sends the app to the background instead of closing it.
    // → GOTCHA: closing the activity ends the whole process (Tauri's runtime exits with it), and with it any widget
    //   redraw still running: Glance draws in background work, which Android runs again only when it chooses
    //   (a second on an emulator, far longer on a phone saving battery). So a widget's new settings, or a fetch the
    //   app had just started, showed late after leaving with Back (0.1.3: the process died within a second).
    // → GOTCHA: a callback, not an onBackPressed override: with predictive back (targeting Android 16) the system
    //   never calls onBackPressed. Tauri's own back callback (its AppPlugin, registered after onCreate, so it wins)
    //   takes Back while the webview has a page to go back to or the page listens for Back (onBackButtonPress, as
    //   the QR scan does), and is switched off otherwise, which lets Back reach this one.
    // → NOTE: as this one is always on, Back from the first page doesn't show Android's back-to-home preview.
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        moveTaskToBack(true)
      }
    })
  }

  /**
   * @description Leaving the screen: the widgets are drawn again once the home screen is back (see `Widgets`), and
   * the launcher icon follows the supporter look (`LauncherIcon`, which must not switch while the app is in front).
   */
  override fun onStop() {
    super.onStop()
    // A rotation stops the activity too, but the app never left the screen.
    if (isChangingConfigurations) return
    Widgets.redrawAfterLeaving(this)
    LauncherIcon.applySoon(this)
  }

  /** @description Makes `getIntent()` the latest tap's intent, then lets the plugins see it. */
  override fun onNewIntent(intent: Intent) {
    setIntent(intent)
    super.onNewIntent(intent)
  }
}
