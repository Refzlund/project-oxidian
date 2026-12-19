/*
    ──────────────────────────────
         Bases calendar views
    ──────────────────────────────
    A port of packages/calendar/src/views/ (pattern, style-rules, reminder-rules, view-options,
    includes, view-types, view-sort, view-entries, view-subscription; of view-properties only the ids
    the subscription asks for, since only the app's screens show the rows): how a calendar view of a `.base` file
    reads its notes and options. The app gets each base as JSON from the server (its YAML's
    `filters` and `views`) and the notes a view lets through; this file turns them into the
    entries the widgets draw and the reminders ring, as the plugin and the app's screens do with
    the TypeScript. Tested against examples.json's `views` (ExamplesTest.kt).

    → KEY: a faithful port. A difference from the TypeScript is a bug here, not an improvement;
      change both, and the examples, together.
    → KEY: a view's object, a base and a note's properties are plain values as `propsFromJsonObject`
      gives them (String, Long, Double, Boolean, List, Map, null). JavaScript's `undefined` and
      `null` both read as null; every rule below treats them alike, as the TypeScript does.
    → The phone has no Obsidian: a formula a view reads is the server's answer in the note's properties
      (`answeredValue`, server 0.1.36+), a file property is read from the note's path (`fileValue`) or not at
      all; Style icons draw only when they're emojis.
*/
package com.uidini.oxidian.calendar

import java.text.Collator
import java.util.Locale

// ── View types (view-types.ts) ──

/** The view type in a `.base` file. */
const val VIEW_ID = "oxidian-calendar"

/** A calendar's layout (`CalendarMode`), by its saved name. */
enum class CalendarMode(val key: String) {
    DAY("day"), WEEK("week"), MONTH("month"), SCHEDULE("schedule");

    companion object {
        /** @description A saved layout name, or null for anything else (`modeOf`). */
        fun of(value: Any?): CalendarMode? = entries.firstOrNull { it.key == value }
    }
}

/** The old view types, and the layout each now opens on. */
val LEGACY_VIEW_TYPES: Map<String, CalendarMode> = linkedMapOf(
    "oxidian-calendar-month" to CalendarMode.MONTH,
    "oxidian-calendar-week" to CalendarMode.WEEK,
    "oxidian-calendar-schedule" to CalendarMode.SCHEDULE,
)

/** Every type a calendar view is saved as: Calendar, and the three it replaced. */
val CALENDAR_TYPES: List<String> = listOf(VIEW_ID) + LEGACY_VIEW_TYPES.keys

/** The view option the Style rules are saved in. */
const val STYLE_KEY = "entryStyles"

/** The view option the reminder rules are saved in. */
const val REMINDER_RULES_KEY = "entryReminders"

private val ONE_DAY = Regex("[\"']?1[\"']?")

/**
 * @description The layout an old calendar view type opens on: the one it was, except an old week view
 * showing one day (`days: 1`), which opens on the Day layout.
 * @param type - the view's saved `type`
 * @param days - its saved `days`
 * @returns null for a type that isn't an old calendar type
 */
fun legacyMode(type: Any?, days: Any?): CalendarMode? {
    val was = (type as? String)?.let { LEGACY_VIEW_TYPES[it] } ?: return null
    return if (was == CalendarMode.WEEK && ONE_DAY.matches(if (days == null) "" else jsString(days))) CalendarMode.DAY else was
}

/**
 * @description The layout a view (as parsed from the `.base` file) opens on: its saved `mode`, else the
 * layout its old type was, else the month.
 * @param view - one item of the base's `views:` list
 */
fun viewMode(view: Map<String, Any?>): CalendarMode =
    CalendarMode.of(view[OPTION.MODE]) ?: legacyMode(view["type"], view[OPTION.DAYS]) ?: CalendarMode.MONTH

/** One calendar view of a base, as a list of calendars shows it. */
data class CatalogView(
    val name: String,
    /** The view has reminder rules that give any reminder. */
    val hasReminderRules: Boolean,
)

/** @description The base's `views:` list, or null when it has none (or isn't a base). */
private fun viewsOf(parsed: Any?): List<*>? = (parsed as? Map<*, *>)?.get("views") as? List<*>

/**
 * @description A view object's options as plain values (its keys are always text in JSON); a list reads as a view
 * with no options, as JavaScript's `typeof … === 'object'` takes it.
 */
@Suppress("UNCHECKED_CAST")
private fun asView(value: Any?): Map<String, Any?>? = if (value is List<*>) emptyMap() else value as? Map<String, Any?>

/**
 * @description A base's calendar views, in the base's order; views without a name are left out.
 * @param parsed - the `.base` file as parsed (the server's JSON of it)
 * @returns empty for a base with none, or anything that isn't a base
 */
fun calendarViewsOf(parsed: Any?, calendarTypes: List<String> = CALENDAR_TYPES, reminderKey: String = REMINDER_RULES_KEY): List<CatalogView> =
    viewsOf(parsed).orEmpty().mapNotNull(::asView)
        .filter { it["type"] in calendarTypes }
        .filter { (it["name"] as? String).orEmpty().isNotEmpty() }
        .map { view -> CatalogView(view["name"] as String, readReminderRules(view[reminderKey]).any { it.reminders.isNotEmpty() }) }

/**
 * @description A base's view by name, as parsed; the first view for an empty name.
 * @returns null when the base has no such view
 */
fun viewIn(parsed: Any?, name: String): Map<String, Any?>? {
    val objects = viewsOf(parsed)?.mapNotNull(::asView) ?: return null
    return if (name.isNotEmpty()) objects.firstOrNull { it["name"] == name } else objects.firstOrNull()
}

// ── Pattern (pattern.ts) ──

/** A view's pattern: "Repeat every entry" and "Stop at". */
data class Pattern(
    val rule: Rule,
    /** The rule as the option says it ("Every year"). */
    val text: String,
    /** The note property each entry's repeating stops at (a property id such as `note.Date of Passing`); null for never. */
    val until: String?,
)

/**
 * @description Reads a view's pattern from its options.
 * @param rule - the saved "Repeat every entry"; empty or unreadable for none
 * @param until - the saved "Stop at" property id, or nothing
 */
fun readPattern(rule: Any?, until: Any?): Pattern? {
    val text = (rule as? String)?.let(::jsTrim).orEmpty()
    val parsed = if (text.isNotEmpty()) parseRule(text) else null
    parsed ?: return null
    val stop = (until as? String)?.let(::jsTrim)?.takeIf { it.isNotEmpty() }
    return Pattern(parsed, text, stop)
}

private val FILE_OR_FORMULA = Regex("(?:file|formula)\\.[\\s\\S]*", RegexOption.IGNORE_CASE)
private val NOTE_PREFIX = Regex("^note\\.", RegexOption.IGNORE_CASE)

/**
 * @description The note property a property id names: `note.Date of Passing` → `Date of Passing`; a file
 * property or formula names none, so null.
 */
