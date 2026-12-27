package com.uidini.oxidian.companion.core

import com.uidini.oxidian.calendar.CalEvent
import com.uidini.oxidian.calendar.CalendarSettings
import com.uidini.oxidian.calendar.EntrySort
import com.uidini.oxidian.calendar.ListedDeadline
import com.uidini.oxidian.calendar.Occurrence
import com.uidini.oxidian.calendar.presentDeadlines
import com.uidini.oxidian.calendar.Props
import com.uidini.oxidian.calendar.colorOf
import com.uidini.oxidian.calendar.colorValue
import com.uidini.oxidian.calendar.compareEntrySort
import com.uidini.oxidian.calendar.expand
import com.uidini.oxidian.calendar.propertyNames
import com.uidini.oxidian.calendar.propsFromJsonObject
import com.uidini.oxidian.calendar.readCalendarSettings
import com.uidini.oxidian.calendar.readEventIn
import com.uidini.oxidian.calendar.Reminder
import com.uidini.oxidian.calendar.ViewNote
import com.uidini.oxidian.calendar.entryLabel
import com.uidini.oxidian.calendar.eventColor
import com.uidini.oxidian.calendar.readViewSetup
import com.uidini.oxidian.calendar.viewEntries
import com.uidini.oxidian.calendar.withBroughtIn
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
     * stays as written. A view's entry: its own `Color`, else its Style rules' colour, else its view's
     * Colour by value's, else the default (`eventColor`).
     */
    val color: String,
    /** Its title as drawn: a view's Style emoji icons and prefix before the title (`entryLabel`); the title elsewhere. */
    val label: String = event.title,
    /** Set when it repeats only because its view repeats every entry: the rule in words. Read-only then. */
    val pattern: String? = null,
    /** The base a brought-in calendar's entry comes from (`Family`); null for the view's own, and for the folders. */
    val from: String? = null,
    /** Its place in its view's Sort, which orders it among entries starting at the same moment; null without one. */
    val sort: EntrySort? = null,
)

/**
 * An entry a view's reminder rules give reminders to (`ruleReminders` in Views.kt), which the phone rings
 * (`planRings`): IN ADDITION to the note's own reminders (or its defaults), and never the defaults for want of others.
 *
 * → KEY: only of the view the phone SHOWS and the calendars it brings in. Obsidian rings the rules of EVERY
 *   calendar view that has them (the plugin's rule-reminders.ts), so a rule in a view the phone doesn't show
 *   rings on the desktop only. `CalendarChoice.hasReminderRules` (CalendarViews.kt) says which views have any.
 * → KEY: the phone tells the server which views' rules it rings (`CalendarModel.ruleViews`), so that Obsidian's "only
 *   when my phone isn't reminding me" keeps quiet for those alone. Each view's rules therefore ring for all of ITS
 *   entries, as Obsidian runs each view by itself: also for a note that another calendar of the view shows already.
 */
data class RuleEntry(
    val entry: CalendarEntry,
    /** The rules' reminders, each once, in the rules' order; never empty. */
    val reminders: List<Reminder>,
    /** The view whose rules they are. */
    val by: RuleView,
    /** The phone's screens show this entry; false when they show the note as an earlier calendar of the view has it. */
    val shown: Boolean = true,
)

/** A calendar view, by its `.base` file's path and its name. */
data class RuleView(val base: String, val view: String)

/** One occurrence on the screen, with the entry it came from. */
data class Shown(val entry: CalendarEntry, val occurrence: Occurrence)

/**
 * The calendar as the reminders and the widgets see it: the stored subscription items read with the
 * calendar engine. `events` are the calendar's folders' notes, whose own reminders ring; `shown` is what the
 * widgets draw: the Bases calendar view the phone shows (Prefs.calendar, CalendarViews.kt), or `events` when
 * it shows the folders; `ruleEntries` are those that view's reminder rules ring for.
 *
 * → KEY: built from the local copy only, so the widgets and the reminders work offline and always agree.
 * → KEY: notes are read through the vault's `Property Names` (from the Calendars note), as the app's
 *   screens read them, so a widget and the app never disagree on which property is the start.
 */
