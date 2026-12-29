import { describe, expect, test } from 'bun:test'
import { readFacts } from '@oxidian/metadata'
import { ownRecordLinesOf } from '@oxidian/notes'
import { inAWorld, kinds, path, settled, together, type Kind } from '../../testing/block-people'
import { hasDrawingFlag } from '../drawings/format'
import { hasSheetFlag } from '../sheets/format'

/*
	A program saves a note while somebody changes the same shape or cell in it, through the real blocks and editor
	(`testing/block-people.ts`). In a drawing's or spreadsheet's own note both write the line whole; in an ordinary note both
	write by letters. Either way every line can be read. (`server/tests/e2e-programs-and-records.test.ts` has the notes' own views.)
*/

inAWorld()

/** The line of the first shape or cell in a block, as a program changes it. */
const byProgram = (kind: Kind, line: string) => (kind.what === 'drawing' ? line.replace('"x":0', '"x":55') : line.replace('"first"', '"55 first"'))
const lineOf = (kind: Kind, text: string) => text.split('\n').find((line) => line.includes(kind.what === 'drawing' ? '"id":"first"' : '"cell":"A1"'))!
/** What the lines of the note's first block hold. Fails on one that can't be read. */
const records = (kind: Kind, text: string) => kind.find(text)[0].source.trim().split('\n').map((line) => JSON.parse(line) as { id?: string; x?: number; cell?: string; input?: string })

describe.each([...kinds])('a program saves a $what on his computer while she changes the same thing in it', (kind: Kind) => {
	const block = kind.block('first', 'n1', 'n2')

	test('among the words of an ordinary note, edited in place: every line can be read', async () => {
		const { his, hers } = await together(`# Plan\n\nBefore\n\n${block}\n\nAfter\n`)
		await his.close()
		const session = await hers.edit()
		const text = his.device.fs.text(path)!
		session.set('first', 'HERS')
		session.host.done()
		his.device.fs.put(path, text.replace(lineOf(kind, text), (line) => byProgram(kind, line)))
		his.device.engine.fileChanged(path)
		await settled()
		expect(hers.text()).toBe(his.device.fs.text(path)!)
		expect(records(kind, hers.text())).toHaveLength(records(kind, text).length)
	}, 30_000)

	test('a note of its own, edited where another note shows it: both lines are there as they were written', async () => {
		const { his, hers } = await together(`---\n${kind.language}: true\n---\n${block}\n`)
		await Promise.all([his.close(), hers.close()])
		const { session, goes } = await hers.embedded(kind)
		const text = his.device.fs.text(path)!
		session.set('first', 'HERS')
		session.host.done()
		const changed = byProgram(kind, lineOf(kind, text))
		his.device.fs.put(path, text.replace(lineOf(kind, text), () => changed))
		his.device.engine.fileChanged(path)
		await settled()
		goes()
		await settled()
		expect(hers.device.fs.text(path)).toBe(his.device.fs.text(path))
		const values = records(kind, his.device.fs.text(path)!).filter(({ id, cell }) => id === 'first' || cell === 'A1').map(({ x, input }) => x ?? input)
		expect(values.sort()).toEqual(kind.what === 'drawing' ? [111, 55] : ['55 first', 'HERS'])
	}, 30_000)
})

test('a note is a drawing or a spreadsheet for sync just where it opens as one', () => {
	const values = ['true', 'false', '"false"', 'False', 'yes', 'no', '', '""', '~', 'null', '0', '1', '[]', '{}', 'words', '"true"', '{a: 1}']
	const names = ['oxidian-drawing', 'Oxidian-Drawing', 'oxidian-sheet', 'OXIDIAN-SHEET', 'oxidian-drawings', 'my-oxidian-sheet']
	const notes = names.flatMap((name) => values.map((value) => `${name}: ${value}`))
	notes.push('title: a\noxidian-drawing: true', 'oxidian-sheet: false\noxidian-drawing: true', 'nested:\n  oxidian-drawing: true', 'oxidian-drawing: true\n  : broken: [', '# oxidian-sheet: true', '"oxidian-sheet": true')
	const opens = { yes: 0, no: 0 }
	for (const properties of notes)
		for (const text of [`---\n${properties}\n---\n`, `---\r\n${properties.replaceAll('\n', '\r\n')}\r\n---\r\n`, `\n---\n${properties}\n---\n`, `---\n${properties}\n`]) {
			const facts = readFacts('Note.md', text)
			const opensAsOne = facts.ok && (hasDrawingFlag(facts.value.properties) || hasSheetFlag(facts.value.properties))
			opens[opensAsOne ? 'yes' : 'no']++
			expect([text, ownRecordLinesOf('Note.md', text) !== null]).toEqual([text, opensAsOne])
		}
	expect(Math.min(opens.yes, opens.no)).toBeGreaterThan(50)
})
