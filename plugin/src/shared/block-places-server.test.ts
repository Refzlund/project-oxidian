import { describe, expect, test } from 'bun:test'
import { until } from '../../../server/tests/harness'
import { inAWorld, kinds, notices, path, people, settled, together, type Kind, type SheetSessionStandIn } from '../testing/block-people'
import { spreadsheetWith } from '../features/sheets/engine/workbook-fixture'
import { findSheetBlocks, sheetBlock } from '../features/sheets/format'

/*
	Which block of a note hers goes into once he has moved, copied and filled others; and that nothing of his is missing in what
	she moves out of the note (`testing/block-people.ts`). In Reading view, where Obsidian doesn't say where the block went, unless
	a test says otherwise.
*/

inAWorld()

const asWell = (what: string) => `Oxidian: “Plan” was changed elsewhere, and it’s no longer clear which ${what} in it you were editing. So your latest changes aren’t in the note. Copy gives yours.`

/** A program, or sync, changes the note as nobody has it open. */
function programWrites(text: string) {
	const { hers } = people
	hers.device.fs.put(path, text)
	hers.device.engine.fileChanged(path)
	hers.changed(path)
}

/** She moves the block to a note of its own: the text of that, once it is made, as `making` does it, or it throws. */
function moves(session: { host: unknown }, making?: () => Promise<never>): string[] {
	const made: string[] = []
	const { hers } = people
	const { create } = hers.vault
	Object.assign(globalThis.window, { moment: () => ({ format: () => 'today' }) })
	Object.assign(hers.vault, { getAbstractFileByPath: () => null, createFolder: async () => {}, create: making ?? ((at: string, text: string) => (made.push(text), create(at, text))) })
	;(session.host as { moveToNote(): void }).moveToNote()
	return made
}

