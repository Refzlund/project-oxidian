/*
    ──────────────────────────────
         Plain-language rules
    ──────────────────────────────
    Mirrors packages/calendar/src/repeat.ts — change one, change both, and add
    the new form to packages/calendar/examples/examples.json.

    Reads and writes `Repeat` values such as "Every week on Tue, Wed and Thu".
    Every rule this file writes, it reads back to the same rule. The words are
    English in the note whatever language the UI shows.
*/
package com.uidini.oxidian.calendar

import java.util.Locale

/** How often a rule repeats (RFC 5545 FREQ). */
enum class Frequency(
    /** The unit word for one step, as in "Every week". */
    val one: String,
    /** The unit word for several steps, as in "Every 2 weeks". */
    val many: String
) {
    DAY("day", "days"),
    WEEK("week", "weeks"),
    MONTH("month", "months"),
    YEAR("year", "years")
}

/**
 * A position in the month: the `n`th `weekday` (RFC 5545 BYDAY with a position).
 */
data class Nth(
    /** 1–5, or -1 for the last. */
    val n: Int,
    /** ISO weekday, 1 = Monday. */
    val weekday: Int
)

/**
 * A day of the year for yearly rules ("on 24 July"; RFC 5545 BYMONTH + BYMONTHDAY).
 */
data class YearDate(
    /** 1–12. */
    val month: Int,
    /** 1–31; a day the month lacks in some year skips that year. */
    val day: Int
)

/**
 * A repeat rule. Fields the frequency doesn't use stay null (or false).
 */
data class Rule(
    /** FREQ. */
    val freq: Frequency,
    /** INTERVAL: every `interval` days, weeks, months or years, 1–999. */
    val interval: Int,
    /** BYDAY for weekly rules: ISO weekdays, sorted, no repeats. Null means the start's weekday. */
    val weekdays: List<Int>? = null,
    /** "Every weekday": Monday to Friday. Only with [Frequency.DAY] and interval 1. */
    val workdays: Boolean = false,
    /** BYMONTHDAY for monthly rules: 1–31, or -1 for the last day. */
    val monthDay: Int? = null,
    /** The nth weekday, for monthly rules. */
    val nth: Nth? = null,
    /** The day of the year, for yearly rules. Null means the start's day. */
    val yearDate: YearDate? = null
)

private val SHORT = WEEKDAYS.map { it.substring(0, 3) }
private val ORDINAL_WORDS = listOf("1st", "2nd", "3rd", "4th", "5th")
private val HEAD = Regex("every (?:(\\d+) )?(day|days|week|weeks|month|months|year|years)(?: on ($ANY+))?")
private val WEEK_LIST_SEPARATOR = Regex(", | and ")
private val MONTH_DAY = Regex("the (\\d{1,2})(?:st|nd|rd|th)")
private val MONTH_NTH = Regex("the (1st|2nd|3rd|4th|5th|last) (\\w+)")
private val YEAR_DATE = Regex("(\\d{1,2}) (\\w+)")

/** The English ordinal of a number, as in "15th" or "22nd". */
fun ordinalWord(n: Int): String {
    val tens = n % 100
    if (tens in 11..13) return "${n}th"
    val suffix = listOf("th", "st", "nd", "rd").getOrNull(n % 10) ?: "th"
    return "$n$suffix"
}

/** Joins words as "a, b and c". */
fun joinAnd(words: List<String>): String {
    if (words.size <= 1) return words.joinToString("")
    return "${words.dropLast(1).joinToString(", ")} and ${words.last()}"
}

/**
 * Writes a rule in the canonical plain-language form.
 *
 * @param rule - a rule as read by [parseRule], or built by an editor
 * @returns text that [parseRule] reads back to the same rule
 */
fun formatRule(rule: Rule): String {
    if (rule.workdays) return "Every weekday"
    val head = if (rule.interval == 1) "Every ${rule.freq.one}" else "Every ${rule.interval} ${rule.freq.many}"

    val weekdays = rule.weekdays
    if (rule.freq == Frequency.WEEK && !weekdays.isNullOrEmpty()) return "$head on ${joinAnd(weekdays.map { SHORT[it - 1] })}"

    val monthDay = rule.monthDay
    if (rule.freq == Frequency.MONTH && monthDay != null) {
        return "$head on the ${if (monthDay == -1) "last day" else ordinalWord(monthDay)}"
    }

    val nth = rule.nth
    if (rule.freq == Frequency.MONTH && nth != null) {
        val position = if (nth.n == -1) "last" else ORDINAL_WORDS[nth.n - 1]
        return "$head on the $position ${WEEKDAYS[nth.weekday - 1]}"
    }

    val yearDate = rule.yearDate
    if (rule.freq == Frequency.YEAR && yearDate != null) return "$head on ${yearDate.day} ${MONTHS[yearDate.month - 1]}"
    return head
}

