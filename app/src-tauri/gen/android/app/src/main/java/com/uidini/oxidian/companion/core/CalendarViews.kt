package com.uidini.oxidian.companion.core

import com.uidini.oxidian.calendar.CalendarMode
import com.uidini.oxidian.calendar.CalendarSettings
import com.uidini.oxidian.calendar.REMINDER_RULES_KEY
import com.uidini.oxidian.calendar.ViewOptions
import com.uidini.oxidian.calendar.ViewSubscription
import com.uidini.oxidian.calendar.calendarViewsOf
import com.uidini.oxidian.calendar.displayNamesOf
import com.uidini.oxidian.calendar.includeText
import com.uidini.oxidian.calendar.isFormulaId
import com.uidini.oxidian.calendar.propsFromJsonObject
import com.uidini.oxidian.calendar.readOptions
import com.uidini.oxidian.calendar.readReminderRules
import com.uidini.oxidian.calendar.resolveBase
import com.uidini.oxidian.calendar.viewIn
import com.uidini.oxidian.calendar.viewMode
import com.uidini.oxidian.calendar.viewSubscription
import org.json.JSONArray
import org.json.JSONObject

/*
	──────────────────────────────
	  The calendar view shown
	──────────────────────────────
	Which Bases calendar view the phone shows (Prefs.calendar), what it subscribes to for it, and what it
	says it can't do. Pure: Core hands in the stored bases, the Calendars note and the stored answers.

	→ KEY: `plan` decides from what is stored before the view's own notes are fetched (Core fetches what it
	  names); `resolve` then reads those answers. One plan for fetching, the snapshot and the widgets, so they
	  never disagree on which view is shown.
	→ A view the phone can't show (no such base or view, an old server, a refused or not yet fetched
	  subscription) falls back to the Calendar Folders, as the app was before views.
	→ The warning texts are the phone's words, shown as they are above the calendar (contract.ts
	  `CalendarWarning`); the mock (mock.ts) repeats them.
*/

/** The base `auto` shows the first calendar view of. */
const val AUTO_BASE = "Calendar/Calendar.base"

/** One calendar view the phone subscribes to: the one shown, or one it brings in. */
data class ViewSource(
    /** The `.base` file's path. */
    val base: String,
    /** The view's name. */
    val view: String,
    /** Null for the shown view; for a brought-in calendar, its base's name (`Family`), as the plugin names it. */
    val from: String?,
    /** The view's object as its base holds it (options, rules, property lists). */
    val options: Map<String, Any?>,
    /** What it asks the server for (Views.kt). */
    val subscription: ViewSubscription,
    /** Its base's own names for its properties (`displayNamesOf`), for the event page's chosen Properties. */
    val displayNames: Map<String, String> = emptyMap(),
    /** Its base's `filters` (for the filter warning the screens show); null when it has none. */
    val baseFilters: Any? = null,
) {
    /** Its subscription's id. */
    val subId: String get() = viewSubId(base, view)

    /** It, as its rules' reminders and the phone's report name it. */
    val ruleView: RuleView get() = RuleView(base, view)

    /**
     * @description Its subscription, with text only for the view shown.
     * @param text - false while the vault on this phone is linked: no view's notes come with texts
     * @param textHash - each note's text fingerprint where no text is asked (linked)
     */
    fun spec(zone: String, text: Boolean = true, textHash: Boolean = false): JSONObject = viewSpec(base, view, subscription, from == null, zone, text, textHash)
}

/** The view shown and what it brings in. */
data class ShownView(
    val base: String,
    val view: String,
    /** Its options read (the layout, week numbers, days, first hour, week headings). */
    val options: ViewOptions,
    /** The layout it opens on (`viewMode`: an old Week view with one day opens on Day). */
    val mode: CalendarMode,
    /** Its own first, then each brought-in calendar in its list's order (those the phone can see). */
    val sources: List<ViewSource>,
)

/** One calendar view among the bases, as the Settings picker lists it (contract.ts `CalendarChoice`). */
data class CalendarChoice(val base: String, val view: String, val mode: CalendarMode, val hasReminderRules: Boolean)

/** One line about what the phone can't show as Obsidian would (contract.ts `CalendarWarning`). */
data class ViewWarning(
    /** `skipped`, `unsupported`, `missing` or `old-server`. */
    val kind: String,
    val text: String,
)