describe.each([...kinds])('a $what in a note with others, edited in place', (kind: Kind) => {
	const note = (heading: string, ...ids: string[]) => `# ${heading}\n\n${kind.block(...ids)}\n\n`
	/** What is under each heading, in his file; and hers has the same. */
	const under = () => {
		const [his, hers] = [people.his, people.hers].map(({ device }) => device.fs.text(path)!)
		expect(hers).toBe(his)
		const headings = his.split('\n').filter((line) => /^# /.test(line))
		return kind.names(his).map((names, n) => [headings[n]?.slice(2), ...names])
	}
	/** She edits one in Reading view, and has put `hers1` into it. */
	const edits = async (text: string, n = 0) => {
		const both = await together(text)
		await both.hers.close()
		const reading = both.hers.reading(kind, n)
		const session = await reading.edit()
		session.add('hers1')
		const seen = async () => {
			await settled()
			await both.hers.sees()
		}
		const done = async () => {
			reading.close()
			await settled()
		}
		return { ...both, session, seen, done }
	}
	/** He puts something into the nth block. */
	const he = async (n: number, id: string) => {
		const session = await people.his.edit(n)
		session.add(id)
		session.host.done()
	}

	// Mutant killed: forgotten, once he has gone on in one of them, that it may be the other.
	test('he pastes a copy above it, and goes on in hers: it is with his', async () => {
		const { his, seen, done } = await edits(note('Week 1', 'first', 'n1'))
		his.type(0, note('Week 1 as it was', 'first', 'n1'))
		await seen()
		await he(1, 'his1')
		await seen()
		await done()
		expect(under()).toEqual([['Week 1 as it was', 'first', 'n1'], ['Week 1', 'first', 'hers1', 'his1', 'n1']])
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: the one that stands where hers stood taken for hers.
	test('two just alike, he cuts hers out with its heading and pastes it at the end: it is under its heading', async () => {
		const monday = note('Monday', 'first', 'n1')
		const { his, seen, done } = await edits(monday + note('Tuesday', 'first', 'n1'))
		his.pane.cm.dispatch({ changes: { from: 0, to: monday.length } })
		await seen()
		his.type(his.text().length, monday)
		await seen()
		await done()
		expect(under()).toEqual([['Tuesday', 'first', 'n1'], ['Monday', 'first', 'hers1', 'n1']])
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: an empty one taken for hers, which he has put something into.
	test('two begun empty, he puts something into hers: it is with his', async () => {
		const { seen, done } = await edits(note('Kitchen') + note('Garden'))
		await he(0, 'his1')
		await seen()
		await done()
		expect(under()).toEqual([['Kitchen', 'hers1', 'his1'], ['Garden']])
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: refused, as the copy might be hers.
	test('he puts a copy of the other week above it, and goes on in hers: it is with his', async () => {
		const [last, next] = [note('Week 1', 'first', 'n1', 'n2'), note('Week 3', 'first', 'n1', 'n2')]
		const { his, seen, done } = await edits(note('Week 2', 'first', 'n1', 'n3') + last)
		his.type(0, next)
		await seen()
		await he(1, 'his1')
		await seen()
		await done()
		expect(under()).toEqual([['Week 3', 'first', 'n1', 'n2'], ['Week 2', 'first', 'hers1', 'his1', 'n1', 'n3'], ['Week 1', 'first', 'n1', 'n2']])
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: joined with it, as something of both is the same.
	test('he takes hers out and puts a copy of the other week in its place: hers isn’t put into that, and she is told', async () => {
		const [first, second] = [note('Week 1', 'first', 'n1', 'n2'), note('Week 2', 'first', 'n1', 'n3')]
		const { his, seen, done } = await edits(first + second, 1)
		his.pane.cm.dispatch({ changes: { from: first.length, to: (first + second).length, insert: note('Week 5', 'first', 'n1', 'n2') } })
		await seen()
		await done()
		expect(under()).toEqual([['Week 1', 'first', 'n1', 'n2'], ['Week 5', 'first', 'n1', 'n2']])
		expect(notices).toEqual([{ message: asWell(kind.what), copy: expect.any(String) }])
		expect(kind.names(notices[0].copy!)).toEqual([['first', 'hers1', 'n1', 'n3']])
	}, 30_000)

	// Mutant killed: looked for at its old line in the newer text.
	test('two just alike, lines above them gone since the page was drawn: it is in the one she sees', async () => {
		const lines = 'line\n'.repeat(20)
		const { hers } = await together(lines + note('Week 1', 'first', 'n1') + note('Week 2', 'first', 'n1'))
		hers.pane.cm.dispatch({ changes: { from: 0, to: lines.length } })
		const reading = hers.reading(kind, 0)
		const session = await reading.edit()
		session.add('hers1')
		reading.close()
		await settled()
		expect(under()).toEqual([['Week 1', 'first', 'hers1', 'n1'], ['Week 2', 'first', 'n1']])
	}, 30_000)

	// Mutants killed: what she has on the page moved, without his that is in the note; her latest left out.
	test('Done, she goes on while that is saved, his in it; moved to a note of its own then: all of it is there', async () => {
		const { hers, session, done } = await edits(note('Plan', 'first'))
		programWrites(note('Plan', 'first', 'his1'))
		hers.held.slow = 400
		session.host.done()
		await Bun.sleep(50)
		session.add('hers2')
		await Bun.sleep(600)
		hers.held.slow = undefined
		const made = moves(session)
		await until(() => hers.device.fs.text(path)!.includes('[['))
		await done()
		expect(made.map((text) => kind.names(text))).toEqual([[['first', 'hers1', 'hers2', 'his1']]])
		expect(kind.names(hers.device.fs.text(path)!)).toEqual([])
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: the save that is under way not waited for.
	test('Done, and moved to a note of its own while that is saved, his in it: all of it is there', async () => {
		const { hers, session, done } = await edits(note('Plan', 'first'))
		programWrites(note('Plan', 'first', 'his1'))
		hers.held.slow = 150
		session.host.done()
		await Bun.sleep(20)
		const made = moves(session)
		await Bun.sleep(400)
		hers.held.slow = undefined
		await until(() => hers.device.fs.text(path)!.includes('[['))
		await done()
		expect(made.map((text) => kind.names(text))).toEqual([[['first', 'hers1', 'his1']]])
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: his latest taken out of the note with the block, as if it had been moved too.
	test('moved to a note of its own while he changes it once more: it stays, with hers and his, and she is told', async () => {
		const { hers, session, done } = await edits(note('Plan', 'first'))
		const { create } = hers.vault
		Object.assign(hers.vault, { create: async (at: string, text: string) => (programWrites(note('Plan', 'first', 'his1')), create(at, text)) })
		moves(session)
		await until(() => notices.length > 0)
		await done()
		expect(kind.names(hers.device.fs.text(path)!)).toEqual([['first', 'hers1', 'his1']])
		expect(notices.map(({ message }) => message)).toEqual([expect.stringContaining('but the block couldn\'t be replaced in this note')])
	}, 30_000)

	test('he makes the next week under her heading, and moves hers to the last one, all at once: hers goes along', async () => {
		const text = note('This week', 'first', 'n1') + note('Last week', 'first', 'n2')
		const { done } = await edits(text)
		programWrites(note('This week', 'first', 'n3') + note('Last week', 'first', 'n1'))
		await done()
		expect(under()).toEqual([
			['This week', 'first', 'n3'],
			['Last week', 'first', 'hers1', 'n1']
		])
		expect(notices).toEqual([])
	}, 30_000)

	test.each([true, false])('he takes hers out, and changes the other one under that heading (at once: %s): hers goes into none, and she is told', async (atOnce) => {
		const other = (...ids: string[]) => `# Weeks\n\n${kind.block('first', ...ids)}\n`
		const { done, seen } = await edits(`# Weeks\n\n${kind.block('first', 'n1')}\n\n${kind.block('first', 'n2')}\n`)
		if (!atOnce) {
			programWrites(other('n2'))
			await seen()
		}
		programWrites(other('his1', 'n2'))
		await done()
		expect(under()).toEqual([['Weeks', 'first', 'his1', 'n2']])
		expect(notices.map(({ message }) => message)).toEqual([expect.stringContaining('aren’t in the note. Copy gives')])
	}, 30_000)

	test.each([
		['the upper, then the lower', 0],
		['the lower, then the upper', 1]
	])('she fills two empty ones of a note she has open, %s: each has what she put into it', async (_, first) => {
		const { hers } = await together(`${kind.block()}\n\n${kind.block()}\n`)
		for (const [n, id] of [
			[first, 'hers1'],
			[1 - first, 'hers2']
		] as const) {
			const session = await hers.edit(n)
			session.add(id)
			session.host.done()
			await settled()
			await Bun.sleep(400)
		}
		expect(kind.names(hers.device.fs.text(path)!)).toEqual(first ? [['hers2'], ['hers1']] : [['hers1'], ['hers2']])
		expect(notices).toEqual([])
	}, 30_000)

	test('she fills two empty ones at once, and closes the note: each has what she put into it', async () => {
		const { hers } = await together(`${kind.block()}\n\n${kind.block()}\n`)
		const [one, two] = [await hers.edit(0), await hers.edit(1)]
		one.add('hers1')
		two.add('hers2')
		await hers.close()
		await settled()
		expect(kind.names(hers.device.fs.text(path)!)).toEqual([['hers1'], ['hers2']])
		expect(notices).toEqual([])
	}, 30_000)

	test.each(['> ', '    '])('one in a callout or a list (“%s”), another just like it below: it can’t be edited there, and nothing goes into the other', async (before) => {
		const block = kind.block('first')
		const inner = [before === '> ' ? '> [!note]' : '- Things', ...block.split('\n').map((line) => before + line)].join('\n')
		const { hers } = await together(`${inner}\n\n${block}\n`)
		await hers.close()
		// (Obsidian gives a block in there its own text, and the lines of all of the callout.)
		const within = { ...kind, find: () => [{ from: 0, to: inner.length, source: kind.find(block)[0].source }] } as unknown as Kind
		const reading = hers.reading(within, 0)
		void reading.edit().catch(() => {})
		await until(() => notices.length > 0)
		expect(notices[0].message).toContain('inside a callout, quote or list')
		reading.close()
		await settled()
	}, 30_000)
})

// Mutant killed: the second one opened with what the first held, and hers refused or over the first.
describe.each([...kinds])('two of a $what just alike in a note, and nobody else there', (kind: Kind) => {
	test.each([[0, 1], [1, 0]])('she changes the same thing in one, then in the other (%i, %i): each has its own', async (one, other) => {
		const { hers } = await together(`# Week 1\n\n${kind.block('first', 'n1')}\n\n# Week 2\n\n${kind.block('first', 'n1')}\n`)
		const sources = () => kind.find(hers.device.fs.text(path)!).map(({ source }) => source)
		const begun = sources()
		const changes = async (n: number, to: string) => {
			const session = await hers.edit(n)
			session.set('first', to)
			session.host.done()
			await settled()
			await hers.sees()
		}
		await changes(one, 'HERS')
		const [before, between] = [begun, sources()]
		await changes(other, 'SECOND')
		const now = sources()
		expect(between[one]).not.toBe(before[one])
		expect(between[other]).toBe(before[other])
		expect(now[one]).toBe(between[one])
		expect(new Set([...now, ...before]).size).toBe(3)
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: the one shown again from the note as it couldn't be moved, without what she had just made.
	test('she moves one with something unsaved to a note of its own, which can’t be made, and the note is looked at meanwhile: hers stays', async () => {
		const { hers } = await together(`# Plan\n\n${kind.block('first')}\n`)
		const session = await hers.edit(0)
		session.add('hers1')
		moves(session, async () => {
			await Bun.sleep(200)
			throw new Error('no room')
		})
		await Bun.sleep(50)
		await hers.sees()
		await until(() => kind.names(hers.device.fs.text(path)!).flat().includes('hers1'))
		await settled()
		expect(session.names()).toContain('hers1')
	}, 30_000)
})

// Mutant killed: refused, as if there were something of hers that can't be joined with it.
test('a spreadsheet in a note, she changes nothing, he puts a row in; moved to a note of its own: his is there', async () => {
	const text = (cells: Record<string, string>) => `# Plan\n\n${sheetBlock(spreadsheetWith(cells))}\n`
	const his = { A1: 'New', A2: 'Bo', B2: '5', A3: 'Ann', B3: '3' }
	const { hers } = await together(text({ A1: 'Bo', B1: '5', A2: 'Ann', B2: '3' }))
	await hers.close()
	const reading = hers.reading(kinds[1], 0)
	const session = await reading.edit()
	programWrites(text(his))
	const made = moves(session)
	await until(() => hers.device.fs.text(path)!.includes('[['))
	reading.close()
	await settled()
	expect(made).toEqual([expect.stringContaining(findSheetBlocks(text(his))[0].source.trim())])
	expect(notices).toEqual([])
}, 30_000)

// Mutants killed: refused again at every pause, and told each time; hers left on the page as if it were in the note.
test('a spreadsheet embedded in another note, rows put in above while she types: told once, then what she types goes into theirs', async () => {
	const text = (cells: Record<string, string>) => `# Plan\n\n${sheetBlock(spreadsheetWith(cells))}\n`
	const { hers } = await together(text({ A1: 'Name', B1: 'Kr', A2: 'Bo', B2: '5', A3: 'Ann', B3: '3' }))
	await hers.close()
	const { session, goes } = await hers.embedded(kinds[1])
	const one = session as SheetSessionStandIn
	one.set('hers1', 'note for Bo')
	hers.device.fs.put(path, text({ A1: 'Name', B1: 'Kr', A2: 'Ny', B2: '7', A3: 'Bo', B3: '5', A4: 'Ann', B4: '3' }))
	hers.changed(path)
	await until(() => notices.length > 0)
	const theirs = ['3', '5', '7', 'Ann', 'Bo', 'Kr', 'Name', 'Ny']
	const inputs = () => one.spreadsheet.cells.map(({ input }) => input).sort()
	expect(inputs()).toEqual(theirs)
	one.set('hers2', 'after that')
	await until(() => hers.device.fs.text(path)!.includes('after that'))
	goes()
	await settled()
	expect(inputs()).toEqual([...theirs, 'after that'])
	expect(notices).toEqual([{ message: expect.stringContaining('so that version is in the note'), copy: expect.stringContaining('note for Bo') }])
}, 30_000)