fun notePropertyOf(id: String): String? {
    if (FILE_OR_FORMULA.matches(id)) return null
    return jsTrim(id.replaceFirst(NOTE_PREFIX, "")).ifEmpty { null }
}

/**
 * @description An entry as the view's pattern repeats it: given the rule, stopped at the note's "Stop at"
 * date, and marked read-only (`pattern`). An entry that repeats by itself, or no pattern, gives it back.
 * @param frontmatter - the note's properties as written, for the "Stop at" date
 */
fun <F> withPattern(entry: ViewEntry<F>, pattern: Pattern?, frontmatter: Map<String, Any?>): ViewEntry<F> {
    if (pattern == null || entry.event.rule != null || entry.event.ink) return entry
    val name = pattern.until?.let(::notePropertyOf)
    val stop = name?.let { parseWhen(Props.get(frontmatter, it))?.day }
    return entry.copy(event = entry.event.copy(rule = pattern.rule, until = stop), pattern = pattern.text)
}

// ── Style rules (style-rules.ts) ──

/** The comparisons a condition can make. */
val OPERATORS: List<String> = listOf("is", "is not", "contains", "does not contain", "is empty", "is not empty")

/** One condition of a rule. */
data class Condition(
    /** The property compared, as Bases names it: `note.Nationality`, `file.name`, `formula.age`. */
    val property: String,
    /** One of [OPERATORS]. */
    val operator: String,
    /** What it is compared with; unused by "is empty" and "is not empty". */
    val value: String,
)

/** Conditions that pick entries: every one must hold (`all`), or any one; none picks every entry. */
data class Matching(val match: String, val conditions: List<Condition>)

/** One style rule: icons and text before the title, and a colour, for the entries it matches. */
data class StyleRule(
    val match: String,
    val conditions: List<Condition>,
    /** Emojis or Obsidian icon ids, in order. */
    val icons: List<String>,
    val prefix: String,
    /** A CSS colour, or empty to leave the colour. */
    val color: String,
)

/** What the matching rules do to one entry, added up. */
data class EntryStyle(
    val icons: List<String>,
    val prefix: String,
    /** Null when no matching rule gives one. */
    val color: String?,
)

/** @description A saved text: a string, or a number written as JavaScript writes it; else empty. */
private fun savedText(value: Any?): String = when (value) {
    is String -> value
    is Number -> jsString(value)
    else -> ""
}

/**
 * @description The rules saved in a view, read leniently: anything not a rule is dropped, missing parts
 * take their defaults.
 * @param saved - the view's `entryStyles` option
 */
fun readRules(saved: Any?): List<StyleRule> {
    if (saved !is List<*>) return emptyList()
    return saved.mapNotNull(::objectOf).map { raw ->
        val matching = readMatch(raw)
        StyleRule(
            match = matching.match,
            conditions = matching.conditions,
            icons = ((raw["icons"] as? List<*>) ?: emptyList<Any?>()).map(::savedText).filter { it.isNotEmpty() },
            prefix = savedText(raw["prefix"]),
            color = jsTrim(savedText(raw["color"])),
        )
    }
}

/**
 * @description A saved item read as JavaScript's `typeof x === 'object'` takes it: a map as it is, a list as an
 * object with no properties (so a condition saved as a list compares nothing and never holds); null otherwise.
 */
private fun objectOf(item: Any?): Map<*, *>? = when (item) {
    is Map<*, *> -> item
    is List<*> -> emptyMap<Any?, Any?>()
    else -> null
}

/** @description A saved rule's `match` and `conditions`, read leniently. */
fun readMatch(raw: Map<*, *>): Matching {
    val conditions = ((raw["conditions"] as? List<*>) ?: emptyList<Any?>()).mapNotNull(::objectOf).map { c ->
        val operator = savedText(c["operator"])
        Condition(jsTrim(savedText(c["property"])), if (operator in OPERATORS) operator else "is", savedText(c["value"]))
    }
    return Matching(if (raw["match"] == "any") "any" else "all", conditions)
}

private val LINK_TARGET = Regex("\\[\\[([^\\]|#]+)(?:[#|][^\\]]*)?\\]\\]")

/** @description A value as compared: trimmed, a link by its target, capitals ignored. */
private fun comparable(value: String): String {
    val trimmed = jsTrim(value)
    val target = LINK_TARGET.matchEntire(trimmed)?.groupValues?.get(1) ?: trimmed
    return target.lowercase(Locale.ROOT)
}

/**
 * @description Whether one condition holds for an entry.
 * @param read - the entry's values of a property, as text (a list gives each item; empty for none)
 */
fun holds(condition: Condition, read: (String) -> List<String>): Boolean {
    if (condition.property.isEmpty()) return false
    val values = read(condition.property).map(::comparable).filter { it.isNotEmpty() }
    val wanted = comparable(condition.value)
    return when (condition.operator) {
        "is empty" -> values.isEmpty()
        "is not empty" -> values.isNotEmpty()
        "is not" -> wanted !in values
        "contains" -> values.any { it.contains(wanted) }
        "does not contain" -> values.none { it.contains(wanted) }
        else -> wanted in values
    }
}

/**
 * @description A note's values of a property a condition compares, as text: a note property from the
 * note's own frontmatter, each list item on its own; a file property or formula through [throughBases].
 */
fun valuesOf(frontmatter: Map<String, Any?>, id: String, throughBases: (String) -> String?): List<String> {
    if (!FILE_OR_FORMULA.matches(id)) return Props.list(Props.get(frontmatter, notePropertyOf(id) ?: id))
    val text = throughBases(id)
    return if (!text.isNullOrEmpty() && text != "null") listOf(text) else emptyList()
}

/** @description Whether a rule applies to an entry: no conditions means every entry. */
fun applies(rule: Matching, read: (String) -> List<String>): Boolean {
    if (rule.conditions.isEmpty()) return true
    return if (rule.match == "any") rule.conditions.any { holds(it, read) } else rule.conditions.all { holds(it, read) }
}

/**
 * @description What the rules do to one entry, added up in order: icons and prefixes add up, the last
 * colour wins; null when no rule does anything to it.
 */
fun styleFor(rules: List<StyleRule>, read: (String) -> List<String>): EntryStyle? {
    val icons = ArrayList<String>()
    var prefix = ""
    var color: String? = null
    for (rule in rules) {
        if (!applies(Matching(rule.match, rule.conditions), read)) continue
        icons.addAll(rule.icons)
        prefix += rule.prefix
        if (rule.color.isNotEmpty()) color = rule.color
    }
    return if (icons.isNotEmpty() || prefix.isNotEmpty() || color != null) EntryStyle(icons, prefix, color) else null
}

