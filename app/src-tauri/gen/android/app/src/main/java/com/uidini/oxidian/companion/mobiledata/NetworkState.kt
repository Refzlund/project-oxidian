package com.uidini.oxidian.companion.mobiledata

import org.json.JSONObject

/*
	──────────────────────────────
	   The phone's network, for the plugin
	──────────────────────────────
	Obsidian's plugin can tell "cellular" (`navigator.connection`) but not whether that costs by the byte or roams
	abroad; only the app can ask Android. So the app writes `.oxidian/network.json` into each vault folder it can
	write, and the plugin picks home's or roaming's limits from it. Pure, so `NetworkStateTest` checks when a folder
	is written.

	→ KEY: written only when the state CHANGED, or a folder's copy is `REWRITE_MS` old: the plugin reads a copy older
	  than 6 hours as stale (and then applies the stricter limits), so an unchanged state is restamped well before.
	  Anything more often would be SAF writes for nothing, on every capability callback (which fires on signal changes).
	→ "metered" is Android's NET_CAPABILITY_NOT_METERED, not "is Wi-Fi" (InstallChoices.kt); "roaming" is the lack of
	  NET_CAPABILITY_NOT_ROAMING, which only a mobile network abroad lacks.
*/

/** The vault-relative path of the network file (protocol `join.ts`): written only by the app, never synced. */
const val NETWORK_FILE = ".oxidian/network.json"

/** How old a folder's copy may get before it is written again unchanged (the plugin's stale limit is 6 hours). */
const val REWRITE_MS = 60 * 60 * 1000L

/** What the plugin needs to know of the active network. */
data class NetworkState(
    /** It costs by the byte (no NET_CAPABILITY_NOT_METERED). */
    val metered: Boolean,
    /** It roams on a foreign network (no NET_CAPABILITY_NOT_ROAMING). */
    val roaming: Boolean,
) {
    /** @description The file's JSON (`{v: 1, at, metered, roaming}`). */
    fun toJson(at: Long): JSONObject = JSONObject().put("v", 1).put("at", at).put("metered", metered).put("roaming", roaming)

    /**
     * @description The screen's word for it: `wifi` (unmetered, whatever carries it), `mobile` (metered at home) or
     * `roaming`.
     */
    fun word(): String = when {
        roaming -> "roaming"
        metered -> "mobile"
        else -> "wifi"
    }

    companion object {
        /**
         * @description The state from the active network's capabilities; null when there is no network (nothing syncs
         * then, so nothing is written: the last copy stands until a network comes).
         * @param hasNetwork - Android names an active network with capabilities
         */
        fun of(hasNetwork: Boolean, notMetered: Boolean, notRoaming: Boolean): NetworkState? =
            if (!hasNetwork) null else NetworkState(metered = !notMetered, roaming = !notRoaming)
    }
}

/** What was last written into the vault folders: the state, and when each folder got it. `Store` file `network`. */
data class NetworkWrites(
    /** The state last written; null before the first write. */
    val state: NetworkState? = null,
    /** When each folder (`folderKey`) was last written, ms since 1970. */
    val folders: Map<String, Long> = emptyMap(),
) {
    /** @description For the local file. */
    fun toStored(): JSONObject = JSONObject()
        .put("state", state?.let { JSONObject().put("metered", it.metered).put("roaming", it.roaming) } ?: JSONObject.NULL)
        .put("folders", JSONObject().also { json -> folders.forEach { (key, at) -> json.put(key, at) } })

    companion object {
        /** @description Reads the local file; anything missing reads as never written. */
        fun fromStored(json: JSONObject?): NetworkWrites {
            json ?: return NetworkWrites()
            val state = json.optJSONObject("state")?.let { NetworkState(it.optBoolean("metered"), it.optBoolean("roaming")) }
            val folders = json.optJSONObject("folders")?.let { f -> f.keys().asSequence().mapNotNull { key -> (f.opt(key) as? Number)?.let { key to it.toLong() } }.toMap() }
            return NetworkWrites(state, folders.orEmpty())
        }
    }
}

/**
 * @description The folders to write the network file into now: all of them when the state changed; otherwise each one
 * never written, or written `REWRITE_MS` ago or more (or in the future: the clock stepped back).
 * @param now - ms since 1970
 * @param state - the network now
 * @param written - what was last written where
 * @param folders - the writable vault folders' keys
 */
fun foldersToWrite(now: Long, state: NetworkState, written: NetworkWrites, folders: List<String>): List<String> {
    if (written.state != state) return folders
    return folders.filter { key ->
        val at = written.folders[key] ?: return@filter true
        now - at >= REWRITE_MS || at > now
    }
}

/**
 * @description The record after writing: the state, and `now` for each folder written; folders no longer writable are
 * dropped, so the record never grows with folders gone.
 * @param wrote - the folders written successfully
 * @param folders - every writable folder now
 */
fun afterWrites(written: NetworkWrites, state: NetworkState, now: Long, wrote: List<String>, folders: List<String>): NetworkWrites {
    // A changed state that some folder failed to take: that folder keeps no stamp, so the next look writes it again.
    val kept = if (written.state == state) written.folders.filterKeys { it in folders } else emptyMap()
    return NetworkWrites(state, kept + wrote.associateWith { now })
}
