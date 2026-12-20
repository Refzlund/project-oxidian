package com.uidini.oxidian.companion.mobiledata

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.util.Log
import com.uidini.oxidian.companion.core.Core
import org.json.JSONObject

/*
	──────────────────────────────
	   Mobile-data limits, at run time
	──────────────────────────────
	The settings kept in the app's Store and in every vault folder it can write (VaultFiles.kt), and the network file
	written there when the phone's network changes. What is decided is pure (MobileDataSettings.kt, NetworkState.kt);
	this does the reading and writing.

	→ KEY: one lock around every read-merge-write, so the network callback, the refresh worker, a push and the screen
	  never interleave writes into the same files.
	→ KEY: reading merges: the newest `changedAt` of the Store and each folder's file wins, is kept in the Store, and
	  is written into every folder holding an older copy (`current`). So a change made in Obsidian shows here, and
	  reaches the other folder too.
	→ A folder that can't be read or written is skipped and logged, and tried again at the next trigger (app start,
	  refresh, push, network change): one lost permission never stops the others.
*/
object MobileData {
    private const val TAG = "OxidianCompanion"

    /** The `Store` file holding the settings (the contract's file, as written). */
    const val STORE = "mobile-data"

    /** The `Store` file recording what network state was written where (`NetworkWrites`). */
    const val NETWORK_STORE = "network"

    private val lock = Any()

    /** The network last looked at in this process, so a capability callback that changes nothing costs no I/O. */
    @Volatile
    private var lastSeen: NetworkState? = null

    /** @description The Store's copy alone (no vault I/O): for deciding the refresh worker's network quickly. */
    fun stored(): MobileDataSettings = MobileDataSettings.parse(Core.store.readJson(STORE)) ?: MobileDataSettings.DEFAULTS

    /**
     * @description The settings as they are now: the newest of the Store's and the writable folders' copies, kept in
     * the Store and spread to every folder with an older copy (see the file note).
     */
    fun current(context: Context): MobileDataSettings = synchronized(lock) {
        val folders = VaultFiles.writable(context)
        val copies = folders.associateWith { folder -> readFolder(context, folder) }
        val store = MobileDataSettings.parse(Core.store.readJson(STORE))
        val newest = copies.values.filterNotNull().fold(store ?: MobileDataSettings.DEFAULTS, ::newer)
        if (newest.changedAt > (store?.changedAt ?: 0)) adopt(newest)
        // Defaults nobody set are not written: the plugin reads a missing file as the same defaults.
        if (newest.changedAt > 0) {
            for ((folder, copy) in copies) if (copy == null || copy.changedAt < newest.changedAt) writeFolder(context, folder, newest)
        }
        newest
    }

    /**
     * @description The person changed the settings here: stamped, kept, and written into every writable folder.
     * @returns the settings as kept
     */
    fun set(context: Context, home: Limits, roaming: Limits): MobileDataSettings = synchronized(lock) {
        val next = changed(current(context), home, roaming, System.currentTimeMillis())
        adopt(next)
        for (folder in VaultFiles.writable(context)) writeFolder(context, folder, next)
        next
    }

    /**
     * @description Keeps a copy in the Store. Only the vault's file transfers follow these limits: the app's own
     * refreshes stay exempt, roaming included (work/Background.kt).
     */
    private fun adopt(settings: MobileDataSettings) {
        Core.store.writeJson(STORE, settings.toJson())
    }

    /** @description One folder's copy; null when it has none, it isn't readable as this format, or the folder can't be read. */
    private fun readFolder(context: Context, folder: VaultFolder): MobileDataSettings? = try {
        MobileDataSettings.parseText(VaultFiles.read(context, folder, MOBILE_DATA_FILE))
    } catch (e: Exception) {
        // RECOVER: read as no copy there (a lost permission, a folder gone); the others decide, and the next look tries again.
        Log.w(TAG, "[oxidian-companion] couldn't read the mobile-data settings in a vault folder", e)
        null
    }

