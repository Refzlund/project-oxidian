package com.uidini.oxidian.companion.widgets

import java.time.LocalDate
import java.time.format.TextStyle
import java.util.Locale

/*
	──────────────────────────────
	    A daily note's path
	──────────────────────────────
	A Note widget can show "today's daily note": a folder (kept as written) and Obsidian's date format, as in
	Obsidian's Daily notes settings, give today's path: `Calendar/Notes` + `DD. MMM YYYY`. The same rules are in
	`app/src/lib/settings/daily-note.ts` (the settings screen's preview); the two share their test cases.

	→ NOTE: month and weekday names are English, as Obsidian writes them in English. A vault using another
	  language for its note names needs the numbers (`MM`, `DD`) instead.
*/
object DailyNote {
    /** The date format a new daily-note widget starts with (Obsidian's own default). */
    const val DEFAULT_FORMAT = "YYYY-MM-DD"

    /** Obsidian's date tokens this understands, longest first so `MMMM` isn't read as `MM` twice. */
    private val TOKENS = listOf("YYYY", "MMMM", "dddd", "MMM", "ddd", "YY", "MM", "DD", "Do", "M", "D")

    /**
     * @description A day's daily note path: the folder as written, then the date in the format (each date token
     * replaced, `[text]` kept without its brackets; a `/` in the format makes subfolders, as in Obsidian), and `.md`.
     * @param folder - e.g. `Calendar/Notes`; blank for the vault's root
     * @param format - Obsidian's date format, e.g. `DD. MMM YYYY`
     * @param date - the day
     * @returns the note's path, e.g. `Calendar/Notes/11. Dec 2026.md`
     */
    fun pathFor(folder: String, format: String, date: LocalDate): String {
        val dir = folder.trim().trim('/')
        val name = formatDate(format, date).trimStart('/')
        return (if (dir.isEmpty()) name else "$dir/$name") + ".md"
    }

    /**
     * @description Whether this phone can see a note at `path`: the server shows a widget key only the notes
     * inside its folders (`inFolders` in the server's `people.ts`, mirrored here), never the vault's root.
     * @param path - the note's path, e.g. from `pathFor`
     * @param folders - the paired folders (`Pairing.folders`); empty means the server named none, so nothing is
     * hidden on this side
     */
    fun seesPath(path: String, folders: List<String>): Boolean =
        folders.isEmpty() || folders.any { path.lowercase().startsWith(it.trim('/').lowercase() + "/") }

    /** @description A date in Obsidian's (moment's) format, for the tokens in `TOKENS`. */
    private fun formatDate(format: String, date: LocalDate): String {
        val out = StringBuilder()
        var i = 0
        val text = format.trim()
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
        return out.toString()
    }

    /** @description One token's text for a day. */
    private fun valueOf(token: String, date: LocalDate): String = when (token) {
        "YYYY" -> "%04d".format(Locale.ROOT, date.year)
        "YY" -> "%02d".format(Locale.ROOT, date.year % 100)
        "MMMM" -> date.month.getDisplayName(TextStyle.FULL, Locale.ENGLISH)
        "MMM" -> date.month.getDisplayName(TextStyle.SHORT, Locale.ENGLISH)
        "MM" -> "%02d".format(Locale.ROOT, date.monthValue)
        "M" -> date.monthValue.toString()
        "DD" -> "%02d".format(Locale.ROOT, date.dayOfMonth)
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