/** What `plan` worked out from the stored bases and the pref. */
data class ViewPlan(
    val pref: CalendarPref,
    /** The view to show; null for the Calendar Folders. */
    val shown: ShownView?,
    val choices: List<CalendarChoice>,
    /** What can be said before fetching: a missing base or view, an old server. */
    val warnings: List<ViewWarning>,
)

/** A view's source with the notes its subscription answered. */
data class SourceItems(
    val source: ViewSource,
    val items: List<JSONObject>,
    /**
     * It has reminder rules, and they give the phone every reminder they give in Obsidian (`CalendarViews.rulesCertain`):
     * only then may the phone say that it rings them. False whenever that isn't known.
     */
    val rulesCertain: Boolean = false,
)

/** The plan with the stored answers read: what is shown, from which notes, and every warning. */
data class ResolvedView(
    val plan: ViewPlan,
    /** The view shown; null for the Calendar Folders (also while its notes haven't been fetched, or were refused). */
    val shown: ShownView?,
    /** Each source shown with its notes, in `shown.sources` order; empty for the folders. */
    val sources: List<SourceItems>,
    val warnings: List<ViewWarning>,
)

object CalendarViews {
    /** Why a base can be out of the phone's sight: the phone sees what its person may, so it's hidden or gone. */
    private const val SHARED = "(is it shared with you?)"

    /**
     * In a filter's text: what makes its answer for a note another one, or may, though that note doesn't change. The time;
     * another note's properties; and links, also ones that are only compared: which note a link leads to, if any, goes by which
     * notes there are.
     * → GOTCHA: two properties that hold links (`Group == Owner`) and months counted from today (`> "1M"`) don't show in the text.
     */
    private val CHANGES_BY_ITSELF = Regex("""\b(now|today|asFile|file|link|hasLink|linksTo)\s*\)*\s*\(|\bformula\b|\[\[|\bfile\s*(\.\s*|\[\s*.)(links|embeds)\b""", RegexOption.IGNORE_CASE)

    /** The zone a spec is made with where only its other parts are compared. */
    private const val ZONE_ASIDE = "UTC"

    /** @description The bases as stored: each base's path and its JSON as plain values. */
    fun basesOf(items: List<JSONObject>): List<Pair<String, Map<String, Any?>>> = items.mapNotNull { item ->
        val path = item.str("path") ?: return@mapNotNull null
        path to (item.optJSONObject("props")?.let(::propsFromJsonObject) ?: emptyMap())
    }

    /**
     * @description Whether the bases came from a server before views: it sends no base's `filters` or `views`
     * (they're properties of a note to it, and a base isn't one).
     */
    fun fromOldServer(bases: List<Pair<String, Map<String, Any?>>>): Boolean =
        bases.isNotEmpty() && bases.all { (_, props) -> BASE_PROPS.none(props::containsKey) }

    /** @description A `.base` file's name, as a brought-in calendar is named (`Family`). */
    fun baseName(path: String): String = path.substringAfterLast('/').removeSuffix(".base")