    /** @description Writes one folder's copy; a failure is logged and the next trigger tries again. */
    private fun writeFolder(context: Context, folder: VaultFolder, settings: MobileDataSettings) {
        try {
            VaultFiles.write(context, folder, MOBILE_DATA_FILE, settings.toJson().toString(1))
        } catch (e: Exception) {
            // REPORT: that folder keeps its older copy until the next trigger; the plugin there uses it meanwhile.
            Log.e(TAG, "[oxidian-companion] couldn't write the mobile-data settings into a vault folder", e)
        }
    }

    /**
     * @description The active network's state now; null when there is none.
     * → KEY: roaming is read from the capabilities, not TelephonyManager: it is the active network's, and a phone on
     *   Wi-Fi abroad is not roaming for the vault.
     */
    fun network(context: Context): NetworkState? {
        val manager = context.getSystemService(ConnectivityManager::class.java) ?: return null
        val capabilities = manager.activeNetwork?.let(manager::getNetworkCapabilities)
        return stateOf(capabilities)
    }

    /** @description A network's state from its capabilities; null for none. */
    fun stateOf(capabilities: NetworkCapabilities?): NetworkState? = NetworkState.of(
        capabilities != null,
        capabilities?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) == true,
        capabilities?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_ROAMING) == true,
    )

    /**
     * @description Writes the network file into the folders that need it (`foldersToWrite`): on a changed state, a
     * folder new or long unwritten. Costs no vault I/O otherwise.
     * @param state - the state to write; the active network's when not given
     */
    fun noteNetwork(context: Context, state: NetworkState? = network(context)) {
        state ?: return
        lastSeen = state
        synchronized(lock) {
            val written = NetworkWrites.fromStored(Core.store.readJson(NETWORK_STORE))
            val now = System.currentTimeMillis()
            val folders = VaultFiles.writable(context)
            val due = foldersToWrite(now, state, written, folders.map { it.key }).toSet()
            if (due.isEmpty() && written.state == state) return
            val text = state.toJson(now).toString(1)
            val wrote = folders.filter { it.key in due }.mapNotNull { folder ->
                try {
                    VaultFiles.write(context, folder, NETWORK_FILE, text)
                    folder.key
                } catch (e: Exception) {
                    // REPORT: that folder keeps its older copy (the plugin reads it as stale after 6 hours); the next trigger tries again.
                    Log.e(TAG, "[oxidian-companion] couldn't write the network state into a vault folder", e)
                    null
                }
            }
            Core.store.writeJson(NETWORK_STORE, afterWrites(written, state, now, wrote, folders.map { it.key }).toStored())
        }
    }

    /** @description `noteNetwork` at a boundary (a push): never throws; it logs, and the next trigger tries again. */
    fun noteNetworkQuietly(context: Context) {
        try {
            noteNetwork(context)
        } catch (e: Exception) {
            // REPORT: a boundary; the network file stays as it was until the next trigger.
            Log.e(TAG, "[oxidian-companion] writing the network state failed", e)
        }
    }

    /** @description Whether a callback's state differs from the last one looked at here (a capability callback fires on signal changes too). */
    fun changedSinceLastLook(state: NetworkState?): Boolean = state != null && state != lastSeen

    /**
     * @description Brings everything up to date at a boundary (app start, the refresh worker, a push): the settings
     * merged and spread, and the network file. Never throws: it logs, and the next trigger tries again.
     */
    fun refreshQuietly(context: Context) {
        try {
            current(context)
            noteNetwork(context)
        } catch (e: Exception) {
            // REPORT: a boundary; the mobile-data files stay as they were until the next trigger.
            Log.e(TAG, "[oxidian-companion] bringing the mobile-data files up to date failed", e)
        }
    }

    /** @description The screen's view: the settings and the network now (contract `MobileDataView`). */
    fun json(context: Context): JSONObject {
        val settings = current(context)
        return JSONObject()
            .put("settings", JSONObject().put("changedAt", settings.changedAt).put("home", settings.home.toJson()).put("roaming", settings.roaming.toJson()))
            .put("network", network(context)?.word() ?: "offline")
            .put("folders", VaultFiles.writable(context).size)
    }
}
