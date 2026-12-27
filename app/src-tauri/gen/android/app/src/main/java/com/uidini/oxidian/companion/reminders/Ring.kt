package com.uidini.oxidian.companion.reminders

import com.uidini.oxidian.companion.core.RuleView
import com.uidini.oxidian.companion.core.long
import com.uidini.oxidian.companion.core.ruleViewsFrom
import com.uidini.oxidian.companion.core.ruleViewsJson
import com.uidini.oxidian.companion.core.str
import org.json.JSONObject

/**
 * One reminder to ring: everything its alarm, its notification and its full-screen screen need, so none of
 * them has to read the notes again when it fires (the phone may have just booted, the data mid-fetch).
 */
data class Ring(
    /** Its stable key (`reminderKey`). */
    val key: String,
    /** The alarm's request code. */
    val code: Int,
    /** When it rings, ms since epoch. */
    val at: Long,
    /** When the occurrence starts, ms since epoch (all-day: midnight). */
    val startsAt: Long,
    /** The event's title. */
    val title: String,
    /** The event note's id (tapping opens it). */
    val fileId: String,
    /** The repetition's original day (`YYYY-MM-DD`) for a repeating event; null for a one-off. */
    val original: String?,
    /** An all-day occurrence: its words show no time. */
    val allDay: Boolean,
    /** Shown late, because the phone was off or asleep when it should have rung. */
    val missed: Boolean = false,
    /** A snoozed reminder ringing again. */
    val snoozed: Boolean = false,
    /** The calendar views whose reminder rules give it; empty for one of the note's own. */
    val ruledBy: List<RuleView> = emptyList(),
) {
    /** The notification's id: the same for a reminder and its snoozes, so a snooze replaces the first. */
    val notificationId: Int get() = preferredCode(key)

    /** @description As stored and as an Intent extra. */
    fun toJson(): JSONObject = JSONObject()
        .put("key", key)
        .put("code", code)
        .put("at", at)
        .put("startsAt", startsAt)
        .put("title", title)
        .put("fileId", fileId)
        .put("original", original ?: JSONObject.NULL)
        .put("allDay", allDay)
        .put("missed", missed)
        .put("snoozed", snoozed)
        .put("ruledBy", ruleViewsJson(ruledBy))

    companion object {
        /** The Intent extra holding a ring, as JSON text. */
        const val EXTRA = "com.uidini.oxidian.companion.RING"

        /** @description Reads a stored ring; null when it's incomplete. */
        fun from(json: JSONObject?): Ring? {
            json ?: return null
            return Ring(
                key = json.str("key") ?: return null,
                code = json.long("code")?.toInt() ?: return null,
                at = json.long("at") ?: return null,
                startsAt = json.long("startsAt") ?: return null,
                title = json.str("title").orEmpty(),
                fileId = json.str("fileId") ?: return null,
                original = json.str("original"),
                allDay = json.optBoolean("allDay"),
                missed = json.optBoolean("missed"),
                snoozed = json.optBoolean("snoozed"),
                ruledBy = ruleViewsFrom(json.optJSONArray("ruledBy")),
            )
        }

        /** @description Reads a ring from an Intent extra's text; null when it isn't one (the caller reports it). */
        fun from(text: String?): Ring? = try {
            text?.let { from(JSONObject(it)) }
        } catch (e: org.json.JSONException) {
            null
        }
    }
}
