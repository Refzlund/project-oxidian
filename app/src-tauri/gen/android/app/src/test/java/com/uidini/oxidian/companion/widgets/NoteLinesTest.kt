package com.uidini.oxidian.companion.widgets

import com.uidini.oxidian.companion.core.tasksOf
import org.junit.Assert.assertEquals
import org.junit.Test

class NoteLinesTest {
    @Test
    fun showsAMinimalForm() {
        val text = "---\ntags: [list]\n---\n# Groceries\n\n- [ ] Milk\n- [x] [[Bread|bread]]\n- plain\n  - nested\n1. first\n\n![[photo.png]]\nSome **bold** text with [a link](https://x.y)\n"
        assertEquals(
            listOf(
                NoteLine.Heading("Groceries", 1),
                NoteLine.Text(""),
                NoteLine.Todo("Milk", false, 0, "Milk", 0),
                NoteLine.Todo("bread", true, 1, "[[Bread|bread]]", 0),
                NoteLine.Bullet("plain", 0),
                NoteLine.Bullet("nested", 1),
                NoteLine.Numbered("1.", "first", 0),
                NoteLine.Text(""),
                NoteLine.Text("Some bold text with a link"),
            ),
            noteLines(text),
        )
    }

    @Test
    fun numbersToDosAsTheServerDoes() {
        val text = "- [ ] a\n```\n- [ ] in code\n```\n- [x] b\n"
        val todos = noteLines(text).filterIsInstance<NoteLine.Todo>()
        assertEquals(tasksOf(text).map { it.text }, todos.map { it.raw })
        assertEquals(listOf(0, 1), todos.map { it.n })
    }

    /** Obsidian's frontmatter edges: `...` never closes it, `---x` closes with `x` as body, no closer = all body. */
    @Test
    fun findsTheFrontmatterAsObsidianDoes() {
        assertEquals(listOf(NoteLine.Text("Body")), noteLines("---\na: 1\n...\nb: 2\n---\nBody"))
        assertEquals(listOf(NoteLine.Text("tail"), NoteLine.Text("Body")), noteLines("---\na: 1\n---tail\nBody"))
        assertEquals(listOf(NoteLine.Text("Body")), noteLines("﻿---\na: 1\n---\nBody"))
        assertEquals(NoteLine.Text("---"), noteLines("---\na: 1\nno closer").first())
    }

    @Test
    fun inlineLinksBecomeTheirText() {
        assertEquals("Note and alias", inline("[[Folder/Note]] and [[x|alias]]"))
        assertEquals("italic and code", inline("*italic* and `code`"))
    }
}