class CalendarModel(
    val settings: CalendarSettings,
    /** Every event in the calendar's folders (handwriting excluded). */
    val events: List<CalendarEntry>,
    /** Each day's handwriting, by day. */
    val ink: Map<LocalDate, InkDay>,
    /**
     * What the widgets draw: the view's own entries, then each brought-in calendar's, a note shown twice kept
     * where it first appears (handwriting excluded). NOT limited to the Calendar Folders. `events` in folder mode.
     */
    val shown: List<CalendarEntry> = events,
    /** The entries reminder rules give reminders to, of the view shown and of each calendar it brings in; empty in folder mode. */
    val ruleEntries: List<RuleEntry> = emptyList(),
    /** The views among those whose rules `ruleEntries` has in full, as far as the phone can tell (`SourceItems.rulesCertain`). */
    val ruleViews: List<RuleView> = emptyList(),
) {
    /**
     * @description The occurrences of the shown entries touching each day of a range, by day, timed ones in start order after
     * the all-day ones; those starting at the same moment by their view's Sort (`compareEntrySort`), then by title, as
     * the app and the desktop order them. An occurrence over several days is listed on each.
     * @param from - first day
     * @param to - last day (inclusive)
     * @param zone - the phone's zone (occurrences are in its wall clock)
     */
    fun byDay(from: LocalDate, to: LocalDate, zone: ZoneId): Map<LocalDate, List<Shown>> {
        val out = HashMap<LocalDate, MutableList<Shown>>()
        for (entry in shown) {
            for (occurrence in expand(entry.event, from, to, zone)) {
                var day = maxOf(occurrence.start, from)
                val last = minOf(lastDayOf(occurrence), to)
                while (!day.isAfter(last)) {
                    out.getOrPut(day) { ArrayList() }.add(Shown(entry, occurrence))
                    day = day.plusDays(1)
                }
            }
        }
        val order = compareBy<Shown>({ !it.occurrence.allDay }, { it.occurrence.start }, { it.occurrence.startMinutes ?: 0 })
            .thenComparator { a, b -> compareEntrySort(a.entry.sort, b.entry.sort) }
            .thenBy { it.entry.event.title.lowercase() }
        return out.mapValues { (_, list) -> list.sortedWith(order) }
    }

    /**
     * @description The deadlines among the shown entries present at `now` (entries with a `Deadline`, see
     * Deadline.kt), overdue first,
     * then by when they're due.
     * @param now - the moment
     * @param zone - the phone's zone; days left are counted in it
     */
    fun deadlines(now: Instant, zone: ZoneId): List<ListedDeadline<CalendarEntry>> =
        presentDeadlines(shown.map { it to it.event }, now, zone)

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
         * @param sources - the Bases calendar view shown: its own notes first, then each brought-in calendar's
         *   (`ResolvedView.sources`); empty in folder mode, where `shown` is `events`
         * @param inkTexts - Ink notes' texts by file id, for items that come without one (the vault on this phone is
         *   linked: `Core.inkTexts`)
         */
        fun from(calendarsProps: JSONObject?, items: List<JSONObject>, sources: List<SourceItems> = emptyList(), inkTexts: Map<String, String> = emptyMap()): CalendarModel {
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
                    (item.str("text") ?: inkTexts[fileId])?.let { ink[event.start] = parseInkDay(it) }
                    continue
                }
                events.add(CalendarEntry(fileId, path, event, colorOf(event.color, settings.colorBy?.let { colorValue(Props.get(props, it)) }, settings.defaultColor)))
            }
            if (sources.isEmpty()) return CalendarModel(settings, events, ink)
            val read = sources.map { viewEntriesOf(settings, it) }
            val shown = withBroughtIn(read.first(), read.drop(1)) { it.entry.path }
            val shownAs = shown.associateBy { it.entry.path }
            val ruleEntries = read.flatten().filter { it.reminders.isNotEmpty() }.map { it.copy(shown = shownAs[it.entry.path] === it) }
            val ruleViews = sources.filter { it.rulesCertain }.map { it.source.ruleView }
            return CalendarModel(settings, events, ink, shown.map { it.entry }, ruleEntries, ruleViews)
        }

        /**
         * @description One view's notes as entries (Views.kt `viewEntries`): read with the view's lists, labelled and
         * coloured by its rules, repeated by its pattern; with the reminders its rules give each. Handwriting and the
         * Calendars note are left out, as `events` leaves them out.
         * @param source - the view and its stored notes
         */
        private fun viewEntriesOf(settings: CalendarSettings, source: SourceItems): List<RuleEntry> {
            val by = source.source.ruleView
            val notes = source.items.mapNotNull { item ->
                val path = item.str("path") ?: return@mapNotNull null
                item.str("fileId") ?: return@mapNotNull null
                ViewNote(item, path, item.optJSONObject("props")?.let(::propsFromJsonObject))
            }
            val setup = readViewSetup(source.source.options, settings.propertyNames)
            return viewEntries(notes, setup, settings.colorBy)
                .filter { !it.event.ink && it.file.str("path") != CALENDARS_PATH }
                .map { e ->
                    val entry = CalendarEntry(
                        fileId = e.file.getString("fileId"),
                        path = e.file.getString("path"),
                        event = e.event,
                        color = eventColor(settings, e),
                        label = entryLabel(e.style, e.event.title),
                        pattern = e.pattern,
                        from = source.source.from,
                        sort = e.sort,
                    )
                    RuleEntry(entry, e.ruleReminders, by)
                }
        }

        /** The calendar as last read, kept until any of its files changes (`StampedCache`). */
        private val cache = StampedCache(
            stamp = { calendarStamp(Core.store.names(Store.SUB_PREFIX + VIEW_SUB_PREFIX), Core.store::stamp) },
            read = { from(Core.calendarsItem()?.optJSONObject("props"), Core.items(CALENDAR_SUB), Core.calendarView().sources, Core.inkTexts()) },
        )

        /**
         * @description The calendar from the local copy, for the widgets and the reminders. Kept in memory until
         * either of its files changes: reading and parsing it was most of a widget's redraw, and a month step
         * redraws twice, while checking the files' stamps costs next to nothing.
         */
        fun load(): CalendarModel = cache.get()

        /**
         * @description The stamp the calendar is cached by: every file it's read from (the Calendars note's, the
         * calendar's, the bases' and the Ink notes' subscriptions, the prefs with the calendar shown, and every view
         * subscription), so a change to any reads it again.
         * → NOTE: an Ink note read from the vault on this phone isn't in it. A drawing changed elsewhere reaches the Ink
         *   subscription (its new fingerprint, or its text from an older server); one the vault's Oxidian changed alone
         *   (a placeholder, a deletion) asks for a refresh that writes that subscription: the server's text, or the
         *   note marked tried, or (an older server) a whole fetch (`PhoneVault.refetch`).
         * @param viewFiles - the stored view subscriptions' file names (`sub-v-…`)
         * @param stampOf - a stored file's stamp (`Store.stamp`)
         */
        fun calendarStamp(viewFiles: List<String> = emptyList(), stampOf: (String) -> String): String =
            (listOf(CALENDARS_SUB, CALENDAR_SUB, BASES_SUB, INK_SUB).map { Store.SUB_PREFIX + it } + Store.PREFS + viewFiles.sorted())
                .joinToString("|") { "$it=" + stampOf(it) }
    }
}