/**
 * Code points that are emoji pictographs (Unicode's Extended_Pictographic, emoji-data 15), regional
 * indicators (flags) and the keycap mark, as inclusive `from, to` pairs: a copy of the shared table,
 * packages/calendar/examples/emoji-ranges.json, which entry-label.ts reads (ExamplesTest checks the copy).
 * → NOTE: a fixed table, never `\p{Extended_Pictographic}`: that property follows each runtime's Unicode
 *   version (and the JVM and Android's ICU even spell it differently), and the widgets and the app's screens
 *   must agree on every icon.
 */
internal val EMOJI_RANGES: IntArray = intArrayOf(
    0x00A9, 0x00A9, 0x00AE, 0x00AE, 0x203C, 0x203C, 0x2049, 0x2049, 0x20E3, 0x20E3, 0x2122, 0x2122, 0x2139, 0x2139,
    0x2194, 0x2199, 0x21A9, 0x21AA, 0x231A, 0x231B, 0x2328, 0x2328, 0x2388, 0x2388, 0x23CF, 0x23CF, 0x23E9, 0x23F3,
    0x23F8, 0x23FA, 0x24C2, 0x24C2, 0x25AA, 0x25AB, 0x25B6, 0x25B6, 0x25C0, 0x25C0, 0x25FB, 0x25FE, 0x2600, 0x2605,
    0x2607, 0x2612, 0x2614, 0x2685, 0x2690, 0x2705, 0x2708, 0x2712, 0x2714, 0x2714, 0x2716, 0x2716, 0x271D, 0x271D,
    0x2721, 0x2721, 0x2728, 0x2728, 0x2733, 0x2734, 0x2744, 0x2744, 0x2747, 0x2747, 0x274C, 0x274C, 0x274E, 0x274E,
    0x2753, 0x2755, 0x2757, 0x2757, 0x2763, 0x2767, 0x2795, 0x2797, 0x27A1, 0x27A1, 0x27B0, 0x27B0, 0x27BF, 0x27BF,
    0x2934, 0x2935, 0x2B05, 0x2B07, 0x2B1B, 0x2B1C, 0x2B50, 0x2B50, 0x2B55, 0x2B55, 0x3030, 0x3030, 0x303D, 0x303D,
    0x3297, 0x3297, 0x3299, 0x3299, 0x1F000, 0x1F0FF, 0x1F10D, 0x1F10F, 0x1F12F, 0x1F12F, 0x1F16C, 0x1F171,
    0x1F17E, 0x1F17F, 0x1F18E, 0x1F18E, 0x1F191, 0x1F19A, 0x1F1AD, 0x1F1FF, 0x1F201, 0x1F20F, 0x1F21A, 0x1F21A,
    0x1F22F, 0x1F22F, 0x1F232, 0x1F23A, 0x1F23C, 0x1F23F, 0x1F249, 0x1F3FA, 0x1F400, 0x1F53D, 0x1F546, 0x1F64F,
    0x1F680, 0x1F6FF, 0x1F774, 0x1F77F, 0x1F7D5, 0x1F7FF, 0x1F80C, 0x1F80F, 0x1F848, 0x1F84F, 0x1F85A, 0x1F85F,
    0x1F888, 0x1F88F, 0x1F8AE, 0x1F8FF, 0x1F90C, 0x1F93A, 0x1F93C, 0x1F945, 0x1F947, 0x1FAFF, 0x1FC00, 0x1FFFD,
)

/** @description Whether a Style icon is an emoji (a flag, a pictograph) rather than an Obsidian icon id. */
fun isEmojiIcon(icon: String): Boolean = icon.codePoints().anyMatch { cp ->
    var i = 0
    var hit = false
    while (i < EMOJI_RANGES.size && !hit) {
        hit = cp >= EMOJI_RANGES[i] && cp <= EMOJI_RANGES[i + 1]
        i += 2
    }
    hit
}

/**
 * @description An entry's title as the phone draws it (entry-label.ts): its style's emoji icons, each
 * followed by a space (the plugin draws a gap after each), then its prefix, then the title. Obsidian icon ids
 * are left out: only Obsidian can draw them.
 * @example entryLabel(EntryStyle(listOf("🇩🇰", "cake"), "", null), "Karen") == "🇩🇰 Karen"
 */
fun entryLabel(style: EntryStyle?, title: String): String {
    style ?: return title
    return style.icons.filter(::isEmojiIcon).joinToString("") { "$it " } + style.prefix + title
}

// ── Reminder rules (reminder-rules.ts) ──

/** One reminder rule: conditions, and the reminders the entries they match get (in a note's words). */
data class ReminderRule(val match: String, val conditions: List<Condition>, val reminders: List<String>)

/**
 * @description The reminder rules saved in a view, read leniently: a reminder the engine can't read (or
 * "None") is left out.
 * @param saved - the view's `entryReminders` option
 */
fun readReminderRules(saved: Any?): List<ReminderRule> {
    if (saved !is List<*>) return emptyList()
    return saved.mapNotNull(::objectOf).map { raw ->
        val reminders = ((raw["reminders"] as? List<*>) ?: emptyList<Any?>())
            .mapNotNull { (it as? String)?.let(::parseReminder) as? Reminder }
            .map(::formatReminder)
        val matching = readMatch(raw)
        ReminderRule(matching.match, matching.conditions, reminders)
    }
}

/**
 * @description The reminders the rules give one entry, each once, in the rules' order; empty when none.
 * @param read - the entry's values of a property, as text ([valuesOf])
 */
fun remindersFor(rules: List<ReminderRule>, read: (String) -> List<String>): List<Reminder> {
    val seen = HashSet<String>()
    val out = ArrayList<Reminder>()
    for (rule in rules) {
        if (rule.reminders.isEmpty() || !applies(Matching(rule.match, rule.conditions), read)) continue
        for (text in rule.reminders) {
            val reminder = parseReminder(text) as? Reminder ?: continue
            if (!seen.add(formatReminder(reminder))) continue
            out.add(reminder)
        }
    }
    return out
}

// ── Includes (includes.ts) ──

/** A calendar view in another base, brought into this one. */
data class Include(
    /** The `.base` file as the list item holds it: a path or a link. */
    val base: String,
    /** Its view's name; empty for the base's first view. */
    val view: String,
)

/** @description One "Bring in calendars" item as text: `path/to/Base.base#View`, or the path alone. */
fun includeText(include: Include): String = if (include.view.isNotEmpty()) "${include.base}#${include.view}" else include.base

private val LINK_EDGES = Regex("^!?\\[\\[|\\]\\]\\z")

/** @description One list item read back: everything after the LAST `#` is the view. */
fun readIncludeText(text: String): Include? {
    val trimmed = jsTrim(text).replace(LINK_EDGES, "")
    if (trimmed.isEmpty()) return null
    val hash = trimmed.lastIndexOf('#')
    if (hash < 0) return Include(trimmed, "")
    val base = jsTrim(trimmed.substring(0, hash))
    return if (base.isNotEmpty()) Include(base, jsTrim(trimmed.substring(hash + 1))) else null
}

