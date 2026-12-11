package com.uidini.oxidian.companion.core

import org.json.JSONArray
import org.json.JSONObject

/** One edit waiting to be sent: the widget command (with its `id` set) and when it was made. */
data class QueuedCommand(
    /** The command's own id: the server applies a command with an id it has seen only once. */
    val id: String,
    /** The command as the server's WidgetCommandSchema takes it, `id` included. */
    val cmd: JSONObject,
    /** When it was made, ms since epoch. */
    val at: Long,
)

/** What happened when one queued command was sent. */
sealed class SendOutcome {
    /** Applied (now, or the first time it was sent); `value` is the server's answer. */
    data class Sent(val value: JSONObject) : SendOutcome()

    /** Refused for good (`changed`, `not-found`, `forbidden`, …): sending it again would fail the same way. */
    data class Refused(val error: ApiError) : SendOutcome()

    /** Not sent (no connection, the server's trouble): it stays queued and goes first next time. */
    data class Later(val error: ApiError) : SendOutcome()
}

/**
 * The offline queue's rules, apart from storage and the network so they can be tested: edits go out in the
 * order they were made, an edit that can't be sent yet holds back every edit after it (a later edit may
 * depend on it: tick a to-do in a note an earlier command made), and an edit the server refuses is dropped
 * rather than retried forever.
 *
 * → KEY: the id is given once, when the edit is made, and kept through every retry. A retry after a lost
 *   answer then returns the first result instead of applying the edit twice (the server remembers ids
 *   for 7 days).
 */
class CommandQueue(items: List<QueuedCommand> = emptyList()) {
    private val queue = items.toMutableList()

    /** The commands waiting, oldest first. */
    val items: List<QueuedCommand> get() = queue.toList()

    /**
     * @description Adds an edit at the end. The command gets an `id` when it has none; one already queued
     * with the same id isn't added twice.
     * @param cmd - the widget command (it is copied; the caller's object is left alone)
     * @param now - ms since epoch
     * @param newId - makes a fresh id (random, URL-safe, at most 64 characters)
     * @returns the queued command
     */
    fun enqueue(cmd: JSONObject, now: Long, newId: () -> String): QueuedCommand {
        val copy = cmd.copy()
        val id = copy.str("id")?.takeIf { it.isNotEmpty() } ?: newId().also { copy.put("id", it) }
        queue.firstOrNull { it.id == id }?.let { return it }
        return QueuedCommand(id, copy, now).also { queue.add(it) }
    }

    /**
     * @description Sends the queued edits in order, until one can't be sent yet.
     * @param send - sends one command and says what happened; it must not throw
     * @returns what happened to each command that was tried, by id
     */
    fun flush(send: (QueuedCommand) -> SendOutcome): Map<String, SendOutcome> {
        val results = LinkedHashMap<String, SendOutcome>()
        while (queue.isNotEmpty()) {
            val next = queue.first()
            val outcome = send(next)
            results[next.id] = outcome
            if (outcome is SendOutcome.Later) break
            queue.removeAt(0)
        }
        return results
    }

    /** @description The queue as stored on disk. */
    fun toJson(): JSONObject = JSONObject().put(
        "items",
        JSONArray().also { arr -> queue.forEach { arr.put(JSONObject().put("id", it.id).put("cmd", it.cmd).put("at", it.at)) } },
    )

    companion object {
        /** @description Reads the stored queue; entries that don't parse are dropped. */
        fun fromJson(json: JSONObject?): CommandQueue {
            val arr = json?.optJSONArray("items") ?: return CommandQueue()
            val items = (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                val cmd = o.optJSONObject("cmd") ?: return@mapNotNull null
                QueuedCommand(o.str("id") ?: return@mapNotNull null, cmd, o.long("at") ?: 0L)
            }
            return CommandQueue(items)
        }
    }
}

/**
 * @description Whether an error refuses the command itself, so sending it again would fail the same way and
 * it is dropped. Everything else (no connection, the server's trouble, a session that couldn't be opened
 * because the phone's clock is off, a removed device, a server on another protocol version) says nothing
 * about the edit: it stays queued, and its kept id makes a later retry safe.
 * @param code - the error code
 */
fun refusesTheCommand(code: String): Boolean = code in COMMAND_REFUSALS

/** The server's answers about a command itself (see `refusesTheCommand`). */
private val COMMAND_REFUSALS = setOf("changed", "conflict", "not-found", "forbidden", "too-large", "path-taken", "bad-request")
