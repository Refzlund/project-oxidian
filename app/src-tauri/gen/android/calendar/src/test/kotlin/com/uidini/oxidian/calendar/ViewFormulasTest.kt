package com.uidini.oxidian.calendar

import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/**
 * A base's formulas on the phone, as view-entries.test.ts grades the TypeScript: the server's answer (0.1.36+) in a
 * note's properties as `formula.X`, read as Bases prints it. The examples (`views`) grade the rest end to end.
 */
class ViewFormulasTest {
    @Test
    fun aFormulaReadsAsBasesPrintsIt() {
        assertEquals("Grandparent", formulaText("Grandparent"))
        assertEquals("36", formulaText(36L))
        assertEquals("2.5", formulaText(2.5))
        assertEquals("36", formulaText(36.0))
        assertEquals("false", formulaText(false))
        assertEquals("2026-12-09T18:30:00", formulaText("2026-12-09T18:30:00"))
        assertEquals("[[Ada]], 2, true", formulaText(listOf("[[Ada]]", 2L, true, null)))
        assertNull(formulaText(null))
        assertNull(formulaText(emptyList<Any>()))
        assertNull(formulaText(mapOf("a" to 1L)))
        assertNull(formulaText(Double.NaN))
    }

    @Test
    fun aFormulaIsReadFromTheNotesPropertiesAndAFilePropertyFromThePath() {
        val props = mapOf("Start" to "2026-12-01", "formula.age" to 36L, "formula.unsure" to null)
        assertEquals("36", answeredValue(props, "People/Ada.md", "formula.age"))
        assertNull(answeredValue(props, "People/Ada.md", "formula.unsure"))
        // An older server answers none.
        assertNull(answeredValue(props, "People/Ada.md", "formula.missing"))
        assertEquals("People", answeredValue(props, "People/Ada.md", "file.folder"))
        assertNull(answeredValue(props, "People/Ada.md", "Start"))
    }

    @Test
    fun aSortReadsAFormulaAsTheServerSentIt() {
        val props = mapOf("formula.score" to 2.25, "formula.due" to "2026-12-03", "formula.unsure" to null)
        assertEquals(2.25, answeredSortValue(props, "People/Ada.md", "formula.score"))
        assertEquals("2026-12-03", answeredSortValue(props, "People/Ada.md", "formula.due"))
        assertNull(answeredSortValue(props, "People/Ada.md", "formula.unsure"))
        assertNull(answeredSortValue(props, "People/Ada.md", "formula.missing"))
        assertEquals("People", answeredSortValue(props, "People/Ada.md", "file.folder"))
        // A number stays a number in the Sort, so 2.25 comes before 2.5 (as text "2.5" would come first).
        val keys = listOf(SortKey("formula.score", "ASC"))
        val read = { score: Double -> sortValuesOf(keys, emptyMap()) { id -> answeredSortValue(mapOf("formula.score" to score), "A.md", id) } }
        assertEquals(-1, compareSorted(keys, read(2.25), read(2.5)))
    }

    @Test
    fun theFormulasAViewReadsAreAskedForEachOnce() {
        val view = mapOf(
            "type" to "oxidian-calendar",
            "name" to "Plans",
            "colorBy" to "formula.stage",
            "sort" to listOf(mapOf("property" to "formula.score", "direction" to "ASC"), mapOf("property" to "formula.stage", "direction" to "DESC")),
            "order" to listOf("file.name", "formula.score", "formula.days left", "file.ctime"),
        )
        val sub = viewSubscription(mapOf("views" to listOf(view)), "Plans", emptyMap(), null)!!
        assertEquals(listOf("formula.stage", "formula.score", "formula.days left"), sub.formulas)
        assertEquals(listOf("formula.stage", "formula.score", "formula.days left"), sub.props.takeLast(3))
        assertEquals(emptyList(), sub.unsupported)
    }

    @Test
    fun onlyALowerCaseFormulaIdIsAFormulaAsTheServerReadsIt() {
        assertEquals(true, isFormulaId("formula.age"))
        assertEquals(false, isFormulaId("formula."))
        assertEquals(false, isFormulaId("Formula.age"))
        val view = mapOf("type" to "oxidian-calendar", "name" to "Plans", "colorBy" to "Formula.stage")
        val sub = viewSubscription(mapOf("views" to listOf(view)), "Plans", emptyMap(), null)!!
        assertEquals(emptyList(), sub.formulas)
        assertEquals(listOf("Formula.stage"), sub.unsupported)
    }
}