/** `word` lower-cased with one trailing "." or "," dropped, as the name lookups compare it. */
private fun nameWord(word: String): String {
    val lower = word.lowercase(Locale.ROOT)
    return if (lower.endsWith(".") || lower.endsWith(",")) lower.dropLast(1) else lower
}

/**
 * Finds a weekday by any prefix of three letters or more ("tue", "Tuesday").
 *
 * @returns the ISO weekday, or 0 when none matches
 */
fun weekdayFromWord(word: String): Int {
    val w = nameWord(word)
    if (w.length < 3) return 0
    return WEEKDAYS.indexOfFirst { it.lowercase(Locale.ROOT).startsWith(w) } + 1
}

/**
 * Finds a month by any prefix of three letters or more.
 *
 * @returns the month 1–12, or 0 when none matches
 */
fun monthFromWord(word: String): Int {
    val w = nameWord(word)
    if (w.length < 3) return 0
    return MONTHS.indexOfFirst { it.lowercase(Locale.ROOT).startsWith(w) } + 1
}

/**
 * Reads a `Repeat` value.
 *
 * @param text - the value, any capitals and spacing
 * @returns the rule, or null when the text isn't a form [formatRule] writes (a few
 *   looser spellings, like full weekday names, are read too)
 */
fun parseRule(text: String): Rule? {
    val words = collapseSpaces(text).lowercase(Locale.ROOT)
    if (words == "every weekday") return Rule(Frequency.DAY, 1, workdays = true)

    val head = HEAD.matchEntire(words) ?: return null
    val count = head.groups[1]?.value
    val unitWord = head.groupValues[2]
    val interval = if (count != null) digitsValue(count) else 1L
    val unit = Frequency.entries.first { it.one == unitWord.removeSuffix("s") }

    // "Every 2 day" and "Every weeks" aren't forms we write.
    if ((interval == 1L) != !unitWord.endsWith("s") || interval < 1 || interval > 999) return null
    if (count != null && interval == 1L) return null

    val rule = Rule(unit, interval.toInt())
    val rest = head.groups[3]?.value ?: return rule

    return when (unit) {
        Frequency.WEEK -> {
            val days = rest.split(WEEK_LIST_SEPARATOR).map(::weekdayFromWord)
            if (days.any { it == 0 }) null else rule.copy(weekdays = days.distinct().sorted())
        }
        Frequency.MONTH -> monthlyRule(rule, rest)
        Frequency.YEAR -> {
            val date = YEAR_DATE.matchEntire(rest) ?: return null
            val month = monthFromWord(date.groupValues[2])
            val day = date.groupValues[1].toInt()
            val fullName = month != 0 && MONTHS[month - 1].lowercase(Locale.ROOT) == date.groupValues[2]
            if (!fullName || day < 1 || day > 31) null else rule.copy(yearDate = YearDate(month, day))
        }
        Frequency.DAY -> null
    }
}

/** The "on …" part of a monthly rule: "the last day", "the 15th" or "the 2nd Tuesday"; null when unreadable. */
private fun monthlyRule(rule: Rule, rest: String): Rule? {
    if (rest == "the last day") return rule.copy(monthDay = -1)

    val day = MONTH_DAY.matchEntire(rest)
    if (day != null) {
        val n = day.groupValues[1].toInt()
        if (n < 1 || n > 31 || ordinalWord(n) != rest.substring(4)) return null
        return rule.copy(monthDay = n)
    }

    val nth = MONTH_NTH.matchEntire(rest) ?: return null
    val weekdayWord = nth.groupValues[2]
    val w = weekdayFromWord(weekdayWord)
    if (w == 0 || WEEKDAYS[w - 1].lowercase(Locale.ROOT) != weekdayWord) return null
    val position = nth.groupValues[1]
    return rule.copy(nth = Nth(if (position == "last") -1 else ORDINAL_WORDS.indexOf(position) + 1, w))
}