/**
 * @description The calendars a view brings in: its list, then the first version's single choice, each once.
 * @param list - the saved `bringIn` list
 */
fun readIncludes(list: Any?, legacyBase: Any?, legacyView: Any?): List<Include> {
    val items = (if (list is List<*>) list else if (list is String) listOf(list) else emptyList()).map { (it as? String)?.let(::readIncludeText) }
    val legacy = (legacyBase as? String)?.let(::jsTrim)?.takeIf { it.isNotEmpty() }?.let { Include(it, (legacyView as? String)?.let(::jsTrim).orEmpty()) }
    val out = ArrayList<Include>()
    for (include in items + legacy) if (include != null && out.none { includeText(it) == includeText(include) }) out.add(include)
    return out
}

private val LINK_OPEN = Regex("^!?\\[\\[")
private val LINK_CLOSE = Regex("\\]\\]\\z")

/**
 * @description Where to look for the `.base` file an `Include.base` names: the paths to try, in order, and
 * the text to resolve as a link.
 * @return the link and the paths
 */
fun baseCandidates(base: String): Pair<String, List<String>> {
    val link = jsTrim(base.replaceFirst(LINK_OPEN, "").replaceFirst(LINK_CLOSE, "").split('|')[0])
    return link to listOf(link, "$link.base")
}

/** JavaScript's `localeCompare` as Bun's ICU root locale orders text. */
private val ROOT_COLLATOR: Collator = Collator.getInstance(Locale.ROOT)

/**
 * @description The `.base` file an `Include.base` names, among the bases the phone knows: by path, then
 * by path with `.base` added, then as a link (by name or the end of its path, capitals ignored). Several
 * matching a link: the one in `from`'s folder, else the shortest path, else the first by path.
 * @param basePaths - every `.base` path the phone knows (its `bases` subscription)
 * @param from - the path of the base doing the bringing in; null when unknown
 * @returns the path, or null when no base matches
 */
fun resolveBase(base: String, basePaths: List<String>, from: String? = null): String? {
    val (link, paths) = baseCandidates(base)
    if (link.isEmpty()) return null
    for (path in paths) if (path in basePaths) return path
    val lowerLink = link.lowercase(Locale.ROOT)
    val wanted = if (lowerLink.endsWith(".base")) lowerLink else "$lowerLink.base"
    val matches = basePaths.filter { val lower = it.lowercase(Locale.ROOT); lower == wanted || lower.endsWith("/$wanted") }
    if (matches.isEmpty()) return null
    val folder = { path: String -> if (path.contains('/')) path.substring(0, path.lastIndexOf('/')) else "" }
    val home = from?.let(folder)
    return matches.sortedWith(
        compareBy<String> { if (folder(it) == home) 0 else 1 }.thenBy { it.length }.thenComparator { a, b -> ROOT_COLLATOR.compare(a, b) },
    ).first()
}

// ── View options (view-options.ts) ──

/** Option keys in the `.base` file. */
object OPTION {
    const val MODE = "mode"
    const val WEEK_START = "weekStart"
    const val WEEK_NUMBERS = "weekNumbers"
    const val CLOCK = "clock"
    const val DAYS = "days"
    const val FIRST_HOUR = "firstHour"
    const val WEEK_HEADINGS = "weekHeadings"
    const val COLOR_BY = "colorBy"
    const val REPEAT_ALL = "repeatAll"
    const val REPEAT_UNTIL = "repeatUntil"
    const val BRING_IN = "bringIn"
    const val LEGACY_INCLUDE_BASE = "includeBase"
    const val LEGACY_INCLUDE_VIEW = "includeView"
    const val PROPERTIES_PREFIX = "properties:"
    const val LEGACY_START = "startDate"
    const val LEGACY_END = "endDate"
}

/** The fields a view can override; the rest follow the vault's lists. */
val VIEW_FIELDS: List<Field> = listOf(Field.START, Field.END, Field.TITLE, Field.REPEAT, Field.LOCATION, Field.REMINDERS, Field.COLOR)

/** The options as a view uses them (`ViewOptions`). */
data class ViewOptions(
    val mode: CalendarMode,
    /** ISO weekday the week starts on: 1 Monday, 6 Saturday, 7 Sunday. */
    val weekStart: Int,
    val weekNumbers: Boolean,
    val hour12: Boolean,
    /** Week layout: days across; null when the base doesn't say. */
    val days: Int?,
    /** Day and Week layouts: the hour at the top. */
    val firstHour: Int,
    val weekHeadings: Boolean,
    /** The property this view colours by (a Bases property id); null: the vault's. */
    val colorBy: String?,
    val names: PropertyNames,
    val pattern: Pattern?,
    val includes: List<Include>,
)

/** @description A saved list of property names: a list, or text with commas. */
private fun namesIn(value: Any?): List<String> {
    val items = if (value is List<*>) value else if (value is String) value.split(',') else emptyList()
    return items.map { if (it is String || it is Number) jsTrim(jsString(it)) else "" }.filter { it.isNotEmpty() }
}

/** @description The property a Calendar Bases `startDate`/`endDate` names: `note.start date` → `start date`. */
fun legacyProperty(value: Any?): String? {
    if (value !is String || jsTrim(value).isEmpty()) return null
    return notePropertyOf(jsTrim(value))
}

/**
 * @description The lists a view uses: its own Properties options over the vault's.
 * @param get - the view's saved options
 * @param vaultNames - the Calendars note's `propertyNames` (its overrides)
 */
fun viewNames(get: (String) -> Any?, vaultNames: Map<Field, List<String>>): PropertyNames {
    val overrides = LinkedHashMap<Field, List<String>>()
    for (field in VIEW_FIELDS) overrides[field] = namesIn(get("${OPTION.PROPERTIES_PREFIX}${field.key}"))
    val legacy = mapOf(Field.START to legacyProperty(get(OPTION.LEGACY_START)), Field.END to legacyProperty(get(OPTION.LEGACY_END)))
    for ((field, name) in legacy) if (name != null && overrides[field].isNullOrEmpty()) overrides[field] = listOf(name)
    return propertyNames(overrides, propertyNames(vaultNames))
}

/** Decimal text as JavaScript's `Number` reads it (Java's parser also takes `7d` and `0x1p3`, which JavaScript doesn't). */
private val JS_DECIMAL = Regex("[+-]?(?:[0-9]+\\.?[0-9]*|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?|[+-]?Infinity")

/**
 * @description JavaScript's `Number(value)` for a saved option, so `days` and `firstHour` read as the
 * TypeScript reads them ("7" and 7 alike; blank text is 0; anything else NaN).
 * → NOTE: hex and binary text (`0x10`) read as NaN here; JavaScript reads them as numbers. No option is
 *   written that way.
 */