    /**
     * @description Which view to show and what to subscribe to, from what is stored.
     * @param pref - the phone's choice
     * @param baseItems - the bases subscription's items
     * @param settings - the Calendars note, read
     */
    fun plan(pref: CalendarPref, baseItems: List<JSONObject>, settings: CalendarSettings): ViewPlan {
        val bases = basesOf(baseItems)
        val choices = bases.sortedBy { it.first }.flatMap { (path, parsed) ->
            calendarViewsOf(parsed).map { CalendarChoice(path, it.name, viewMode(viewIn(parsed, it.name) ?: emptyMap()), it.hasReminderRules) }
        }
        val folders = { warnings: List<ViewWarning> -> ViewPlan(pref, null, choices, warnings) }
        val basePath = when (pref) {
            CalendarPref.Folders -> return folders(emptyList())
            CalendarPref.Auto -> AUTO_BASE
            is CalendarPref.View -> pref.base
        }
        val parsed = bases.firstOrNull { it.first == basePath }?.second
        if (parsed != null && fromOldServer(bases)) return folders(listOf(oldServer()))
        // `auto`: the base's first CALENDAR view (its first view may be a table).
        val viewName = if (pref is CalendarPref.View) pref.view else parsed?.let { calendarViewsOf(it).firstOrNull()?.name }.orEmpty()
        val sub = parsed?.takeIf { pref is CalendarPref.View || viewName.isNotEmpty() }?.let { viewSubscription(it, viewName, settings.propertyNames, settings.colorBy) }
        if (parsed == null || sub == null) {
            // `auto` without a calendar in Calendar.base is the folders, as before views: nothing to say.
            return folders(if (pref == CalendarPref.Auto) emptyList() else listOf(ViewWarning("missing", "The phone can't see $basePath › $viewName $SHARED, so it shows the Calendar Folders.")))
        }
        val view = viewIn(parsed, sub.view) ?: return folders(emptyList())
        val warnings = ArrayList<ViewWarning>()
        val sources = arrayListOf(ViewSource(basePath, sub.view, null, view, sub, displayNamesOf(parsed), parsed["filters"]))
        for (include in sub.bringIn) {
            val text = includeText(include)
            val otherPath = resolveBase(include.base, bases.map { it.first }, basePath)
            val other = otherPath?.let { p -> bases.first { it.first == p }.second }
            if (otherPath == null || other == null) {
                warnings.add(ViewWarning("missing", "Couldn't bring in $text: the phone can't see it $SHARED."))
                continue
            }
            val otherView = viewIn(other, include.view)
            val otherName = otherView?.get("name") as? String ?: include.view
            if (otherView == null) {
                warnings.add(ViewWarning("missing", "Couldn't bring in ${baseName(otherPath)}: it has no view called ${otherName.ifEmpty { "anything" }}."))
                continue
            }
            val otherSub = viewSubscription(other, include.view, settings.propertyNames, settings.colorBy)
            if (otherSub == null) {
                warnings.add(ViewWarning("missing", "Couldn't bring in ${baseName(otherPath)} › $otherName: only a Calendar view can be brought in."))
                continue
            }
            val source = ViewSource(otherPath, otherSub.view, baseName(otherPath), otherView, otherSub, displayNamesOf(other), other["filters"])
            if (sources.none { it.subId == source.subId }) sources.add(source)
        }
        val options = readOptions({ view[it] }, settings.propertyNames, false)
        return ViewPlan(pref, ShownView(basePath, sub.view, options, viewMode(view), sources), choices, warnings)
    }

    /** @description Why a view subscription was refused, in words, from the server's error code. */
    private fun refusal(code: String): String = when (code) {
        "too-large" -> "this phone already has the server's 50 subscriptions"
        "bad-request" -> "the server refused its filter"
        else -> "the server answered \"$code\""
    }

    /**
     * @description What a stored view answer says about the server: null when it ran the view, else the line to show.
     * → KEY: a server that runs views answers every lenient subscription with `skipped` (empty when it skipped
     *   nothing); one before views leaves it out and ran the filter strictly. Only that is "update the server";
     *   any other refusal (`Core.fetchView`) names its reason.
     * @param name - the view as the line names it
     * @param main - the view shown (its line says the folders are shown instead), or one brought in
     */
    private fun problem(record: JSONObject, name: String, main: Boolean): ViewWarning? {
        val refused = record.str(REFUSED_KEY)
        if (refused != null) {
            val why = refusal(refused)
            return ViewWarning("missing", if (main) "The phone couldn't load $name ($why), so it shows the Calendar Folders." else "Couldn't bring in $name: $why.")
        }
        if (record.has(SKIPPED_KEY)) return null
        return if (main) oldServer() else ViewWarning("old-server", "Couldn't bring in $name: this server can't run it; update it.")
    }

    /**
     * @description Whether the server answered a formula the view asked for: a server that works out formulas (0.1.36+,
     * with the subscription's `base`) puts `formula.X` in EVERY item's properties, null when it can't; an older one in
     * none. No notes tell nothing, and nothing is said.
     */
    private fun formulaAnswered(id: String, notes: List<JSONObject>): Boolean =
        notes.isEmpty() || notes.any { it.optJSONObject("props")?.has(id) == true }

    /**
     * @description The parts of a stored answer's `skipped` the warning lines name: filter parts (each one the filter
     * the subscription was registered with holds, as written) and formulas (`formula.X`). A plain property name the
     * subscription asks for, and that no filter part is, is left out: a server before `unread` (`UNREAD_KEY`) listed
     * the properties of every note it couldn't read yet there, which would be a line per property.
     * @param record - the stored record (`skipped`, and the registered `spec`)
     */
    fun skippedParts(record: JSONObject): List<String> {
        val skipped = record.strings(SKIPPED_KEY)
        val spec = record.optJSONObject("spec") ?: return skipped
        val leaves = HashSet<String>().also { collectTexts(spec.opt("filter"), it) }
        val props = spec.strings("props").toSet()
        return skipped.filter { it in leaves || isFormulaId(it) || it !in props }
    }

