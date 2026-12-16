package com.uidini.oxidian.companion.core

import com.uidini.oxidian.calendar.CalEvent
import com.uidini.oxidian.calendar.CalendarSettings
import com.uidini.oxidian.calendar.ListedDeadline
import com.uidini.oxidian.calendar.Occurrence
import com.uidini.oxidian.calendar.presentDeadlines
import com.uidini.oxidian.calendar.Props
import com.uidini.oxidian.calendar.colorOf
import com.uidini.oxidian.calendar.colorValue
import com.uidini.oxidian.calendar.expand
import com.uidini.oxidian.calendar.propertyNames
import com.uidini.oxidian.calendar.propsFromJsonObject
import com.uidini.oxidian.calendar.readCalendarSettings
import com.uidini.oxidian.calendar.readEventIn
import com.uidini.oxidian.companion.ink.InkDay
import com.uidini.oxidian.companion.ink.parseInkDay
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** One calendar note, read: where it is, its event, and the colour to draw it in. */
data class CalendarEntry(
    val fileId: String,
    val path: String,
    val event: CalEvent,
    /**
     * The colour to draw it in (`colorOf`): its own `Color`, else its value of the Calendars note's
     * `Color By`, else the note's `Default Color`. Usually `#rrggbb`; a `Color` written as a CSS name
     * stays as written.
     */
    val color: String,
)

/** One occurrence on the screen, with the entry it came from. */
data class Shown(val entry: CalendarEntry, val occurrence: Occurrence)

/**
 * The calendar as the reminders and the widgets see it: the stored subscription items read with the
 * calendar engine, limited to the calendar's folders.
 *
 * → KEY: built from the local copy only, so the widgets and the reminders work offline and always agree.
 * → KEY: notes are read through the vault's `Property Names` (from the Calendars note), as the app's
 *   screens read them, so a widget and the app never disagree on which property is the start.
 */
class CalendarModel(
    val settings: CalendarSettings,
    /** Every event (handwriting excluded). */
    val events: List<CalendarEntry>,
    /** Each day's handwriting, by day. */
    val ink: Map<LocalDate, InkDay>,
) {
    /**
     * @description The occurrences touching each day of a range, by day, timed ones in start order after
     * the all-day ones. An occurrence over several days is listed on each.
     * @param from - first day
     * @param to - last day (inclusive)
     * @param zone - the phone's zone (occurrences are in its wall clock)
     */
    fun byDay(from: LocalDate, to: LocalDate, zone: ZoneId): Map<LocalDate, List<Shown>> {
        val out = HashMap<LocalDate, MutableList<Shown>>()
        for (entry in events) {
            for (occurrence in expand(entry.event, from, to, zone)) {
                var day = maxOf(occurrence.start, from)
                val last = minOf(lastDayOf(occurrence), to)
                while (!day.isAfter(last)) {
                    out.getOrPut(day) { ArrayList() }.add(Shown(entry, occurrence))
                    day = day.plusDays(1)
                }
            }
        }
        val order = compareBy<Shown>({ !it.occurrence.allDay }, { it.occurrence.start }, { it.occurrence.startMinutes ?: 0 }, { it.entry.event.title.lowercase() })
        return out.mapValues { (_, list) -> list.sortedWith(order) }
    }

    /**
     * @description The deadlines present at `now` (entries with a `Deadline`, see Deadline.kt), overdue first,
     * then by when they're due.
     * @param now - the moment
     * @param zone - the phone's zone; days left are counted in it
     */
    fun deadlines(now: Instant, zone: ZoneId): List<ListedDeadline<CalendarEntry>> =
        presentDeadlines(events.map { it to it.event }, now, zone)

    companion object {
        /**
         * @description The last day an occurrence covers on the screen: a timed occurrence ending exactly at
         * midnight doesn't reach into its end day.
         */
        fun lastDayOf(o: Occurrence): LocalDate =
            if (!o.allDay && o.endMinutes == 0 && o.end.isAfter(o.start)) o.end.minusDays(1) else o.end

        /**
         * @description Whether a path is inside one of the folders, as `file.inFolder` decides it (any case).
         */
        fun inFolders(path: String, folders: List<String>): Boolean =
            folders.any { f -> f.isEmpty() || path.lowercase().startsWith(f.trimEnd('/').lowercase() + "/") }

        /** @description A note's name: its path's last part, without `.md`. */
        fun noteName(path: String): String = path.substringAfterLast('/').removeSuffix(".md")

        /**
         * @description Reads the calendar from stored items.
         * @param calendarsProps - the Calendars note's properties, or null when it doesn't exist
         * @param items - the calendar subscription's items (`fileId`, `path`, `props`, `text`)
         */
        fun from(calendarsProps: JSONObject?, items: List<JSONObject>): CalendarModel {
            val settings = readCalendarSettings(calendarsProps?.let(::propsFromJsonObject))
            val names = propertyNames(settings.propertyNames)
            val events = ArrayList<CalendarEntry>()
            val ink = HashMap<LocalDate, InkDay>()
            for (item in items) {
                val path = item.str("path") ?: continue
                val fileId = item.str("fileId") ?: continue
                // The subscription is by folder too; checked again for when the folders just changed.
                if (path == CALENDARS_PATH || !inFolders(path, settings.folders)) continue
                val props = item.optJSONObject("props")?.let(::propsFromJsonObject) ?: continue
                val event = readEventIn(props, noteName(path), names) ?: continue
                if (event.ink) {
                    item.str("text")?.let { ink[event.start] = parseInkDay(it) }
                    continue
                }
                events.add(CalendarEntry(fileId, path, event, colorOf(event.color, settings.colorBy?.let { colorValue(Props.get(props, it)) }, settings.defaultColor)))
            }
            return CalendarModel(settings, events, ink)
        }

        /** The calendar as last read, kept until either of its files changes (`StampedCache`). */
        private val cache = StampedCache(
            stamp = { calendarStamp(Core.store::stamp) },
            read = { from(Core.calendarsItem()?.optJSONObject("props"), Core.items(CALENDAR_SUB)) },
        )

        /**
         * @description The calendar from the local copy, for the widgets and the reminders. Kept in memory until
         * either of its files changes: reading and parsing it was most of a widget's redraw, and a month step
         * redraws twice, while checking the files' stamps costs next to nothing.
         */
        fun load(): CalendarModel = cache.get()

        /**
         * @description The stamp the calendar is cached by: both files it's read from (the Calendars note's and
         * the calendar's subscriptions), so a change to either reads it again.
         * @param stampOf - a stored file's stamp (`Store.stamp`)
         */
        fun calendarStamp(stampOf: (String) -> String): String =
            stampOf(Store.SUB_PREFIX + CALENDARS_SUB) + "|" + stampOf(Store.SUB_PREFIX + CALENDAR_SUB)
    }
}
