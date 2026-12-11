package com.uidini.oxidian.companion

import android.app.Application
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.push.Push
import com.uidini.oxidian.companion.reminders.Notifier
import com.uidini.oxidian.companion.work.Background
import com.uidini.oxidian.companion.widgets.Widgets
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Starts the native side for every entry point (the app, a widget, an alarm, a push, a boot): the local
 * copy, the notification channels, Firebase and the 15-minute refresh.
 */
class CompanionApp : Application() {
    /** @description Sets everything up before any component runs. */
    override fun onCreate() {
        super.onCreate()
        Core.init(this)
        Notifier.createChannels(this)
        Push.init(this)
        if (Core.pairing() != null) Background.ensurePeriodic(this)
        scope.launch { Widgets.publishPreviews(this@CompanionApp) }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
}
