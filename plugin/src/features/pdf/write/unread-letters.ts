/** The most of a phrase compared: where so much of it could stand, all of it could. */
const mostCompared = 200

/** The most letters one glyph is taken for: a font may draw `ffi` as one. */
const mostInOne = 3

/** What a page draws, glyph by glyph in its order: its letters as the check compares them (`squeeze`), null where the font doesn't say. */
export type Drawn = (string | null)[]

/**
 * Whether a phrase could stand among glyphs some of which nobody can tell: each of those may be any letters, or none.
 *
 * @param phrase - squeezed as well
 * @example couldStand(['d', null, 'e'], 'doe') // true: the one in the middle may be an o
 */
export function couldStand(drawn: Drawn, phrase: string): boolean {
	const wanted = [...phrase].slice(0, mostCompared)
	if (!wanted.length || !drawn.includes(null)) return false
	/** How many of its letters may stand right before the next glyph. (It may begin at any.) */
	let ends = new Set<number>()
	for (const glyph of drawn) {
		if (glyph === null) {
			const next = new Set<number>()
			for (const end of [0, ...ends]) for (let more = 0; more <= mostInOne; more++) next.add(end + more)
			ends = next
		} else {
			for (const letter of glyph) {
				const next = new Set<number>()
				for (const end of ends) if (wanted[end] === letter) next.add(end + 1)
				if (wanted[0] === letter) next.add(1)
				// (Here too: it may end within a glyph of several letters.)
				if (next.has(wanted.length)) return true
				ends = next
			}
		}
		if ([...ends].some((end) => end >= wanted.length)) return true
	}
	return false
}
