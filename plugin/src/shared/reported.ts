import { kindAndPlace } from '@oxidian/protocol'

/** Errors reported already, by what failed, their kind and their place: the same one may come with every change. */
const said = new Set<string>()

/**
 * Runs what must not stop its caller: an error is reported and goes no further. For what follows once a note's text is
 * taken in or its last changes are sent, where an error passed on would undo or repeat that.
 * @param what - what failed, for the report: a whole sentence, with no text of the note
 * @returns what `act` returned; undefined if it threw
 */
export function reported<T>(what: string, act: () => T): T | undefined {
	try {
		return act()
	} catch (error) {
		// (By its kind and place, never its message, which may quote what stands in the note.)
		const line = `[Oxidian] ${what} ${kindAndPlace(error)}`
		if (!said.has(line)) console.error(line)
		said.add(line)
		return undefined
	}
}