    /** @description Every text in a filter as registered (a string, or `and`/`or`/`not` lists of them), into `into`. */
    private fun collectTexts(filter: Any?, into: MutableSet<String>) {
        when (filter) {
            is String -> into.add(filter)
            is JSONArray -> for (i in 0 until filter.length()) collectTexts(filter.opt(i), into)
            is JSONObject -> for (key in filter.keys()) collectTexts(filter.opt(key), into)
        }
    }

    /**
     * @description The line for the notes a view's answer matched but the server couldn't read yet (`UNREAD_KEY`): one
     * per view, naming a brought-in calendar; null when there are none.
     */
    private fun unreadLine(record: JSONObject, source: ViewSource): ViewWarning? {
        val unread = (record.opt(UNREAD_KEY) as? Number)?.toInt()?.takeIf { it > 0 } ?: return null
        val notes = if (unread == 1) "1 note" else "$unread notes"
        val where = source.from?.let { " in $it" }.orEmpty()
        return ViewWarning("skipped", "$notes$where couldn't be read yet; the phone may show more.")
    }

    /**
     * @description Whether a view's reminder rules give the phone every reminder they give in Obsidian, which then keeps
     * quiet for them. What only makes the phone show MORE (a filter part the server skipped) doesn't stand in the way;
     * what could make it miss one does, as does anything unknown:
     *   - the notes were asked for with another version of the view (its base has just changed);
     *   - the server couldn't read some notes yet, so their dates may be missing;
     *   - a property was left out for the server's limit, or a rule compares one the phone can't read;
     *   - the filter or a rule goes by the time of day or the date, or by a formula, which may (the phone doesn't get its
     *     text): the notes are those of the last fetch, and Obsidian goes by a report for a day;
     *   - the filter reads another note (`link.asFile()`, `file(…)`) or compares links: Obsidian looks only at whether the
     *     note itself, the view's base or the Calendars note changed since the report;
     *   - the view's Limit leaves notes out: which of those its Sort finds equal stay isn't the same everywhere.
     * @param stored - the source's stored record
     * @param notes - its notes
     */
    private fun rulesCertain(source: ViewSource, stored: JSONObject, notes: List<JSONObject>): Boolean {
        val compared = readReminderRules(source.options[REMINDER_RULES_KEY]).filter { it.reminders.isNotEmpty() }
            .ifEmpty { return false }
            .flatMap { rule -> rule.conditions.map { it.property } }
        val spec = stored.optJSONObject("spec") ?: return false
        val wanted = source.spec(ZONE_ASIDE)
        if (listOf("filter", "props").any { !sameSpec(JSONObject().put(it, spec.opt(it)), JSONObject().put(it, wanted.opt(it))) }) return false
        if (((stored.opt(UNREAD_KEY) as? Number)?.toInt() ?: 0) > 0 || viewProps(source.subscription).cut.isNotEmpty()) return false
        if (source.subscription.limit?.let { notes.size > it } == true) return false
        // The view's own, not the one registered: the phone's window of dates (`viewSpec`) has `today()` in it.
        val filter = HashSet<String>().also { collectTexts(jsonValue(source.subscription.filter), it) }
        return filter.none(CHANGES_BY_ITSELF::containsMatchIn) && compared.none { isFormulaId(it) || it in source.subscription.unsupported }
    }

    /** @description The line for a server before views. */
    private fun oldServer() = ViewWarning("old-server", "This server can't show calendar views yet; update it. The phone shows the Calendar Folders.")

