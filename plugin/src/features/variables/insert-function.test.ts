import { describe, expect, test } from 'bun:test'
import { functionsStartingWith } from '../sheets/engine/functions/registry'
import { functionLatex, searchFunctions, writeFunction } from './insert-function'

/*
	"Insert function…" (`insert-function.ts`): the search finds a function by what it does, and a pick writes
	`NAME(` at the cursor.
*/

const all = functionsStartingWith('')
const names = (search: string) => searchFunctions(search, all).map((hint) => hint.name)

describe('searching functions', () => {
	test('by what they do: "fraction" and "exact" find EXACTLY, "solve" and "equation" find SOLVE', () => {
		expect(names('fraction')).toContain('EXACTLY')
		// (EXACT, Sheets' text comparison, is named "exact" itself.)
		expect(names('exact').slice(0, 2)).toEqual(['EXACT', 'EXACTLY'])
		expect(names('solve')[0]).toBe('SOLVE')
		expect(names('equation')).toContain('SOLVE')
	})

	test('the name ranks first, then the category, then the description', () => {
		const found = names('round')
		expect(found[0]).toBe('ROUND')
		// Every name holding "round" before any function found only by its description.
		const firstByDescription = found.findIndex((name) => !name.includes('ROUND'))
		expect(firstByDescription).toBeGreaterThan(2)
		expect(found.slice(firstByDescription).some((name) => name.includes('ROUND'))).toBe(false)
		// Every word must match somewhere.
		expect(names('solve inequality')).toContain('SOLVE')
		expect(names('solve zebra')).toEqual([])
	})

	test('an empty search lists every function', () => {
		expect(searchFunctions('  ', all).length).toBe(all.length)
	})
})

describe('writing the pick', () => {
	test('in a note: `NAME(` at the cursor, replacing the selection', () => {
		const written: string[] = []
		const editor = { replaceSelection: (text: string) => written.push(text), focus: () => {} }
		writeFunction(editor as never, null, null, 'EXACTLY')
		expect(written).toEqual(['EXACTLY('])
	})

	test('in a formula: the maths editor’s name, upright, with a box for its arguments', () => {
		expect(functionLatex('SOLVE')).toBe('\\operatorname{SOLVE}\\left(#?\\right)')
	})
})