private fun jsNumberOf(value: Any?): Double = when (value) {
    null -> Double.NaN
    is Boolean -> if (value) 1.0 else 0.0
    is Number -> value.toDouble()
    is String -> jsTrim(value).let { if (it.isEmpty()) 0.0 else if (JS_DECIMAL.matches(it)) it.toDouble() else Double.NaN }
    is List<*> -> if (value.isEmpty()) 0.0 else if (value.size == 1) jsNumberOf(jsString(value[0])) else Double.NaN
    else -> Double.NaN
}

/**
 * @description Reads the options back from the view.
 * @param get - the view's saved options (null when unset)
 * @param vaultNames - the Calendars note's property lists
 * @param defaultHour12 - the 12-hour choice when the base says "auto"
 */
fun readOptions(get: (String) -> Any?, vaultNames: Map<Field, List<String>>, defaultHour12: Boolean): ViewOptions {
    val weekStartText = (get(OPTION.WEEK_START)?.let(::jsString) ?: "monday").lowercase(Locale.ROOT)
    val weekStart = when (weekStartText) {
        "sunday" -> 7
        "saturday" -> 6
        else -> 1
    }
    val clock = get(OPTION.CLOCK)?.let(::jsString) ?: "auto"
    val daysValue = jsNumberOf(get(OPTION.DAYS))
    val days = if (daysValue == 3.0 || daysValue == 5.0 || daysValue == 7.0) daysValue.toInt() else null
    val hourRaw = get(OPTION.FIRST_HOUR)
    val hour = jsNumberOf(hourRaw)
    // JavaScript's Math.round: halves round up.
    val firstHour = if (hour.isFinite() && hourRaw != null) Math.floor(hour + 0.5).coerceIn(0.0, 23.0).toInt() else 7
    val colorBy = (get(OPTION.COLOR_BY) as? String)?.let(::jsTrim)?.takeIf { it.isNotEmpty() }
    val weekNumbers = get(OPTION.WEEK_NUMBERS).let { it != false && it != "false" }
    return ViewOptions(
        mode = CalendarMode.of(get(OPTION.MODE)) ?: CalendarMode.MONTH,
        weekStart = weekStart,
        weekNumbers = weekNumbers,
        hour12 = if (clock == "12") true else if (clock == "24") false else defaultHour12,
        days = days,
        firstHour = firstHour,
        weekHeadings = get(OPTION.WEEK_HEADINGS).let { it == true || it == "true" },
        colorBy = colorBy,
        names = viewNames(get, vaultNames),
        pattern = readPattern(get(OPTION.REPEAT_ALL), get(OPTION.REPEAT_UNTIL)),
        includes = readIncludes(get(OPTION.BRING_IN), get(OPTION.LEGACY_INCLUDE_BASE), get(OPTION.LEGACY_INCLUDE_VIEW)),
    )
}

// ── Sort and Limit (view-sort.ts) ──

/** One key of a view's Sort: a Bases property id and its direction, `ASC` or `DESC`. */
data class SortKey(val property: String, val direction: String)

/**
 * An entry's place in its view's Sort: the keys it was read with, and its value of each in their order. A
 * value is a Double, a Boolean, a String, or null for none (sorted last).
 */
data class EntrySort(val keys: List<SortKey>, val values: List<Any?>)

/** The order Obsidian uses when a view has no Sort (`file.name` ascending). */
val NAME_SORT: List<SortKey> = listOf(SortKey("file.name", "ASC"))

/** @description A property id as Obsidian stores it: no known prefix is a note property; a bare `file` is `file.file`. */
fun propertyId(id: String): String = when {
    id.startsWith("note.") || id.startsWith("formula.") || id.startsWith("file.") -> id
    id == "file" -> "file.file"
    else -> "note.$id"
}

/**
 * @description A view's Sort from its saved `sort:` list, as Obsidian reads it: each item's `property` (an old
 * file's `column` winning when it says anything) with a `direction` of exactly `ASC` or `DESC`.
 */
fun readSort(value: Any?): List<SortKey> {
    if (value !is List<*>) return emptyList()
    val keys = ArrayList<SortKey>()
    for (item in value) {
        val saved = item as? Map<*, *> ?: continue
        val column = saved["column"]
        // JavaScript's `column || property`: an empty, false or zero column says nothing.
        val property = if (column != null && column != "" && column != false && column != 0L && column != 0.0) column else saved["property"]
        val direction = saved["direction"]
        if (property !is String || property.isEmpty() || (direction != "ASC" && direction != "DESC")) continue
        keys.add(SortKey(propertyId(property), direction as String))
    }
    return keys
}

/** @description A view's Limit as Obsidian reads it: a number above 0, else null. */
fun readLimit(value: Any?): Double? = (value as? Number)?.toDouble()?.takeIf { it.isFinite() && it > 0 }

/** @description A property's value as the Sort compares it; a list reads as its items joined, as Obsidian prints it. */
private fun sortValue(value: Any?): Any? = when (value) {
    is Boolean -> value
    is Number -> value.toDouble().takeIf { it.isFinite() }
    is String -> jsTrim(value).ifEmpty { null }
    is List<*> -> value.filter { it != null && it !is Map<*, *> && it !is List<*> }.map { jsTrim(jsString(it)) }.filter { it.isNotEmpty() }
        .takeIf { it.isNotEmpty() }?.joinToString(", ")
    else -> null
}

/**
 * @description A note's value of each Sort key: a note property from the note's own properties, a file property
 * or formula through [throughBases].
 * @param throughBases - Bases' value of a file property or formula: its text, or (the phone, [answeredSortValue]) a
 *   formula as the server sent it, so a number stays a number; null (or the text `null`) for none
 */
fun sortValuesOf(keys: List<SortKey>, properties: Map<String, Any?>, throughBases: (String) -> Any?): List<Any?> = keys.map { key ->
    if (!FILE_OR_FORMULA.matches(key.property)) sortValue(Props.get(properties, notePropertyOf(key.property) ?: key.property))
    else throughBases(key.property)?.takeIf { it != "null" }?.let(::sortValue)
}

/** Text compared as Obsidian compares it: capitals and accents ignored (Intl.Collator's `sensitivity: base`). */
private val SORT_COLLATOR: Collator = Collator.getInstance().apply { strength = Collator.PRIMARY }

private val RUN = Regex("[0-9]+|[^0-9]+")
private val LEADING_ZEROS = Regex("^0+")

/** @description Two runs of digits by their size, however long. */
private fun compareDigits(a: String, b: String): Int {
    val x = a.replace(LEADING_ZEROS, "")
    val y = b.replace(LEADING_ZEROS, "")
    if (x.length != y.length) return if (x.length < y.length) -1 else 1
    return Integer.signum(x.compareTo(y))
}

/**
 * @description Two texts in the order Obsidian sorts them: numbers in them by size, the rest ignoring capitals
 * and accents, run by run (view-sort.ts `naturalCompare`); a text that runs out first comes first.
 * @returns -1, 0 or 1
 */
