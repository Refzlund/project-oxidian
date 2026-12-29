import { describe, expect, test } from 'bun:test'
import { yUndoManagerKeymap } from 'y-codemirror.next'
import { readFacts } from '@oxidian/metadata'
import { joinTexts, ownRecordLinesOf, setSegmentsText } from '@oxidian/notes'
import { offline, online, until } from '../../../../server/tests/harness'
import { inItsView } from '../../../../server/tests/record-view'
import { inAWorld, kinds, path, settled, together, type Kind } from '../../testing/block-people'
import { hasDrawingFlag } from '../drawings/format'
import { hasSheetFlag } from '../sheets/format'

/*
	A program saves a note while somebody changes the same shape or cell in it, through the real blocks and editor
	(`testing/block-people.ts`). In a drawing's or spreadsheet's own note both write the line whole, wherever she edits it; in an
	ordinary note both write by letters. Either way every line can be read. (`server/tests/e2e-programs-and-records.test.ts` has the notes' own views.)
*/

inAWorld()

/** The line of the first shape or cell in a block, as a program changes it. */
const byProgram = (kind: Kind, line: string) => (kind.what === 'drawing' ? line.replace('"x":0', '"x":55') : line.replace('"first"', '"55 first"'))
const lineOf = (kind: Kind, text: string) => text.split('\n').find((line) => line.includes(kind.what === 'drawing' ? '"id":"first"' : '"cell":"A1"'))!
/** What the lines of the note's first block hold. Fails on one that can't be read. */
const records = (kind: Kind, text: string) => kind.find(text)[0].source.trim().split('\n').map((line) => JSON.parse(line) as { id?: string; x?: number; cell?: string; input?: string })
/** What the lines of the first shape or cell say, where every line of the block can be read. */
const values = (kind: Kind, text: string) => records(kind, text).filter(({ id, cell }) => id === 'first' || cell === 'A1').map(({ x, input }) => x ?? input).sort()
/** What it says as she changes it (`HERS`), what it says as he or the program does, and what its two lines say with both. */
const byHer = (kind: Kind) => (kind.what === 'drawing' ? 111 : 'HERS')
const byHim = (kind: Kind) => (kind.what === 'drawing' ? 55 : '55 first')
const bothLines = (kind: Kind) => (kind.what === 'drawing' ? [111, 55] : ['55 first', 'HERS'])
/** A note of its own, in which that shape or cell has two lines: the one shown, and below it what she makes it (`HERS`). */
function withTwoLines(kind: Kind, note: string): string {
	const shown = lineOf(kind, note)
	const hidden = kind.what === 'drawing' ? shown.replace('"x":0', '"x":111') : shown.replace('"first"', '"HERS"')
	return note.replace(shown, () => `${shown}\n${hidden}`)
}

