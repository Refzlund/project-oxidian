/*
	The last wake-up push's timing, as one line for Settings: where an update from the computer spent its time.
*/
import type { Status } from '#lib/native/contract.ts'

/** @description Milliseconds as seconds with one decimal, e.g. `1.2 s`. */
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`

/**
 * @description What the last wake-up push took: Google's delivery, then the phone's fetch and redraw; null when
 * there was none yet.
 * @param wake - `Status.push.lastWake`
 */
export function lastWakeText(wake: Status['push']['lastWake']): string | null {
	if (!wake) return null
	const phone = wake.ok ? `this phone ${seconds(wake.fetchMs)} to fetch it and redraw` : `this phone’s fetch didn’t finish (${seconds(wake.fetchMs)})`
	if (wake.deliveryMs === null) return `Last update: ${phone}.`
	return `Last update: Google took ${seconds(wake.deliveryMs)} to deliver it, ${phone}.`
}