fun naturalCompare(a: String, b: String): Int {
    val x = RUN.findAll(a).map { it.value }.toList()
    val y = RUN.findAll(b).map { it.value }.toList()
    for (i in 0 until minOf(x.size, y.size)) {
        val digits = x[i][0] in '0'..'9' && y[i][0] in '0'..'9'
        val order = if (digits) compareDigits(x[i], y[i]) else Integer.signum(SORT_COLLATOR.compare(x[i], y[i]))
        if (order != 0) return order
    }
    return Integer.signum(x.size - y.size)
}

/** @description A value's kind, for values of different kinds: true/false first, then numbers, then texts. */
private fun kindOf(value: Any): Int = when (value) {
    is Boolean -> 0
    is Double -> 1
    else -> 2
}

/**
 * @description Two values neither of which is empty, ascending: by kind, then within a kind as Obsidian compares them,
 * as view-sort.ts does. An order: Obsidian's own mix of kinds isn't one, and Java's TimSort may throw on that once
 * a list holds 32 or more (view-sort.ts's section note).
 * @returns -1, 0 or 1
 */
fun compareValues(a: Any, b: Any): Int = when {
    kindOf(a) != kindOf(b) -> Integer.signum(kindOf(a) - kindOf(b))
    // Not `compareTo`, which puts -0.0 before 0.0 where JavaScript's subtraction finds them equal.
    a is Double && b is Double -> if (a < b) -1 else if (a > b) 1 else 0
    a is Boolean && b is Boolean -> a.compareTo(b)
    else -> naturalCompare(jsString(a), jsString(b))
}

/**
 * @description Two notes' values in a Sort's order, key after key: an empty value after any other in either
 * direction, two empty values equal.
 * @returns -1, 0 or 1
 */
fun compareSorted(keys: List<SortKey>, a: List<Any?>, b: List<Any?>): Int {
    for (i in keys.indices) {
        val x = a.getOrNull(i)
        val y = b.getOrNull(i)
        if (x == null && y == null) continue
        if (x == null) return 1
        if (y == null) return -1
        val order = compareValues(x, y)
        if (order != 0) return if (keys[i].direction == "DESC") -order else order
    }
    return 0
}

/** @description A Sort as one text, the same for the same keys in the same directions; empty for none. */
private fun specOf(sort: EntrySort?): String = sort?.keys?.joinToString("\u0001") { "${it.property}\u0000${it.direction}" } ?: ""

/**
 * @description The tie-break between two entries starting at the same moment: their view's Sort. Entries of views
 * with different Sorts (a brought-in calendar's) are grouped by their Sort instead, those without one first; 0 for
 * two entries without a Sort.
 * → GOTCHA: answering 0 across Sorts would let a caller's title order and two Sorts contradict each other, which
 *   Java's TimSort can refuse with "Comparison method violates its general contract!" (a widget's day list).
 */
fun compareEntrySort(a: EntrySort?, b: EntrySort?): Int {
    val x = specOf(a)
    val y = specOf(b)
    if (x != y) return if (x < y) -1 else 1
    return if (a != null && b != null) compareSorted(a.keys, a.values, b.values) else 0
}

/**
 * @description The results a Limit keeps, as Obsidian keeps them: sorted by the view's Sort (by `file.name` when
 * it has none), then the first `limit`; results the Sort finds equal keep their order.
 */
fun <T> limitResults(items: List<T>, keys: List<SortKey>, limit: Double, valuesOf: (T, List<SortKey>) -> List<Any?>): List<T> {
    val used = keys.ifEmpty { NAME_SORT }
    return items.map { it to valuesOf(it, used) }
        .sortedWith { a, b -> compareSorted(used, a.second, b.second) }
        .take(limit.toInt())
        .map { it.first }
}

/**
 * @description The base's own names for its properties: each `properties.<id>.displayName` of the `.base` file
 * (view-properties.ts `displayNamesOf`), by the property's id as Obsidian stores it.
 * @param base - the `.base` file as parsed
 */
fun displayNamesOf(base: Any?): Map<String, String> {
    val properties = (base as? Map<*, *>)?.get("properties") as? Map<*, *> ?: return emptyMap()
    val out = LinkedHashMap<String, String>()
    for ((id, config) in properties) {
        val name = (config as? Map<*, *>)?.get("displayName") as? String ?: continue
        if (id is String && jsTrim(name).isNotEmpty()) out[propertyId(id)] = name
    }
    return out
}

// ── View entries (view-entries.ts) ──

/** One note a view's base lets through. */
data class ViewNote<F>(
    /** The caller's own handle on the note, carried onto its entry. */
    val file: F,
    /** The note's path in the vault; only `.md` notes can be entries. */
    val path: String,
    /** The note's properties as written; null for a note without any. */
    val properties: Map<String, Any?>?,
    /** The title when the note's properties give none; null: the file name without its extension. */
    val title: String? = null,
    /** A file property's or formula's value as text, or null; null here: [answeredValue] (the server's answer, the path). */
    val throughBases: ((String) -> String?)? = null,
)

/** An entry a view shows: the note's event, read with the view's lists, and what the view adds to it. */
data class ViewEntry<F>(
    val file: F,
    val event: CalEvent,
    /** The note's properties with every calendar field under its STANDARD name. */
    val properties: Map<String, Any?>,
    /** The property the note uses for each calendar field it has. */
    val keys: Map<Field, String>,
    /** The view's lists the entry was read with; writes for it use the same. */
    val names: PropertyNames,
    /** The note's value of the property it is coloured by; null for none. */
    val colorValue: String?,
    /** What the view's Style rules do to it; null when nothing. */
    val style: EntryStyle?,
    /** The reminders the view's reminder rules give it, besides the note's own; empty for none. */
    val ruleReminders: List<Reminder>,
    /** Set when it repeats only because the view repeats every entry: the rule in words. Read-only then. */
    val pattern: String? = null,
    /** Its place in the view's Sort ([compareEntrySort]); null when the view has no Sort. */
    val sort: EntrySort? = null,
)

/** What a view's options say about reading its entries. */
data class ViewSetup(
    val names: PropertyNames,
    val pattern: Pattern?,
    val colorBy: String?,
    val styles: List<StyleRule>,
    val reminderRules: List<ReminderRule>,
    /** Its Sort; empty for none. */
    val sort: List<SortKey> = emptyList(),
    /** Its Limit, applied by [viewEntries] after its Sort; null for none. */
    val limit: Double? = null,
    /** The ids its Properties menu picked (`readChosenProperties`' ids), asked for by its subscription. */
    val chosen: List<String> = emptyList(),
)

/**
 * @description A view's setup from its saved options.
 * @param view - the view's object as parsed from the `.base` file ([viewIn])
 * @param vaultNames - the Calendars note's property lists (`settings.propertyNames`)
 */
