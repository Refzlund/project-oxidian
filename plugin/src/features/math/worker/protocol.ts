/*
	──────────────────────────────
	  Messages to and from the maths worker
	──────────────────────────────
	The host (`engines/host.ts`) and the worker's code (`worker/serve.ts`) speak only these shapes.
	They cross a structured clone, so a job's arguments and answer must be plain data: numbers,
	strings, arrays and plain objects, never a library object (a mathjs Fraction, a nerdamer
	Expression). Library objects are converted inside the job.

	→ GOTCHA: structured clone drops symbol keys and class prototypes. A value that needs either is
	  rebuilt on the host's side after it arrives.
*/

/** One library call, as the host sends it. */
export interface JobRequest {
	/** The host's number for the call, echoed in the reply; unique while the host lives. */
	id: number
	/** The job's registered name, such as `mathjs.evaluate` (see `engines/jobs/`). */
	fn: string
	/** The job's arguments, in order. Plain data only (see above). */
	args: unknown[]
}

/** The worker's answer to one `JobRequest`: its value, or the reason it failed. */
export type JobReply =
	| { type: 'result'; id: number; ok: true; value: unknown }
	| { type: 'result'; id: number; ok: false; error: string }

/** Sent once, after the worker's code (with every library) has been evaluated and can take jobs. */
export interface ReadyMessage {
	type: 'ready'
}

/** Anything the worker sends the host. */
export type WorkerMessage = ReadyMessage | JobReply

/**
 * The part of a worker's global scope the worker code uses: a real `DedicatedWorkerGlobalScope`, or
 * the stand-in the main-thread fallback passes in (`engines/main-thread-worker.ts`).
 */
export interface JobScope {
	/** Set by the worker code; called with each `JobRequest` the host posts. */
	onmessage: ((event: { data: JobRequest }) => unknown) | null
	/** Sends a message to the host. Throws `DataCloneError` for a value that can't be cloned. */
	postMessage(message: WorkerMessage): void
}
