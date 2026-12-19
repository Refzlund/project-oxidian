package com.uidini.oxidian.companion.widgets

/*
	──────────────────────────────
	   A note in a minimal form
	──────────────────────────────
	The Note widget shows headings, lists, to-dos and plain text, with links as their text. To-dos are
	numbered exactly as the server's `tasks` counts them (fenced code skipped), so ticking the n-th box
	here ticks the n-th to-do there.
*/

/** One line as the Note widget shows it. */
sealed class NoteLine {
    /** A heading; `level` 1–6. */
    data class Heading(val text: String, val level: Int) : NoteLine()

    /** A `- [ ]` to-do: `n` is its index among the note's to-dos (the server's `n`), `raw` the text the server compares. */
    data class Todo(val text: String, val done: Boolean, val n: Int, val raw: String, val indent: Int) : NoteLine()

    /** A plain bullet (`- milk`): shown, not tickable. */
    data class Bullet(val text: String, val indent: Int) : NoteLine()

    /** A numbered item; `marker` as written (`1.`). */
    data class Numbered(val marker: String, val text: String, val indent: Int) : NoteLine()

    /** Any other text line. */
    data class Text(val text: String) : NoteLine()
}

/** The server's to-do pattern (see `TASK` in LocalEdits.kt for why it isn't `(.*)$`), with the indent apart. */
private val TASK = Regex("^([ \\t]*)(?:[-*+]|\\d+[.)])[ \\t]+\\[([ xX])\\][ \\t]?([^\\n\\r\\u2028\\u2029]*)\\z")
private val BULLET = Regex("^([ \\t]*)[-*+][ \\t]+(.*)$")
private val NUMBERED = Regex("^([ \\t]*)(\\d+[.)])[ \\t]+(.*)$")
private val HEADING = Regex("^(#{1,6})[ \\t]+(.*?)[ \\t#]*$")
private val FENCE = Regex("^[ \\t]*(`{3,}|~{3,})")

/**
 * @description The note's lines as the Note widget shows them: frontmatter and embeds dropped, blank lines
 * collapsed, at most `limit` lines.
 * @param text - the whole note
 * @param limit - the most lines to return (a widget can't show more anyway)
 */
fun noteLines(text: String, limit: Int = 300): List<NoteLine> {
    val out = ArrayList<NoteLine>()
    val lines = text.split('\n').toMutableList()
    var start = 0
    // Obsidian's rule (packages/metadata reads it the same way): frontmatter opens only on exactly `---` as the
    // first line (one BOM dropped), closes at the first later line that STARTS with `---`, and the rest of that
    // line is body. `...` never closes it, and with no closing line there is no frontmatter.
    if (lines.firstOrNull()?.removeSuffix("\r")?.removePrefix("﻿") == "---") {
        val end = (1 until lines.size).firstOrNull { lines[it].startsWith("---") }
        if (end != null) {
            val rest = lines[end].removeSuffix("\r").removePrefix("---")
            if (rest.isEmpty()) start = end + 1 else { lines[end] = rest; start = end }
        }
    }
    // To-dos are counted over every line, as the server counts them; only lines after the frontmatter show.
    var fence: Char? = null
    var taskIndex = 0
    var blank = false
    for (i in lines.indices) {
        if (out.size >= limit) break
        val line = lines[i].removeSuffix("\r")
        val f = FENCE.find(line)
        if (f != null) {
            fence = when {
                fence == null -> f.groupValues[1][0]
                line.trimStart().startsWith(fence.toString()) -> null
                else -> fence
            }
            continue
        }
        val task = if (fence == null) TASK.find(line) else null
        val n = if (task != null) taskIndex++ else -1
        if (i < start) continue
        if (fence != null) {
            if (line.isNotBlank()) out.add(NoteLine.Text(line))
            continue
        }
        if (line.isBlank()) {
            blank = true
            continue
        }
        val trimmed = line.trim()
        if ((trimmed.startsWith("![[") && trimmed.endsWith("]]")) || trimmed.startsWith("%%")) continue
        if (blank && out.isNotEmpty()) out.add(NoteLine.Text(""))
        blank = false
        val heading = HEADING.find(line)
        val bullet = BULLET.find(line)
        val numbered = NUMBERED.find(line)
        when {
            task != null -> out.add(NoteLine.Todo(inline(task.groupValues[3]), task.groupValues[2] != " ", n, task.groupValues[3], indentOf(task.groupValues[1])))
            heading != null -> out.add(NoteLine.Heading(inline(heading.groupValues[2]), heading.groupValues[1].length))
            bullet != null -> out.add(NoteLine.Bullet(inline(bullet.groupValues[2]), indentOf(bullet.groupValues[1])))
            numbered != null -> out.add(NoteLine.Numbered(numbered.groupValues[2], inline(numbered.groupValues[3]), indentOf(numbered.groupValues[1])))
            else -> out.add(NoteLine.Text(inline(trimmed)))
        }
    }
    while (out.lastOrNull() == NoteLine.Text("")) out.removeAt(out.size - 1)
    return out
}

/** @description A list item's nesting depth: a tab or two spaces per level. */
private fun indentOf(lead: String): Int = lead.sumOf { ch -> if (ch == '\t') 2 else 1 } / 2

/**
 * @description Inline Markdown as plain text: `[[note|alias]]` → alias, `[[note]]` → note, `[text](url)` →
 * text, and emphasis, highlight and code markers removed.
 */
fun inline(text: String): String = text
    .replace(Regex("!\\[\\[[^\\]]*\\]\\]"), "")
    .replace(Regex("\\[\\[([^\\]|]*)\\|([^\\]]*)\\]\\]"), "$2")
    .replace(Regex("\\[\\[([^\\]#|]*)(#[^\\]]*)?\\]\\]")) { m -> m.groupValues[1].substringAfterLast('/').ifEmpty { m.groupValues[2].drop(1) } }
    .replace(Regex("!?\\[([^\\]]*)\\]\\([^)]*\\)"), "$1")
    .replace(Regex("(\\*\\*|__|==|~~)(.+?)\\1"), "$2")
    .replace(Regex("(?<![\\w*])[*_](\\S(?:.*?\\S)?)[*_](?![\\w*])"), "$1")
    .replace(Regex("`([^`]*)`"), "$1")
    .trim()
