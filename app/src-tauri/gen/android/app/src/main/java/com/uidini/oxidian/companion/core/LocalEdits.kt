package com.uidini.oxidian.companion.core

import org.json.JSONArray
import org.json.JSONObject

/*
	──────────────────────────────
	   Edits shown before they're sent
	──────────────────────────────
	An edit made offline is queued, and the local copy shows it at once, so a ticked to-do stays ticked
	and a deleted event disappears. The next fetch replaces the guess with the server's truth.

	→ KEY: the to-do rules are a port of server/src/core/widgets.ts (`tasks`, `toggleTask`, `addTask`):
	  the n-th to-do must be the same line here and there, or the phone ticks one and the server another.
	→ NOTE: `add-note` and `ink` aren't shown early: the note's name and id are the server's to choose.
*/

/**
 * The server's to-do line pattern: a list marker, then `[ ]`, `[x]` or `[X]`.
 * → GOTCHA: JavaScript's `.` and `$` aren't Java's. Java's `$` also matches before a trailing U+2028,
 *   U+2029 or U+0085, and its `.` skips U+0085, so `(.*)$` would make `- [ ] milk\u2028` a to-do here and
 *   not on the server, shifting every later index. Spelled out as JavaScript reads it, ending at `\z`.
 */
private val TASK = Regex("^([ \\t]*(?:[-*+]|\\d+[.)])[ \\t]+\\[)([ xX])(\\][ \\t]?)([^\\n\\r\\u2028\\u2029]*)\\z")

/** One to-do in a note's text. */
data class Task(
    /** Where the box's mark (the space or x) is, as an offset into the text. */
    val mark: Int,
    /** Ticked (`[x]` or `[X]`). */
    val done: Boolean,
    /** The to-do's text after the box. */
    val text: String,
)

/**
 * @description Every to-do in a note, in order; lines inside fenced code blocks don't count. A port of
 * `tasks` in server/src/core/widgets.ts.
 * @param text - the whole note
 */
fun tasksOf(text: String): List<Task> {
    val out = ArrayList<Task>()
    var at = 0
    var fence: Char? = null
    for (line in text.split('\n')) {
        val f = Regex("^[ \\t]*(`{3,}|~{3,})").find(line)
        if (f != null) {
            fence = when {
                fence == null -> f.groupValues[1][0]
                line.trimStart().startsWith(fence.toString()) -> null
                else -> fence
            }
        } else if (fence == null) {
            val m = TASK.find(line.removeSuffix("\r"))
            if (m != null) out.add(Task(at + m.groupValues[1].length, m.groupValues[2] != " ", m.groupValues[4]))
        }
        at += line.length + 1
    }
    return out
}

/**
 * @description The note's text with the n-th to-do ticked or unticked; unchanged when there's no such
 * to-do or it already is.
 * @param text - the note
 * @param n - which to-do, counting from 0 as the server does
 * @param done - ticked or not
 */
fun toggledTask(text: String, n: Int, done: Boolean): String {
    val task = tasksOf(text).getOrNull(n) ?: return text
    if (task.done == done) return text
    return text.substring(0, task.mark) + (if (done) "x" else " ") + text.substring(task.mark + 1)
}

/**
 * @description The note's text with a new to-do after the last one, or at the end. A port of the server's `addTask`.
 * @param text - the note
 * @param task - the to-do's text (line breaks become spaces)
 */
fun addedTask(text: String, task: String): String {
    val line = "- [ ] " + task.replace(Regex("[\\r\\n]+"), " ").trim()
    val all = tasksOf(text)
    if (all.isNotEmpty()) {
        val end = text.indexOf('\n', all.last().mark)
        return if (end == -1) "$text\n$line" else text.substring(0, end) + "\n" + line + text.substring(end)
    }
    if (text.isEmpty()) return "$line\n"
    return text + (if (text.endsWith("\n")) "" else "\n") + line + "\n"
}

/** @description The key in `props` named `name` ignoring capitals (as Obsidian matches them), or null. */
private fun keyOf(props: JSONObject, name: String): String? =
    if (props.has(name)) name else props.keys().asSequence().firstOrNull { it.equals(name, ignoreCase = true) }

/** @description A property's value as a list of items (a lone value is one item, null none). */
private fun itemsOf(value: Any?): MutableList<Any?> = when (value) {
    null, JSONObject.NULL -> mutableListOf()
    is JSONArray -> (0 until value.length()).map { value.opt(it) }.toMutableList()
    else -> mutableListOf(value)
}

/**
 * @description A `set-properties` command applied to a note's properties as the server applies it:
 * `remove`, then `set`, then `drop` (list items out), then `add` (list items in).
 * @param props - the note's properties (changed in place)
 * @param cmd - the command
 */
fun applySetProperties(props: JSONObject, cmd: JSONObject) {
    cmd.optJSONArray("remove")?.let { arr -> for (i in 0 until arr.length()) keyOf(props, arr.optString(i))?.let(props::remove) }
    cmd.optJSONObject("set")?.let { set ->
        for (name in set.keys()) props.put(keyOf(props, name) ?: name, set.opt(name))
    }
    cmd.optJSONObject("drop")?.let { drop ->
        for (name in drop.keys()) {
            val key = keyOf(props, name) ?: continue
            val gone = itemsOf(drop.opt(name)).map { it.toString() }.toSet()
            props.put(key, JSONArray(itemsOf(props.opt(key)).filter { it?.toString() !in gone }))
        }
    }
    cmd.optJSONObject("add")?.let { add ->
        for (name in add.keys()) {
            val key = keyOf(props, name) ?: name
            val items = itemsOf(props.opt(key))
            for (item in itemsOf(add.opt(name))) if (items.none { it?.toString() == item?.toString() }) items.add(item)
            props.put(key, JSONArray(items))
        }
    }
}

/**
 * @description What a command does to one stored subscription item, for showing it before the server
 * answers.
 * @param item - the item as the server sent it (`fileId`, `path`, `props`, `text`); not changed
 * @param cmd - the command
 * @returns the changed item; null when the command deletes it; `item` itself when it doesn't apply
 */
fun appliedTo(item: JSONObject, cmd: JSONObject): JSONObject? {
    if (cmd.str("fileId") != item.str("fileId")) return item
    return when (cmd.str("t")) {
        "delete-note" -> null
        "set-properties" -> item.copy().also { copy ->
            val props = copy.optJSONObject("props") ?: JSONObject().also { copy.put("props", it) }
            applySetProperties(props, cmd)
        }
        "toggle-task" -> {
            val text = item.str("text") ?: return item
            item.copy().put("text", toggledTask(text, cmd.optInt("n", -1), cmd.optBoolean("done")))
        }
        "add-task" -> {
            val text = item.str("text") ?: return item
            item.copy().put("text", addedTask(text, cmd.optString("text")))
        }
        else -> item
    }
}
