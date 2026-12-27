import type { UserRect } from '../core/types'

/** A glyph as it's read to look for words. */
export interface ReadGlyph {
	/** What it says; null when its font doesn't tell. */
	says: string | null
	/** Whether a mark covers it. */
	isCovered?: boolean
	box?: UserRect
	/** The box its whole type fills (`content.ts` `ContentEvent`). */
	type?: UserRect
	/** Its box as it would be were its line level, for one on a line that isn't, and by how many degrees that is turned. */
	level?: UserRect
	turn?: number
	/** Whether it's outside the visible page. */
	isOutside?: boolean
	/** Whether it's a space. */
	isBlank?: boolean
	/** Whether its place is a guess, as its font doesn't say how wide its letters are. */
	isGuessed?: boolean
}

/** Whether what one glyph says is one letter with what the one before says: an accent, or a part of a syllable (`한`), drawn by itself. */
function isOneLetter(before: string, after: string): boolean {
	if (after < '\u0300') return false
	const [one, both] = [before.normalize('NFKC') + after.normalize('NFKC'), (before + after).normalize('NFKC')]
	return one !== both
}

/**
 * Glyphs as they're compared, one drawn in parts as one: it counts as covered when all its parts are.
 *
 * @param squeeze - makes what one says into the letters compared
 */
export function readLetters(glyphs: readonly ReadGlyph[], squeeze: (text: string) => string): ReadGlyph[] {
	const letters: ReadGlyph[] = []
	for (const glyph of glyphs) {
		const before = letters.at(-1)
		if (before?.says && glyph.says && isOneLetter(before.says, glyph.says)) letters[letters.length - 1] = { ...before, says: before.says + glyph.says, isCovered: before.isCovered && glyph.isCovered }
		else letters.push(glyph)
	}
	return letters.map((letter) => ({ ...letter, says: letter.says && squeeze(letter.says) }))
}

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
