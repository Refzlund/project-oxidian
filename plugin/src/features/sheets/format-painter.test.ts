import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileModule } from 'svelte/compiler'
import { parseCell, parseRange, type CellRange } from './address'
import { cellAt, sheetById } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import type { FormatPainter as Painter } from './format-painter.svelte'
import type { Spreadsheet } from './model'
import type { SheetSession } from './session.svelte'

/*
	The real `FormatPainter`, compiled for bun as `session.test.ts` compiles the session: its `$state`
	only runs once Svelte's compiler has turned it into runtime calls. Its imports are made absolute, so
	`copy.ts` and `edit.ts` are the modules the other tests load.
*/

const here = import.meta.dir
let FormatPainter: typeof Painter
let folder = ''

beforeAll(async () => {
	folder = mkdtempSync(join(tmpdir(), 'oxidian-painter-'))
	const source = await Bun.file(join(here, 'format-painter.svelte.ts')).text()
	const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(source)
	const code = compileModule(javascript, { filename: 'format-painter.svelte.js', generate: 'client' }).js.code.replace(/from\s*["']([^"']+)["']/g, (_, specifier: string) => {
		const path = specifier.startsWith('.') ? join(here, specifier) : Bun.resolveSync(specifier, here)
		return `from ${JSON.stringify(path.replace(/\\/g, '/'))}`
	})
	await Bun.write(join(folder, 'format-painter.svelte.js'), code)
	FormatPainter = (await import(join(folder, 'format-painter.svelte.js'))).FormatPainter
})

afterAll(() => rmSync(folder, { recursive: true, force: true }))

/** The little of a session the painter uses: its spreadsheet, the range selected, and `apply`. */
function sessionOn(spreadsheet: Spreadsheet) {
	const fake = {
		spreadsheet,
		sheetId: 's1',
		range: parseRange('A1')! as CellRange,
		applied: 0,
		get sheet() {
			return sheetById(this.spreadsheet, 's1')
		},
		apply(change: (s: Spreadsheet) => Spreadsheet) {
			const next = change(this.spreadsheet)
			if (next === this.spreadsheet) return false
			this.spreadsheet = next
			this.applied++
			return true
		}
	}
	return fake as typeof fake & SheetSession
}

const inputAt = (s: Spreadsheet, address: string) => cellAt(s, 's1', parseCell(address)!)?.input

describe('the format painter', () => {
	// Mutant killed: `if (this.mode === 'once') this.stop()` dropped (a single click would keep painting).
	test('picked up once, it paints the next selection and turns off', () => {
		const session = sessionOn(spreadsheetWith({ A1: '**bold**', B1: 'b', C1: 'c' }))
		const painter = new FormatPainter()
		painter.pickUp(session, false)
		expect(painter.mode).toBe('once')
		session.range = parseRange('B1')!
		expect(painter.paint(session)).toBe(true)
		expect(painter.mode).toBe('off')
		session.range = parseRange('C1')!
		expect(painter.paint(session)).toBe(false)
		expect([inputAt(session.spreadsheet, 'B1'), inputAt(session.spreadsheet, 'C1')]).toEqual(['**b**', 'c'])
	})

	// Mutant killed: `keep` ignored when picking up (a double-click would paint only once).
	test('picked up to keep, it paints every selection, each one undo step, until stopped', () => {
		const session = sessionOn(spreadsheetWith({ A1: '**bold**', B1: 'b', C1: 'c', D1: 'd' }))
		const painter = new FormatPainter()
		painter.pickUp(session, true)
		session.range = parseRange('B1')!
		painter.paint(session)
		session.range = parseRange('C1')!
		painter.paint(session)
		expect(painter.mode).toBe('keep')
		expect(session.applied).toBe(2)
		expect(painter.stop()).toBe(true)
		expect(painter.stop()).toBe(false)
		session.range = parseRange('D1')!
		expect(painter.paint(session)).toBe(false)
		expect([inputAt(session.spreadsheet, 'B1'), inputAt(session.spreadsheet, 'C1'), inputAt(session.spreadsheet, 'D1')]).toEqual(['**b**', '**c**', 'd'])
	})

	test('the look is the one picked up, not what is selected when painting', () => {
		const session = sessionOn(spreadsheetWith({ A1: '*tilted*', B1: 'b' }))
		const painter = new FormatPainter()
		painter.pickUp(session, false)
		session.spreadsheet = spreadsheetWith({ A1: 'plain now', B1: 'b' })
		session.range = parseRange('B1')!
		painter.paint(session)
		expect(inputAt(session.spreadsheet, 'B1')).toBe('*b*')
	})
})
