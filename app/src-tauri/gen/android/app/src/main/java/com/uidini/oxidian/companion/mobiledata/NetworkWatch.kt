package com.uidini.oxidian.companion.mobiledata

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.util.Log
import com.uidini.oxidian.companion.core.Core
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/*
	──────────────────────────────
	   Watching the network
	──────────────────────────────
	Two ways the app hears that the network changed, so `network.json` follows it:

	  1. While the process lives: a default-network callback (`registerDefaultNetworkCallback`). It hears every change
	     of the active network, roaming included, and writes only when the state differs (`MobileData.noteNetwork`).
	  2. While it doesn't: `registerNetworkCallback` with a PendingIntent to `NetworkChangeReceiver`, which Android
	     sends even to a killed process, waking it.

	→ KEY: what survives the process being killed is only (2), and only partly. Android sends such a PendingIntent
	  when a matching network becomes AVAILABLE, never on a change within one: so it wakes the app when an unmetered
	  network (Wi-Fi) comes, and when a mobile network comes up. Crossing a border on a mobile network that stays up,
	  or Wi-Fi dropping onto a mobile network that was already up, wakes nothing; the next app start, refresh or push
	  writes it then (and the plugin reads a copy older than 6 hours as unknown, applying the stricter limits).
	→ KEY: (2) is kept by Android across process death, but NOT across a reboot, a Force stop or an update; it is
	  registered again at every process start (`CompanionApp`, which also runs for the boot receiver). Registering the
	  same PendingIntent again replaces the earlier registration, so this never piles up requests.
	→ GOTCHA: the PendingIntent must be MUTABLE: Android adds the network to it as extras. It is explicit (this app's
	  own receiver), so nothing else can fill it in.
*/
object NetworkWatch {
    private const val TAG = "OxidianCompanion"

    /** The request codes of the two wake-up PendingIntents (unmetered, mobile). */
    private const val UNMETERED_CODE = 7101
    private const val MOBILE_CODE = 7102

    private val started = AtomicBoolean(false)

    /** Writes happen here, one at a time, off the callback's thread. */
    private val writer = Executors.newSingleThreadExecutor()

    /**
     * @description Starts both ways of hearing changes (once per process) and writes the state as it is now.
     * Never throws: a phone that refuses a callback is logged and the other triggers still write.
     */
    fun start(context: Context) {
        if (!started.compareAndSet(false, true)) return
        val app = context.applicationContext
        val manager = app.getSystemService(ConnectivityManager::class.java) ?: return
        try {
            manager.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) = seen(app, MobileData.stateOf(capabilities))

                override fun onLost(network: Network) = seen(app, MobileData.network(app))
            })
        } catch (e: RuntimeException) {
            // REPORT: Android refused the callback (too many requests); app starts, refreshes and pushes still write.
            Log.e(TAG, "[oxidian-companion] couldn't watch the network while the app runs", e)
        }
        registerWakeUps(app, manager)
    }

    /** @description A callback saw a state: written off its thread when it differs from the last one looked at. */
    private fun seen(context: Context, state: NetworkState?) {
        if (!MobileData.changedSinceLastLook(state)) return
        writer.execute {
            try {
                MobileData.noteNetwork(context, state)
            } catch (e: Exception) {
                // REPORT: a boundary (a callback); the next change or trigger writes it.
                Log.e(TAG, "[oxidian-companion] writing the network state after a change failed", e)
            }
        }
    }

    /** @description Registers the PendingIntent callbacks that wake the app (see the file note). */
    private fun registerWakeUps(context: Context, manager: ConnectivityManager) {
        val unmetered = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
            .build()
        val mobile = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .addTransportType(NetworkCapabilities.TRANSPORT_CELLULAR)
            .build()
        for ((code, request) in listOf(UNMETERED_CODE to unmetered, MOBILE_CODE to mobile)) {
            try {
                manager.registerNetworkCallback(request, wakeUp(context, code))
            } catch (e: RuntimeException) {
                // REPORT: no wake-up for this kind of network; the app-start, refresh and push triggers still write.
                Log.e(TAG, "[oxidian-companion] couldn't ask Android to wake the app on a network change", e)
            }
        }
    }

    /** @description The PendingIntent to `NetworkChangeReceiver` for one request. */
    private fun wakeUp(context: Context, code: Int): PendingIntent {
        val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        val intent = Intent(context, NetworkChangeReceiver::class.java).setAction(ACTION)
        return PendingIntent.getBroadcast(context, code, intent, mutable or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /** The wake-up broadcast's action. */
    const val ACTION = "com.uidini.oxidian.companion.NETWORK_CHANGED"
}

/** Woken by Android when a matching network becomes available (NetworkWatch.kt): writes the network state if it changed. */
class NetworkChangeReceiver : BroadcastReceiver() {
    /** @description Writes on a background thread, within the ~10 seconds a receiver gets (`goAsync`). */
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != NetworkWatch.ACTION) return
        val pending = goAsync()
        Thread {
            try {
                Core.init(context)
                MobileData.noteNetwork(context.applicationContext)
            } catch (e: Exception) {
                // REPORT: a boundary; the next wake-up or trigger writes it.
                Log.e("OxidianCompanion", "[oxidian-companion] writing the network state after a wake-up failed", e)
            } finally {
                pending.finish()
            }
        }.start()
    }
}
