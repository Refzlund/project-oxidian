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
