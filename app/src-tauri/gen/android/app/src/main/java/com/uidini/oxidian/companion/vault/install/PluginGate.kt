package com.uidini.oxidian.companion.vault.install

import org.json.JSONException
import org.json.JSONObject

/*
	──────────────────────────────
	   Which Oxidian reads the seed
	──────────────────────────────
	The files are downloaded, and the version-2 seed written, only when the Oxidian that will run in the vault reads
	that seed. An older one ignores it, and then every downloaded file is a stranger at a synced path to it: duplicates
	and conflict copies, worse than downloading nothing. Then the install falls back to the ready vault alone, and
	Oxidian downloads everything itself, as before.

	→ KEY: what counts is the Oxidian ON DISK when Obsidian first starts the vault: that copy joins and imports the
	  seed. The download never writes over Oxidian's own code (Presync.kt: the ready vault's copy is kept, even when the
	  synced copy differs), so it is the ready vault's copy from `vault.zip` whenever that has a manifest; only when it
	  has none does the synced copy come down and run. Its manifest's `version` is compared.
	  → GOTCHA: deciding by the synced copy while the ready one is on disk let a run that resumed after a newer synced
	    release download for a ready copy too old to read the seed.
	→ KEY: a version that can't be read, or isn't plain numbers (`0.7.0-dev`), counts as too old: the safe side.
*/

/**
 * The first plugin release that reads a version-2 seed (it keeps `JOINED_CODE_HASH` when it joins). 0.6.1 shipped
 * WITHOUT it, so the earliest possible is 0.6.2.
 * → TODO(owner, at the plugin release): this must equal the plugin release that ships `JOINED_CODE_HASH`; confirm it
 *   then.
 * → KEY: it must also equal the server's `PHONE_LINK_PLUGIN` (server/src/core/people.ts), the first plugin that shows
 *   a phone-link notice: both name the plugin release of this one change. Change the two together.
 */
const val MIN_SEED_V2_PLUGIN = "0.6.2"

/** Oxidian's manifest in the vault, whose `version` says which Oxidian it is. */
const val OWN_MANIFEST = "$OWN_PLUGIN/manifest.json"

/** A build compared by number: one to three whole numbers joined by dots (protocol's `BUILD`). */
private val BUILD = Regex("^\\d{1,9}(\\.\\d{1,9}){0,2}$")

/**
 * @description Whether a plugin version is `min` or later, compared number by number (missing parts are 0, as
 * protocol's `olderVersion`). Null or not plain numbers counts as older.
 * @example versionAtLeast("0.6.10", "0.6.1") → true; versionAtLeast("0.7.0-dev", "0.6.1") → false
 */
fun versionAtLeast(version: String?, min: String): Boolean {
    if (version == null || !BUILD.matches(version)) return false
    val have = version.split('.').map(String::toLong)
    val need = min.split('.').map(String::toLong)
    for (i in 0 until 3) {
        val a = have.getOrElse(i) { 0 }
        val b = need.getOrElse(i) { 0 }
        if (a != b) return a > b
    }
    return true
}

/** @description A plugin manifest's `version`, or null when it isn't a JSON object with a text `version`. */
fun manifestVersion(bytes: ByteArray?): String? {
    bytes ?: return null
    return try {
        JSONObject(bytes.toString(Charsets.UTF_8)).opt("version") as? String
    } catch (e: JSONException) {
        // RECOVER: an unreadable manifest is an unknown version, which the gate reads as too old.
        null
    }
}

/**
 * @description The snapshot's own copy of Oxidian's manifest, when the vault syncs one this phone would keep (the
 * install plan's own code), else null.
 */
fun syncedManifest(files: List<FileMeta>): FileMeta? =
    planInstall(files, PathContext()).ownCode.firstOrNull { it.path.equals(OWN_MANIFEST, ignoreCase = true) }

/**
 * @description Whether the files may be downloaded with a version-2 seed: the Oxidian on disk when Obsidian first starts
 * the vault (the ready vault's when it has a manifest, else the synced copy, which then comes down) is
 * `MIN_SEED_V2_PLUGIN` or later. No manifest at all is too old.
 * @param readyPresent - the vault folder holds the ready vault's manifest
 * @param readyVersion - its version (null when unreadable)
 * @param syncedVersion - the synced copy's version, when the snapshot lists one and the ready vault has none (null otherwise)
 */
fun seedAllowed(readyPresent: Boolean, readyVersion: String?, syncedVersion: String?): Boolean =
    versionAtLeast(if (readyPresent) readyVersion else syncedVersion, MIN_SEED_V2_PLUGIN)

/** @description The code a join file holds, or null when it isn't one (`{server, vault, code, …}`). */
fun joinFileCode(bytes: ByteArray?): String? {
    bytes ?: return null
    return try {
        JSONObject(bytes.toString(Charsets.UTF_8)).opt("code") as? String
    } catch (e: JSONException) {
        // RECOVER: not a join file: it is written again.
        null
    }
}

/**
 * @description Whether a seed's header names another code than the one going into the join file (a "Try again" made a
 * new one after the files were down): then the header is rewritten, or the plugin would import nothing.
 */
fun seedNeedsRename(header: SeedHeader?, code: String): Boolean = header != null && header.code != sha256Hex(code.toByteArray(Charsets.UTF_8))
