/*
    ──────────────────────────────
        Reading an event note
    ──────────────────────────────
    Mirrors packages/calendar/src/event.ts — change one, change both.

    Turns a note's properties into a [CalEvent]. Nothing here throws: anything
    unreadable is kept as written and reported in `problems`, and the event
    falls back to happening once, on its `Start`.
*/
package com.uidini.oxidian.calendar

import java.time.LocalDate
import java.time.ZoneId

/** The property names, fixed so every reader uses the same ones. Matched ignoring capitals. */
object PROP {
    const val START = "Start"
    const val END = "End"
    const val TITLE = "Title"
    const val REPEAT = "Repeat"
    const val UNTIL = "Repeat Until"
    const val PAUSES = "Repeat Pauses"
    const val CHANGES = "Repeat Changes"
    const val REPEAT_OF = "Repeat Of"
    const val REMINDERS = "Reminders"
    const val LOCATION = "Location"
    const val COLOR = "Color"
    const val ZONE = "Time Zone"
    const val INK = "Ink"
    const val DEADLINE = "Deadline"
    const val DONE = "Done"
}

/**
 * One thing in a note's calendar properties that couldn't be read, kept for an editor to underline.
 */
data class Problem(
    /** The property it's in, spelled as in [PROP]. */
    val prop: String,
    /** The text as written. */
    val text: String
)

/**
 * An event, read from a note's properties.
 */
data class CalEvent(
    /** The title shown: `Title` when it is text (even empty), otherwise the note's name. */
    val title: String,
    /** First day, in the event's own zone. */
    val start: LocalDate,
    /** Start time in minutes after midnight; null for all-day events. */
    val startMinutes: Int?,
    /** Length in minutes for timed events, or in days (at least 1) for all-day events. */
    val length: Int,
    /** True when `Start` holds a date alone. */
    val allDay: Boolean,
    /** The repeat rule; null when the event doesn't repeat or `Repeat` is unreadable. */
    val rule: Rule?,
    /** `Repeat Until`: the last day a repetition may fall on. */
    val until: LocalDate?,
    /** The readable `Repeat Pauses` entries. */
    val pauses: List<Pause>,
    /** The readable `Repeat Changes` entries. */
    val changes: List<Change>,
    /** The event's own reminders; null when the note doesn't say (use the defaults), empty for none. */
    val reminders: List<Reminder>?,
    /** `Color`, as written. */
    val color: String?,
    /** `Time Zone`, when set and known; null means floating. Always null for all-day events. */
    val zone: ZoneId?,
    /** True for handwriting notes, which never remind. */
    val ink: Boolean,
    /** `Location`, as written. */
    val location: String?,
    /** `Deadline`: the lead-up in minutes before the start that the entry is present as a deadline; null when it isn't one. */
    val deadline: Int?,
    /** True when `Done` says the entry is done (see [isDoneValue]). */
    val done: Boolean,
    /** Everything that couldn't be read, in property order: End, Repeat, Repeat Until, pauses, changes, reminders, Time Zone, Deadline. */
    val problems: List<Problem>
)

/** A text property: trimmed text (null when blank), or a number written as text; anything else is null. */
private fun text(value: Any?): String? = when (value) {
    is String -> jsTrim(value).ifEmpty { null }
    is Double -> jsNumber(value)
    is Number -> value.toString()
    else -> null
}

/** True when a property holds nothing: missing, null or the empty string. */
private fun blank(value: Any?): Boolean = value == null || value == ""

/**
 * Reads an event from a note's properties.
 *
 * @param props - the note's frontmatter, as the server's reader parsed it (see [propsFromJson])
 * @param noteName - the note's file name without `.md`; the title when `Title` isn't set
 * @returns the event, or null when the note has no readable `Start` (it isn't an event)
 */
