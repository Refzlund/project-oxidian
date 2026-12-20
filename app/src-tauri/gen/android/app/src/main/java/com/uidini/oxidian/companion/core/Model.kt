package com.uidini.oxidian.companion.core

import org.json.JSONObject

/*
	──────────────────────────────
	   The app's own small records
	──────────────────────────────
	Each mirrors a type in app/src/lib/native/contract.ts; `toJson` writes exactly that shape, because it
	crosses the bridge as it is.
*/

/** The server and vault this phone is paired with (contract.ts `Pairing`, plus what only Kotlin needs). */
data class Pairing(
    /** The server's base URL, no trailing slash. */
    val server: String,
    /** The vault's id in the server's routes (`/api/vaults/<vaultId>/`). */
    val vaultId: String,
    /** The vault's name in Obsidian, for `obsidian://open?vault=`; null when the QR code didn't carry it. */
    val vaultName: String?,
    /** This phone's id on the server, as `claim` returned it; it signs sessions with it. */
    val deviceId: String,
    /** The person this phone belongs to. */
    val personId: String,
    /** The person's name as the server knows it; empty when the server didn't say. */
    val personName: String,
    /** This phone's name, as Obsidian lists it. */
    val deviceName: String,
) {
    /** @description The contract's `Pairing` object. */
    fun toJson(): JSONObject = JSONObject()
        .put("server", server)
        .put("vaultId", vaultId)
        .put("personName", personName)
        .put("deviceName", deviceName)

    /** @description Everything, for the local file. */
    fun toStored(): JSONObject = toJson()
        .put("vaultName", vaultName ?: JSONObject.NULL)
        .put("deviceId", deviceId)
        .put("personId", personId)

    companion object {
        /**
         * @description Reads the local file's record; null when it's incomplete. A record from before folders were
         * dropped also holds `folders`, which is ignored.
         */
        fun fromStored(json: JSONObject?): Pairing? {
            json ?: return null
            return Pairing(
                server = json.str("server") ?: return null,
                vaultId = json.str("vaultId") ?: return null,
                vaultName = json.str("vaultName"),
                deviceId = json.str("deviceId") ?: return null,
                personId = json.str("personId").orEmpty(),
                personName = json.str("personName").orEmpty(),
                deviceName = json.str("deviceName").orEmpty(),
            )
        }
    }
}

/** Per-phone preferences (contract.ts `Prefs`); never synced into the vault. */
data class Prefs(
    /** Reminders ring with the alarm sound rather than the notification sound (every reminder shows full screen on a locked phone). */
    val alarms: Boolean = false,
    /** The snooze length offered first, in minutes. */
    val snoozeMinutes: Int = 5,
    /** `auto` follows the phone's 24-hour setting; `24h` or `12h`. */
    val clock: String = "auto",
    /** 1 = weeks start on Monday, 7 = on Sunday. */
    val weekStart: Int = 1,
    /**
     * The supporter look (gold horns on the bull, and the gold launcher icon), switched by tapping About ten
     * times; null until switched, which means this build's default (`LauncherIcon.wantsGold`).
     */
    val supporter: Boolean? = null,
    /** Which calendar the phone shows (contract.ts `CalendarPref`). */
    val calendar: CalendarPref = CalendarPref.Auto,
    /** "Check for update when opening the app" (at most every 20 minutes). */
    val updateCheck: Boolean = true,
    /** "Ask to update immediately when opening the app" (off: the update waits in the menu). */
    val updateAsk: Boolean = true,
) {
    /** @description The contract's `Prefs` object; `supporter` only once it has been switched. */
    fun toJson(): JSONObject = JSONObject()
        .put("alarms", alarms)
        .put("snoozeMinutes", snoozeMinutes)
        .put("clock", clock)
        .put("weekStart", weekStart)
        .put("calendar", calendar.toJson())
        .put("updateCheck", updateCheck)
        .put("updateAsk", updateAsk)
        .apply { if (supporter != null) put("supporter", supporter) }

    /**
     * @description These prefs with the fields a `setPrefs` call sends; fields it leaves out, or sends with
     * a value outside the contract, keep their current value.
     * @param patch - a `Partial<Prefs>`
     */
    fun merged(patch: JSONObject): Prefs = Prefs(
        alarms = patch.opt("alarms") as? Boolean ?: alarms,
        snoozeMinutes = patch.long("snoozeMinutes")?.toInt()?.takeIf { it in 1..240 } ?: snoozeMinutes,
        clock = patch.str("clock")?.takeIf { it in setOf("auto", "24h", "12h") } ?: clock,
        weekStart = patch.long("weekStart")?.toInt()?.takeIf { it == 1 || it == 7 } ?: weekStart,
        supporter = patch.opt("supporter") as? Boolean ?: supporter,
        calendar = CalendarPref.of(patch.opt("calendar")) ?: calendar,
        updateCheck = patch.opt("updateCheck") as? Boolean ?: updateCheck,
        updateAsk = patch.opt("updateAsk") as? Boolean ?: updateAsk,
    )

    companion object {
        /**
         * @description Reads stored prefs; missing fields take the defaults.
         * → GOTCHA: prefs stored before named calendars were dropped hold `alarmCalendars` (the calendars
         *   ringing alarm-style) instead of `alarms`. Any such calendar turns alarms on for every reminder,
         *   because a reminder someone set to wake them is worse missed than heard; `hiddenCalendars` is
         *   simply no longer read.
         */
        fun fromStored(json: JSONObject?): Prefs {
            if (json == null) return Prefs()
            val stored = Prefs().merged(json)
            val oldAlarms = json.optJSONArray("alarmCalendars")
            return if (!json.has("alarms") && oldAlarms != null && oldAlarms.length() > 0) stored.copy(alarms = true) else stored
        }
    }
}

/**
 * Which calendar the phone shows (contract.ts `CalendarPref`): `auto` the first calendar view of
 * `Calendar/Calendar.base` (else the folders), `folders` the Calendars note's `Calendar Folders`, or one view of
 * one base. Stored in the prefs as the contract writes it: `"auto"`, `"folders"` or `{base, view}`.
 */
sealed interface CalendarPref {
    /** @description The contract's value: a string, or `{base, view}`. */
    fun toJson(): Any

    /** The first calendar view of `Calendar/Calendar.base`, else the folders. */
    data object Auto : CalendarPref {
        override fun toJson(): Any = "auto"
    }

    /** The notes in the Calendars note's `Calendar Folders`, as before views. */
    data object Folders : CalendarPref {
        override fun toJson(): Any = "folders"
    }

    /** One view of one base. */
    data class View(
        /** The `.base` file's path. */
        val base: String,
        /** The view's name in it. */
        val view: String,
    ) : CalendarPref {
        override fun toJson(): Any = JSONObject().put("base", base).put("view", view)
    }

    companion object {
        /** @description Reads the contract's value; null for anything else (a caller then keeps what it had). */
        fun of(value: Any?): CalendarPref? = when (value) {
            "auto" -> Auto
            "folders" -> Folders
            is JSONObject -> {
                val base = value.str("base")?.takeIf { it.isNotBlank() }
                val view = value.str("view")
                if (base != null && view != null) View(base, view) else null
            }
            else -> null
        }
    }
}
