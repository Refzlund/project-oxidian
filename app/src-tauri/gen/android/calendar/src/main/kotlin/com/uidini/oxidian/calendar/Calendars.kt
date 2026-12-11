/*
    ──────────────────────────────
          The Calendars note
    ──────────────────────────────
    Mirrors packages/calendar/src/calendars.ts — change one, change both.

    `Calendar/Calendars.md` holds the calendar's vault-wide settings as properties,
    so Obsidian, the phone app and its widgets read one source:

      Calendar Folders:
        - Calendar
      New Events Folder: Calendar/Entries
      Ink Folder: Calendar/Ink
      Default Reminders:
        - 10 minutes before
      Default All-Day Reminders:
        - On the day at 09:00
      Default Color: 4f6bed
      Color By: Project
      Property Names:
        - "Start: Start, Start Date"

    → KEY: there are no named calendars. An event is a note with properties in a
      folder; colour comes from the note's `Color` or a property ([colorOf]). A
      `Calendar` property is ordinary metadata, to colour by like any other.
    → GOTCHA: a vault set up before that has a `Calendars:` list and none of the
      defaults above. Until the settings are saved again (which writes the new
      properties and leaves the old list alone), its FIRST calendar's colour is
      the default colour, so the other calendars' events change colour. Its
      default reminders are only those EVERY calendar had ([legacyReminders]): a
      "Work, None" calendar must not start ringing because "Main" rang, so where
      the calendars differed, events can lose a reminder but never gain one.
    → Colours are written WITHOUT "#" (in YAML an unquoted " #" starts a comment);
      both forms are read, and every colour this file returns carries the "#".
*/
package com.uidini.oxidian.calendar

import java.util.Locale

/** The fixed vault path of the Calendars note. */
const val CALENDARS_NOTE = "Calendar/Calendars.md"

/**
 * The reminders an event gets when its note sets none. Null for either kind uses the built-in
 * defaults ([BuiltInDefaults]); an empty list means none at all.
 */
data class DefaultReminders(
    /** For timed events. */
    val timed: List<Reminder>?,
    /** For all-day events. */
    val allDay: List<Reminder>?,
)

/** The colour of an event with no `Color` and no value to colour by, when the note names none. */
const val DEFAULT_COLOR = "#4f6bed"

/**
 * The Calendars note's contents.
 */
data class CalendarSettings(
    /** The vault folders whose notes with `Start` are the calendar: the ones that remind, and the ones the app gets. No leading or trailing "/". */
    val folders: List<String>,
    /** Where new event notes go. */
    val newEventsFolder: String,
    /** Where handwriting notes go. */
    val inkFolder: String,
    /** The reminders of an event whose note sets none. */
    val defaultReminders: DefaultReminders = DefaultReminders(null, null),
    /** The colour of an event with no `Color` and no value to colour by: a CSS colour such as `#4f6bed`. */
    val defaultColor: String = DEFAULT_COLOR,
    /**
     * The property events are coloured by in the app and its widgets: each of its values gets a
     * steady colour ([colorOf]). Null colours every event without `Color` alike.
     */
    val colorBy: String? = null,
    /**
     * The vault's property lists (`Property Names`): per field, the names to read it from, first match
     * wins. Only the fields the note lists; `propertyNames(settings.propertyNames)` gives every field's list.
     */
    val propertyNames: Map<Field, List<String>> = emptyMap(),
)

/** The settings when the Calendars note is missing; each missing property takes its part of this. */
val DEFAULT_SETTINGS = CalendarSettings(
    folders = listOf("Calendar"),
    newEventsFolder = "Calendar/Entries",
    inkFolder = "Calendar/Ink"
)

/** Property names in the Calendars note. */
object SETTINGS_PROP {
    const val FOLDERS = "Calendar Folders"
    const val NEW_EVENTS_FOLDER = "New Events Folder"
    const val INK_FOLDER = "Ink Folder"
    const val DEFAULT_REMINDERS = "Default Reminders"
    const val DEFAULT_ALL_DAY_REMINDERS = "Default All-Day Reminders"
    const val DEFAULT_COLOR = "Default Color"
    const val COLOR_BY = "Color By"
    const val PROPERTY_NAMES = "Property Names"

    /** Read only: the named calendars of a vault set up before they were dropped (see the file header). */
    const val LEGACY_CALENDARS = "Calendars"
}

/** The colours [colorFor] picks from: distinct on light and dark themes. */
private val PALETTE = listOf("#4f6bed", "#2e7d32", "#e8710a", "#d81b60", "#8e24aa", "#00897b", "#f4511e", "#3949ab", "#7cb342", "#c0ca33")
private val LONG_HEX = Regex("#?[0-9a-f]{6}", RegexOption.IGNORE_CASE)
private val SHORT_HEX = Regex("#?[0-9a-f]{3}", RegexOption.IGNORE_CASE)
private val WIKILINK = Regex("\\[\\[([^\\]|#]+)(?:[#|][^\\]]*)?\\]\\]")

