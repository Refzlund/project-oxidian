/*
	──────────────────────────────
	   Random numbers and the clock in notes
	──────────────────────────────
	What RAND, RANDBETWEEN, NOW and TODAY read in a note's formulas (and in a sheet block inside a
	note): a source the note's evaluation sets up (`withVolatile`, from `VariablesService`), seeded so
	that evaluating the note again gives the same values. The service draws a new seed and clock only
	when values may have changed elsewhere (`invalidate`: a note was saved, a setting changed), never
	when a maths job's answer arrives: otherwise `MATHJS.EVALUATE(RAND())` would ask for a new job on
	every refresh its own answer caused, for ever.

	→ NOTE: outside an evaluation (a formula worked out on its own) they are the real ones.
*/

/** Where volatile functions read their values. */
export interface VolatileSource {
	/** A number in [0, 1). */
	random(): number
	/** The current moment. */
	now(): Date
}

let current: VolatileSource | null = null

/**
 * @description Runs `evaluate` with RAND and NOW reading `source` (nested scopes restore the outer one).
 * @returns what `evaluate` returns
 */
export function withVolatile<T>(source: VolatileSource, evaluate: () => T): T {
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
