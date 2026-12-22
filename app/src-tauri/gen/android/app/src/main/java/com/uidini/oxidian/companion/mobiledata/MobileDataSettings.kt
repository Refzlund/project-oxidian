package com.uidini.oxidian.companion.mobiledata

import org.json.JSONObject

/*
	──────────────────────────────
	   Mobile-data limits: the settings
	──────────────────────────────
	How much the vault may sync on mobile data, at home and abroad: the owner's three controls ("max file size",
	"max per hour", "wait for Wi-Fi when more than N new files"), set in the app (Settings → Vault and sync → Mobile
	data) or in the plugin's Sync settings, and kept in the vault's `.oxidian/mobile-data.json`, which the plugin's
	sync-client enforces. Pure (no Android), so `MobileDataSettingsTest` checks the format against golden JSON.

	→ KEY: the file's shape is the round-2 contract's (section C), shared with the plugin: change neither side alone.
	→ KEY: both writers stamp `changedAt`, and the NEWER one wins (`newer`): a change made in Obsidian reaches the app,
	  and one made in the app reaches every vault folder it can write.
	→ KEY: bytes are DECIMAL (1 MB = 1,000,000), as the install screen and Android's storage screens count them; the
	  plugin is to use the same numbers (sent to its writer with this change).
	→ Reading is forgiving per FIELD: a missing or invalid field takes that field's default, so one bad value never
	  throws away the rest. A file with another `v`, or without `changedAt`, isn't this format and reads as absent.
*/

/** The vault-relative path of the limits file (protocol `join.ts`, beside `PAIRED_FILE`): device-local, never synced. */
const val MOBILE_DATA_FILE = ".oxidian/mobile-data.json"

/** The format's version, `v` in the file. */
const val MOBILE_DATA_VERSION = 1

/** One megabyte, decimal (see the file note). */
const val MB = 1_000_000L

/** The largest file that syncs on mobile data: the slider, from "never" at the left to "always" at the right. */
sealed interface FileCap {
    /** Nothing syncs on mobile data (the slider's far left). */
    data object Never : FileCap

    /** Any size syncs (the slider's far right). */
    data object Always : FileCap

    /** Files up to this many bytes sync. */
    data class Bytes(val bytes: Long) : FileCap

    companion object {
        /** @description The file's `maxFileBytes`; null when it is neither of the words nor a size of 0 or more. */
        fun of(value: Any?): FileCap? = when (value) {
            "never" -> Never
            "always" -> Always
            is Number -> value.toLong().takeIf { it >= 0 && value.toDouble() >= 0 }?.let(::Bytes)
            else -> null
        }
    }
}

/** @description The file's word or number for a cap. */
fun FileCap.toJsonValue(): Any = when (this) {
    FileCap.Never -> "never"
    FileCap.Always -> "always"
    is FileCap.Bytes -> bytes
}

/** One place's limits: at home, or when roaming abroad. */
data class Limits(
    /** The largest attachment that syncs on mobile data. */
    val maxFile: FileCap,
    /** Attachment bytes, up and down together, in a rolling hour; null for "unlimited". */
    val bytesPerHour: Long?,
    /** More new attachment files than this waiting means waiting for Wi-Fi; null for "never" (never waits). */
    val waitAboveFiles: Int?,
) {
    /** @description The file's object for these limits. */
    fun toJson(): JSONObject = JSONObject()
        .put("maxFileBytes", maxFile.toJsonValue())
        .put("bytesPerHour", bytesPerHour ?: "unlimited")
        .put("waitAboveFiles", waitAboveFiles ?: "never")

    companion object {
        /**
         * @description Reads one place's limits; each missing or invalid field takes `fallback`'s.
         * @param json - the file's `home` or `roaming` object, or null when it has none
         * @param fallback - that place's defaults
         */
        fun parse(json: JSONObject?, fallback: Limits): Limits {
            json ?: return fallback
            val perHour = json.opt("bytesPerHour")
            val wait = json.opt("waitAboveFiles")
            return Limits(
                maxFile = FileCap.of(json.opt("maxFileBytes")) ?: fallback.maxFile,
                bytesPerHour = when {
                    perHour == "unlimited" -> null
                    perHour is Number && perHour.toDouble() >= 0 -> perHour.toLong()
                    else -> fallback.bytesPerHour
                },
                waitAboveFiles = when {
                    wait == "never" -> null
                    wait is Number && wait.toDouble() >= 0 -> wait.toLong().coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
                    else -> fallback.waitAboveFiles
                },
            )
        }
    }
}