fun readViewSetup(view: Map<String, Any?>, vaultNames: Map<Field, List<String>>): ViewSetup {
    val get = { key: String -> view[key] }
    val options = readOptions(get, vaultNames, false)
    return ViewSetup(
        options.names, options.pattern, options.colorBy, readRules(view[STYLE_KEY]), readReminderRules(view[REMINDER_RULES_KEY]),
        sort = readSort(view["sort"]), limit = readLimit(view["limit"]), chosen = chosenIds(view["order"]),
    )
}

/** @description The ids a view's `order:` list picks, as Obsidian reads it (just `file.name` without one; view-properties.ts `readChosenProperties`). */
fun chosenIds(order: Any?): List<String> =
    if (order is List<*>) order.filterIsInstance<String>().filter { it.isNotEmpty() }.map(::propertyId) else listOf("file.name")

/** @description A path's file name. */
private fun nameOf(path: String): String = path.substring(path.lastIndexOf('/') + 1)

/** @description A file name's extension, without the dot; empty for none (a leading dot starts none). */
private fun extensionOf(name: String): String = if (name.lastIndexOf('.') > 0) name.substring(name.lastIndexOf('.') + 1) else ""

/** @description A file name without its extension. */
private fun withoutExtension(name: String): String = if (name.lastIndexOf('.') > 0) name.substring(0, name.lastIndexOf('.')) else name

/**
 * @description The value of a file property that the note's path says, as Obsidian 1.15's Bases gives it:
 * `file.name` (a note's name without `.md`, `Ada`; any other file keeps its extension), `file.fullname`
 * (`Ada.md`), `file.basename` (`Ada`), `file.path`, `file.folder` (`People`; `/` at the vault's root),
 * `file.ext` (`md`). The property's name is read in any letter case.
 * @returns null for any other property
 */
fun fileValue(path: String, id: String): String? {
    val name = nameOf(path)
    return when (id.lowercase(Locale.ROOT)) {
        // Obsidian's TFile.getShortName(): the basename for a Markdown file, the whole name for any other.
        "file.name" -> if (extensionOf(name) == "md") withoutExtension(name) else name
        "file.fullname" -> name
        "file.basename" -> withoutExtension(name)
        "file.path" -> path
        "file.folder" -> if (path.contains('/')) path.substring(0, path.lastIndexOf('/')) else "/"
        "file.ext" -> extensionOf(name)
        else -> null
    }
}

/** The file properties [fileValue] reads from a path. */
val PATH_FILE_PROPERTIES: List<String> = listOf("file.name", "file.fullname", "file.basename", "file.path", "file.folder", "file.ext")

/**
 * @description Whether a property id is a base's formula (`formula.age`): what the server works out when a subscription
 * names it. In lower case only, as the server reads it (`formulaProps` in server/src/core/subscriptions.ts): it takes
 * `Formula.x` for a note property, so the phone mustn't count on an answer for it.
 */
fun isFormulaId(id: String): Boolean = id.startsWith("formula.") && id.length > "formula.".length

/**
 * @description A formula's value as the server answers it (text, a number, yes/no, a list of those, or null), as text
 * the way Bases prints it: a list as its items joined with `, `. Null for none (null, an empty list, anything else).
 */
fun formulaText(value: Any?): String? = when (value) {
    is String -> value
    is Double -> value.takeIf { it.isFinite() }?.let(::jsNumber)
    is Number, is Boolean -> jsString(value)
    is List<*> -> value.filter { it != null && it !is Map<*, *> && it !is List<*> }.map { formulaText(it).orEmpty() }.takeIf { it.isNotEmpty() }?.joinToString(", ")
    else -> null
}

/**
 * @description Bases' value of a file property or formula as the phone has it, without Obsidian: a formula the view's
 * subscription asked the server for (server 0.1.36+ answers `formula.X` in the note's properties, [formulaText]),
 * else a file property the path says ([fileValue]). An older server answers no formula, which then has no value.
 */
fun answeredValue(properties: Map<String, Any?>, path: String, id: String): String? {
    if (isFormulaId(id)) return if (properties.containsKey(id)) formulaText(properties[id]) else null
    return fileValue(path, id)
}

/**
 * @description As [answeredValue], for a Sort: a formula keeps the kind the server sent it as (a number stays a number,
 * so 2.25 sorts before 2.5 as Obsidian sorts it; a date is the local text the server sends), where [answeredValue]
 * gives the text Bases prints.
 */
fun answeredSortValue(properties: Map<String, Any?>, path: String, id: String): Any? {
    if (isFormulaId(id)) return properties[id]
    return fileValue(path, id)
}

/**
 * @description The note's value of the property events are coloured by: the view's Colour by, else the
 * vault's. A note property is read from the note; anything else through [throughBases].
 * @param colorBy - the view's Colour by; null for the vault's
 * @param vaultColorBy - the Calendars note's Colour by; null for none
 */
fun viewColorValue(colorBy: String?, vaultColorBy: String?, properties: Map<String, Any?>, throughBases: (String) -> String?): String? {
    if (colorBy.isNullOrEmpty()) return if (!vaultColorBy.isNullOrEmpty()) colorValue(Props.get(properties, vaultColorBy)) else null
    if (NOTE_PREFIX.containsMatchIn(colorBy)) return colorValue(Props.get(properties, colorBy.substring(5)))
    val text = throughBases(colorBy)
    return if (!text.isNullOrEmpty() && text != "null") colorValue(text) else null
}

/**
 * @description The colour an event is drawn in: its own `Color`, else its Style rules' colour, else the
 * colour of its Colour by value, else the default colour.
 */
fun eventColor(defaultColor: String, color: String?, colorValue: String?, style: EntryStyle?): String {
    val ruled = style?.color
    if (!ruled.isNullOrEmpty() && color?.let(::jsTrim).isNullOrEmpty()) return ruled
    return colorOf(color, colorValue, defaultColor)
}

/** @description [eventColor] for a view entry. */
fun <F> eventColor(settings: CalendarSettings, entry: ViewEntry<F>): String =
    eventColor(settings.defaultColor, entry.event.color, entry.colorValue, entry.style)

/**
 * @description The entries a view shows of its own notes, in the notes' order: each `.md` note with a
 * readable start, read with the view's lists, styled, given its rule reminders and colour value, and
 * repeated by the view's pattern. With a Limit, only the notes it keeps are read ([limitResults]), in the
 * Sort's order: Obsidian limits its results, notes that aren't events included.
 * @param vaultColorBy - the Calendars note's Colour by, used when the view has none
 */
