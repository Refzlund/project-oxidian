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
    /** The folders the widget key sees: the server's answer, re-read on every refresh. */
    val folders: List<String>,
) {
    /** @description The contract's `Pairing` object. */
    fun toJson(): JSONObject = JSONObject()
        .put("server", server)
        .put("vaultId", vaultId)
        .put("personName", personName)
        .put("deviceName", deviceName)
        .put("folders", jsonStrings(folders))

    /** @description Everything, for the local file. */
    fun toStored(): JSONObject = toJson()
        .put("vaultName", vaultName ?: JSONObject.NULL)
        .put("deviceId", deviceId)
        .put("personId", personId)

    companion object {
        /** @description Reads the local file's record; null when it's incomplete. */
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
                folders = json.strings("folders"),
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
) {
    /** @description The contract's `Prefs` object; `supporter` only once it has been switched. */
    fun toJson(): JSONObject = JSONObject()
        .put("alarms", alarms)
        .put("snoozeMinutes", snoozeMinutes)
        .put("clock", clock)
        .put("weekStart", weekStart)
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
