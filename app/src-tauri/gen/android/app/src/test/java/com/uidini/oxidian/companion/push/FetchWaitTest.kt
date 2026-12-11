package com.uidini.oxidian.companion.push

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A push's wait for its fetch: never longer than allowed, and a failing fetch never reaches the push callback. */
class FetchWaitTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val errors = mutableListOf<Exception>()

    @Test
    fun `a fetch that gets through in time is done`() {
        assertTrue(FetchWait.within(scope, 2_000, { errors += it }) { true })
        assertFalse("one that didn't get through goes to background work", FetchWait.within(scope, 2_000, { errors += it }) { false })
    }

    @Test
    fun `a fetch that throws is reported, not thrown into the push callback`() {
        assertFalse(FetchWait.within(scope, 2_000, { errors += it }) { throw IllegalStateException("broken store") })
        assertEquals(listOf("broken store"), errors.map { it.message })
    }

    @Test
    fun `a slow fetch stops the wait at the limit`() {
        val started = System.currentTimeMillis()
        assertFalse(FetchWait.within(scope, 200, { errors += it }) { delay(5_000); true })
        assertTrue(System.currentTimeMillis() - started < 2_000)
    }
}