describe.each([...kinds])('a $what is saved on his computer while she changes the same thing in it', (kind: Kind) => {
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
		expect(values(kind, his.device.fs.text(path)!)).toEqual(bothLines(kind))
	}, 30_000)

	test('a note of its own, open as text and edited in place there: both lines are there as they were written', async () => {
		const { his, hers } = await together(`---\n${kind.language}: true\n---\n${block}\n`)
		await his.close()
		const session = await hers.edit()
		const text = his.device.fs.text(path)!
		session.set('first', 'HERS')
		session.host.done()
		his.device.fs.put(path, text.replace(lineOf(kind, text), (line) => byProgram(kind, line)))
		his.device.engine.fileChanged(path)
		await settled()
		expect(hers.text()).toBe(his.device.fs.text(path)!)
		expect(values(kind, hers.text())).toEqual(bothLines(kind))
	}, 30_000)

	test('the same while he changes it in its own view', async () => {
		const { his, hers } = await together(`---\n${kind.language}: true\n---\n${block}\n`)
		await his.close()
		const { view } = await inItsView(his.device, path)
		const session = await hers.edit()
		session.set('first', 'HERS')
		session.host.done()
		view.write(byProgram(kind, lineOf(kind, view.text())))
		await settled()
		expect(view.text()).toBe(hers.text())
		expect(values(kind, hers.text())).toEqual(bothLines(kind))
		view.live.close()
	}, 30_000)

	test('two of its lines changed in one go, open as text: one undo takes both back, and nothing else', async () => {
		const { his, hers } = await together(`---\n${kind.language}: true\n---\n${block}\n\nThe end\n`)
		const session = await hers.edit()
		const text = hers.text()
		session.set('first', 'HERS')
		session.set('n2', 'HERS too')
		session.host.done()
		await until(() => hers.text() !== text)
		await settled()
		expect(his.text()).toBe(hers.text())
		expect(records(kind, hers.text())).toHaveLength(records(kind, text).length)
		yUndoManagerKeymap.find(({ key }) => key === 'Mod-z')!.run!(hers.pane.cm)
		await settled()
		expect([hers.text(), his.text()]).toEqual([text, text])
	}, 30_000)

	test('a second block in such a note, edited in place: every line can be read, as among the words of any note', async () => {
		const second = kind.block('first', 'n3')
		const { his, hers } = await together(`---\n${kind.language}: true\n---\n${block}\n\n${second}\n`)
		await his.close()
		const session = await hers.edit(1)
		const text = his.device.fs.text(path)!
		session.set('first', 'HERS')
		session.host.done()
		his.device.fs.put(path, text.replace(second, () => second.replace(lineOf(kind, second), (line) => byProgram(kind, line))))
		his.device.engine.fileChanged(path)
		await settled()
		expect(hers.text()).toBe(his.device.fs.text(path)!)
		const lines = kind.find(hers.text())[1].source.trim().split('\n')
		expect(lines).toHaveLength(second.split('\n').length - 2)
		for (const line of lines) expect(() => JSON.parse(line) as unknown).not.toThrow()
	}, 30_000)

	test('it has two lines there, from an earlier such moment: she makes it what the hidden one says, as he takes that line out, and it stays', async () => {
		const note = `---\n${kind.language}: true\n---\n${block}\n`
		const { his, hers } = await together(withTwoLines(kind, note))
		await his.close()
		const live = (await his.device.engine.openNote(path))!
		await until(() => live.answered === true)
		const session = await hers.edit()
		session.set('first', 'HERS')
		session.host.done()
		setSegmentsText(live.segments(), note, 'his', true)
		await settled()
		expect(joinTexts(live.segments())).toBe(hers.text())
		expect(values(kind, hers.text())).toEqual([byHer(kind)])
		live.close()
	}, 30_000)

	test('it has two lines there, and she changes another one in place, as he changes it in its own view: what he did stands', async () => {
		const { his, hers } = await together(withTwoLines(kind, `---\n${kind.language}: true\n---\n${block}\n`))
		await his.close()
		const { view } = await inItsView(his.device, path)
		const session = await hers.edit()
		session.set('n2', 'HERS')
		session.host.done()
		view.write(byProgram(kind, lineOf(kind, view.text())))
		await settled()
		expect(view.text()).toBe(hers.text())
		expect(kind.names(view.text())[0]).toContain(kind.changed('n2', 'HERS'))
		expect(values(kind, view.text())).toEqual([byHim(kind)])
		view.live.close()
	}, 30_000)

	test('the same where another note shows it, and he has no connection for a while', async () => {
		const { his, hers } = await together(withTwoLines(kind, `---\n${kind.language}: true\n---\n${block}\n`))
		await Promise.all([his.close(), hers.close()])
		const { view } = await inItsView(his.device, path)
		const { session, goes } = await hers.embedded(kind)
		await offline(his.device)
		session.set('n2', 'HERS')
		session.host.done()
		await settled()
		goes()
		await settled()
		view.write(byProgram(kind, lineOf(kind, view.text())))
		await online(his.device)
		await until(() => his.device.engine.connected)
		await settled()
		expect(view.text()).toBe(hers.device.fs.text(path)!)
		expect(kind.names(view.text())[0]).toContain(kind.changed('n2', 'HERS'))
		expect(values(kind, view.text())).toEqual([byHim(kind)])
		view.live.close()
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
