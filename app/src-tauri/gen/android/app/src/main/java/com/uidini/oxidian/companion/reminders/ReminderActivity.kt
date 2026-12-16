package com.uidini.oxidian.companion.reminders

import android.os.Build
import android.os.Bundle
import android.text.format.DateFormat
import android.view.WindowManager
import android.widget.Button
import android.widget.ImageButton
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import com.uidini.oxidian.companion.R
import com.uidini.oxidian.companion.core.Core
import java.time.Instant
import java.time.ZoneId

/**
 * The reminder screen (Samsung's picture): the title, "Today 19:24", "Starts in 10 mins",
 * Dismiss, and Snooze with − and + in 5-minute steps. Shown over the lock screen.
 *
 * → Back counts as Dismiss, so the reminder's notification (and its sound) goes with the screen.
 */
class ReminderActivity : ComponentActivity() {
    private var ring: Ring? = null
    private var snooze = 5

    /** @description Shows the screen for the reminder in the intent, over the lock screen. */
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Core.init(this)
        showOverLockScreen()
        val ring = Ring.from(intent.getStringExtra(Ring.EXTRA))
        if (ring == null) {
            finish()
            return
        }
        setContentView(R.layout.activity_reminder)
        findViewById<Button>(R.id.reminder_dismiss).setOnClickListener { dismiss() }
        findViewById<Button>(R.id.reminder_snooze).setOnClickListener {
            this.ring?.let { ReminderPlanner.snooze(this, it, snooze) }
            finish()
        }
        findViewById<ImageButton>(R.id.reminder_less).setOnClickListener { changeSnooze(-STEP) }
        findViewById<ImageButton>(R.id.reminder_more).setOnClickListener { changeSnooze(STEP) }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = dismiss()
        })
        bind(ring, savedInstanceState?.getInt("snooze"))
    }

    /**
     * @description Another reminder while this screen is up: it takes the screen over (the
     * earlier one stays in the notification shade with its own buttons).
     */
    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        Ring.from(intent.getStringExtra(Ring.EXTRA))?.let { bind(it, null) }
    }

    /** @description Shows one reminder: its title, when, and how soon; the snooze length starts from the prefs. */
    private fun bind(ring: Ring, keptSnooze: Int?) {
        this.ring = ring
        showing = java.lang.ref.WeakReference(this)
        snooze = keptSnooze ?: Core.prefs().snoozeMinutes.coerceIn(MIN_SNOOZE, MAX_SNOOZE)
        val is24 = when (Core.prefs().clock) {
            "24h" -> true
            "12h" -> false
            else -> DateFormat.is24HourFormat(this)
        }
        val now = Instant.now()
        val start = Instant.ofEpochMilli(ring.startsAt)
        findViewById<TextView>(R.id.reminder_title).text = ring.title.ifBlank { "Event" }
        findViewById<TextView>(R.id.reminder_when).text = whenText(start, ring.allDay, now, ZoneId.systemDefault(), is24)
        findViewById<TextView>(R.id.reminder_starts).text = if (ring.allDay) "" else startsInText(start, now)
        showSnooze()
    }

    /** @description Keeps the chosen snooze length across a rotation. */
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt("snooze", snooze)
    }

    /** @description Lets the screen show over the lock screen and wake the display; the normal screen timeout still applies. */
    private fun showOverLockScreen() {
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
        // → No FLAG_KEEP_SCREEN_ON: every reminder comes here now, and a phone left on a desk or in a pocket
        //   must go dark again on its normal timeout (battery, and touches that would Dismiss by accident).
    }

    /** @description Moves the snooze length by `delta` minutes, within 5 minutes to 2 hours. */
    private fun changeSnooze(delta: Int) {
        snooze = (snooze + delta).coerceIn(MIN_SNOOZE, MAX_SNOOZE)
        showSnooze()
    }

    /** @description Writes the snooze button's label and greys out − and + at the ends. */
    private fun showSnooze() {
        findViewById<Button>(R.id.reminder_snooze).text = "Snooze $snooze mins"
        findViewById<ImageButton>(R.id.reminder_less).isEnabled = snooze > MIN_SNOOZE
        findViewById<ImageButton>(R.id.reminder_more).isEnabled = snooze < MAX_SNOOZE
    }

    /** @description Dismisses the reminder (nothing is written to the note) and closes. */
    private fun dismiss() {
        ring?.let { ReminderPlanner.dismiss(this, it) }
        finish()
    }

    /** @description Forgets this screen once it is gone, so `closeFor` never reaches a dead one. */
    override fun onDestroy() {
        if (showing?.get() === this) showing = null
        super.onDestroy()
    }

    companion object {
        /** The screen that is up now, if any. */
        @Volatile
        private var showing: java.lang.ref.WeakReference<ReminderActivity>? = null

        /**
         * @description Closes the screen if it shows the reminder with this key: Snooze or Dismiss on the
         * notification in the shade must take the screen with it, or Back there would then Dismiss (and cancel
         * the snooze just set).
         * @param key - the reminder's `Ring.key`
         */
        fun closeFor(key: String) {
            val screen = showing?.get() ?: return
            screen.runOnUiThread { if (screen.ring?.key == key) screen.finish() }
        }

        private const val STEP = 5
        private const val MIN_SNOOZE = 5
        private const val MAX_SNOOZE = 120
    }
}
