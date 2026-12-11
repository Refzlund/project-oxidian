import type { JobRequest, JobScope, WorkerMessage } from '../worker/protocol'
import type { EngineThread } from './host'

/*
	──────────────────────────────
	  The main-thread fallback
	──────────────────────────────
	Where a Web Worker can't be started, the engine's code runs on the main thread instead, behind
	the same `EngineThread` interface so the host treats both alike. The code is evaluated as
	`new Function('self', source)`, with `self` a stand-in scope, and every step (evaluating the code,
	each job) waits for idle time so typing goes first.

	→ KEY: messages are structured-cloned both ways, exactly as a worker's are, so a job that answers
	  something a worker couldn't send fails here too rather than only on some devices.
	→ GOTCHA: a running job can't be interrupted. `terminate` only stops anything not yet begun and
	  drops what the job answers.
	→ NOTE: needs `new Function`; a content security policy without `unsafe-eval` refuses it, and the
	  host then reports the engine as unavailable. Unverified inside Obsidian (desktop and mobile).
*/

/**
 * @description Starts the engine's code on the main thread.
 * @param source - the engine's whole code as script text (`virtual:math-worker`)
 * @param idle - runs a task when the main thread is idle (`requestIdleCallback`, or a timer where there's none)
 * @returns the engine, as the host drives a worker
 */
export function startMainThread(source: string, idle: (task: () => void) => void): EngineThread {
	let stopped = false
	/** The engine code's `self.onmessage`. */
	let handler: JobScope['onmessage'] = null

	const thread: EngineThread = {
		onmessage: null,
		onerror: null,
		postMessage(message: JobRequest) {
			const copy = structuredClone(message)
			idle(() => {
				if (!stopped) handler?.({ data: copy })
			})
		},
		terminate() {
			stopped = true
		}
	}

	const scope: JobScope = {
		get onmessage() {
			return handler
		},
		set onmessage(value) {
			handler = value
		},
		postMessage(message: WorkerMessage) {
			// Throws DataCloneError for what a worker couldn't send either; the engine code handles that.
			const copy = structuredClone(message)
			// A worker's messages arrive as later tasks, never inside the host's own call.
			queueMicrotask(() => {
				if (!stopped) thread.onmessage?.({ data: copy })
			})
		}
	}

	idle(() => {
		if (stopped) return
		try {
			new Function('self', source)(scope)
		} catch (error) {
			// As a worker whose script throws: the host hears an error event and decides (here: unavailable).
			thread.onerror?.({ message: error instanceof Error ? `${error.name}: ${error.message}` : String(error) })
		}
	})
	return thread
}
