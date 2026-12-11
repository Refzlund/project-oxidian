package com.uidini.oxidian.companion.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CommandQueueTest {
    private var counter = 0
    private fun ids() = "id${++counter}"
    private fun cmd(text: String) = JSONObject().put("t", "add-task").put("fileId", "f").put("text", text)

    @Test
    fun givesEachCommandAnIdOnceAndKeepsIt() {
        val queue = CommandQueue()
        val a = queue.enqueue(cmd("a"), 1, ::ids)
        assertEquals("id1", a.id)
        assertEquals("id1", a.cmd.getString("id"))
        val own = queue.enqueue(cmd("b").put("id", "mine"), 2, ::ids)
        assertEquals("mine", own.id)
        // The same id again isn't queued twice.
        queue.enqueue(cmd("b again").put("id", "mine"), 3, ::ids)
        assertEquals(listOf("id1", "mine"), queue.items.map { it.id })
    }

    @Test
    fun doesNotChangeTheCallersCommand() {
        val original = cmd("a")
        CommandQueue().enqueue(original, 1, ::ids)
        assertTrue(!original.has("id"))
    }

    @Test
    fun sendsInOrderAndStopsAtTheFirstThatCantBeSent() {
        val queue = CommandQueue()
        listOf("a", "b", "c", "d").forEach { queue.enqueue(cmd(it), 1, ::ids) }
        val sent = ArrayList<String>()
        val results = queue.flush { q ->
            sent.add(q.cmd.getString("text"))
            when (q.cmd.getString("text")) {
                "b" -> SendOutcome.Refused(ApiError("changed", 409, JSONObject().put("current", JSONObject())))
                "c" -> SendOutcome.Later(ApiError("offline", 0))
                else -> SendOutcome.Sent(JSONObject().put("fileId", "f"))
            }
        }
        assertEquals(listOf("a", "b", "c"), sent)
        assertEquals(listOf("id3", "id4"), queue.items.map { it.id })
        assertTrue(results["id1"] is SendOutcome.Sent)
        assertTrue(results["id2"] is SendOutcome.Refused)
        assertTrue(results["id3"] is SendOutcome.Later)
    }

    @Test
    fun aRetryResendsTheSameIdFirst() {
        val queue = CommandQueue()
        queue.enqueue(cmd("a"), 1, ::ids)
        queue.enqueue(cmd("b"), 2, ::ids)
        queue.flush { SendOutcome.Later(ApiError("offline", 0)) }
        val seen = ArrayList<String>()
        queue.flush { q -> seen.add(q.cmd.getString("id")); SendOutcome.Sent(JSONObject()) }
        assertEquals(listOf("id1", "id2"), seen)
        assertTrue(queue.items.isEmpty())
    }

    @Test
    fun survivesBeingStored() {
        val queue = CommandQueue()
        queue.enqueue(cmd("a"), 7, ::ids)
        val again = CommandQueue.fromJson(JSONObject(queue.toJson().toString()))
        assertEquals(1, again.items.size)
        assertEquals("id1", again.items[0].id)
        assertEquals(7L, again.items[0].at)
        assertEquals("a", again.items[0].cmd.getString("text"))
    }

    @Test
    fun onlyErrorsAboutTheCommandItselfDropIt() {
        for (code in listOf("changed", "conflict", "not-found", "forbidden", "too-large", "path-taken", "bad-request")) {
            assertTrue(code, refusesTheCommand(code))
        }
        // A clock 6 minutes off answers `unauthorized`; that must never throw queued edits away.
        for (code in listOf("unauthorized", "revoked", "outdated-client", "not-paired", "offline", "server-error", "rate-limited", "local-error")) {
            assertTrue(code, !refusesTheCommand(code))
        }
    }

    @Test
    fun retryableErrorsAreTheConnectionAndTheServersOwn() {
        assertTrue(ApiError("offline", 0).retryable)
        assertTrue(ApiError("server-error", 500).retryable)
        assertTrue(ApiError("rate-limited", 429).retryable)
        assertTrue(!ApiError("changed", 409).retryable)
        assertTrue(!ApiError("not-found", 404).retryable)
    }
}