fun <F> viewEntries(notes: Iterable<ViewNote<F>>, setup: ViewSetup, vaultColorBy: String?): List<ViewEntry<F>> {
    val throughBasesOf = { note: ViewNote<F> -> note.throughBases ?: { id: String -> answeredValue(note.properties ?: emptyMap(), note.path, id) } }
    // A Sort reads a formula as the server sent it, a number as a number ([answeredSortValue]).
    val sortedThroughBasesOf: (ViewNote<F>) -> (String) -> Any? = { note -> note.throughBases ?: { id -> answeredSortValue(note.properties ?: emptyMap(), note.path, id) } }
    val limit = setup.limit
    val kept = if (limit != null) limitResults(notes.toList(), setup.sort, limit) { note, keys -> sortValuesOf(keys, note.properties ?: emptyMap(), sortedThroughBasesOf(note)) } else notes
    val entries = ArrayList<ViewEntry<F>>()
    for (note in kept) {
        val name = nameOf(note.path)
        if (extensionOf(name) != "md") continue
        val properties = note.properties ?: continue
        val c = canonical(properties, setup.names)
        val event = readEvent(c.properties, note.title ?: withoutExtension(name)) ?: continue
        val throughBases = throughBasesOf(note)
        val values = { id: String -> valuesOf(properties, id, throughBases) }
        val entry = ViewEntry(
            file = note.file,
            event = event,
            properties = c.properties,
            keys = c.keys,
            names = setup.names,
            colorValue = viewColorValue(setup.colorBy, vaultColorBy, properties, throughBases),
            style = if (setup.styles.isNotEmpty()) styleFor(setup.styles, values) else null,
            ruleReminders = if (setup.reminderRules.isNotEmpty()) remindersFor(setup.reminderRules, values) else emptyList(),
            sort = if (setup.sort.isNotEmpty()) EntrySort(setup.sort, sortValuesOf(setup.sort, properties, sortedThroughBasesOf(note))) else null,
        )
        entries.add(withPattern(entry, setup.pattern, properties))
    }
    return entries
}

/**
 * @description A view's own entries followed by its brought-in calendars', in the list's order; a note
 * shown twice is shown once, where it first appears.
 * @param pathOf - an entry's note path
 */
fun <E> withBroughtIn(own: List<E>, broughtIn: Iterable<List<E>>, pathOf: (E) -> String): List<E> {
    val out = ArrayList(own)
    val shown = own.mapTo(HashSet(), pathOf)
    for (brought in broughtIn) for (entry in brought) if (shown.add(pathOf(entry))) out.add(entry)
    return out
}

// ── A view as a subscription (view-subscription.ts) ──

/** One calendar view as a subscription; the app adds `file.ext == "md"`, its date window and zone. */
data class ViewSubscription(
    /** The view's name in its base. */
    val view: String,
    /** `{and: [base filters, view filters]}`, each left out when absent; empty lets every note through. */
    val filter: Map<String, List<Any?>>,
    val names: PropertyNames,
    /** The note properties to ask for, each once (capitals ignored); a formula as its id (`formula.age`). */
    val props: List<String>,
    /** Properties the view's rules, Sort or Colour by use that the server's answer and the path can't (`file.mtime`). */
    val unsupported: List<String>,
    /** The view repeats every entry ("Repeat every entry"). */
    val repeatsAll: Boolean,
    /** The view's Limit; null for none. With one, the app leaves out its date window: Obsidian limits ALL its results. */
    val limit: Double?,
    /** The calendars it brings in, in its list's order. */
    val bringIn: List<Include>,
    /**
     * The base's formulas the view reads (its Sort, rules, Colour by and chosen Properties), as ids, each also in
     * [props]: a server that knows the base (0.1.36+) answers them in each note's properties ([answeredValue]).
     */
    val formulas: List<String> = emptyList(),
    /**
     * Of [props], those asked for only because the view's chosen Properties show them (nothing else reads them): the
     * least needed, so the app asks for them last when the server's 50 properties can't hold all (SubSpecs.kt).
     */
    val shown: List<String> = emptyList(),
)

/**
 * @description What to subscribe to for one calendar view of a base.
 * @param base - the `.base` file as parsed (the server's JSON of it)
 * @param viewName - the view's name; empty for the base's first view
 * @param vaultNames - the Calendars note's property lists
 * @param vaultColorBy - the Calendars note's Colour by (used where the view has none)
 * @returns null when the base has no such view, or it isn't a calendar view
 */
fun viewSubscription(base: Any?, viewName: String, vaultNames: Map<Field, List<String>>, vaultColorBy: String?, calendarTypes: List<String> = CALENDAR_TYPES): ViewSubscription? {
    val view = viewIn(base, viewName) ?: return null
    if (view["type"] !in calendarTypes) return null
    val setup = readViewSetup(view, vaultNames)
    val options = readOptions({ view[it] }, vaultNames, false)

    val filter = mapOf("and" to listOf((base as? Map<*, *>)?.get("filters"), view["filters"]).filter { it != null })

    val props = ArrayList<String>()
    val formulas = ArrayList<String>()
    val unsupported = ArrayList<String>()
    val add = { name: String ->
        if (name.isNotEmpty() && props.none { it.lowercase(Locale.ROOT) == name.lowercase(Locale.ROOT) }) props.add(name)
    }
    val addFormula = { id: String ->
        add(id)
        if (id !in formulas) formulas.add(id)
    }
    val addId = { id: String ->
        val note = notePropertyOf(id)
        if (note != null) add(note)
        else if (isFormulaId(id)) addFormula(id)
        else if (id.lowercase(Locale.ROOT) !in PATH_FILE_PROPERTIES && id !in unsupported) unsupported.add(id)
    }
    for (field in Field.entries) {
        for (name in setup.names[field].orEmpty()) {
            add(name)
            if (field == Field.LOCATION) add(coordinatesOf(name))
        }
    }
    setup.pattern?.until?.let(::notePropertyOf)?.let(add)
    for (conditions in setup.styles.map { it.conditions } + setup.reminderRules.map { it.conditions }) {
        for (condition in conditions) if (condition.property.isNotEmpty()) addId(condition.property)
    }
    val colorBy = setup.colorBy
    if (colorBy != null && NOTE_PREFIX.containsMatchIn(colorBy)) add(colorBy.substring(5))
    else if (colorBy != null && isFormulaId(colorBy)) addFormula(colorBy)
    else if (colorBy != null && colorBy.lowercase(Locale.ROOT) !in PATH_FILE_PROPERTIES) unsupported.add(colorBy)
    else if (colorBy == null && !vaultColorBy.isNullOrEmpty()) add(vaultColorBy)
    for (key in setup.sort) addId(key.property)
    // A chosen property the phone can't read just isn't shown on the event's page: nothing to warn about.
    val shown = ArrayList<String>()
    for (id in setup.chosen) {
        val name = notePropertyOf(id) ?: id.takeIf(::isFormulaId) ?: continue
        if (name.isEmpty() || props.any { it.lowercase(Locale.ROOT) == name.lowercase(Locale.ROOT) }) continue
        shown.add(name)
        if (isFormulaId(name)) addFormula(name) else add(name)
    }

    return ViewSubscription(
        view = view["name"] as? String ?: "",
        filter = filter,
        names = setup.names,
        props = props,
        unsupported = unsupported,
        repeatsAll = setup.pattern != null,
        limit = setup.limit,
        bringIn = options.includes,
        formulas = formulas,
        shown = shown,
    )
}
