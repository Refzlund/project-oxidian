package com.uidini.oxidian.companion.reminders

import com.uidini.oxidian.calendar.Reminder
import java.time.LocalDate

/*
	──────────────────────────────
	   Naming each reminder
	──────────────────────────────
	A reminder is "this reminder of this repetition of this note": its key. The key decides its alarm's
	request code (so planning again replaces an alarm instead of adding a second one) and, with its ring
	time, whether it already rang (`RangLog`: a reminder rings once, also across restarts).

	→ KEY: keys use the file id, not the path: renaming a note mustn't make its reminders ring again.
*/

/**
 * @description A reminder's stable key.
 * @param fileId - the event note's id
 * @param original - the repetition's original day (the event's start for a one-off)
 * @param reminder - which of its reminders
 */
fun reminderKey(fileId: String, original: LocalDate, reminder: Reminder): String {
    val which = when (reminder) {
        is Reminder.Before -> "b${reminder.minutes}"
        is Reminder.DayAt -> "d${reminder.days}@${reminder.at}"
    }
    return "$fileId|$original|$which"
}

/** The request codes for snoozed reminders start here, apart from planned ones (which are below it). */
const val SNOOZE_BASE = 0x40000000

/** The request code of the daily midnight alarm (widgets and planning). Below the planned range. */
const val MIDNIGHT_CODE = 1

/**
 * @description FNV-1a of a key, in `[16, SNOOZE_BASE)`: a planned reminder's preferred request code
 * (codes below 16 are the app's own fixed alarms).
 */
fun preferredCode(key: String): Int {
    var h = 2166136261L.toInt()
    for (b in key.toByteArray(Charsets.UTF_8)) h = (h xor (b.toInt() and 0xFF)) * 16777619
    return 16 + Math.floorMod(h, SNOOZE_BASE - 16)
}

/**
 * @description A request code for every key: each its preferred code, or the next free one when two keys
 * share one (rare: about 1 in 10 million for 100 reminders). Keys are taken in sorted order, so the same set
 * always gets the same codes.
 * @param keys - the planned reminders' keys
 * @returns code by key; no two keys share a code
 */
fun assignCodes(keys: Collection<String>): Map<String, Int> {
    val used = HashSet<Int>()
    val out = LinkedHashMap<String, Int>()
    for (key in keys.toSortedSet()) {
        var code = preferredCode(key)
        while (!used.add(code)) code = if (code + 1 >= SNOOZE_BASE) 16 else code + 1
        out[key] = code
    }
    return out
}

/**
 * @description A snoozed reminder's request code: in its own range, so a snooze never replaces a planned
 * alarm, and the same reminder snoozed again replaces its earlier snooze.
 */
fun snoozeCode(key: String): Int = SNOOZE_BASE + Math.floorMod(preferredCode(key) * 31, SNOOZE_BASE - 1)
