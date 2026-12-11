/*
	──────────────────────────────
	     Flash Fill: ranking
	──────────────────────────────
	When the examples fit more than one program, the simplest wins. "Simplest" is a cost, summed
	over a program's atoms, and the cheapest program fitting every example is the one learnt:

	1. Fewer atoms: each atom costs `atomCost`, more than all of an atom's details can add up to,
	   so a date written by one date atom beats five pieces of digits and dashes.
	2. A letter or digit in a constant costs as much as an atom, punctuation and spaces little. So
	   text the source holds is read from it, and a constant spells only what it doesn't (`, `,
	   `@company.com`): otherwise `Lovelace, Ada` and `King, Ada` would be learnt as "the last
	   name, then the constant `, Ada`", one atom fewer than reading the first name too. (Which
	   letters may be constant at all is the learner's constants rule, `flash-fill-learn.ts`.)
	3. Within an atom, positions named by tokens and marks beat fixed character counts
	   (`indexCost`); the 1st or the last beats the 2nd or the 2nd last; at an equal count, from the
	   start beats from the end; a punctuation mark (`(`, `.`, `@`) beats a token, and a token
	   beats a space.
	4. A slice that is exactly one token costs that token once ("the 2nd word"), so it beats the
	   same text named by two marks ("between the 1st and the last space").
	5. Ties: an atom reading the same column as the atom before it costs `columnSwitchCost` less.

	→ KEY: every cost is an integer, and an atom's details (rules 3–5) stay below `atomCost`
	  (`maxCountCost` caps the counting), so details only decide between programs with as many
	  atoms and constant letters.
*/

import type { Atom, SliceAtom } from './flash-fill-program'
import { wholeToken } from './flash-fill-program'
import { isWordChar, type CaseChange, type Position, type TokenClass } from './flash-fill-text'

/** What one atom costs before its details: more than any atom's details can add up to. */
export const atomCost = 1000

/** What reading a different column from the atom before costs: the last tie-break. */
export const columnSwitchCost = 1

/** A constant's cost per punctuation, symbol or space character. */
const constMarkCost = 5

/** A constant's cost per letter or digit: an atom's worth, so letters come from the source when they can (rule 2). */
const constWordCost = atomCost

/** A position counted by a fixed number of characters, which seldom carries over to other rows. */
const indexCost = 60

/** A position at the start or end of a token. */
const tokenCost = 10

/** A position next to a punctuation mark or symbol, the clearest boundary there is. */
const punctuationCost = 8

/** A position next to white space, which a token boundary usually names better. */
const spaceCost = 15

/** Each step further from the start or end ("the 2nd word" over "the 1st"). */
const countStepCost = 10

/** The most counting can cost, so a token far down a long cell can't outweigh an atom. */
const maxCountCost = 400

/** Counting from the end, when counting from the start reaches the same place as soon. */
const fromEndCost = 3

/** Taking the first or last few characters of a token, over the whole token. */
const partCost = 15

/** Joining every token of a class. */
const eachCost = 30

/** Keeping only the digits or letters of a cell. */
const keepCost = 25

/** Writing a date or a number in a new format, more than reading the same text as written. */
const formatCost = 40

/** A date read in the order the column's own dates don't suggest (`dateOrderOf`). */
export const dateOrderGuessCost = 2

/** A day or month written without its leading zero, so an example that can't tell picks `07`. */
const unpaddedCost = 1

/** A number rounded or zero-filled to a fixed count of decimals, over writing the decimals it has, so an example without decimals doesn't round other rows. */
const fixedDecimalsCost = 1

/** A case change, over none. */
const caseCost: Record<CaseChange, number> = { none: 0, lower: 5, upper: 5, title: 5 }

/** Token classes in order of preference at equal positions: words first. */
const classCost: Record<TokenClass, number> = { word: 0, letters: 1, digits: 1, number: 2, alnum: 2 }

/** The cost of counting to the k-th item from the start (k > 0) or the end (k < 0). */
function countCost(k: number): number {
	return Math.min(countStepCost * (Math.abs(k) - 1), maxCountCost) + (k < 0 ? fromEndCost : 0)
}

/** The cost of naming the k-th token of a class. */
function tokenRefCost(cls: TokenClass, k: number): number {
	return tokenCost + countCost(k) + classCost[cls]
}

/** The cost of a position (rule 3). */
export function positionCost(position: Position): number {
	switch (position.kind) {
		case 'start':
		case 'end':
			return 0
		case 'tokenStart':
		case 'tokenEnd':
			return tokenRefCost(position.cls, position.k)
		case 'before':
		case 'after':
			return (/\s/.test(position.mark) ? spaceCost : punctuationCost) + countCost(position.k)
		case 'index':
			return indexCost + (position.k < 0 ? fromEndCost : 0)
	}
}

/** The cost of a slice's two positions: once for a whole token (rule 4), else both. */
export function sliceCost(slice: Pick<SliceAtom, 'from' | 'to'>): number {
	const token = wholeToken(slice)
	return token ? tokenRefCost(token.cls, token.k) : positionCost(slice.from) + positionCost(slice.to)
}

/** The cost of a constant: one atom plus its characters (rule 2). */
export function constCost(text: string): number {
	let cost = atomCost
	for (const char of text) cost += isWordChar(char) ? constWordCost : constMarkCost
	return cost
}

/** The cost of an atom. A date atom's order guess (`dateOrderGuessCost`) depends on the data and is added by the learner. */
export function costOf(atom: Atom): number {
	switch (atom.kind) {
		case 'const':
			return constCost(atom.text)
		case 'slice':
			return atomCost + sliceCost(atom) + caseCost[atom.case]
		case 'part':
			return atomCost + partCost + tokenRefCost(atom.cls, atom.k) + caseCost[atom.case]
		case 'each':
			return atomCost + eachCost + classCost[atom.cls] + caseCost[atom.case]
		case 'keep':
			return atomCost + keepCost + caseCost[atom.case]
		case 'date': {
			const unpadded = atom.format.filter((part) => (part.kind === 'month' || part.kind === 'day') && !part.pad).length
			return atomCost + formatCost + countCost(atom.k) + unpadded * unpaddedCost
		}
		case 'number':
			return atomCost + formatCost + countCost(atom.k) + (atom.format.decimals === null ? 0 : fixedDecimalsCost)
	}
}
