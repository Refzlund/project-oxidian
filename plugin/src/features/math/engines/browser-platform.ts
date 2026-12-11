import type { EngineThread, HostPlatform } from './host'
import { startMainThread } from './main-thread-worker'

/*
	The real surroundings of `MathHost`: Blob-URL Web Workers, `requestIdleCallback` (a zero-delay
	timer where there's none, as on iOS), and the global timers. Also what the headless measurements
	run under, since Bun has workers and Blob URLs too.

	→ NOTE: whether Obsidian desktop and mobile allow Blob-URL workers is unverified. A refusal shows
	  as a throwing constructor (answered here with null) or an error event before the worker is
	  ready (handled by the host); either way the main-thread fallback takes over.
*/

/** The global functions this platform reaches for; absent ones mean "this platform can't". */
interface Globals {
	Worker?: typeof Worker
	Blob?: typeof Blob
	URL?: typeof URL
	requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => unknown
}

/**
 * @description The platform `MathHost` runs on in Obsidian.
 * @param idleTimeoutMs - the longest a main-thread fallback step waits for idle time before it runs anyway
 * @returns the platform
 */
export function browserPlatform(idleTimeoutMs = 1000): HostPlatform {
	const globals = globalThis as Globals
	/** One Blob URL per source text, kept for restarts; a few MB at most, for the plugin's lifetime. */
	const urls = new Map<string, string>()

	const idle = (task: () => void) => {
		if (globals.requestIdleCallback) globals.requestIdleCallback(task, { timeout: idleTimeoutMs })
		else setTimeout(task, 0)
	}

	return {
		startWorker(source) {
			const { Worker, Blob, URL } = globals
			if (!Worker || !Blob || !URL?.createObjectURL) return null

			let url = urls.get(source)
			if (!url) {
				url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
				urls.set(source, url)
			}
			try {
				return workerThread(new Worker(url))
			} catch (error) {
				// Recovered by the main-thread fallback; said once, so a slow engine on some device can be explained.
				console.warn('Oxidian: maths runs on the main thread, as this platform refuses Web Workers:', error)
				return null
			}
		},
		startMainThread: (source) => startMainThread(source, idle),
		setTimer: (callback, ms) => setTimeout(callback, ms),
		clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
		now: () => performance.now()
	}
}

/** Wraps a Worker in the host's `EngineThread` interface. */
function workerThread(worker: Worker): EngineThread {
	const thread: EngineThread = {
		onmessage: null,
		onerror: null,
		postMessage: (message) => worker.postMessage(message),
		terminate: () => worker.terminate()
	}
	worker.onmessage = (event) => thread.onmessage?.({ data: event.data })
	worker.onerror = (event) => {
		// Handled by the host (a restart, or the fallback); stops the browser reporting it as uncaught too.
		event.preventDefault()
		thread.onerror?.({ message: event.message })
	}
	worker.onmessageerror = () => thread.onerror?.({ message: 'a message from the maths worker could not be read' })
	return thread
}