    /**
     * @description The plan with the stored answers read: the view shown only once its own notes are stored by a
     * server that ran it (`problem`); a brought-in calendar that wasn't is left out with a line; each filter part
     * the server skipped (`skippedParts`), the notes it couldn't read yet (`unreadLine`), each property only Obsidian
     * can read, each formula the server didn't answer (one before
     * 0.1.36) or couldn't work out for some notes (`formulaAnswered`, `skipped`), and each property past the
     * server's 50 (`viewProps`) gets a line, each line once.
     * @param record - a subscription's stored record (`spec`, `items`, `skipped`, or `refused`), or null
     */
    fun resolve(plan: ViewPlan, record: (String) -> JSONObject?): ResolvedView {
        val shown = plan.shown ?: return ResolvedView(plan, null, emptyList(), plan.warnings)
        val warnings = ArrayList(plan.warnings)
        val main = record(shown.sources.first().subId) ?: return ResolvedView(plan, null, emptyList(), warnings)
        problem(main, "${shown.base} › ${shown.view}", main = true)?.let {
            warnings.add(it)
            return ResolvedView(plan, null, emptyList(), warnings)
        }
        val sources = ArrayList<SourceItems>()
        for (source in shown.sources) {
            val stored = record(source.subId) ?: continue
            val problem = if (source.from == null) null else problem(stored, "${source.from} › ${source.view}", main = false)
            if (problem != null) {
                warnings.add(problem)
                continue
            }
            val items = stored.optJSONArray("items")
            val notes = (0 until (items?.length() ?: 0)).mapNotNull { items?.optJSONObject(it) }
            val skipped = skippedParts(stored)
            sources.add(SourceItems(source, notes, rulesCertain(source, stored, notes)))
            val formulas = source.subscription.formulas
            // A formula the server couldn't work out is named in `skipped` too: its own line below, not "may show more".
            for (part in skipped) if (part !in formulas) warnings.add(ViewWarning("skipped", "The phone can't apply «$part»; it may show more."))
            unreadLine(stored, source)?.let(warnings::add)
            for (id in source.subscription.unsupported + formulas.filter { !formulaAnswered(it, notes) }) {
                warnings.add(ViewWarning("unsupported", "The phone can't read «$id», so the rules, colours and sorting that use it act as if it were empty."))
            }
            for (id in formulas.filter { it in skipped && formulaAnswered(it, notes) }) {
                warnings.add(ViewWarning("unsupported", "The server couldn't work out «$id» as Obsidian would for some notes, so the rules, colours and sorting that use it act as if it were empty for them."))
            }
            val cut = viewProps(source.subscription).cut
            if (cut.isNotEmpty()) {
                val names = cut.joinToString(", ") { "«$it»" }
                warnings.add(ViewWarning("unsupported", "The server sends at most 50 properties, so the phone leaves out $names of ${source.view}; what reads them acts as if they were empty."))
            }
        }
        return ResolvedView(plan, shown, sources, warnings.distinct())
    }

    /**
     * @description The contract's `CalendarView` (`Snapshot.calendar`).
     * @param item - a stored note item as the contract's `NoteItem` (`Core.noteItemJson`)
     */
    fun toJson(view: ResolvedView, item: (JSONObject) -> JSONObject): JSONObject {
        val shown = view.shown?.let { s ->
            val sources = JSONArray()
            for ((source, items) in view.sources) {
                val notes = JSONArray()
                items.forEach { notes.put(item(it)) }
                sources.put(
                    JSONObject().put("base", source.base).put("view", source.view).put("from", source.from ?: JSONObject.NULL)
                        .put("options", jsonValue(source.options)).put("items", notes)
                        .put("displayNames", jsonValue(source.displayNames)).put("baseFilters", jsonValue(source.baseFilters)),
                )
            }
            JSONObject().put("base", s.base).put("view", s.view).put("mode", s.mode.key)
                .put("weekNumbers", s.options.weekNumbers).put("days", s.options.days ?: JSONObject.NULL)
                .put("firstHour", s.options.firstHour).put("weekHeadings", s.options.weekHeadings).put("sources", sources)
        }
        val choices = JSONArray()
        view.plan.choices.forEach { choices.put(JSONObject().put("base", it.base).put("view", it.view).put("mode", it.mode.key).put("hasReminderRules", it.hasReminderRules)) }
        val warnings = JSONArray()
        view.warnings.forEach { warnings.put(JSONObject().put("kind", it.kind).put("text", it.text)) }
        return JSONObject().put("pref", view.plan.pref.toJson()).put("shown", shown ?: JSONObject.NULL).put("choices", choices).put("warnings", warnings)
    }
}

/** The stored record key marking a view subscription the server refused (with its error code); see `Core.fetchView`. */
const val REFUSED_KEY = "refused"
