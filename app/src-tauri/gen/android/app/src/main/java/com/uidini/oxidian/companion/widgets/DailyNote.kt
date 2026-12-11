package com.uidini.oxidian.companion.widgets

import java.time.LocalDate
import java.time.format.TextStyle
import java.util.Locale

/*
	──────────────────────────────
	    A daily note's path
	──────────────────────────────
	A Note widget can show "today's daily note": a pattern such as `Calendar/Notes/DD. MMM YYYY`, the
	folder and Obsidian's date format together, gives today's path. The same rules are in
	`app/src/lib/settings/daily-note.ts` (the settings screen's preview); the two share their test cases.

	→ NOTE: month and weekday names are English, as Obsidian writes them in English. A vault using another
	  language for its note names needs the numbers (`MM`, `DD`) instead.
*/
object DailyNote {
    /** The pattern a new daily-note widget starts with (Obsidian's own default format, in the vault's root). */
    const val DEFAULT_PATTERN = "YYYY-MM-DD"

    /** Obsidian's date tokens this understands, longest first so `MMMM` isn't read as `MM` twice. */
    private val TOKENS = listOf("YYYY", "MMMM", "dddd", "MMM", "ddd", "YY", "MM", "DD", "Do", "M", "D")

    /**
     * @description Today's (or `date`'s) daily note path for a pattern: each date token replaced, `[text]`
     * kept as written (without the brackets), a leading `/` dropped and `.md` added.
     * @param pattern - folder and date format, e.g. `Calendar/Notes/DD. MMM YYYY`
     * @param date - the day
     * @returns the note's path, e.g. `Calendar/Notes/11. Dec 2026.md`
     */
    fun pathFor(pattern: String, date: LocalDate): String {
        val out = StringBuilder()
        var i = 0
        val text = pattern.trim()
        while (i < text.length) {
            if (text[i] == '[') {
                val end = text.indexOf(']', i + 1)
                if (end > i) {
                    out.append(text, i + 1, end)
                    i = end + 1
                    continue
                }
            }
            val token = TOKENS.firstOrNull { text.startsWith(it, i) }
            if (token == null) {
                out.append(text[i])
                i++
                continue
            }
            out.append(valueOf(token, date))
            i += token.length
        }
        return out.toString().trimStart('/') + ".md"
    }

    /** @description One token's text for a day. */
    private fun valueOf(token: String, date: LocalDate): String = when (token) {
        "YYYY" -> "%04d".format(date.year)
        "YY" -> "%02d".format(date.year % 100)
        "MMMM" -> date.month.getDisplayName(TextStyle.FULL, Locale.ENGLISH)
        "MMM" -> date.month.getDisplayName(TextStyle.SHORT, Locale.ENGLISH)
        "MM" -> "%02d".format(date.monthValue)
        "M" -> date.monthValue.toString()
        "DD" -> "%02d".format(date.dayOfMonth)
        "D" -> date.dayOfMonth.toString()
        "Do" -> date.dayOfMonth.toString() + ordinal(date.dayOfMonth)
        "dddd" -> date.dayOfWeek.getDisplayName(TextStyle.FULL, Locale.ENGLISH)
        "ddd" -> date.dayOfWeek.getDisplayName(TextStyle.SHORT, Locale.ENGLISH)
        else -> token
    }

    /** @description English ordinal suffix: 1st, 2nd, 3rd, 4th, 11th, 12th, 13th, 21st. */
    private fun ordinal(day: Int): String = when {
        day % 100 in 11..13 -> "th"
        day % 10 == 1 -> "st"
        day % 10 == 2 -> "nd"
        day % 10 == 3 -> "rd"
        else -> "th"
    }
}
