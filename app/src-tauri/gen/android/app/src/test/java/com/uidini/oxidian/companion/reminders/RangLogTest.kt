package com.uidini.oxidian.companion.reminders

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RangLogTest {
    private val key = "f1|2026-12-17|b10"
    private val at = 1_797_545_460_000L
    private val now = at + 60_000L

    @Test
    fun aReminderThatRangIsNotRungAgainForTheSameTime() {
        val alarms = JSONObject()
        RangLog(alarms).apply { record(key, at); writeTo(alarms, now) }

        assertTrue(RangLog(alarms).has(key, at))
    }

    @Test
    fun anEventMovedToANewTimeRingsAgain() {
        // 2026-12-17: rang at 23:11, the event moved ten minutes later, and the new reminder never rang.
        val alarms = JSONObject()
        RangLog(alarms).apply { record(key, at); writeTo(alarms, now) }

        assertFalse(RangLog(alarms).has(key, at + 10 * 60_000L))
        assertFalse(RangLog(alarms).has(key, at - 60_000L))
    }

    @Test
    fun anotherReminderIsNotTakenAsRung() {
        val alarms = JSONObject()
        RangLog(alarms).apply { record(key, at); writeTo(alarms, now) }

        assertFalse(RangLog(alarms).has("f1|2026-12-17|b5", at))
    }

    @Test
    fun theOldRecordBlocksTheRingItWasShownForButNotAnEventMovedLater() {
        // The old record holds the time it was SHOWN, which is at or after the time it rang for.
        val alarms = JSONObject().put("shown", JSONObject().put(key, now))

        assertTrue(RangLog(alarms).has(key, at))
        assertTrue(RangLog(alarms).has(key, now))
        assertFalse(RangLog(alarms).has(key, now + 1))
        assertFalse(RangLog(alarms).has(key, at + 10 * 60_000L))
    }

    @Test
    fun aMovedReminderWhoseNewTimeHasPassedIsNotShownAsMissed() {
        // A meeting's start corrected while it runs: its reminder rang; the new ring time is already past.
        val alarms = JSONObject()
        RangLog(alarms).apply { record(key, at); writeTo(alarms, now) }
        val log = RangLog(alarms)
        val later = at + 40 * 60_000L

        assertTrue(log.skipWhenPlanning(key, at + 5 * 60_000L, later))
        assertFalse(log.skipWhenPlanning(key, later + 60_000L, later))
        assertTrue(log.skipWhenPlanning(key, at, at - 60_000L))
        // One that never rang is still shown late (the phone was off).
        assertFalse(log.skipWhenPlanning("f9|2026-12-17|b10", at, later))
        // The old record counts as "rang at some time" too.
        val old = RangLog(JSONObject().put("shown", JSONObject().put(key, now)))
        assertTrue(old.skipWhenPlanning(key, now + 60_000L, now + 120_000L))
        assertFalse(old.skipWhenPlanning(key, now + 180_000L, now + 120_000L))
    }

    @Test
    fun firstRingRecordsTheRingsOwnTimeSoTheAlarmAfterALateCopyStaysQuiet() {
        val ring = Ring(key = key, code = 20, at = at, startsAt = at + 600_000L, title = "Dentist", fileId = "f1", original = null, allDay = false)
        val alarms = JSONObject()
        val log = RangLog(alarms)

        assertTrue(log.firstRing(ring.copy(missed = true)))
        assertFalse(log.firstRing(ring))
        log.writeTo(alarms, now)
        assertEquals(at, alarms.getJSONObject("rang").getLong(key))
        assertTrue(RangLog(alarms).firstRing(ring.copy(at = at + 600_000L)))
    }

    @Test
    fun theOldRecordIsKeptUntilItExpiresAndNeverWritten() {
        val alarms = JSONObject().put("shown", JSONObject().put(key, now))
        val log = RangLog(alarms)
        log.record("f2|2026-12-17|b10", at)

        val kept = JSONObject()
        log.writeTo(kept, now + 1_000L)
        assertEquals(listOf(key), kept.getJSONObject("shown").keys().asSequence().toList())
        assertFalse(kept.getJSONObject("rang").has(key))

        val later = JSONObject()
        log.writeTo(later, now + RangLog.KEEP_MS)
        assertFalse(later.has("shown"))
    }

    @Test
    fun oldEntriesAreForgotten() {
        val alarms = JSONObject()
        val log = RangLog(alarms)
        log.record(key, at)
        log.record("f2|2026-12-20|b10", at + RangLog.KEEP_MS)

        val out = JSONObject()
        log.writeTo(out, at + RangLog.KEEP_MS)
        assertEquals(setOf("f2|2026-12-20|b10"), out.getJSONObject("rang").keys().asSequence().toSet())

        val justInside = JSONObject()
        log.writeTo(justInside, at + RangLog.KEEP_MS - 1)
        assertTrue(justInside.getJSONObject("rang").has(key))
    }
}
