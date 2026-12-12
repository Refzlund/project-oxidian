/*
	──────────────────────────────
	   Random numbers and the clock in notes
	──────────────────────────────
	What RAND, RANDBETWEEN, NOW and TODAY read in a note's formulas (and in a sheet block inside a
	note): a source the note's evaluation sets up (`withVolatile`, from `VariablesService`), seeded so
	that evaluating the note again gives the same values. The service draws a new seed and clock only
	when the notes may have changed (`invalidate`: a note was edited, a setting changed), never when a
	maths job's answer arrives, nor when saving wrote a note's own `variables`: otherwise
	`MATHJS.EVALUATE(RAND())` would ask for a new job on every refresh its own answer caused, and
	`$r = RAND()` would be saved again after every save, for ever.

	→ KEY: what works values out on its own (a chart's cells, a plot's samples, a drawing's settings, a
	  spreadsheet note's workbook) runs with its note's source for its place (`VariablesService.volatileAt`):
	  each of them draws again whenever an answer arrives, so with the real ones it would ask a new job
	  on every drawing.
	→ NOTE: with no source set they are the real ones.
*/

/** Where volatile functions read their values. */
export interface VolatileSource {
	/** A number in [0, 1). */
	random(): number
	/** The current moment. */
	now(): Date
}

/**
 * Sources by place, for one thing that works values out on its own (a plot, a drawing): the same place
 * gets the same values (`VariablesService.volatileAt`).
 */
export type VolatilePlaces = (place: string) => VolatileSource

let current: VolatileSource | null = null

/**
 * @description Runs `evaluate` with RAND and NOW reading `source` (nested scopes restore the outer one).
 * @param source - absent: `evaluate` runs as it is (the outer source, else the real ones)
 * @returns what `evaluate` returns
 */
export function withVolatile<T>(source: VolatileSource | null | undefined, evaluate: () => T): T {
	if (!source) return evaluate()
	const outer = current
	current = source
	try {
		return evaluate()
	} finally {
		current = outer
	}
}

/** RAND's number in a note: from the evaluation's source, or `Math.random` outside one. */
export const noteRandom = (): number => (current ? current.random() : Math.random())

/** NOW's moment in a note: from the evaluation's source, or the clock outside one. */
export const noteNow = (): Date => (current ? current.now() : new Date())

/**
 * @description A source giving the same sequence of numbers for the same seed (mulberry32), and one
 * fixed moment.
 * @param seed - any 32-bit number; `seedOf` makes one from text
 * @param now - the moment NOW and TODAY read
 */
export function seededSource(seed: number, now: Date): VolatileSource {
	let state = seed >>> 0
	return {
		random() {
			state = (state + 0x6d2b79f5) >>> 0
			let t = state
			t = Math.imul(t ^ (t >>> 15), t | 1)
			t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296
		},
		now: () => now
	}
}

/**
 * @description A 32-bit seed from parts (FNV-1a over their text): the same parts, the same seed.
 * @example seedOf(1234, 'Budget.md', 80)
 */
export function seedOf(...parts: (string | number)[]): number {
	let hash = 0x811c9dc5
	for (const char of parts.join('\u0000')) {
		hash ^= char.codePointAt(0) as number
		hash = Math.imul(hash, 0x01000193)
	}
	return hash >>> 0
}
