package com.uidini.oxidian.companion

import android.app.Application
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.StepUpKey
import com.uidini.oxidian.companion.mobiledata.MobileData
import com.uidini.oxidian.companion.mobiledata.NetworkWatch
import com.uidini.oxidian.companion.vault.guard.OxidianGuard
import com.uidini.oxidian.companion.vault.install.InstallJobs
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
 * copy, the notification channels, Firebase and the 15-minute refresh, and the step-up key registered when it isn't yet.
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
        // A phone paired before step-up keys registers one now, without waiting for its first link (StepUpKey.kt).
        if (Core.pairing() != null) scope.launch(Dispatchers.IO) { StepUpKey.registerQuietly() }
        // An install whose job Android dropped (a Force stop): scheduled again where Android allows it from here.
        if (Core.pairing() != null) scope.launch(Dispatchers.IO) { InstallJobs.resumeStranded(this@CompanionApp, inFront = false) }
        // The vault folders' mobile-data files: brought up to date now, and the network file kept current while the
        // process lives and, partly, after it is killed (mobiledata/NetworkWatch.kt).
        scope.launch(Dispatchers.IO) {
            MobileData.refreshQuietly(this@CompanionApp)
            NetworkWatch.start(this@CompanionApp)
            OxidianGuard.check(this@CompanionApp)
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
}
