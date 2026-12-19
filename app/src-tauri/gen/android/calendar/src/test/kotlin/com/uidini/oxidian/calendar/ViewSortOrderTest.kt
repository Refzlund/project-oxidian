package com.uidini.oxidian.calendar

import org.junit.Test
import kotlin.test.assertEquals

/**
 * A view's Sort comparison is an order whatever kinds a property mixes, as view-sort.test.ts grades the TypeScript:
 * Java's TimSort may throw on one that isn't once a list holds 32 or more (the widgets and the reminder planner sort
 * with it). The examples (`views`, "sort over mixed kinds") grade a 40-note list end to end.
 */
class ViewSortOrderTest {
    /** Values of every kind as `sortValuesOf` gives them, with the pairs Obsidian's own comparison gets wrong. */
    private val values: List<Any> = listOf(true, false, 0.0, 5.0, -3.0, 2.5, -0.0, "abc", "Abc", "Room 9", "Room 10", "5", "007", "café", "cafe")

    private fun sign(a: Any, b: Any) = Integer.signum(compareValues(a, b))

    @Test
    fun eachPairComparesTheOppositeWayRoundAndEveryChainOfThreeAgrees() {
        for (a in values) {
            for (b in values) {
                assertEquals(0, sign(a, b) + sign(b, a), "$a against $b")
                for (c in values) {
                    if (sign(a, b) <= 0 && sign(b, c) <= 0) assertEquals(true, sign(a, c) <= 0, "$a, $b, $c")
                    if (sign(a, b) == 0 && sign(b, c) == 0) assertEquals(0, sign(a, c), "$a, $b, $c")
                }
            }
        }
    }

    @Test
    fun kindsComeFirstThenEachKindAsObsidianComparesIt() {
        assertEquals(-1, sign(false, true))
        assertEquals(-1, sign(true, -3.0))
        assertEquals(-1, sign(5.0, "abc"))
        assertEquals(-1, sign(5.0, "5"))
        assertEquals(-1, sign(-3.0, 2.5))
        assertEquals(-1, sign("Room 9", "Room 10"))
        assertEquals(0, sign("abc", "Abc"))
        assertEquals(0, sign(0.0, -0.0))
    }
}
