/*
	──────────────────────────────
	   Answer tables (tests only)
	──────────────────────────────
	Runs rows of `[formula, expected answer, cells]` through a scratch workbook, so a test file
	reads as a table of formulas and the answers they must give. Numbers match to a relative
	tolerance (1e-9 unless the row says otherwise with `near`); errors match by code.
*/

import { describe, expect, test } from 'bun:test'
import { isCellError, type CellValue } from '../../model'
import { calc, type CellInputs } from '../workbook-fixture'

/** An expected number with its own relative tolerance. */
interface Near {
	near: number
	/** Largest accepted |actual − expected| / |expected|. */
	tolerance: number
}

/** What a row expects: a value, an error code, a number within a tolerance, or an array of those. */
export type Expected = CellValue | Near | { error: string } | Expected[][]

/** One row: formula, expected answer, cells it reads (on "Sheet 1"). */
export type Case = [string, Expected, CellInputs?]

/** An expected error, matched by code only. */
export const error = (code: string) => ({ error: code })

/** An expected number matched to a relative tolerance tighter (or looser) than the default. */
export const near = (value: number, tolerance: number): Near => ({ near: value, tolerance })

/** The default relative tolerance for an expected number. */
const defaultTolerance = 1e-9

/** Whether `actual` matches `expected`, with a reason when it doesn't. */
function mismatch(actual: unknown, expected: Expected): string | null {
	if (Array.isArray(expected)) {
		if (!Array.isArray(actual) || actual.length !== expected.length) return `expected ${expected.length} rows, got ${JSON.stringify(actual)}`
		for (let r = 0; r < expected.length; r++) {
			const row = actual[r] as unknown[]
			if (!Array.isArray(row) || row.length !== expected[r].length) return `row ${r}: expected ${expected[r].length} cells, got ${JSON.stringify(row)}`
			for (let c = 0; c < expected[r].length; c++) {
				const reason = mismatch(row[c], expected[r][c])
				if (reason) return `[${r}][${c}]: ${reason}`
			}
		}
		return null
	}
	if (typeof expected === 'number' || (expected !== null && typeof expected === 'object' && 'near' in expected)) {
		const value = typeof expected === 'number' ? expected : expected.near
		const tolerance = typeof expected === 'number' ? defaultTolerance : expected.tolerance
		if (typeof actual !== 'number') return `expected ${value}, got ${JSON.stringify(actual)}`
		const scale = Math.max(Math.abs(value), Number.MIN_VALUE)
		return Math.abs(actual - value) <= tolerance * scale ? null : `expected ${value} (±${tolerance} relative), got ${actual}`
	}
	if (expected !== null && typeof expected === 'object' && 'error' in expected) {
		return isCellError(actual) && actual.error === expected.error ? null : `expected ${expected.error}, got ${JSON.stringify(actual)}`
	}
	return actual === expected ? null : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
}

/** A describe block that runs every row of a table as its own test. */
export function table(name: string, cases: Case[]) {
	describe(name, () => {
		for (const [formula, expected, cells] of cases) {
			test(`${formula} → ${JSON.stringify(expected)}`, () => {
				expect(mismatch(calc(formula, cells), expected)).toBeNull()
			})
		}
	})
}
