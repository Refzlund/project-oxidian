package com.uidini.oxidian.companion.push

import android.content.Context
import android.util.Log
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.uidini.oxidian.companion.BuildConfig
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.mobiledata.MobileData
import com.uidini.oxidian.companion.core.Store
import com.uidini.oxidian.companion.core.long
import com.uidini.oxidian.companion.work.Background
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import org.json.JSONObject

/*
	──────────────────────────────
	   Wake-ups from the server
	──────────────────────────────
	The server (through the Oxidian push relay) sends an empty urgent push when a subscribed note changes;
	the app then fetches. Firebase is set up from build settings instead of google-services.json, so the
	repository holds no project config; a build without them has no push and relies on the 15-minute fetch.

	→ GOTCHA: Google may deliver an urgent push at normal priority when the app's pushes rarely lead to
	  a visible notification. `delayed` reports that (from `originalPriority` vs `priority`), so settings
	  can warn that widgets and late-added reminders may lag.
*/
object Push {
    private const val TAG = "OxidianCompanion"
    /** How long one deprioritised push keeps the warning up. */
    private const val DELAYED_WINDOW_MS = 24 * 3_600_000L

    @Volatile
    private var initialised: Boolean? = null

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** @description Whether this build was given a Firebase config. */
    private fun configured(): Boolean =
        BuildConfig.FCM_PROJECT_ID.isNotEmpty() && BuildConfig.FCM_APP_ID.isNotEmpty() && BuildConfig.FCM_API_KEY.isNotEmpty() && BuildConfig.FCM_SENDER_ID.isNotEmpty()

    /**
     * @description Starts Firebase from the build's config; does nothing without one. Called by the
     * Application before anything else touches Firebase.
     * @returns whether Firebase is running
     */
    fun init(context: Context): Boolean {
        initialised?.let { return it }
        val ok = configured() && try {
            if (FirebaseApp.getApps(context).isEmpty()) {
                val options = FirebaseOptions.Builder()
                    .setProjectId(BuildConfig.FCM_PROJECT_ID)
                    .setApplicationId(BuildConfig.FCM_APP_ID)
                    .setApiKey(BuildConfig.FCM_API_KEY)
                    .setGcmSenderId(BuildConfig.FCM_SENDER_ID)
                    .build()
                FirebaseApp.initializeApp(context, options)
            }
            true
        } catch (e: IllegalStateException) {
            // RECOVER: a malformed config; the app runs on the 15-minute fetch and the status says push isn't available.
            Log.e(TAG, "[oxidian-companion] Firebase couldn't start from this build's config", e)
            false
        }
        initialised = ok
        return ok
    }

    /** @description Whether pushes can work: a Firebase config and Google Play services on the phone. */
    fun available(context: Context): Boolean =
        init(context) && GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS

    /** @description Whether a push was recently delivered later than sent (Google lowered its priority). */
    fun delayed(state: JSONObject): Boolean {
        val at = state.long("pushDelayedAt") ?: return false
        return System.currentTimeMillis() - at < DELAYED_WINDOW_MS
    }

    /**
     * @description Gets the push token and sends it to the server (in the background); nothing without push.
     */
    fun register(context: Context) {
        if (!available(context)) return
        scope.launch {
            try {
                // → NOTE: firebase-messaging 25 marks the token API deprecated without a replacement in this
                //   version; it is still how a registration token is obtained. Revisit on the next major.
                @Suppress("DEPRECATION")
                val token = FirebaseMessaging.getInstance().token.await()
                Core.sendPushToken(token)
            } catch (e: Exception) {
                // REPORT: no token now (Play services busy, no network); onNewToken or the next start tries again.
                Log.w(TAG, "[oxidian-companion] couldn't get a push token", e)
            }
        }
    }

    /**
     * @description Records one push's priorities.
     * @param original - the priority the server asked for
     * @param delivered - the priority Google delivered it at
     */
    fun recordDelivery(original: Int, delivered: Int) {
        if (original == RemoteMessage.PRIORITY_HIGH && delivered != RemoteMessage.PRIORITY_HIGH) {
            Core.store.update(Store.STATE) { it.put("pushDelayedAt", System.currentTimeMillis()) }
            Core.statusChanged()
        }
    }
}

/** Receives the server's wake-up pushes and new push tokens. */
class PushService : FirebaseMessagingService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** @description A new token: send it to the server. */
    @Deprecated("Firebase marks the token callback deprecated (see Push.register); still the only token signal.")
    override fun onNewToken(token: String) {
        Core.init(applicationContext)
        scope.launch {
            try {
                Core.sendPushToken(token)
            } catch (e: Exception) {
                // REPORT: a local fault; the token is sent again with the next refresh.
                Log.e("OxidianCompanion", "[oxidian-companion] sending a new push token failed", e)
            }
        }
    }

    /**
     * @description A wake-up: fetch at once, and note whether Google delayed it. Android keeps the app awake while
     * this call runs (about 10 seconds; 20 for an urgent push), so fetching now skips WorkManager's scheduling.
     * The fetch runs on its own and this waits for it at most `WAIT_MS`: its network calls block, so a timeout
     * can't stop them, only stop waiting. A fetch that fails, or isn't done by then, is also handed to WorkManager
     * (which waits for the running one, and retries if Android stops the app first).
     */
    override fun onMessageReceived(message: RemoteMessage) {
        val received = System.currentTimeMillis()
        Core.init(applicationContext)
        Push.recordDelivery(message.originalPriority, message.priority)
        val fetched = FetchWait.within(scope, WAIT_MS, onError = { e ->
            // REPORT: a fault outside refreshNow's own handling; WorkManager tries again (below).
            Log.e("OxidianCompanion", "[oxidian-companion] the push fetch failed", e)
        }) { Core.refreshNow() }
        // Where the time went, for Settings: the relay's send time (`sent`) to now.
        val timing = WakeTiming.record(message.data["sent"]?.toLongOrNull(), received, System.currentTimeMillis(), fetched)
        Core.store.update(Store.STATE) { it.put("lastWake", timing) }
        Core.statusChanged()
        // The network file after a push (no vault I/O unless it changed).
        MobileData.noteNetworkQuietly(applicationContext)
        if (!fetched) Background.refreshSoon(applicationContext, expedited = true)
    }

    private companion object {
        /** How long the push waits for its fetch, inside the ~10 seconds Android gives it. */
        const val WAIT_MS = 8_000L
    }
}
