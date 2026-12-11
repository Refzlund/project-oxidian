package com.uidini.oxidian.companion.push

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull

/** How a push waits for the fetch it starts: Android gives the push only a few seconds. */
object FetchWait {
    /**
     * @description Starts `fetch` in `scope` and waits for it at most `waitMs`, blocking the caller (a push
     * callback, which Android keeps alive only while it runs). The fetch carries on after the wait ends; a
     * timeout can't stop blocking network calls, only stop waiting for them.
     * @param scope - where the fetch runs; it outlives the wait
     * @param waitMs - the longest wait, in ms
     * @param onError - told of a fetch that threw; the throw never reaches the caller, where it would stop the app
     * @param fetch - the fetch; true when it got through
     * @returns true only when the fetch finished in time and got through; false hands it to background work
     */
    fun within(scope: CoroutineScope, waitMs: Long, onError: (Exception) -> Unit, fetch: suspend () -> Boolean): Boolean {
        val job = scope.async {
            try {
                fetch()
            } catch (e: Exception) {
                onError(e)
                false
            }
        }
        return runBlocking { withTimeoutOrNull(waitMs) { job.await() } } == true
    }
}
