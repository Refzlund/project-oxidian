package com.uidini.oxidian.companion.core

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The to-do rules must count lines exactly as server/src/core/widgets.ts does. */
class LocalEditsTest {
    private val note = "# List\n- [ ] milk\n```\n- [ ] not a task\n```\n* [x] bread\n1. [ ] eggs\n- plain\n"

    @Test
    fun countsToDosLikeTheServer() {
        val tasks = tasksOf(note)
        assertEquals(listOf("milk", "bread", "eggs"), tasks.map { it.text })
        assertEquals(listOf(false, true, false), tasks.map { it.done })
        assertEquals('[', note[tasks[0].mark - 1])
    }

    @Test
    fun aLineSeparatorEndsNoToDoHereAsInJavaScript() {
        // JavaScript's `(.*)$` can't match past U+2028, so the server doesn't count this line; nor may we.
        val text = "- [ ] milk\u2028\n- [ ] bread\n- [ ] tea\u0085"
        assertEquals(listOf("bread", "tea\u0085"), tasksOf(text).map { it.text })
    }

    @Test
    fun togglesTheNthToDo() {
        assertEquals(note.replace("- [ ] milk", "- [x] milk"), toggledTask(note, 0, true))
        assertEquals(note.replace("* [x] bread", "* [ ] bread"), toggledTask(note, 1, false))
        assertEquals(note, toggledTask(note, 1, true))
        assertEquals(note, toggledTask(note, 9, true))
    }

    @Test
    fun addsAfterTheLastToDoOrAtTheEnd() {
        assertEquals("- [ ] a\n- [ ] b\n- [ ] new\ntext", addedTask("- [ ] a\n- [ ] b\ntext", "new"))
        assertEquals("- [ ] a\n- [ ] new", addedTask("- [ ] a", "new"))
        assertEquals("- [ ] new\n", addedTask("", "new"))
        assertEquals("hello\n- [ ] new\n", addedTask("hello", " new\n"))
    }

    @Test
    fun setPropertiesAppliesRemoveSetDropAddInOrder() {
        val props = JSONObject().put("Start", "2026-12-09").put("Repeat Pauses", JSONArray(listOf("2026-12-24"))).put("Old", 1)
        applySetProperties(
            props,
            JSONObject()
                .put("remove", JSONArray(listOf("old")))
                .put("set", JSONObject().put("start", "2026-12-10").put("Title", "Gym"))
                .put("drop", JSONObject().put("Repeat Pauses", JSONArray(listOf("2026-12-24"))))
                .put("add", JSONObject().put("Repeat Pauses", JSONArray(listOf("2026-12-31", "2026-12-31")))),
        )
        assertEquals(setOf("Start", "Repeat Pauses", "Title"), props.keys().asSequence().toSet())
        assertEquals("2026-12-10", props.getString("Start"))
        assertEquals("[\"2026-12-31\"]", props.getJSONArray("Repeat Pauses").toString())
    }

    @Test
    fun aCommandShowsOnlyOnItsOwnNote() {
        val item = JSONObject().put("fileId", "a").put("text", "- [ ] x").put("props", JSONObject())
        assertEquals(item, appliedTo(item, JSONObject().put("t", "delete-note").put("fileId", "b")))
        assertNull(appliedTo(item, JSONObject().put("t", "delete-note").put("fileId", "a")))
        assertEquals("- [x] x", appliedTo(item, JSONObject().put("t", "toggle-task").put("fileId", "a").put("n", 0).put("done", true))!!.getString("text"))
        // The stored item itself isn't changed.
        assertEquals("- [ ] x", item.getString("text"))
    }
}
