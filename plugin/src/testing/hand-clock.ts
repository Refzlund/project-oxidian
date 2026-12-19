import type { PlaybackClock, PresenceClock } from '../shared/live-presence'

/** A clock a test moves by hand: a presence publisher's and a playback's at once. */
export interface HandClock extends PresenceClock, PlaybackClock {
	/**
	 * Moves the time on by `ms`, running every timer and frame that comes due on the way, in time order.
	 * @throws whatever a timer or frame throws: the clock stops at that one's time, and its other timers stay set
	 */
	advance(ms: number): void
	/** Moves the time on to `ms` (as `advance`). */
	set(ms: number): void
}

/**
 * @description A clock starting at 0 that a test moves by hand (`advance`), running timers (`later`) and frames
 *   (`frame`, every 16 ms) as their time comes. The same as `live-presence.test.ts`'s own.
 */
export function handClock(): HandClock {
	let now = 0
	const timers: { at: number; fn: () => void; live: boolean }[] = []
	const add = (fn: () => void, ms: number) => {
		const timer = { at: now + ms, fn, live: true }
		timers.push(timer)
		return () => (timer.live = false)
	}
	return {
		now: () => now,
		later: add,
		frame: (fn) => add(fn, 16),
		advance(ms) {
			const end = now + ms
			for (;;) {
				const due = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0]
				if (!due) break
				now = due.at
				due.live = false
				due.fn()
			}
			now = end
		},
		set(ms) {
			this.advance(ms - now)
		}
	}
}
