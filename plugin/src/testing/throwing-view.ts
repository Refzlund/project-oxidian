import type { LiveTextView } from '@oxidian/sync-client'

/*
	A view bound live that can be told to throw, wherever `LiveText` calls it: before the view has done what was asked, or
	after, as an error in the middle of it leaves it somewhere between the two. Shared by the live tests of the
	spreadsheets, the drawings and the PDFs' notes, which each bind their real view through it.
*/

/** Where a view throws: before or after it takes a text in, as its text is asked for, once it is told of a send. */
export const throwingPlaces = ['before a text is taken in', 'after a text is taken in', 'as its text is read', 'as it is told what was sent'] as const
export type ThrowingPlace = (typeof throwingPlaces)[number]

/** Waits until `holds` does, looked at every few milliseconds; after four seconds it goes on, and the test says what isn't so. */
export async function until(holds: () => boolean): Promise<void> {
	for (const end = Date.now() + 4000; !holds() && Date.now() < end; ) await Bun.sleep(5)
}

/**
 * Takes hold of the timers of `ms` set from now on, so a test needn't wait for them: `run` ends the wait of those not
 * cleared. Every other timer is as ever.
 */
export function heldTimers(ms: number): { run(): number; stop(): void } {
	const { setTimeout: set, clearTimeout: clear } = globalThis
	const held = new Map<object, () => void>()
	globalThis.setTimeout = ((fn: () => void, wait?: number, ...rest: []) => {
		if (wait !== ms) return set(fn, wait, ...rest)
		const timer = {}
		held.set(timer, fn)
		return timer
	}) as unknown as typeof setTimeout
	globalThis.clearTimeout = ((timer: object) => {
		if (!held.delete(timer)) clear(timer as never)
	}) as typeof clearTimeout
	return {
		run: () => {
			const due = [...held.values()]
			held.clear()
			for (const fn of due) fn()
			return due.length
		},
		stop: () => void Object.assign(globalThis, { setTimeout: set, clearTimeout: clear })
	}
}

/** `view`, throwing at each place in `throws` until it is taken out again. */
export function throwingView(view: LiveTextView): { view: LiveTextView; throws: Set<ThrowingPlace> } {
	const throws = new Set<ThrowingPlace>()
	const at = (place: ThrowingPlace) => {
		if (throws.has(place)) throw new RangeError(`put in by a test, ${place}`)
	}
	return {
		throws,
		view: {
			...view,
			incoming: (text, arrived) => {
				at('before a text is taken in')
				const more = view.incoming(text, arrived)
				at('after a text is taken in')
				return more
			},
			text: () => {
				at('as its text is read')
				return view.text()
			},
			sent: (text) => {
				view.sent(text)
				at('as it is told what was sent')
			}
		}
	}
}
