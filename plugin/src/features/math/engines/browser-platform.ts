import type { EngineThread, HostPlatform } from './host'
import { startMainThread } from './main-thread-worker'

/*
	The real surroundings of `MathHost`: Blob-URL Web Workers, `requestIdleCallback` (a zero-delay
	timer where there's none, as on iOS), the global timers and the console. Also what the headless
	measurements run under, since Bun has workers and Blob URLs too.

	→ KEY: each worker gets its own Blob URL, revoked once the worker has loaded its script (its first
	  message or error) or is terminated, so no copy of the ~1.3 MB source outlives its worker.
	→ NOTE: whether Obsidian desktop and mobile allow Blob-URL workers is unverified. A refusal shows
	  as a throwing constructor (passed on to the host) or an error event before the worker is ready;
	  either way the host moves to the main-thread fallback and logs why.
*/

/** The global functions this platform reaches for; absent ones mean "this platform can't". */
export interface PlatformGlobals {
	Worker?: { new (url: string): Worker }
	Blob?: typeof Blob
	URL?: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>
	requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => unknown
}

/**
 * @description The platform `MathHost` runs on in Obsidian.
 * @param idleTimeoutMs - the longest a main-thread fallback step waits for idle time before it runs anyway
 * @param globals - where to find `Worker`, `Blob`, `URL` and `requestIdleCallback`; tests pass stand-ins
 * @returns the platform
 */
export function browserPlatform(idleTimeoutMs = 1000, globals: PlatformGlobals = globalThis as PlatformGlobals): HostPlatform {
	const idle = (task: () => void) => {
		if (globals.requestIdleCallback) globals.requestIdleCallback(task, { timeout: idleTimeoutMs })
		else setTimeout(task, 0)
	}

	return {
		startWorker(source) {
			const { Worker, Blob, URL } = globals
			if (!Worker || !Blob || !URL?.createObjectURL) return null

			const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
			let revoked = false
			const revoke = () => {
				if (!revoked) URL.revokeObjectURL(url)
				revoked = true
			}
			try {
				return workerThread(new Worker(url), revoke)
			} catch (error) {
				// The host decides what a refusal means (the main-thread fallback); the URL is no use either way.
				revoke()
				throw error
			}
		},
		startMainThread: (source) => startMainThread(source, idle),
		setTimer: (callback, ms) => setTimeout(callback, ms),
		clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
		now: () => performance.now(),
		warn: (message) => console.warn(message)
	}
}

/**
 * @description Wraps a Worker in the host's `EngineThread` interface.
 * @param worker - a worker just constructed from a Blob URL
 * @param loaded - called once the worker no longer needs its Blob URL (first message, error or terminate); may be called again
 */
function workerThread(worker: Worker, loaded: () => void): EngineThread {
	const thread: EngineThread = {
		onmessage: null,
		onerror: null,
		postMessage: (message) => worker.postMessage(message),
		terminate() {
			worker.terminate()
			loaded()
		}
	}
	worker.onmessage = (event) => {
		loaded()
		thread.onmessage?.({ data: event.data })
	}
	worker.onerror = (event) => {
		loaded()
		// Handled by the host (a restart, or the fallback); stops the browser reporting it as uncaught too.
		event.preventDefault()
		thread.onerror?.({ message: event.message })
	}
	worker.onmessageerror = () => thread.onerror?.({ message: 'a message from the maths worker could not be read' })
	return thread
}