/**
 * A colour picked from a value, so the same value (a project, a tag) has the same colour on every
 * device. Capitals and surrounding spaces don't change it.
 *
 * → GOTCHA: calendars.ts walks CODE POINTS but hashes only `charCodeAt(0)` of each, so a
 *   character outside the BMP contributes its high surrogate alone. Kept, or emoji values
 *   would get a different colour here than in Obsidian.
 */
fun colorFor(value: String): String {
    val text = jsTrim(value).lowercase(Locale.ROOT)
    var h = 0L
    var i = 0
    while (i < text.length) {
        val point = text.codePointAt(i)
        h = (h * 31 + text[i].code) and 0xFFFFFFFFL
        i += Character.charCount(point)
    }
    return PALETTE[(h % PALETTE.size).toInt()]
}

/** A colour as written in the note (`4f6bed`, `#4f6bed`, `#abc`), as lower-case CSS with "#"; null when it isn't one. */
private fun hexColor(text: String): String? {
    val t = jsTrim(text)
    if (!LONG_HEX.matches(t) && !SHORT_HEX.matches(t)) return null
    val lower = t.lowercase(Locale.ROOT)
    return if (lower.startsWith("#")) lower else "#$lower"
}

/**
 * A reminder list as the note holds it.
 *
 * @returns null when absent (the built-in defaults); empty for `None` alone or a list written
 *   empty on purpose; unreadable entries are skipped, and a list of only unreadable ones is null
 */
private fun remindersList(props: Map<String, Any?>, key: String): List<Reminder>? {
    val value = Props.get(props, key) ?: return null
    val items = Props.list(value)
    val out = mutableListOf<Reminder>()
    for (item in items) {
        when (val entry = parseReminder(item)) {
            ReminderEntry.None -> return emptyList()
            is Reminder -> out.add(entry)
            null -> {}
        }
    }
    return if (items.isEmpty()) emptyList() else out.ifEmpty { null }
}

/** One calendar of an old `Calendars:` list: its colour (null when it names none) and reminders (null: the built-in ones). */
private data class LegacyCalendar(val color: String?, val reminders: List<Reminder>?)

/**
 * The calendars of an old `Calendars:` list (`Main, 4f6bed, 10 minutes before`), in order.
 *
 * @returns an empty list when the note has no such list
 */
private fun legacyCalendars(props: Map<String, Any?>): List<LegacyCalendar> =
    Props.list(Props.get(props, SETTINGS_PROP.LEGACY_CALENDARS)).map { line ->
        var color: String? = null
        val reminders = mutableListOf<Reminder>()
        var none = false
        for (item in line.split(",").drop(1).map(::jsTrim).filter { it.isNotEmpty() }) {
            val hex = hexColor(item)
            if (hex != null) {
                color = hex
                continue
            }
            when (val entry = parseReminder(item)) {
                ReminderEntry.None -> none = true
                is Reminder -> reminders.add(entry)
                null -> {}
            }
        }
        LegacyCalendar(color, if (none) emptyList() else reminders.ifEmpty { null })
    }

/**
 * The default reminders of one kind that stand for an old `Calendars:` list, as calendars.ts
 * `legacyReminders`: the reminders every calendar had (a calendar naming none had the built-in
 * ones). Each event belonged to one calendar and the defaults now apply to all of them, so this is
 * the only list that never adds a reminder an event did not have. A single calendar, or calendars
 * that agree, keep their list as it was.
 *
 * @param calendars - the old list, at least one
 * @param allDay - which kind: an old calendar's one list applied to timed and all-day events alike
 */
private fun legacyReminders(calendars: List<LegacyCalendar>, allDay: Boolean): List<Reminder>? {
    if (calendars.all { it.reminders == null }) return null
    val builtIn = if (allDay) BuiltInDefaults.allDay else BuiltInDefaults.timed
    val lists = calendars.map { it.reminders ?: builtIn }
    return lists.first().filter { reminder -> lists.all { reminder in it } }
}

/**
 * Reads the Calendars note's properties.
 *
 * @param props - the note's properties; null when the note is missing
 * @returns the settings, each missing or empty property taking its default
 */
