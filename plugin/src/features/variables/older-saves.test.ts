/*
	An older Oxidian's answer to ISO-date arithmetic ([[Unit conversions]]): it read `2026-12-24` as three numbers
	subtracted and saved the wrong number, which this version must leave alone so the two don't rewrite each
	other. The older answers here come from the older parser itself (`note-syntax/base/`, the copy the
	differential test runs), never from this file's arithmetic, so the test fails if the two readings part.
*/

import { describe, expect, setSystemTime, test } from 'bun:test'
import { evaluate, parseStrict, storedValue } from './expression'
import { nextVariables } from './frontmatter'
import * as old from './note-syntax/base/expression'
import { savedByOlderVersion } from './older-saves'

/** A resolver with no variables and no references, as an older version's save is read here. */
const nothing = {
	variable: (name: string) => ({ error: `$${name} is not assigned` }),
	reference: () => ({ error: 'No references here' })
}

/** What the older parser saved for an assignment's text. */
function olderSave(text: string): unknown {
	const node = old.parseStrict(text)
	if (!node) throw new Error(`the older parser doesn't read ${text}`)
	const read = old.evaluate(node, nothing)
	if (!('value' in read)) throw new Error(`the older parser has no value for ${text}`)
	return old.storedValue(read.value)
}

/** What this version works out for an assignment's text. */
function newValue(text: string): unknown {
	const node = parseStrict(text)
	const read = node && evaluate(node, nothing)
	if (!read || !('value' in read)) throw new Error(`no value for ${text}`)
	return read.value
}

describe("an older version's answer to date arithmetic", () => {
	const texts = ['2026-12-24 - 2026-12-01', '2026-12-08 + 21', '(2026-12-24 - 2026-12-01) * 24', '2026-12-24 - TODAY()', '2026-12-24 + 0.5']

	test('is left alone: the number the older parser saved for the very same text', () => {
		setSystemTime(new Date('2026-12-12T12:00:00Z'))
		try {
			for (const text of texts) {
				const saved = olderSave(text)
				expect(typeof saved).toBe('number')
				// The premise: this version answers otherwise, so only recognising the older answer keeps it.
				expect(storedValue(newValue(text))).not.toBe(saved)
				expect(savedByOlderVersion(saved, newValue(text), text)).toBe(true)
			}
		} finally {
			setSystemTime()
		}
	})

	test('is told only from its own text: another number, another text, or no text is not it', () => {
		const text = '2026-12-24 - 2026-12-01'
		const saved = olderSave(text) as number
		expect(savedByOlderVersion(saved + 1, newValue(text), text)).toBe(false)
		expect(savedByOlderVersion(saved, newValue(text), '2026-12-24 - 2026-12-02')).toBe(false)
		expect(savedByOlderVersion(saved, newValue(text))).toBe(false)
		// A text with no date is no older version's date arithmetic, whatever number it comes to.
		expect(savedByOlderVersion(-49, 23, '-49')).toBe(false)
	})

	test('saving keeps it, and Save variables again replaces it', () => {
		const text = '2026-12-24 - 2026-12-01'
		const stored = { variables: { $days: olderSave(text) }, exact: undefined }
		const final = new Map([['days', { value: newValue(text) }]])
		const written = new Map([['days', text]])
		expect(nextVariables(stored, final, {}, written)).toBeNull()
		expect(nextVariables(stored, final, { upgradeOlderSaves: true }, written)).toEqual({ variables: { $days: 23 }, exact: null })
		// Without the text the older answer can't be told, and the new one is written.
		expect(nextVariables(stored, final)).toEqual({ variables: { $days: 23 }, exact: null })
	})
})

describe('an older version’s text for what only the one maths language reads (rule 27)', () => {
	test('is left alone where it reads as the very same value; a hand edit is not', () => {
		for (const text of ['50%', '2 & 3', '5.', 'ROUND(2.5,)']) {
			// The premise: the older parser read none of these, so it saved the text.
			expect([text, old.parseStrict(text)]).toEqual([text, null])
		}
		expect(savedByOlderVersion('50%', 0.5)).toBe(true)
		expect(savedByOlderVersion('2 & 3', '23')).toBe(true)
		expect(savedByOlderVersion('5.', 5)).toBe(true)
		expect(savedByOlderVersion('ROUND(2.5,)', 3)).toBe(true)
		expect(savedByOlderVersion('50%', 0.4)).toBe(false)
		// A text the older version read too is the older value, not a text to leave alone.
		expect(savedByOlderVersion('2 + 3', 5)).toBe(false)
	})
})

describe('an older version’s text for a value holding a formula that asks for its answer', () => {
	test('is left alone where it is the assignment’s own text; any other text is not', () => {
		expect(savedByOlderVersion('$\\frac12$ =', 0.5, '$\\frac12$ =')).toBe(true)
		expect(savedByOlderVersion('$\\frac12$ = 0.5', 0.5, '$\\frac12$ = 0.5')).toBe(true)
		// A hand edit, or no text to compare with, is not an older version's save.
		expect(savedByOlderVersion('$\\frac13$ =', 0.5, '$\\frac12$ =')).toBe(false)
		expect(savedByOlderVersion('$\\frac12$ =', 0.5)).toBe(false)
		// Nor is any other text holding a `$`: it is rewritten once its value changes, as an older text is.
		expect(savedByOlderVersion('$a × 2', 999, '$a × 2')).toBe(false)
		expect(savedByOlderVersion('$\\frac12$', 0.5, '$\\frac12$')).toBe(false)
		expect(savedByOlderVersion('$\\alpha$ = angle', 0.5, '$\\alpha$ = angle')).toBe(false)
	})

	test('a set fraction an older version saved as its text means the same: `½` is 0.5', () => {
		// The premise: the older parser read no set fraction.
		expect(old.parseStrict('½')).toBeNull()
		expect(savedByOlderVersion('½', 0.5)).toBe(true)
		expect(savedByOlderVersion('1½', 1.5)).toBe(true)
		expect(savedByOlderVersion('½', 0.25)).toBe(false)
	})
})
