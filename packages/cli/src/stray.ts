/*
	Errors nobody waited for. Node ends the process at once for one, in its own words and with the caller's answer lost; Bun
	goes on as if nothing were wrong. Neither will do for a program that has to say for certain whether all went well.
*/

/** How long an error may take to find someone who handles it: many do a moment later. */
const HANDLED_MS = 1_000;

export class Strays {
	private readonly errors = new Map<Promise<unknown>, unknown>();

	/** @param told - told of each one that is still nobody's a moment later */
	constructor(told: (e: unknown) => void = () => {}) {
		process.on('unhandledRejection', (e, promise) => {
			this.errors.set(promise, e);
			setTimeout(() => this.errors.has(promise) && told(e), HANDLED_MS).unref();
		});
		process.on('rejectionHandled', (promise) => this.errors.delete(promise));
	}

	/** Those nobody handled, up to now. */
	get now(): unknown[] {
		return [...this.errors.values()];
	}
}
