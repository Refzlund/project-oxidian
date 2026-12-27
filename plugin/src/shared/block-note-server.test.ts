import { describe, expect, test } from 'bun:test'
import { until, type TestDevice } from '../../../server/tests/harness'
import { againAfter, anotherWorld, inAWorld, kinds, notices, path, people, settled, stroke, together, type DrawingSessionStandIn, type Kind, type SheetSessionStandIn } from '../testing/block-people'
import { heldTimers } from '../testing/throwing-view'
import { drawingBlock, findDrawingBlocks, parseDrawing } from '../features/drawings/format'
import { parseCell } from '../features/sheets/address'
import { setInput } from '../features/sheets/edit'
import { spreadsheetWith } from '../features/sheets/engine/workbook-fixture'
import { Workbook } from '../features/sheets/engine/workbook'
import { findSheetBlocks, parseSheet, sheetBlock } from '../features/sheets/format'
import type { Spreadsheet } from '../features/sheets/model'

/*
	A drawing or spreadsheet in the middle of a note, edited in place by her while the note changes: through a real editor
	with Live Preview's way of drawing blocks (`testing/markdown-pane.ts`), the real blocks (`BlockDrawing`, `BlockSheet`),
	sync's own `EditorBindings`, the real client and server. Whatever happens to the block, what she did in it is in the note
	afterwards, or offered to her to copy, and what others did stays.
*/

inAWorld()