/** The whole file: when it was last changed, and the limits at home and abroad. */
data class MobileDataSettings(
    /** When someone last changed it (ms since 1970); 0 for the defaults nobody has set. */
    val changedAt: Long,
    val home: Limits,
    /** Used while the phone roams on a foreign network. */
    val roaming: Limits,
) {
    /** @description The file's JSON (the contract's shape). */
    fun toJson(): JSONObject = JSONObject()
        .put("v", MOBILE_DATA_VERSION)
        .put("changedAt", changedAt)
        .put("home", home.toJson())
        .put("roaming", roaming.toJson())

    /** @description The limits that apply on a network that is roaming (`true`) or at home. */
    fun limitsFor(roaming: Boolean): Limits = if (roaming) this.roaming else home

    companion object {
        /** Home's defaults: 25 MB files, 200 MB an hour, Wi-Fi above 100 new files. */
        val HOME_DEFAULTS = Limits(FileCap.Bytes(25 * MB), 200 * MB, 100)

        /** Abroad's defaults: nothing on mobile data. */
        val ROAMING_DEFAULTS = Limits(FileCap.Never, 0, 0)

        /** The settings before anyone changed them. */
        val DEFAULTS = MobileDataSettings(0, HOME_DEFAULTS, ROAMING_DEFAULTS)

        /**
         * @description Reads the file's JSON; null when it isn't this format (another `v`, no `changedAt`), so the other
         * copy (or the defaults) is used instead.
         * @param json - the file's parsed text, or null when there is none
         */
        fun parse(json: JSONObject?): MobileDataSettings? {
            json ?: return null
            if ((json.opt("v") as? Number)?.toInt() != MOBILE_DATA_VERSION) return null
            val changedAt = (json.opt("changedAt") as? Number)?.toLong() ?: return null
            return MobileDataSettings(
                changedAt = changedAt,
                home = Limits.parse(json.optJSONObject("home"), HOME_DEFAULTS),
                roaming = Limits.parse(json.optJSONObject("roaming"), ROAMING_DEFAULTS),
            )
        }

        /** @description `parse` of a file's text; null when it isn't JSON (a half-written file, say) or isn't this format. */
        fun parseText(text: String?): MobileDataSettings? {
            text ?: return null
            val json = try {
                JSONObject(text)
            } catch (e: org.json.JSONException) {
                // RECOVER: read as no file; the other copy (or the defaults) decides, and the next write repairs it.
                return null
            }
            return parse(json)
        }
    }
}

/**
 * @description The copy to use of two: the one changed later. On a tie the first, so the app's own Store wins over a
 * file it wrote itself. Neither: the defaults.
 * @param first - usually the Store's copy
 * @param second - usually a vault folder's
 */
fun newer(first: MobileDataSettings?, second: MobileDataSettings?): MobileDataSettings = when {
    first == null -> second ?: MobileDataSettings.DEFAULTS
    second == null -> first
    second.changedAt > first.changedAt -> second
    else -> first
}

/**
 * @description The settings as the person just set them, stamped later than both the clock and the copy they replace,
 * so the newer-wins rule never loses a change to a clock that stepped back.
 * @param current - the copy shown when the change was made
 * @param now - the clock, ms since 1970
 */
fun changed(current: MobileDataSettings, home: Limits, roaming: Limits, now: Long): MobileDataSettings =
    MobileDataSettings(maxOf(now, current.changedAt + 1), home, roaming)