fun readEvent(props: Map<String, Any?>, noteName: String): CalEvent? {
    val problems = mutableListOf<Problem>()
    val start = parseWhen(Props.get(props, PROP.START)) ?: return null
    val allDay = start.minutes == null

    val rawEnd = Props.get(props, PROP.END)
    val end = if (blank(rawEnd)) null else parseWhen(rawEnd)
    if (!blank(rawEnd) && end == null) problems.add(Problem(PROP.END, jsString(rawEnd)))
    var length = if (allDay) 1 else 60
    if (end != null) {
        val spanned = if (allDay) {
            daysBetween(start.day, end.day) + 1
        } else {
            daysBetween(start.day, end.day) * 1440 + (end.minutes ?: 0) - (start.minutes ?: 0)
        }
        if (spanned >= 1) length = spanned else problems.add(Problem(PROP.END, jsString(rawEnd)))
    }

    val repeatText = text(Props.get(props, PROP.REPEAT))
    val rule = if (repeatText != null) parseRule(repeatText) else null
    if (repeatText != null && rule == null) problems.add(Problem(PROP.REPEAT, repeatText))

    val untilRaw = Props.get(props, PROP.UNTIL)
    val untilWhen = if (blank(untilRaw)) null else parseWhen(untilRaw)
    if (!blank(untilRaw) && untilWhen == null) problems.add(Problem(PROP.UNTIL, jsString(untilRaw)))

    val pauses = mutableListOf<Pause>()
    for (item in Props.list(Props.get(props, PROP.PAUSES))) {
        val pause = parsePause(item)
        if (pause != null) pauses.add(pause) else problems.add(Problem(PROP.PAUSES, item))
    }
    val changes = mutableListOf<Change>()
    for (item in Props.list(Props.get(props, PROP.CHANGES))) {
        val change = parseChange(item)
        if (change != null) changes.add(change) else problems.add(Problem(PROP.CHANGES, item))
    }

    val reminders = readReminders(props, problems)

    val zoneText = text(Props.get(props, PROP.ZONE))
    var zone: ZoneId? = null
    if (zoneText != null && !allDay) {
        zone = zoneOf(zoneText)
        if (zone == null) problems.add(Problem(PROP.ZONE, zoneText))
    }

    val deadlineRaw = Props.get(props, PROP.DEADLINE)
    val hasDeadline = !blank(deadlineRaw)
    val deadline = if (hasDeadline) parseDeadline(deadlineRaw) else null
    if (hasDeadline && deadline == null) problems.add(Problem(PROP.DEADLINE, jsString(deadlineRaw)))

    val titleValue = Props.get(props, PROP.TITLE)
    val inkValue = Props.get(props, PROP.INK)
    return CalEvent(
        title = if (titleValue is String) titleValue else noteName,
        start = start.day,
        startMinutes = start.minutes,
        length = length,
        allDay = allDay,
        rule = rule,
        until = untilWhen?.day,
        pauses = pauses,
        changes = changes,
        reminders = reminders,
        color = text(Props.get(props, PROP.COLOR)),
        zone = zone,
        ink = inkValue == true || inkValue == "true",
        location = text(Props.get(props, PROP.LOCATION)),
        deadline = deadline,
        done = isDoneValue(Props.get(props, PROP.DONE)),
        problems = problems
    )
}

/**
 * The note's own reminders. A missing property means the defaults (null); a property that is
 * present but holds nothing (a cleared list, `[]`) or holds `None` means none (empty).
 *
 * @param problems - receives each unreadable entry
 */
private fun readReminders(props: Map<String, Any?>, problems: MutableList<Problem>): List<Reminder>? {
    // event.ts looks the key up by `find`, so the first key in order wins here, not an exact match.
    val key = Props.keyOf(props, PROP.REMINDERS) ?: return null
    val out = mutableListOf<Reminder>()
    for (item in Props.list(props[key])) {
        when (val entry = parseReminder(item)) {
            ReminderEntry.None -> return emptyList()
            is Reminder -> out.add(entry)
            null -> problems.add(Problem(PROP.REMINDERS, item))
        }
    }
    return out
}

/**
 * The day and time an event's first occurrence ends, in its own zone.
 *
 * @returns for all-day events the last day with null minutes; for timed events the end moment
 */
fun endOf(event: CalEvent): When {
    if (event.allDay) return When(addDays(event.start, event.length - 1), null)
    val end = addMinutes(event.start, event.startMinutes ?: 0, event.length)
    return When(end.day, end.minutes)
}
