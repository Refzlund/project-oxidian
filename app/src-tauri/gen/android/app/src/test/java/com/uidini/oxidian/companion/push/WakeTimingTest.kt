package com.uidini.oxidian.companion.push

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The last wake's timing, as Settings shows it: Google's part and the phone's part. */
class WakeTimingTest {
    @Test
    fun `splits the time into Google's delivery and the phone's fetch`() {
        val status = WakeTiming.status(WakeTiming.record(sent = 1_000, received = 1_800, done = 3_100, ok = true))!!
        assertEquals(1_800L, status.getLong("at"))
        assertEquals(800L, status.getLong("deliveryMs"))
        assertEquals(1_300L, status.getLong("fetchMs"))
        assertTrue(status.getBoolean("ok"))
    }

    @Test
    fun `an older relay sends no time, and a clock behind the relay's never gives a negative delivery`() {
        assertTrue(WakeTiming.status(WakeTiming.record(sent = null, received = 1_800, done = 2_000, ok = false))!!.isNull("deliveryMs"))
        assertEquals(0L, WakeTiming.status(WakeTiming.record(sent = 2_000, received = 1_800, done = 2_000, ok = true))!!.getLong("deliveryMs"))
        assertNull("nothing recorded yet", WakeTiming.status(null))
    }
}