fun readCalendarSettings(props: Map<String, Any?>?): CalendarSettings {
    if (props == null) return DEFAULT_SETTINGS
    val legacy = legacyCalendars(props)
    val timed = remindersList(props, SETTINGS_PROP.DEFAULT_REMINDERS)
    val allDay = remindersList(props, SETTINGS_PROP.DEFAULT_ALL_DAY_REMINDERS)
    // Present counts even when empty: calendars.ts tests `prop(...) !== undefined`.
    val hasOwnDefaults = Props.keyOf(props, SETTINGS_PROP.DEFAULT_REMINDERS) != null || Props.keyOf(props, SETTINGS_PROP.DEFAULT_ALL_DAY_REMINDERS) != null
    val folders = Props.list(Props.get(props, SETTINGS_PROP.FOLDERS)).map { it.trim('/') }.filter { it.isNotEmpty() }
    return CalendarSettings(
        folders = folders.ifEmpty { DEFAULT_SETTINGS.folders },
        newEventsFolder = textSetting(props, SETTINGS_PROP.NEW_EVENTS_FOLDER) ?: DEFAULT_SETTINGS.newEventsFolder,
        inkFolder = textSetting(props, SETTINGS_PROP.INK_FOLDER) ?: DEFAULT_SETTINGS.inkFolder,
        defaultReminders = if (hasOwnDefaults || legacy.isEmpty()) DefaultReminders(timed, allDay) else DefaultReminders(legacyReminders(legacy, false), legacyReminders(legacy, true)),
        defaultColor = colorText(Props.get(props, SETTINGS_PROP.DEFAULT_COLOR))?.let(::hexColor) ?: legacy.firstOrNull()?.color ?: DEFAULT_COLOR,
        colorBy = textSetting(props, SETTINGS_PROP.COLOR_BY),
        propertyNames = parseNamesEntries(namesEntriesOf(Props.get(props, SETTINGS_PROP.PROPERTY_NAMES))),
    )
}

/**
 * A colour setting's text, as calendars.ts `colorText`. A hex made only of digits (`123456`, `012345`)
 * arrives as a NUMBER, since YAML reads unquoted digits that way (dropping leading zeros), so a whole
 * number of up to six digits is turned back into its six-digit text.
 */
private fun colorText(value: Any?): String? {
    val whole = when (value) {
        is Int, is Long, is Short, is Byte -> (value as Number).toLong()
        is Double -> if (value == Math.floor(value) && !value.isInfinite()) value.toLong() else null
        is Float -> if (value == Math.floor(value.toDouble()).toFloat() && !value.isInfinite()) value.toLong() else null
        else -> null
    }
    if (whole != null) return if (whole in 0..999999) whole.toString().padStart(6, '0') else null
    if (value !is String) return null
    return jsTrim(value).ifEmpty { null }
}

/**
 * A text setting, trimmed and with `[[…]]` link brackets dropped.
 *
 * @returns null when missing, blank, or not text (a number is not read, as in calendars.ts)
 */
private fun textSetting(props: Map<String, Any?>, key: String): String? {
    val value = Props.get(props, key)
    if (value !is String) return null
    val trimmed = jsTrim(value)
    if (trimmed.isEmpty()) return null
    return trimmed.removePrefix("[[").removeSuffix("]]")
}

/**
 * The reminders an event without its own gets: the vault's default for its kind, else the built-in one.
 *
 * @param allDay - the event is all-day
 */
fun defaultRemindersFor(defaults: DefaultReminders, allDay: Boolean): List<Reminder> =
    (if (allDay) defaults.allDay else defaults.timed) ?: (if (allDay) BuiltInDefaults.allDay else BuiltInDefaults.timed)

/**
 * The text of a property to colour by, as one value: a list's first non-blank item, a `[[link]]`'s
 * target, a tag without its "#".
 *
 * @param value - the property's value as read from the note
 * @returns null when the note has no value there (or holds an object)
 */
fun colorValue(value: Any?): String? {
    val first = if (value is List<*>) value.firstOrNull { it != null && jsTrim(jsString(it)).isNotEmpty() } else value
    if (first == null || first is Map<*, *> || first is List<*>) return null
    val trimmed = jsTrim(jsString(first))
    val target = WIKILINK.matchEntire(trimmed)?.groupValues?.get(1) ?: trimmed
    return target.removePrefix("#").ifEmpty { null }
}

/**
 * The colour an event is drawn in: the note's own `Color`, else the colour of its value to colour
 * by, else the default colour.
 *
 * @param own - the note's `Color` as written (`4f6bed`, `#4f6bed`, a CSS name), or null
 * @param byValue - the note's value of the property coloured by ([colorValue]), or null
 * @param defaultColor - the colour when neither gives one
 * @returns a hex colour with "#" when `own` is one, else `own` as written, else a palette or the default colour
 */
fun colorOf(own: String?, byValue: String?, defaultColor: String): String {
    val text = own?.let(::jsTrim)
    if (!text.isNullOrEmpty()) return hexColor(text) ?: text
    return if (!byValue.isNullOrEmpty()) colorFor(byValue) else defaultColor
}
