import { describe, expect, test } from 'bun:test'
import { Workbook } from '../sheets/engine/workbook'
import { parseSheet, sheetBlock } from '../sheets/format'
import { emptySpreadsheet } from '../sheets/model'
import { evaluateNote, type NoteContext } from './evaluate'
import { scan } from './scan'

/** A note context whose spreadsheet blocks are calculated by the real engine, reading `$names` through the note. */
const context: NoteContext = {
	external: () => ({ error: 'No such' }),
	isThisNote: () => false,
	sheetBlock: (source, resolver) => {
		const workbook = new Workbook(parseSheet(source), {
			variable: (name) => {
				const result = resolver.variable(name)
				return 'error' in result || typeof result.value !== 'number' ? undefined : result.value
			},
			reference: () => ({ error: '#REF!' })
		})
		return workbook.namedCells().map((named) => ({ name: named.name, result: { value: named.value } }))
	}
}

describe('named cells of spreadsheet blocks in a note', () => {
	const sheet = emptySpreadsheet()
	sheet.cells = [
		{ sheet: 's1', cell: 'A1', input: '10' },
		{ sheet: 's1', cell: 'A2', input: '$total =A1 * $rate' }
	]
	const note = `$total + 1 =\n**$rate = 3**\n\n${sheetBlock(sheet)}\n\n$total + 1 =\n`

	test('the block reads what is assigned above it, and only text below sees its named cells', () => {
		const s = scan(note)
		expect(s.sheets).toHaveLength(1)
		const evaluation = evaluateNote(s, context)
		expect(evaluation.finalValues.get('total')).toEqual({ value: 30 })
		const [above, below] = evaluation.answers
		expect('error' in above.result).toBe(true)
		expect(below.result).toEqual({ value: 31 })
	})

	test('without a spreadsheet reader the block adds nothing', () => {
		const evaluation = evaluateNote(scan(note), { external: context.external, isThisNote: context.isThisNote })
		expect(evaluation.finalValues.has('total')).toBe(false)
	})
})