describe.each([...kinds])('a $what in a note, edited in place', (kind: Kind) => {
	const note = (...ids: string[]) => `# Plan\n\n${kind.block(...ids)}\n\nThe end\n`

	/** What the block holds in each device's file. */
	const inFiles = () => Object.values(people).map(({ device }) => kind.names(device.fs.text(path) ?? '')[0])
	const both = (...ids: string[]) => [ids, ids]

	// Mutants killed: what the block has goes to the file, where Obsidian's last save of the note writes the old block over
	// it; or into another pane's editor.
	test.each([
		['nothing else changed', async () => {}],
		['she typed in the note just before', async ({ hers }: typeof people) => hers.type(0, 'typed ')],
		[
			'his typing had just come in',
			async ({ his, hers }: typeof people) => {
				his.type(0, 'typed ')
				await until(() => hers.text().startsWith('typed '))
			}
		]
	] as const)('she closes the note without Done, %s: what she did is in it, for both', async (_, before) => {
		const { hers } = await together(note('first'))
		const block = await hers.edit()
		block.add('hers1')
		block.typing = 'hers2'
		await before(people)
		await hers.close()
		await settled()
		expect(inFiles()).toEqual(both('first', 'hers1', 'hers2'))
		expect(notices).toEqual([])
	}, 30_000)

	test('the same with the note open in another pane, which stays', async () => {
		const { hers } = await together(note('first'))
		const second = await hers.open()
		const block = await second.edit()
		block.add('hers1')
		second.type(0, 'typed ')
		await second.close()
		await settled()
		expect(inFiles()).toEqual(both('first', 'hers1'))
		expect(kind.names(hers.text())).toEqual([['first', 'hers1']])
	}, 30_000)

	test('the same with the pane switched to Reading view meanwhile', async () => {
		const { hers } = await together(note('first'))
		const block = await hers.edit()
		block.add('hers1')
		await hers.read()
		await hers.close()
		await settled()
		expect(inFiles()).toEqual(both('first', 'hers1'))
	}, 30_000)

	test('she opens another note in the pane: the same', async () => {
		const { hers } = await together(note('first'))
		const block = await hers.edit()
		block.add('hers1')
		hers.type(0, 'typed ')
		hers.device.fs.put('Other.md', 'Other')
		await hers.shows('Other.md')
		await settled()
		expect(inFiles()).toEqual(both('first', 'hers1'))
	}, 30_000)

	test('Obsidian quits while she edits it: it is in her file by the time Obsidian is through', async () => {
		const { hers } = await together(note('first'))
		const block = await hers.edit()
		block.add('hers1')
		block.typing = 'hers2'
		hers.type(0, 'typed ')
		await hers.quit()
		const text = hers.device.fs.text(path)!
		expect([text.slice(0, 6), kind.names(text)]).toEqual(['typed ', [['first', 'hers1', 'hers2']]])
	}, 30_000)

	/** What she is told where the two are joined and his stands where both changed the same, and what its Copy button gives. */
	const joined = (copy: string) => ({ message: `Oxidian: the ${kind.what} in “Plan” was changed elsewhere while you were editing it. Where you both changed the same thing, the other version is in the note. Copy gives yours.`, copy })
	/** What she is told where his stands in the place of hers, and what its Copy button gives. */
	const taken = (...ids: string[]) => ({ message: `Oxidian: the ${kind.what} in “Plan” was changed elsewhere while you were editing it, so that version is in the note. Copy gives yours.`, copy: kind.block(...ids) })
	/** What she is told where several may be the one she had, and what its Copy button gives. */
	const unsure = (...ids: string[]) => ({ message: `Oxidian: “Plan” was changed elsewhere, and it’s no longer clear which ${kind.what} in it you were editing. So your latest changes aren’t in the note. Copy gives yours.`, copy: kind.block(...ids) })
	/** What she is told of a change that went, and what its Copy button gives. */
	const lost = (...ids: string[]) => ({ message: `Oxidian: the ${kind.what} you were editing in “Plan” couldn’t be saved, so your latest changes aren’t in the note. Copy gives the ${kind.what} with them in, to paste into a note.`, copy: kind.block(...ids) })

	// Mutant killed: the note looked for under the name it had when the block was drawn.
	test.each(['Named.md', 'Notes/Plan.md'])('she gives the note its name (%s) while she edits: Done, closing and quitting save it as before', async (name) => {
		const { hers } = await together(note('first'))
		const files = () => [...hers.device.fs.files.keys()].filter((at) => String(at).endsWith('.md')).map((at) => [at, kind.names(hers.device.fs.text(at as string)!)[0]])
		const block = await hers.edit()
		block.add('hers1')
		hers.rename(name)
		await hers.quit()
		expect(files()).toEqual([[name, ['first', 'hers1']]])
		;(await hers.edit()).add('n1')
		hers.at()!.session.host.done()
		await until(() => !hers.at()?.editing)
		await settled()
		expect(files()).toEqual([[name, ['first', 'hers1', 'n1']]])
		;(await hers.edit()).add('n2')
		await hers.close()
		await settled()
		expect(files()).toEqual([[name, ['first', 'hers1', 'n1', 'n2']]])
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: written into the editor of a note that is saved no more, and taken for saved.
	test.each(['he', 'she'])('%s deletes the note while she edits: she is told, with the whole of it to copy, and the note stays deleted', async (who) => {
		const { his, hers } = await together(note('first'))
		const block = await hers.edit()
		block.add('hers1')
		block.typing = 'hers2'
		;(who === 'he' ? his : hers).remove()
		await settled()
		expect(hers.device.fs.text(path)).toBeUndefined()
		await hers.close()
		await settled()
		// (Sync says that the note went.)
		expect(notices.filter(({ message }) => message !== 'Plan.md was deleted.')).toEqual([lost('first', 'hers1', 'hers2')])
		expect(hers.device.fs.text(path)).toBeUndefined()
	}, 30_000)

	/** He adds to a block and presses Done. */
	const his1 = async ({ his }: typeof people, n: number) => {
		const theirs = await his.edit(n)
		theirs.add('his1')
		theirs.host.done()
	}
	/** A program writes `text` into her file. */
	const programWrites = ({ hers }: typeof people, text: string) => {
		hers.device.fs.put(path, text)
		hers.device.engine.fileChanged(path)
		hers.changed(path)
	}

	// Mutants killed: hers written into the file, where Obsidian merges it by letters with his in the editor (the pane
	// throws there); hers over his, his over hers; not found again.
	test.each([
		['he adds to it', (all: typeof people) => his1(all, 1)],
		['he adds to it, and a block above it in the same moment', async (all: typeof people) => {
			await his1(all, 1)
			all.his.type(0, `${kind.block('his2')}\n\n`)
		}],
		['a program adds to it in her file', async (all: typeof people) => programWrites(all, `${kind.block('n2')}\n\n${note('first', 'n1', 'n2', 'n3', 'his1')}`)]
	] as const)('%s while she edits it: both changes are in it, for both of them', async (_, change) => {
		const { hers } = await together(`${kind.block('n2')}\n\n${note('first', 'n1', 'n2', 'n3')}`)
		const session = await hers.edit(1)
		session.add('hers1')
		session.typing = 'hers2'
		await change(people)
		await settled()
		for (const { device } of Object.values(people)) expect(kind.names(device.fs.text(path)!).at(-1)).toEqual(['first', 'hers1', 'hers2', 'his1', 'n1', 'n2', 'n3'])
		expect(notices).toEqual([])
	}, 30_000)

	// Mutants killed: Obsidian's merge by letters, which had his move on another shape, his value in the cell below; hers over
	// his, and he not knowing; all of hers out, for the one thing they both changed; her not told.
	test('both change the same thing: his stands, for both, the rest of hers is in too, and she is told, with hers to copy', async () => {
		const { his, hers } = await together(note('first', 'n1', 'n2', 'n3'))
		const session = await hers.edit()
		session.set('n1', 'HERS')
		session.add('hers1')
		const version = session.block()
		const theirs = await his.edit()
		theirs.set('n1', 'HIS')
		theirs.host.done()
		await settled()
		expect(inFiles()).toEqual(both(...['first', 'hers1', kind.changed('n1', 'HIS'), 'n2', 'n3'].sort()))
		expect(notices).toEqual([joined(version)])
	}, 30_000)

	// Mutants killed: a clash found as the note closes, or as Obsidian quits, gone without a word; his lost.
	test.each(['closes the note', 'quits Obsidian'])('both change the same thing, she in Reading view, which has not drawn his yet as she %s: his stands, and she is told', async (how) => {
		const { his, hers } = await together(note('first', 'n1'))
		await hers.close()
		const reading = hers.reading(kind)
		await Bun.sleep(10)
		const session = await reading.edit()
		session.set('n1', 'HERS')
		session.add('hers1')
		const version = session.block()
		const theirs = await his.edit()
		theirs.set('n1', 'HIS')
		theirs.host.done()
		await settled()
		if (how === 'quits Obsidian') await hers.quit()
		else reading.close()
		await settled()
		expect(inFiles()).toEqual(both(...['first', 'hers1', kind.changed('n1', 'HIS')].sort()))
		expect(notices).toEqual([joined(version)])
		reading.close()
	}, 30_000)

	test.each([0, 1])('two blocks just alike, both change the same thing in the one at %d: his stands there, she is told, and the other stays', async (which) => {
		const { his, hers } = await together(`${note('first', 'n1')}\n${note('first', 'n1')}`)
		const session = await hers.edit(which)
		session.set('n1', 'HERS')
		const version = session.block()
		const theirs = await his.edit(which)
		theirs.set('n1', 'HIS')
		theirs.host.done()
		await settled()
		// (Her editor may have gone on in the other, which reads as hers did.)
		session.host.done()
		await settled()
		const wanted = [['first', 'n1'], ['first', 'n1']]
		wanted[which] = ['first', kind.changed('n1', 'HIS')].sort()
		for (const { device } of Object.values(people)) expect(kind.names(device.fs.text(path)!)).toEqual(wanted)
		expect(notices).toEqual([joined(version)])
	}, 30_000)

	test('both make the same change: nobody is told', async () => {
		const { his, hers } = await together(note('first', 'n1'))
		;(await hers.edit()).set('n1', 'HIS')
		const theirs = await his.edit()
		theirs.set('n1', 'HIS')
		theirs.host.done()
		await settled()
		expect(inFiles()).toEqual(both(...['first', kind.changed('n1', 'HIS')].sort()))
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: the other block, still as hers was, taken for hers.
	test.each([0, 1])('two blocks just alike, he changes the one at %d, which she edits: hers is with his, not in the other', async (which) => {
		const { hers } = await together(`${note('first')}\n${note('first')}`)
		const session = await hers.edit(which)
		session.add('hers1')
		await his1(people, which)
		await settled()
		// (Her editor may have gone on in the other, which reads as hers did.)
		session.host.done()
		await settled()
		const wanted = [['first'], ['first']]
		wanted[which] = ['first', 'hers1', 'his1']
		for (const { device } of Object.values(people)) expect(kind.names(device.fs.text(path)!)).toEqual(wanted)
	}, 30_000)

	// Mutants killed: his, the one that changed, taken for hers; hers looked for where it was drawn.
	test.each([
		['he changes the one at 1', 0, () => his1(people, 1), [['first', 'hers1'], ['first', 'his1']]],
		['he changes the one at 0', 1, () => his1(people, 0), [['first', 'his1'], ['first', 'hers1']]],
		['he writes many lines above them', 0, async () => people.his.type(0, 'A line\n'.repeat(60)), [['first', 'hers1'], ['first']]],
		['he writes a few lines above them', 1, async () => people.his.type(0, 'A line\n'.repeat(12)), [['first'], ['first', 'hers1']]],
		['he puts another block above them', 0, async () => people.his.type(0, `${note('n1')}\n`), [['n1'], ['first', 'hers1'], ['first']]],
		['he takes out a block above them', 1, async () => people.his.pane.cm.dispatch({ changes: { from: 0, to: people.his.text().indexOf('# Plan', 1), insert: '' } }), [['first'], ['first', 'hers1']], 'n2']
	] as [string, number, () => Promise<void>, string[][], string?][])('two blocks just alike, %s while she edits the one at %d: hers is in that one, live and in Reading view', async (_, which, change, wanted, ...more) => {
		const above = more[0] as unknown as string | undefined
		for (const live of [true, false]) {
			const { hers } = await together(`${above ? `${note(above)}\n` : ''}${note('first')}\n${note('first')}`)
			const at = which + (above ? 1 : 0)
			let session
			if (live) session = await hers.edit(at)
			else {
				await hers.close()
				session = await hers.reading(kind, at).edit()
			}
			session.add('hers1')
			await change()
			await settled()
			session.host.done()
			await settled()
			expect({ live, have: Object.values(people).map(({ device }) => kind.names(device.fs.text(path)!)) }).toEqual({ live, have: [wanted, wanted] })
			expect(notices).toEqual([])
			if (live) await anotherWorld()
		}
	}, 30_000)

	// Mutant killed: any of them taken for hers. (Which one he took out, the note doesn't tell.)
	test.each([0, 1])('two blocks just alike, he takes the one at %d out while she edits the other: the one left stays as it is, and she is told, with hers to copy', async (which) => {
		const { his, hers } = await together(`${note('first')}\n${note('first')}`)
		await hers.close()
		const reading = hers.reading(kind, 1 - which)
		;(await reading.edit()).add('hers1')
		const half = note('first').length
		his.pane.cm.dispatch({ changes: which ? { from: half, to: half * 2 + 1, insert: '' } : { from: 0, to: half + 1, insert: '' } })
		await settled()
		reading.close()
		await settled()
		expect(Object.values(people).map(({ device }) => kind.names(device.fs.text(path)!))).toEqual([[['first']], [['first']]])
		expect(notices).toEqual([lost('first', 'hers1')])
	}, 30_000)

	// Mutant killed: told that hers is gone, though she sees where it is.
	test.each(['above them', 'below them'])('two blocks just alike, and he puts in a third, %s: hers goes where her editor stands', async (where) => {
		const { his, hers } = await together(`${note('first')}\n${note('first')}`)
		;(await hers.edit(1)).add('hers1')
		his.type(where === 'above them' ? 0 : his.text().length, `${note('first')}\n`)
		await settled()
		const at = [0, 1, 2].findIndex((n) => hers.at(n)?.editing)
		hers.at(at)!.session.host.done()
		await settled()
		const wanted = [0, 1, 2].map((n) => (n === at ? ['first', 'hers1'] : ['first']))
		expect(Object.values(people).map(({ device }) => kind.names(device.fs.text(path)!))).toEqual([wanted, wanted])
		expect(notices).toEqual([])
	}, 30_000)

	test('two blocks just alike, in Reading view, and he puts in a third: hers goes into none of them, and she is told, with it to copy', async () => {
		const { his, hers } = await together(`${note('first')}\n${note('first')}`)
		await hers.close()
		const reading = hers.reading(kind, 1)
		;(await reading.edit()).add('hers1')
		his.type(0, `${note('first')}\n`)
		await settled()
		reading.close()
		await settled()
		expect(Object.values(people).map(({ device }) => kind.names(device.fs.text(path)!))).toEqual([[['first'], ['first'], ['first']], [['first'], ['first'], ['first']]])
		expect(notices).toEqual([unsure('first', 'hers1')])
	}, 30_000)

	// Mutant killed: the one that changed taken for hers, though the other of the two had the same in it.
	test('two blocks just alike, in Reading view, a program changes one and puts another in above: hers goes into the other', async () => {
		const { hers } = await together(`${note('first', 'n1', 'n2', 'n3')}\n${note('first', 'n1', 'n2', 'n3')}`)
		await hers.close()
		const reading = hers.reading(kind, 1)
		;(await reading.edit()).add('hers1')
		programWrites(people, `${note('his2')}\n${note('first', 'n1', 'n2', 'n3', 'his1')}\n${note('first', 'n1', 'n2', 'n3')}`)
		reading.close()
		await settled()
		expect(kind.names(hers.device.fs.text(path)!)).toEqual([['his2'], ['first', 'his1', 'n1', 'n2', 'n3'], ['first', 'hers1', 'n1', 'n2', 'n3']])
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: the one that changed taken for hers.
	test.each([0, 1])('two blocks just alike, he changes the one at %d and puts another in above while she edits the other: hers is in that one', async (which) => {
		const { his, hers } = await together(`${note('first')}\n${note('first')}`)
		const session = await hers.edit(1 - which)
		session.add('hers1')
		const [changed, same] = [note('first', 'his1'), note('first')]
		const next = `${note('n1')}\n${which ? same : changed}\n${which ? changed : same}`
		his.pane.cm.dispatch({ changes: { from: 0, to: his.text().length, insert: next } })
		await settled()
		session.host.done()
		await settled()
		const [hisOne, hersOne] = [['first', 'his1'], ['first', 'hers1']]
		const wanted = [['n1'], ...(which ? [hersOne, hisOne] : [hisOne, hersOne])]
		expect(Object.values(people).map(({ device }) => kind.names(device.fs.text(path)!))).toEqual([wanted, wanted])
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: the one nearest to where hers was drawn.
	test.each([0, 1])('two blocks just alike, the one at %d edited, another note opened in the pane, the file held, and many lines put in above them: that one has it', async (which) => {
		const { hers } = await together(`${note('first')}\n${note('first')}`)
		;(await hers.edit(which)).add('hers1')
		hers.device.fs.put('Other.md', 'Other')
		const timers = heldTimers(againAfter)
		try {
			hers.held.now = true
			await hers.shows('Other.md')
			await Bun.sleep(50)
			hers.held.now = false
			hers.device.fs.put(path, 'A line\n'.repeat(which ? 12 : 60) + hers.device.fs.text(path))
			timers.run()
			await Bun.sleep(50)
			expect(kind.names(hers.device.fs.text(path)!)).toEqual(which ? [['first'], ['first', 'hers1']] : [['first', 'hers1'], ['first']])
			expect(notices).toEqual([])
		} finally {
			timers.stop()
		}
	}, 30_000)

	test('both press Done in the same moment: both changes are in it, for both of them', async () => {
		const { his, hers } = await together(note('first', 'n1', 'n2', 'n3'))
		const [a, b] = [await his.edit(), await hers.edit()]
		a.add('his1')
		b.add('hers1')
		a.host.done()
		b.host.done()
		await settled()
		expect(inFiles()).toEqual(both('first', 'hers1', 'his1', 'n1', 'n2', 'n3'))
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: what a program did, joined as she pressed Done and not shown yet, taken for something she took out.
	test.each(['in Reading view', 'embedded in another note'])('%s, a program changes it, and she goes on while Done is being saved: all of it is in it', async (where) => {
		const { hers } = await together(note('first', 'n1'))
		await hers.close()
		const reading = hers.reading(kind)
		await Bun.sleep(10)
		const { session, goes } = where === 'in Reading view' ? { session: await reading.edit(), goes: () => reading.close() } : await hers.embedded(kind)
		programWrites(people, note('first', 'n1', 'his1'))
		session.add('hers1')
		hers.held.slow = 100
		session.host.done()
		await Bun.sleep(50)
		session.add('hers2')
		await Bun.sleep(100)
		goes()
		await settled()
		expect(inFiles()).toEqual(both('first', 'hers1', 'hers2', 'his1', 'n1'))
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: she is told that his stands, though hers does.
	test('she changes what a program takes out: hers stays, and she is told nothing', async () => {
		const { hers } = await together(note('first', 'n1'))
		;(await hers.edit()).set('n1', 'HERS')
		programWrites(people, note('first'))
		await settled()
		expect(inFiles()).toEqual(both(...['first', kind.changed('n1', 'HERS')].sort()))
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: a block that had nothing in it yet never known again.
	test('both begin in an empty one: both changes are in it, for both of them', async () => {
		const { hers } = await together(note())
		;(await hers.edit()).add('hers1')
		await his1(people, 0)
		await settled()
		expect(inFiles()).toEqual(both('hers1', 'his1'))
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: hers put into the one new block, wherever that is.
	test('she begins in an empty one, a program takes that out and puts another in at the end: hers is not put into that, and she is told', async () => {
		const { hers } = await together(`${note()}\n${note('n1')}`)
		;(await hers.edit()).add('hers1')
		programWrites(people, `${note('n1')}\n${note('his1')}`)
		await settled()
		expect(kind.names(hers.device.fs.text(path)!)).toEqual([['n1'], ['his1']])
		expect(notices).toEqual([unsure('hers1')])
	}, 30_000)

	// Mutant killed: told of several that may be hers, where there is one.
	test('a program puts another in its place, the only one in the note: that stands, and she is told so, with hers to copy', async () => {
		const { hers } = await together(`# Monday\n\n${note('first')}`)
		;(await hers.edit()).add('hers1')
		programWrites(people, `# Tuesday\n\n${note('n1')}`)
		await settled()
		expect(kind.names(hers.device.fs.text(path)!)).toEqual([['n1']])
		expect(notices).toEqual([taken('first', 'hers1')])
	}, 30_000)

	// Mutant killed: hers written into a block without an end, and the rest of the note with it.
	test('a program leaves it without its last line while she edits it: nothing is written there, and she is told, with hers to copy', async () => {
		const { hers } = await together(note('first'))
		await hers.close()
		const reading = hers.reading(kind)
		;(await reading.edit()).add('hers1')
		const text = note('first').replace(/\n```\n/, '\n')
		hers.device.fs.put(path, text)
		reading.close()
		await settled()
		expect(hers.device.fs.text(path)).toBe(text)
		expect(notices).toEqual([lost('first', 'hers1')])
	}, 30_000)

	// Mutant killed: what came in with a save not shown to her as she goes on.
	test('embedded in another note, a program changes it: she sees that with her next save, still editing', async () => {
		const { hers } = await together(note('first', 'n1'))
		await hers.close()
		const { session, goes } = await hers.embedded(kind)
		programWrites(people, note('first', 'n1', 'his1'))
		session.add('hers1')
		await until(() => session.names().includes('his1'))
		expect(session.names().sort()).toEqual(['first', 'hers1', 'his1', 'n1'])
		goes()
	}, 30_000)

	// Mutants killed: tried again two seconds later, though nothing can come of it; hers put into another block.
	test.each([
		['he deletes the block', async ({ his }: typeof people) => {
			const text = his.text()
			const from = text.indexOf('```')
			his.pane.cm.dispatch({ changes: { from, to: text.indexOf('```', from + 3) + 4, insert: '' } })
		}, [['n1']], false],
		['a program puts another in its place', async (all: typeof people) => programWrites(all, `${note('his1', 'his2')}\n${note('n1')}`), [['his1', 'his2'], ['n1']], true],
		['a program takes it out, and changes the one after it', async (all: typeof people) => programWrites(all, note('n1', 'his1')), [['his1', 'n1']], false]
	] as const)('%s while she edits it: that stands, and she is told at once, with hers to copy', async (_, change, wanted, inItsPlace) => {
		const { hers } = await together(`${note('first', 'n1', 'n2', 'n3')}\n${note('n1')}`)
		;(await hers.edit()).add('hers1')
		await change(people)
		await settled()
		expect(Object.values(people).map(({ device }) => kind.names(device.fs.text(path)!))).toEqual([wanted, wanted] as never)
		expect(notices).toEqual([(inItsPlace ? unsure : lost)('first', 'n1', 'n2', 'n3', 'hers1')])
	}, 30_000)

	// Mutants killed: told that it is kept here, though it is gone; not tried again; told though the second save worked.
	test.each([
		['for a moment: saved a little later, beside what he did meanwhile, and she is told nothing', true],
		['for longer: told once, with it to copy', false]
	])('embedded in another note, which goes away while another program holds the file %s', async (_, released) => {
		const { hers } = await together(note('first'))
		const { session, goes } = await hers.embedded(kind)
		await hers.close()
		const timers = heldTimers(againAfter)
		try {
			hers.held.now = true
			session.add('hers1')
			goes()
			await Bun.sleep(50)
			expect(notices).toEqual([])
			hers.held.now = !released
			if (released) hers.device.fs.put(path, note('first', 'his1'))
			timers.run()
			await Bun.sleep(50)
			expect(kind.names(hers.device.fs.text(path)!)).toEqual([released ? ['first', 'hers1', 'his1'] : ['first']])
			expect(notices).toEqual(released ? [] : [lost('first', 'hers1')])
			expect(timers.run()).toBe(0)
		} finally {
			timers.stop()
		}
	}, 30_000)

	// Mutant killed: the second try dropped, as nothing that waits runs once Obsidian quits.
	test('the same, and Obsidian quits before it is tried again: saved then', async () => {
		const { hers } = await together(note('first'))
		const { session, goes } = await hers.embedded(kind)
		await hers.close()
		const timers = heldTimers(againAfter)
		try {
			hers.held.now = true
			session.add('hers1')
			goes()
			await Bun.sleep(50)
			hers.held.now = false
			await hers.quit()
			expect(kind.names(hers.device.fs.text(path)!)).toEqual([['first', 'hers1']])
			expect(notices).toEqual([])
		} finally {
			timers.stop()
		}
	}, 30_000)

	// Mutant killed: asked for no more once its editor is closed, saved or not.
	test.each(['in Reading view', 'embedded in another note'])('%s, Done while another program holds the file, and Obsidian quits with it free again: saved then', async (where) => {
		const { hers } = await together(note('first'))
		await hers.close()
		const session = where === 'in Reading view' ? await hers.reading(kind).edit() : (await hers.embedded(kind)).session
		session.add('hers1')
		hers.held.now = true
		session.host.done()
		await until(() => notices.length > 0)
		expect(notices.map(({ message }) => message)).toEqual([`Oxidian: the ${kind.what} could not be saved. It is kept here; press Done to try again.`])
		hers.held.now = false
		await hers.quit()
		expect(kind.names(hers.device.fs.text(path)!)).toEqual([['first', 'hers1']])
	}, 30_000)

	// Mutant killed: the second try goes into the editor of the pane that has closed since.
	test('she opens another note in the pane, the file held for a moment, and closes the pane too: saved a little later', async () => {
		const { hers } = await together(note('first'))
		const block = await hers.edit()
		block.add('hers1')
		hers.device.fs.put('Other.md', 'Other')
		const timers = heldTimers(againAfter)
		try {
			hers.held.now = true
			await hers.shows('Other.md')
			await Bun.sleep(50)
			await hers.close()
			hers.held.now = false
			timers.run()
			await Bun.sleep(50)
			expect(kind.names(hers.device.fs.text(path)!)).toEqual([['first', 'hers1']])
			expect(notices).toEqual([])
		} finally {
			timers.stop()
		}
	}, 30_000)

	// Mutant killed: the first block that reads the same is written, whichever she edits.
	test.each([0, 1])('two blocks just alike, the one at %d edited: that one has it, closing and quitting', async (which) => {
		const two = `# Plan\n\n${kind.block('first')}\n\nbetween\n\n${kind.block('first')}\n\nend\n`
		const wanted = which ? [['first'], ['first', 'hers1']] : [['first', 'hers1'], ['first']]
		const { hers } = await together(two)
		const block = await hers.edit(which)
		block.add('hers1')
		hers.type(0, 'typed ')
		await hers.quit()
		expect(kind.names(hers.device.fs.text(path)!)).toEqual(wanted)
		const again = await hers.edit(which)
		again.add('hers2')
		hers.type(0, 'more ')
		await hers.close()
		await settled()
		expect(kind.names(hers.device.fs.text(path)!)).toEqual(wanted.map((ids) => (ids.length > 1 ? [...ids, 'hers2'] : ids)))
		expect(notices).toEqual([])
	}, 30_000)

	test('she may only read the note: what she did is kept for her beside it, and nobody else has it', async () => {
		const { hers } = await together(note('first'), (his, { info }) => his.engine.api.setRules([{ id: 'r', filter: 'file.ext == "md"', who: [info.personId], level: 'read' }] as never))
		;(await hers.edit()).add('hers1')
		await hers.close()
		await settled()
		expect(inFiles()).toEqual(both('first'))
		const kept = [...hers.device.fs.files.keys()].map((at) => hers.device.fs.text(at as string) ?? '').filter((text) => text.includes(kind.block('first', 'hers1')))
		expect(kept).toHaveLength(1)
	}, 30_000)

	test('the note open in two panes, Done pressed in the second: written with that one\'s editor, whose undo takes it back', async () => {
		const { hers } = await together(note('first'))
		const second = await hers.open()
		const block = await second.edit()
		block.add('hers1')
		const written: string[] = []
		for (const [name, { pane }] of Object.entries({ hers, second })) {
			const { replaceRange } = pane.editor
			pane.editor.replaceRange = (...change) => (written.push(name), replaceRange(...change))
		}
		block.host.done()
		await settled()
		expect(written).toEqual(['second'])
		expect(inFiles()).toEqual(both('first', 'hers1'))
	}, 30_000)

	// Mutant killed: a block whose editor is closed asked again as Obsidian quits, for as long as Obsidian runs.
	test('after Done, Obsidian quitting asks nothing of it', async () => {
		const { hers } = await together(note('first'))
		const block = await hers.edit()
		block.add('hers1')
		block.host.done()
		await until(() => !hers.at()?.editing)
		block.typing = 'hers2'
		await hers.quit()
		expect(kind.names(hers.device.fs.text(path)!)).toEqual([['first', 'hers1']])
	}, 30_000)

	// Mutants killed: hers in the block that was made from the same one; the block she edited looked for among the note's
	// blocks as they were when it was drawn, not as they were when last seen.
	test.each([
		['a program drops it, the oldest of blocks made from one another, and puts the next in', [['first', 'n1', 'n2', 'n3'], ['first', 'n1', 'n2', 'n3', 'n4']], [['first', 'n1', 'n2', 'n3', 'n4'], ['first', 'n1', 'n2', 'n3', 'n5']]],
		['a program empties it, and adds to the copy of it below', [['first', 'n1', 'n2', 'n3'], ['first', 'n1', 'n2', 'n3', 'n4']], [[], ['first', 'his1', 'n1', 'n2', 'n3', 'n4']]],
		['a program changes it and puts a third in, just like the two that were', [['first'], ['first']], [['first', 'his1'], ['first'], ['first']]],
		['a program takes it out and puts another in below, of two just alike', [['first'], ['first']], [['first'], ['n2']]]
	])('%s: hers goes into none of them, and she is told, with it to copy', async (_, before, after) => {
		const { hers } = await together(before.map((ids) => note(...ids)).join('\n'))
		await hers.close()
		const reading = hers.reading(kind, 0)
		;(await reading.edit()).add('hers1')
		programWrites(people, after.map((ids) => note(...ids)).join('\n'))
		reading.close()
		await settled()
		expect(Object.values(people).map(({ device }) => kind.names(device.fs.text(path)!))).toEqual([after, after])
		expect(notices).toEqual([unsure(...before[0], 'hers1')])
	}, 30_000)

	// Mutant killed: which one is hers told by the note as it was when she began.
	test.each([
		['puts another in below', [], () => people.his.type(people.his.text().length, `\n${note('n2')}`), [['n2']]],
		['takes the third out', ['n2'], () => people.his.pane.cm.dispatch({ changes: { from: people.his.text().lastIndexOf('# Plan'), to: people.his.text().length, insert: '' } }), []]
	] as [string, string[], () => void, string[][]][])('two blocks just alike, he changes the one she edits, and later %s: hers is with his', async (_, third, later, more) => {
		const { hers } = await together([['first'], ['first'], ...(third.length ? [third] : [])].map((ids) => note(...ids)).join('\n'))
		const session = await hers.edit(0)
		session.add('hers1')
		await his1(people, 0)
		await settled()
		later()
		await settled()
		session.host.done()
		await settled()
		const wanted = [['first', 'hers1', 'his1'], ['first'], ...more]
		expect(Object.values(people).map(({ device }) => kind.names(device.fs.text(path)!))).toEqual([wanted, wanted])
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: found again after its first save by what it was before.
	test('in Reading view, saved twice, a program changing the note before each: hers is in that one', async () => {
		const [first, below] = [['first', 'n1', 'n2', 'n3'], ['first', 'n1', 'n2', 'n3']]
		const { hers } = await together(`${note(...first)}\n${note(...below)}`)
		await hers.close()
		const reading = hers.reading(kind, 1)
		const saves = async (id: string) => {
			const session = await reading.edit()
			session.add(id)
			return async () => {
				session.host.done()
				await until(() => !reading.at()?.editing)
				return kind.names(hers.device.fs.text(path)!)
			}
		}
		const once = await saves('hers1')
		programWrites(people, `${note('n5')}\n${note(...first)}\n${note(...below)}`)
		expect(await once()).toEqual([['n5'], first, ['first', 'hers1', 'n1', 'n2', 'n3']])
		const twice = await saves('hers2')
		programWrites(people, `${note('his1', ...first)}\n${note(...below, 'hers1')}`)
		expect(await twice()).toEqual([['first', 'his1', 'n1', 'n2', 'n3'], ['first', 'hers1', 'hers2', 'n1', 'n2', 'n3']])
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: after a save, still looked for by what it was before.
	test('in Reading view, she replaces all that is in it, and goes on after Done: all of it is in it', async () => {
		const { hers } = await together(`${note('first', 'n1', 'n2', 'n3')}\n${note('n4')}`)
		await hers.close()
		const reading = hers.reading(kind, 0)
		const session = await reading.edit()
		const empty = kind.what === 'drawing' ? { drawing: { version: 1, elements: [] } } : { spreadsheet: spreadsheetWith({}) }
		Object.assign(session, empty)
		session.add('hers1')
		session.host.done()
		await until(() => !reading.at()?.editing)
		;(await reading.edit()).add('hers2')
		reading.close()
		await settled()
		expect(kind.names(hers.device.fs.text(path)!)).toEqual([['hers1', 'hers2'], ['n4']])
		expect(notices).toEqual([])
	}, 30_000)

	// Mutants killed: "press Done to try again" where no try can work; the same told again as Obsidian quits; "inside a
	// callout" given as the reason why it can't be edited.
	test('a program takes it out while she edits it, in Reading view, not drawn anew yet: Done tells her at once, with hers to copy, and Edit says why it does nothing', async () => {
		const { hers } = await together(`${note('first')}\n${note('n1')}`)
		await hers.close()
		const reading = hers.reading(kind, 0)
		const session = await reading.edit()
		session.add('hers1')
		programWrites(people, note('n1'))
		session.host.done()
		await until(() => !reading.at()?.editing)
		await settled()
		expect(notices.splice(0)).toEqual([lost('first', 'hers1')])
		await Promise.race([reading.edit(), Bun.sleep(100)])
		expect(notices.splice(0)).toEqual([{ message: `Oxidian: this ${kind.what} was just changed elsewhere. Try again in a moment, or close the note and open it again.` }])
		await hers.quit()
		expect([kind.names(hers.device.fs.text(path)!), notices]).toEqual([[['n1']], []])
	}, 30_000)

	// Mutant killed: told of a loss, with nothing lost.
	test('she adds something and takes it back, and he takes the block out: she is told nothing', async () => {
		const { his, hers } = await together(`${note('first')}\n${note('n1')}`)
		const session = await hers.edit(0)
		const before = 'drawing' in session ? { drawing: session.drawing } : { spreadsheet: session.spreadsheet }
		session.add('hers1')
		Object.assign(session, before)
		session.changed(Object.values(before)[0] as never)
		his.pane.cm.dispatch({ changes: { from: 0, to: note('first').length + 1, insert: '' } })
		await settled()
		expect(inFiles()).toEqual(both('n1'))
		expect(notices).toEqual([])
	}, 30_000)

	// Mutants killed: Obsidian quits while the block's save is under way, and doesn't wait for it.
	test.each(['Done was just pressed', 'the note it is embedded in was just closed'])('Obsidian quits while it is being saved, as %s: it is in her file by the time Obsidian is through', async (how) => {
		const { hers } = await together(note('first'))
		await hers.close()
		const { session, goes } = how.startsWith('Done') ? { session: await hers.reading(kind).edit(), goes: () => session.host.done() } : await hers.embedded(kind)
		session.add('hers1')
		hers.held.slow = 100
		goes()
		await Bun.sleep(5)
		await hers.quit()
		expect(kind.names(hers.device.fs.text(path)!)).toEqual([['first', 'hers1']])
	}, 30_000)

	// Mutants killed: Done pressed twice takes the second for saved, and nothing asks for it any more; the note closed while
	// a save that is to fail runs.
	test.each(['Done pressed twice, and Obsidian quits', 'Done pressed, and the note closed before it failed', 'Done pressed, the note closed before it failed, and Obsidian quits'])('another program holds the file for a moment, %s: saved then', async (how) => {
		const { hers } = await together(note('first'))
		await hers.close()
		const reading = hers.reading(kind)
		const session = await reading.edit()
		session.add('hers1')
		Object.assign(hers.held, { now: true, slow: 30 })
		session.host.done()
		if (how.includes('twice')) session.host.done()
		else {
			await Bun.sleep(5)
			reading.close()
		}
		if (!how.includes('closed') || !how.endsWith('quits')) await Bun.sleep(100)
		Object.assign(hers.held, { now: false, slow: undefined })
		if (how.endsWith('quits')) await hers.quit()
		else await Bun.sleep(againAfter + 300)
		expect(kind.names(hers.device.fs.text(path)!)).toEqual([['first', 'hers1']])
		// ("Press Done to try again", with nothing there to press, is told to nobody.)
		if (how.includes('closed')) expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: his gone without a word to her, or hers.
	test('embedded in another note, both change the same thing: his stands, and she is told, with hers to copy', async () => {
		const { his, hers } = await together(note('first', 'n1'))
		await hers.close()
		const { session, goes } = await hers.embedded(kind)
		session.set('n1', 'HERS')
		session.add('hers1')
		const version = session.block()
		const theirs = await his.edit()
		theirs.set('n1', 'HIS')
		theirs.host.done()
		await settled()
		goes()
		await settled()
		expect(inFiles()).toEqual(both(...['first', 'hers1', kind.changed('n1', 'HIS')].sort()))
		expect(notices).toEqual([joined(version)])
	}, 30_000)
})

// Mutants killed: his order undone by her save; hers gone without a word where both made one.
test.each([
	['she adds one', ['a', 'b', 'c', 'hers1'], ['c', 'hers1', 'a', 'b'], false],
	['she brings another to the front', ['b', 'c', 'a'], ['c', 'a', 'b'], true]
] as [string, string[], string[], boolean][])('a drawing in a note, he sends a shape to the back, and %s: his order stands, and she is told if hers does not', async (_, mine, wanted, told) => {
	const { his, hers } = await together(`# Plan\n\n${drawingBlock({ version: 1, elements: ['a', 'b', 'c'].map(stroke) })}\n`)
	const puts = (session: unknown, ids: string[]) => {
		const one = session as DrawingSessionStandIn
		one.drawing = { ...one.drawing, elements: ids.map(stroke) }
		one.changed(one.drawing)
		return one
	}
	const session = puts(await hers.edit(), mine)
	puts(await his.edit(), ['c', 'a', 'b']).host.done()
	await settled()
	session.host.done()
	await settled()
	const order = ({ device }: { device: TestDevice }) => parseDrawing(findDrawingBlocks(device.fs.text(path)!)[0].source).elements.map(({ id }) => id)
	expect([...order(his)].sort()).toEqual([...wanted].sort())
	expect(Object.values(people).map((one) => order(one).filter((id) => id !== 'hers1'))).toEqual([['c', 'a', 'b'], ['c', 'a', 'b']])
	expect(notices.length).toBe(told ? 1 : 0)
}, 30_000)

/** A spreadsheet of two tabs, a formula in the first reading the second. */
const twoTabs = () => {
	const base = spreadsheetWith({ A1: '=Costs!A1', A2: 'y', A3: 'z', A4: 'w', A5: 'v' })
	base.sheets.push({ sheet: 's2', name: 'Costs', order: 1 })
	base.cells.push({ sheet: 's2', cell: 'A1', input: '7' }, { sheet: 's2', cell: 'A2', input: '8' })
	return base
}
/** She makes `mine` of it, and it is `theirs` meanwhile: what is in her file then. */
const typedMeanwhile = async (base: Spreadsheet, mine: Spreadsheet, theirs: Spreadsheet) => {
	const { hers } = await together(`# Plan\n\n${sheetBlock(base)}\n`)
	const session = (await hers.edit()) as SheetSessionStandIn
	session.spreadsheet = mine
	session.changed(session.spreadsheet)
	hers.device.fs.put(path, `# Plan\n\n${sheetBlock(theirs)}\n`)
	hers.device.engine.fileChanged(path)
	hers.changed(path)
	await settled()
	return parseSheet(findSheetBlocks(hers.device.fs.text(path)!)[0].source)
}

// Mutant killed: `#REF!` in the new formula, and in the note for good.
test.each(['he renames a tab while she types a formula reading it', 'she renames a tab while he types a formula reading it'])('a spreadsheet in a note, %s: the formula follows', async (who) => {
	const { renameSheetTo } = await import('../features/sheets/tabs')
	const renamed = renameSheetTo(twoTabs(), 's2', 'Spending')
	const typed = setInput(twoTabs(), 's1', parseCell('B1')!, '=Costs!A1*2')
	const book = new Workbook(await typedMeanwhile(twoTabs(), ...(who.startsWith('he') ? ([typed, renamed] as const) : ([renamed, typed] as const))))
	expect([book.value('s1', 0, 0), book.value('s1', 0, 1)]).toEqual([7, 14])
	expect(notices).toEqual([])
}, 30_000)

// Mutant killed: the tab back with only her cell in it, and she thinking that it is whole.
test('a spreadsheet in a note, he deletes a tab while she types in it: it stays deleted, and she is told, with hers to copy', async () => {
	const { deleteSheet } = await import('../features/sheets/tabs')
	const joined = await typedMeanwhile(twoTabs(), setInput(twoTabs(), 's2', parseCell('B2')!, 'hers'), deleteSheet(twoTabs(), 's2'))
	expect([joined.sheets.map(({ sheet }) => sheet), joined.cells.filter(({ sheet }) => sheet === 's2')]).toEqual([['s1'], []])
	expect(notices).toEqual([{ message: expect.stringContaining('Where you both changed the same thing'), copy: sheetBlock(setInput(twoTabs(), 's2', parseCell('B2')!, 'hers')) }])
}, 30_000)

// Mutant killed: her cell in a list it has nothing to do with.
test('a spreadsheet of a few cells in a note, a program puts another one in its place: that stays as it is, and she is told', async () => {
	const theirs = spreadsheetWith({ A1: 'Rent', B1: '900', A2: 'Power', B2: '120' })
	const list = { A1: 'Milk', A2: 'Eggs', A3: 'Bread' }
	expect(await typedMeanwhile(spreadsheetWith(list), spreadsheetWith({ ...list, A4: 'Butter' }), theirs)).toEqual(parseSheet(findSheetBlocks(sheetBlock(theirs))[0].source))
	expect(notices.map(({ message }) => message)).toEqual(['Oxidian: the spreadsheet in “Plan” was changed elsewhere while you were editing it, so that version is in the note. Copy gives yours.'])
}, 30_000)

// Mutants killed: joined by the cells' addresses though the rows moved, hers beside another record; her not told.
test.each([
	// (Each read by one of the three signs alone: every text twice, or one cell only.)
	['a program puts a row in above, where every text is there twice', { A1: 'a', B1: '1', A2: 'b', B2: '1', A3: 'a', B3: '2', A4: 'b', B4: '2' }, { A1: 'New', A2: 'a', B2: '1', A3: 'b', B3: '1', A4: 'a', B4: '2', A5: 'b', B5: '2' }],
	['a program puts a column in before, where every text is there twice', { A1: 'a', A2: '1', B1: 'b', B2: '1', C1: 'a', C2: '2', D1: 'b', D2: '2' }, { A1: 'New', B1: 'a', B2: '1', C1: 'b', C2: '1', D1: 'a', D2: '2', E1: 'b', E2: '2' }],
	['a program moves one cell', { A1: 'a', B1: 'b', A2: 'c' }, { B1: 'b', A2: 'c', D4: 'a' }],
	['a program puts a row in above formulas', { A1: '=C1', A2: '=C2' }, { A1: 'New', A2: '=C2', A3: '=C3' }]
] as [string, Record<string, string>, Record<string, string>][])('a spreadsheet in a note, %s: not joined cell by cell; that stands, and she is told', async (_, before, after) => {
	const texts = [before, after].map((cells) => `# Plan\n\n${sheetBlock(spreadsheetWith(cells))}\n`)
	const { hers } = await together(texts[0])
	;(await hers.edit()).set('hers1', 'hers')
	hers.device.fs.put(path, texts[1])
	hers.device.engine.fileChanged(path)
	hers.changed(path)
	await settled()
	expect(Object.values(people).map(({ device }) => device.fs.text(path))).toEqual([texts[1], texts[1]])
	expect(notices.map(({ message }) => message)).toEqual(['Oxidian: the spreadsheet in “Plan” was changed elsewhere while you were editing it, so that version is in the note. Copy gives yours.'])
}, 30_000)

test.each([
	['he puts a row in above', { A1: 'Name', B1: 'Kr', A2: 'Ny', B2: '7', A3: 'Bo', B3: '5', A4: 'Ann', B4: '3' }, 'C2'],
	['she puts a row in above, and he types in his', { A1: 'Name', B1: 'Kr', A2: 'Bo', B2: '5', A3: 'Ann', B3: '3', C3: 'his' }, null]
] as const)('a spreadsheet in a note, %s: not joined cell by cell; his stands, and she is told, with hers to copy', async (_, theirs, types) => {
	const before = { A1: 'Name', B1: 'Kr', A2: 'Bo', B2: '5', A3: 'Ann', B3: '3' }
	const { hers } = await together(`# Plan\n\n${sheetBlock(spreadsheetWith(before))}\n`)
	const session = (await hers.edit()) as SheetSessionStandIn
	const mine: Record<string, string> = types ? { ...before, [types]: 'hers' } : { A1: 'Name', B1: 'Kr', A2: 'New', B2: '1', A3: 'Bo', B3: '5', A4: 'Ann', B4: '3' }
	session.spreadsheet = spreadsheetWith(mine)
	session.changed(session.spreadsheet)
	const text = `# Plan\n\n${sheetBlock(spreadsheetWith(theirs))}\n`
	hers.device.fs.put(path, text)
	hers.device.engine.fileChanged(path)
	hers.changed(path)
	await settled()
	expect(Object.values(people).map(({ device }) => device.fs.text(path))).toEqual([text, text])
	expect(notices).toEqual([{ message: 'Oxidian: the spreadsheet in “Plan” was changed elsewhere while you were editing it, so that version is in the note. Copy gives yours.', copy: sheetBlock(spreadsheetWith(mine)) }])
}, 30_000)
