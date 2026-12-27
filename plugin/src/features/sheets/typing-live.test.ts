import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { loadSheetCode, SheetDevices, type SheetCode, type SheetDevice } from '../../testing/sheet-devices'
import { formatCell, parseRange } from './address'
import { setInput } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { sheetBlock } from './format'
import type { Spreadsheet } from './model'
import { moveCells } from './move'
import { sortRange } from './sort'
import { deleteLines, insertLines, moveLines, reorderRows } from './structure'

/*
	Someone typing in a cell, shown at the others as they type: whole devices, each
	with the real view, session and presence, over a network whose every update can be held back
	(`testing/sheet-devices.ts`).
*/

setDefaultTimeout(60_000)

let code: SheetCode
let net: SheetDevices
beforeAll(async () => {
	code = await loadSheetCode()
})
afterEach(() => net?.close())
afterAll(() => code?.remove())

/** A note holding a spreadsheet with these cells. */
const noteWith = (cells: Record<string, string>) => `---\noxidian-sheet: true\n---\n${sheetBlock(spreadsheetWith(cells))}\n`
/** A list of records, each with a name of its own in A, a quantity in B and nothing in C. */
const records = { A1: 'name', B1: 'qty', A2: 'pen', B2: '3', A3: 'ink', B3: '1', A4: 'cap', B4: '2', A5: 'pad', B5: '7', A6: 'bag', B6: '5' }

/** Devices with one note open: the typist, who sees it, and one more. */
async function three(cells: Record<string, string> = records, clientOf?: (nth: number) => number): Promise<[SheetDevice, SheetDevice, SheetDevice]> {
	net = new SheetDevices(clientOf)
	const text = noteWith(cells)
	return [await net.join(code, 'Arthur', text), await net.join(code, 'Basia', text), await net.join(code, 'Cleo', text)]
}

/** The name (column A) of the record in row `row` at `device`. */
const recordAt = (device: SheetDevice, row: number) => device.input(formatCell({ row, col: 0 }))
/** The record under each text `device` shows, with the text: `cap hel`. */
const under = (device: SheetDevice) => device.presence.typing.map(({ row, text }) => `${recordAt(device, row)} ${text}`)
/** The record `device` is typing in, with the text; null when it isn't. */
const typingIn = (device: SheetDevice) => (device.session.editing ? `${recordAt(device, device.session.editing.row)} ${device.session.editing.text}` : null)
/** Every record in the rows a list can take here, by row. */
const rowOf = (device: SheetDevice, name: string) => Array.from({ length: 30 }, (_, row) => row).find((row) => recordAt(device, row) === name) ?? -1

/** The last row of the list (1-based), for a sort. */
const lastRow = (s: Spreadsheet) => Math.max(...s.cells.filter((c) => c.sheet === 's1' && c.cell.startsWith('A') && c.input).map((c) => Number(c.cell.slice(1))))
/** Row (0-based) of a record in a spreadsheet. */
const row = (s: Spreadsheet, name: string) => Number(s.cells.find((c) => c.sheet === 's1' && c.cell.startsWith('A') && c.input === name)?.cell.slice(1) ?? 0) - 1

/** The changes that move rows, each as the command makes it on the sheet as it is then; `cap` is the record typed in. */
const rowChanges: [string, (s: Spreadsheet) => Spreadsheet][] = [
	['a row inserted above', (s) => insertLines(s, 's1', 'row', 1, 1)],
	['a row inserted below', (s) => insertLines(s, 's1', 'row', row(s, 'cap') + 1, 1)],
	['the row above deleted', (s) => deleteLines(s, 's1', 'row', row(s, 'ink'), 1)],
	['the row itself deleted', (s) => deleteLines(s, 's1', 'row', row(s, 'cap'), 1)],
	['the row itself moved up', (s) => moveLines(s, 's1', 'row', row(s, 'cap'), 1, 1)],
	['a row moved past it', (s) => moveLines(s, 's1', 'row', row(s, 'pen'), 1, lastRow(s))],
	['the list sorted', (s) => sortRange(s, 's1', parseRange(`A2:C${lastRow(s)}`)!, [{ col: 1 }], false, (r, c) => s.cells.find((cell) => cell.cell === formatCell({ row: r, col: c }))?.input ?? null)],
	['Remove duplicates taking a row above', (s) => reorderRows(s, 's1', 1, [0, 2], Array.from({ length: lastRow(s) - 1 }, (_, i) => (i + 1 === row(s, 'ink') ? -1 : i + 1 > row(s, 'ink') ? i : i + 1)))]
]

describe('a text is over the record it is typed in, or hidden', () => {
	/** Fails the moment `device` shows a text over any record but `cap`. */
	const neverWrong = (...devices: SheetDevice[]) => () => {
		for (const device of devices) for (const shown of under(device)) if (!shown.startsWith('cap ')) throw new Error(`${device.name} shows "${shown}"`)
	}

	for (const [name, change] of rowChanges) {
		for (const who of ['the one looking on', 'a third person']) {
			for (const first of ['the change', 'the text'] as const) {
				test(`${name} by ${who}, ${first} arriving first`, async () => {
					const [arthur, basia, cleo] = await three()
					const check = neverWrong(basia, cleo)
					arthur.start('C4', 'h')
					await net.run(300, check)
					expect(under(basia)).toEqual(['cap h'])

					const maker = who === 'a third person' ? cleo : basia
					// The change is held back from the typist, or everything typed from the others.
					if (first === 'the text') net.holdNext(maker)
					else net.hold(arthur, 'presence')
					maker.apply(change)
					arthur.type('he')
					await net.run(600, check)
					arthur.type('hel')
					await net.run(300, check)
					await net.release()
					await net.run(100, check)
					if (arthur.session.editing) arthur.type('hell')
					await net.run(700, check)

					// Everything has arrived: it shows where the typist's own editor is, or that has ended.
					const editor = typingIn(arthur)
					if (name === 'the row itself deleted') expect(editor).toBeNull()
					if (editor) expect(editor).toBe('cap hell')
					for (const device of [basia, cleo]) expect(under(device)).toEqual(editor ? [editor] : [])
				})
			}
		}

		for (const first of ['the change', 'the text'] as const) {
			test(`${name} by the typist just before typing, ${first} arriving first`, async () => {
				const [arthur, basia, cleo] = await three()
				const check = neverWrong(basia, cleo)
				if (first === 'the text') net.holdNext(arthur)
				else net.hold(arthur, 'presence')
				arthur.apply(change)
				await net.settle()
				const rows = [arthur, basia].map((device) => ['pen', 'ink', 'cap', 'pad'].map((name) => rowOf(device, name)).join())
				expect(rows[0] === rows[1]).toBe(first === 'the change')
				if (rowOf(arthur, 'cap') < 0) return
				arthur.start(`C${rowOf(arthur, 'cap') + 1}`, 'h')
				await net.run(400, check)
				// (Nobody can tell which record it is before the change is here.)
				if (first === 'the text') expect([under(basia), under(cleo)]).toEqual([[], []])
				await net.release()
				await net.run(300, check)
				expect([under(basia), under(cleo)]).toEqual([['cap h'], ['cap h']])
			})
		}
	}

	test('a row inserted by someone else, and no word from the typist since: followed there at once, not hidden', async () => {
		const [arthur, basia, cleo] = await three()
		arthur.start('C4', 'h')
		await net.run(300)
		net.hold(arthur, 'presence')
		cleo.apply((s) => insertLines(s, 's1', 'row', 1, 1))
		await net.run(100)
		expect([basia.typing, cleo.typing]).toEqual([['C5 h'], ['C5 h']])
	})

	for (const [name, one] of rowChanges) {
		for (const [other, two] of rowChanges) {
			test(`asked for at once, ${name} and ${other}: never on another record, and there once they have settled`, async () => {
				const [arthur, basia, cleo] = await three()
				const check = neverWrong(basia, cleo)
				arthur.start('C4', 'h')
				await net.run(300, check)
				net.holdNext(basia)
				net.holdNext(cleo)
				basia.apply(one)
				cleo.apply(two)
				arthur.type('he')
				await net.run(300, check)
				await net.release()
				if (arthur.session.editing) arthur.type('hel')
				await net.run(900, check)
				const editor = typingIn(arthur)
				if (editor) expect(editor).toBe('cap hel')
				for (const device of [basia, cleo]) expect(under(device)).toEqual(editor ? [editor] : [])
			})

			test(`racing, one of the two away: ${name} and ${other}: never on another record, and there once they have settled`, async () => {
				const [arthur, basia, cleo] = await three()
				const check = neverWrong(basia, cleo)
				arthur.start('C4', 'h')
				await net.run(300, check)
				basia.cut()
				await net.run(100, check)
				basia.apply(one)
				cleo.apply(two)
				arthur.type('he')
				await net.run(300, check)
				basia.rejoin()
				await net.run(200, check)
				if (arthur.session.editing) arthur.type('hel')
				await net.run(900, check)
				const editor = typingIn(arthur)
				if (editor) expect(editor).toBe('cap hel')
				for (const device of [basia, cleo]) expect(under(device)).toEqual(editor ? [editor] : [])
			})
		}
	}

	/** Records under headings of their own, the last one being filled in from the left (its note, in D5, is typed). */
	const table = { A1: 'name', B1: 'qty', C1: 'price', D1: 'note', E1: 'owner', A2: 'pen', B2: '3', C2: '10', D2: 'blue', E2: 'Ann', A3: 'ink', B3: '1', C3: '20', D3: 'black', E3: 'Bo', A4: 'cap', B4: '2', C4: '30', D4: 'red', E4: 'Cy', A5: 'pad', B5: '7' }
	const columnChanges: [string, (s: Spreadsheet) => Spreadsheet][] = [
		['a column inserted before it', (s) => insertLines(s, 's1', 'col', 3, 1)],
		['the column before it deleted', (s) => deleteLines(s, 's1', 'col', 2, 1)],
		['the column deleted', (s) => deleteLines(s, 's1', 'col', 3, 1)],
		['the column moved', (s) => moveLines(s, 's1', 'col', 3, 1, 2)],
		['its cells cut and pasted elsewhere', (s) => moveCells(s, 's1', parseRange('D1:D4')!, 's1', { row: 0, col: 6 })],
		['its cells and the next column’s cut one to the right', (s) => moveCells(s, 's1', parseRange('D1:E4')!, 's1', { row: 0, col: 4 })]
	]
	for (const large of [false, true]) {
		for (const who of ['the one looking on', 'a third person', 'one back from offline']) {
			for (const [name, change] of columnChanges) {
				test(`${name} by ${who}${large ? ', in a note too long for changes to go beside the text' : ''}: never under another heading`, async () => {
					net = new SheetDevices()
					net.twoSegments = large
					const text = noteWith(table)
					const [arthur, basia, cleo] = [await net.join(code, 'Arthur', text), await net.join(code, 'Basia', text), await net.join(code, 'Cleo', text)]
					const heading = (device: SheetDevice, col: number) => device.input(formatCell({ row: 0, col }))
					const check = () => {
						for (const device of [basia, cleo]) for (const shown of device.presence.typing) if (heading(device, shown.col) !== 'note') throw new Error(`${device.name} shows "${shown.text}" under "${heading(device, shown.col)}"`)
					}
					net.delay = () => 60
					arthur.start('D5', 'h')
					await net.run(400, check)
					expect(basia.typing).toEqual(['D5 h'])
					if (who === 'one back from offline') {
						cleo.cut()
						await net.run(100, check)
					}
					const maker = who === 'the one looking on' ? basia : cleo
					maker.apply(change)
					if (who === 'one back from offline') {
						await net.run(50)
						net.hold(arthur, 'presence')
						cleo.rejoin()
						await net.run(100, check)
						await net.release()
					}
					await net.run(100, check)
					if (arthur.session.editing) arthur.type('he')
					await net.run(900, check)
					const editor = arthur.session.editing
					expect(basia.presence.typing.map((shown) => [shown.col, shown.text])).toEqual(editor ? [[editor.col, 'he']] : [])
				})
			}
		}
	}

	/** Seeds of the random probe; more with `TYPING_PROBE` (a count). */
	const seeds = Number(process.env.TYPING_PROBE ?? 25)
	const firstSeed = Number(process.env.TYPING_SEED ?? 1)

	test(`${seeds} random runs: everyone types, commits and gives up, inserts, deletes, moves, sorts, edits, undoes and loses the connection, over a network with delays of its own: no text ever on another record`, async () => {
		let shown = 0
		let moments = 0
		let lost = 0
		for (let seed = firstSeed; seed < firstSeed + seeds; seed++) {
			let state = seed * 7919
			const random = (n: number) => {
				state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff
				return (state >> 8) % n
			}
			const order = random(6)
			const devices = await three(records, (nth) => [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]][order][nth])
			net.delay = (kind) => (kind === 'doc' ? random(300) : random(200))
			const log: string[] = []
			/** Edits whose record lost its name under the typist's own editor, by how their text starts. */
			const nameless = new Set<string>()
			// What is typed names its record, so every device can be asked at any moment; but for a record that lost its
			// name under its typist's own editor (the row deleted by others while they were cut off and changed it).
			const check = () => {
				for (const device of devices) {
					const { editing } = device.session
					if (editing && !editing.text.startsWith(`${recordAt(device, editing.row)}-`)) nameless.add(`${device.name} ${editing.text.split('-')[0]}`)
				}
				for (const device of devices) {
					for (const { row, text, name } of device.presence.typing) {
						const record = recordAt(device, row)
						moments++
						if (nameless.has(`${name} ${text.split('-')[0]}`)) lost++
						else if (!text.startsWith(`${record}-`)) throw new Error(`seed ${seed}: ${device.name} shows "${text}" on "${record}" after\n${log.join('\n')}`)
					}
				}
			}
			let added = 0
			for (let step = 0; step < 40; step++) {
				const device = devices[random(3)]
				const { session } = device
				const sheet = session.spreadsheet
				const editing = session.editing
				const act = random(10)
				if (editing && act < 6) {
					device.type(`${editing.text}${'abcdefgh'[random(8)]}`)
					log.push(`${device.name} types ${session.editing?.text}`)
				} else if (editing && act < 8) {
					log.push(`${device.name} ${act === 6 ? 'commits' : 'gives up'} ${editing.text}`)
					if (act === 6) session.commitEdit(random(2) ? 'enter' : null)
					else session.cancelEdit()
				} else if (!editing && act < 5) {
					const at = 1 + random(Math.max(1, lastRow(sheet) - 1))
					const record = recordAt(device, at)
					if (record) device.start(`C${at + 1}`, `${record}-`)
					log.push(`${device.name} starts on ${record}`)
				} else if (!editing && act < 6) {
					const at = 1 + random(Math.max(1, lastRow(sheet) - 1))
					device.apply((s) => setInput(s, 's1', { row: at, col: 1 }, String(random(9))))
					log.push(`${device.name} sets B${at + 1}`)
				} else if (!editing && act < 7 && device === devices[0]) {
					// (One person adds them: two naming the same empty row at once leave it one name, under both their editors.)
					const at = lastRow(sheet)
					device.apply((s) => setInput(s, 's1', { row: at, col: 0 }, `new${++added}`))
					log.push(`${device.name} adds a record in row ${at + 1}`)
				} else if (act === 9 && device === devices[2]) {
					if (device.offline) device.rejoin()
					else device.cut()
					log.push(`${device.name} is ${device.offline ? 'cut off' : 'back'}`)
				} else if (!editing && random(3) === 0) {
					const back = random(3) > 0
					if (back) session.undo()
					else session.redo()
					log.push(`${device.name} ${back ? 'undoes' : 'redoes'}`)
				} else if (!editing) {
					const [name, change] = rowChanges[random(rowChanges.length)]
					const target = recordAt(device, 1 + random(Math.max(1, lastRow(sheet) - 1)))
					// (The changes are about `cap` and `ink`: where those are gone, about the records there are.)
					// (Asked again as it is made: agreeing it takes a while, and someone else may have deleted them.)
					const there = (s: Spreadsheet, ...names: string[]) => names.every((one) => row(s, one) > 0)
					const deleting = random(2) > 0
					if (there(sheet, 'cap', 'ink', 'pen')) device.apply((s) => (there(s, 'cap', 'ink', 'pen') ? change(s) : s))
					else if (target) device.apply((s) => (!there(s, target) ? s : deleting ? deleteLines(s, 's1', 'row', row(s, target), 1) : moveLines(s, 's1', 'row', row(s, target), 1, 1)))
					log.push(`${device.name}: ${name} (${target})`)
				}
				await net.run(10 * random(25), check)
				shown += devices.reduce((n, d) => n + d.presence.typing.length, 0)
			}
			if (devices[2].offline) devices[2].rejoin()
			for (const device of devices) device.session.cancelEdit()
			await net.run(3000, check)
			// (A commit held back by an agreement nobody ends stays shown until it is given up: that runs on real timers.)
			for (let i = 0; i < 80 && devices.some((device) => device.view.liveWithholds()); i++) {
				await Bun.sleep(100)
				await net.run(10, check)
				if (i === 79) throw new Error(`seed ${seed}: an agreement never ended`)
			}
			await net.run(500, check)
			expect([seed, ...devices.map(under)]).toEqual([seed, [], [], []])
			// (A change of rows somebody still waits to make, on the agreement's real timers, may come yet.)
			for (let i = 0; i < 100 && devices.some((device) => device.note !== devices[0].note); i++) {
				await Bun.sleep(50)
				await net.run(100, check)
			}
			// What nobody committed is nowhere in the note.
			expect([seed, devices[1].note, devices[2].note]).toEqual([seed, devices[0].note, devices[0].note])
			net.close()
		}
		// (It looked at texts, and often.)
		expect(shown).toBeGreaterThan(seeds * 10)
		expect(lost).toBeLessThan(moments / 10)
		if (process.env.TYPING_PROBE) console.log(`${moments} texts looked at, ${lost} on a record without its name`)
	}, 600_000)
})

describe('a text shown is display only', () => {
	test('what others type is in nobody else’s note, undo history or editor; given up, it is in none', async () => {
		const [arthur, basia, cleo] = await three()
		const notes = [arthur, basia, cleo].map((device) => device.note)
		arthur.start('C4', 'secret')
		basia.start('B2', '44')
		await net.run(400)
		expect(under(basia)).toEqual(['cap secret'])
		expect([arthur, basia, cleo].map((device) => device.note)).toEqual(notes)
		expect([basia, cleo].map(({ session }) => [session.history.canUndo, session.history.canRedo, session.spreadsheet.cells.some((c) => c.input?.includes('secret'))])).toEqual([[false, false, false], [false, false, false]])
		expect(basia.session.editing).toMatchObject({ row: 1, col: 1, text: '44' })

		// Their own work meanwhile: their undo takes back theirs alone, and the text stays where it is.
		basia.session.commitEdit(null)
		await net.run(300)
		basia.session.undo()
		await net.run(300)
		expect(basia.input('B2')).toBe('3')
		expect(under(basia)).toEqual(['cap secret'])
		arthur.session.cancelEdit()
		await net.run(300)
		for (const { note } of [arthur, basia, cleo]) expect(note).not.toContain('secret')
		// (Beside the values table her own change wrote, the note is as it was.)
		expect(basia.note.startsWith(notes[1].trimEnd())).toBe(true)
	})
})

describe('a text goes away', () => {
	/** Arthur typing in C4, seen by both others. */
	async function typing() {
		const devices = await three()
		devices[0].start('C4', 'hel')
		await net.run(300)
		expect(devices.slice(1).map(under)).toEqual([['cap hel'], ['cap hel']])
		return devices
	}
	/** How long until nobody shows it, in ms. */
	async function gone(...from: SheetDevice[]) {
		let at = -1
		let ms = 0
		await net.run(4000, () => {
			ms += 10
			if (at < 0 && from.every((device) => !device.presence.typing.length)) at = ms
		})
		expect(from.map((device) => device.presence.typing.length)).toEqual(from.map(() => 0))
		return at
	}

	test('on Escape, at once', async () => {
		const [arthur, basia, cleo] = await typing()
		arthur.session.cancelEdit()
		expect(await gone(basia, cleo)).toBeLessThanOrEqual(250)
		expect(arthur.note).not.toContain('hel')
	})

	test('given up and another begun in the same breath: neither text is ever over the other’s cell', async () => {
		const [arthur, basia] = await typing()
		arthur.session.cancelEdit()
		arthur.start('C2', 'new')
		const seen = new Set<string>()
		await net.run(600, () => basia.typing.forEach((text) => seen.add(text)))
		expect([...seen].filter((text) => text !== 'C4 hel' && text !== 'C2 new')).toEqual([])
		expect(basia.typing).toEqual(['C2 new'])
	})

	test('on an edit left as it was, which writes nothing', async () => {
		const [arthur, basia, cleo] = await typing()
		arthur.type('')
		await net.run(300)
		arthur.session.commitEdit('enter')
		expect(await gone(basia, cleo)).toBeLessThanOrEqual(250)
	})

	test('on closing the note', async () => {
		const [arthur, basia, cleo] = await typing()
		arthur.close()
		expect(await gone(basia, cleo)).toBeLessThanOrEqual(250)
	})

	test('on a lost connection: at once where it is told, at the one cut off too; there again once it is back', async () => {
		const [arthur, basia, cleo] = await typing()
		basia.start('C2', 'mine')
		await net.run(300)
		expect(under(arthur)).toEqual(['pen mine'])
		arthur.cut()
		expect(await gone(basia, arthur)).toBeLessThanOrEqual(50)
		expect(under(cleo)).toEqual(['pen mine'])
		arthur.rejoin()
		await net.run(900)
		expect(under(basia)).toEqual(['cap hel'])
		expect(under(arthur)).toEqual(['pen mine'])
	})

	test('from this device’s own screen at once, when its sync lets the note go', async () => {
		const [arthur, basia] = await typing()
		expect(basia.typing).toEqual(['C4 hel'])
		basia.view.liveAttach(null)
		await net.settle()
		expect([basia.typing, basia.presence.peers]).toEqual([[], []])
		expect(typingIn(arthur)).toBe('cap hel')
	})

	test('a commit this device can’t send for good (the change it waits for never comes): after eight seconds', async () => {
		const [arthur, basia] = await typing()
		const { view } = arthur
		view.liveWithholds = () => true
		arthur.session.commitEdit('enter')
		net.hold(arthur, 'doc')
		await net.run(7000)
		expect(basia.typing).toEqual(['C4 hel'])
		await net.run(4000)
		expect(basia.typing).toEqual([])
	})

	test('on a crash: within two seconds of the last word from it', async () => {
		const [arthur, basia, cleo] = await typing()
		arthur.crash()
		const after = await gone(basia, cleo)
		expect(after).toBeGreaterThan(800)
		expect(after).toBeLessThanOrEqual(2000)
	})
})

describe('two people in one cell', () => {
	test('each keeps their own editor and text, seeing the other’s; both committed, the later one stands for all', async () => {
		const [arthur, basia, cleo] = await three()
		arthur.start('C4', 'a')
		basia.start('C4', 'b')
		for (const more of ['1', '2', '3']) {
			arthur.type(`${arthur.session.editing!.text}${more}`)
			basia.type(`${basia.session.editing!.text}${more}`)
			await net.run(120)
		}
		await net.run(300)
		expect([typingIn(arthur), typingIn(basia)]).toEqual(['cap a123', 'cap b123'])
		expect([under(arthur), under(basia), under(cleo).sort()]).toEqual([['cap b123'], ['cap a123'], ['cap a123', 'cap b123']])

		arthur.session.commitEdit('enter')
		await net.run(400)
		expect(typingIn(basia)).toBe('cap b123')
		expect([basia.input('C4'), under(cleo)]).toEqual(['a123', ['cap b123']])
		basia.session.commitEdit('enter')
		await net.run(400)
		expect([arthur, basia, cleo].map((device) => [device.input('C4'), device.presence.typing.length])).toEqual([['b123', 0], ['b123', 0], ['b123', 0]])
	})
})

describe('the text gives way to the change without a jump', () => {
	/**
	 * Watches C4 at the devices from Arthur's commit on: at every step it shows the text over it or holds what was written,
	 * and once a step has that, no text comes back. Returns how long both were there, at most.
	 */
	async function watch(devices: SheetDevice[], text: string, written: string, ms = 1500, cell = 'C4') {
		const both = new Map(devices.map((device) => [device, 0]))
		const jumps: string[] = []
		let at = 0
		await net.run(ms, () => {
			at += 10
			for (const device of devices) {
				const shown = device.typing.includes(`${cell} ${text}`)
				const there = device.input(cell) === written
				if (shown && there) both.set(device, both.get(device)! + 10)
				if (!shown && !there) jumps.push(`${device.name} at ${at}: "${device.input(cell)}" ${device.typing.join()}`)
			}
		})
		expect(jumps).toEqual([])
		expect(devices.map((device) => [device.input(cell), device.typing])).toEqual(devices.map(() => [written, []]))
		return Math.max(...both.values())
	}

	for (const [name, doc, presence] of [['both quick', 20, 20], ['the change slow', 700, 20], ['the presence slow', 20, 300]] as const) {
		test(`committed, ${name}: the text until the change is here, then the change`, async () => {
			const [arthur, basia, cleo] = await three()
			net.delay = (kind) => (kind === 'doc' ? doc : presence)
			arthur.start('C4', 'hello')
			await net.run(700)
			arthur.session.commitEdit('enter')
			// (Over a cell that already holds it, the text may stay as long as the word that it is dropped takes to come.)
			expect(await watch([basia, cleo], 'hello', 'hello')).toBeLessThanOrEqual(presence + 300)
		})
	}

	for (const cell of ['C4', 'C6']) {
		for (const settled of [false, true]) {
			test(`a cell cleared (${cell === 'C6' ? 'the only one of its row' : 'one of a record'}${settled ? ', in a note saved before' : ''}), the change slow: its old value never comes back`, async () => {
				const [arthur, basia] = await three({ ...records, C4: 'old', C6: 'old', A6: '', B6: '' })
				if (settled) {
					arthur.start('A2', 'pens')
					arthur.session.commitEdit(null)
					await net.run(300)
				}
				net.delay = (kind) => (kind === 'doc' ? 400 : 30)
				arthur.start(cell, 'q')
				await net.run(300)
				arthur.type('')
				await net.run(400)
				expect(basia.typing).toEqual([`${cell} `])
				arthur.session.commitEdit('enter')
				const back: number[] = []
				let at = 0
				await net.run(1500, () => {
					at += 10
					if (!basia.typing.length && basia.input(cell) === 'old') back.push(at)
				})
				expect(back).toEqual([])
				expect([basia.input(cell), basia.typing]).toEqual(['', []])
			})
		}
	}

	test('a formula tidied as it is saved: its text, then its result', async () => {
		const [arthur, basia] = await three()
		arthur.start('C4', '=sum(b2:b3')
		await net.run(300)
		arthur.session.commitEdit('enter')
		await watch([basia], '=sum(b2:b3', '=SUM(B2:B3)')
	})

	test('committed onto what the cell already held, reached another way: gone at once, and nothing jumps', async () => {
		const [arthur, basia] = await three({ ...records, C4: 'hello' })
		arthur.start('C4', 'hell')
		await net.run(300)
		arthur.type('hello')
		await net.run(300)
		arthur.session.commitEdit('enter')
		await watch([basia], 'hello', 'hello')
	})

	test('committed while a change of rows is being agreed: it stays until the change can come, however long', async () => {
		const [arthur, basia, cleo] = await three()
		arthur.start('C4', 'hello')
		await net.run(300)
		// (Cleo's insertion is asked for and answered, and its arrival held back: Arthur's device holds its sends.)
		net.holdNext(cleo)
		cleo.apply((s) => insertLines(s, 's1', 'row', 5, 1))
		await net.run(100)
		arthur.session.commitEdit('enter')
		for (let i = 0; i < 10; i++) {
			await net.run(300)
			expect([arthur.input('C4'), basia.input('C4'), basia.typing]).toEqual(['hello', '', ['C4 hello']])
		}
		await net.release()
		await watch([basia, cleo], 'hello', 'hello')
	})

	test('committed, and beaten by another change of the same cell: the text goes for what stands', async () => {
		for (const order of [[1, 2, 3], [2, 1, 3]]) {
			const [arthur, basia, cleo] = await three(records, (nth) => order[nth])
			arthur.start('C4', 'mine')
			basia.start('C4', 'theirs')
			await net.run(300)
			net.hold(arthur, 'doc')
			net.hold(basia, 'doc')
			arthur.session.commitEdit('enter')
			basia.session.commitEdit('enter')
			await net.run(300)
			await net.release()
			await net.run(900)
			const stands = cleo.input('C4')
			expect(['mine', 'theirs']).toContain(stands)
			expect([arthur, basia, cleo].map((device) => [device.input('C4'), device.typing])).toEqual([[stands, []], [stands, []], [stands, []]])
			net.close()
		}
	})
})

describe('typing as it goes', () => {
	test('twelve keys a second: every one is seen, in order', async () => {
		const [arthur, basia] = await three()
		const seen: string[] = []
		const look = () => {
			const [text] = basia.presence.typing.map((one) => one.text)
			if (text !== undefined && text !== seen.at(-1)) seen.push(text)
		}
		arthur.start('C4', 'h')
		const text = 'hello there everyone'
		for (let i = 2; i <= text.length; i++) {
			await net.run(80, look)
			arthur.type(text.slice(0, i))
		}
		await net.run(500, look)
		expect(seen).toEqual(Array.from(text, (_, i) => text.slice(0, i + 1)))
	})

	test('what it costs: at most one update every 100 ms while keys are typed, two a second while an edit is just open, none after', async () => {
		const [arthur] = await three()
		const count = () => net.sent.get('Arthur')!.presence
		const written = net.sent.get('Arthur')!.doc
		arthur.start('C4', 'h')
		await net.run(200)
		let before = count()
		for (let i = 0; i < 60; i++) {
			arthur.type(`${arthur.session.editing!.text}x`)
			await net.run(50)
		}
		// (Three seconds at twenty keys a second.)
		expect(count() - before).toBeGreaterThan(20)
		expect(count() - before).toBeLessThanOrEqual(31)
		await net.run(500)
		before = count()
		await net.run(3000)
		expect(count() - before).toBeLessThanOrEqual(7)
		arthur.session.cancelEdit()
		await net.run(200)
		before = count()
		await net.run(3000)
		expect(count() - before).toBe(0)
		expect(net.sent.get('Arthur')!.doc).toBe(written)
	})

	test('cells entered one after another, a key and Enter every 60 ms: each shows its text or what was written, never neither once seen', async () => {
		const [arthur, basia] = await three()
		const seen = new Set<string>()
		const lost: string[] = []
		const look = () => {
			for (const at of basia.typing) seen.add(at)
			for (const at of seen) {
				const [cell, text] = at.split(' ')
				if (!basia.typing.includes(at) && basia.input(cell) !== text) lost.push(at)
			}
		}
		net.delay = (kind) => (kind === 'doc' ? 150 : 30)
		for (let row = 2; row <= 6; row++) {
			arthur.start(`C${row}`, `v${row}`)
			await net.run(60, look)
			arthur.session.commitEdit('enter')
			await net.run(20, look)
		}
		await net.run(1200, look)
		expect(lost).toEqual([])
		expect(basia.typing).toEqual([])
		expect([2, 3, 4, 5, 6].map((row) => basia.input(`C${row}`))).toEqual(['v2', 'v3', 'v4', 'v5', 'v6'])
	})

	test('one who may only read sends nothing, and sees what is typed', async () => {
		net = new SheetDevices()
		const text = noteWith(records)
		const arthur = await net.join(code, 'Arthur', text)
		const reader = await net.join(code, 'Dan', text, true)
		arthur.start('C4', 'hi')
		reader.start('C2', 'mine')
		await net.run(400)
		expect(under(reader)).toEqual(['cap hi'])
		expect(arthur.typing).toEqual([])
		expect(JSON.stringify(arthur.awareness.getStates().get(reader.awareness.clientID))).not.toContain('mine')
	})

	test('a text too long to send: “typing…” over its cell, and the change when it is committed', async () => {
		const [arthur, basia] = await three()
		arthur.start('C4', 'x'.repeat(4000))
		await net.run(400)
		expect(basia.typing).toEqual(['C4 typing…'])
		arthur.session.commitEdit('enter')
		await net.run(600)
		expect([basia.typing, basia.input('C4').length]).toEqual([[], 4000])
	})

	test('a second pane of the note opened while the first is in use: what is typed in the first is still seen, and its place', async () => {
		const [arthur, basia] = await three()
		arthur.session.select({ row: 1, col: 1 })
		await net.run(200)
		const pane = await net.split(arthur)
		const place = () => basia.presence.peers.map((peer) => (peer.place as { row: number }).row)
		expect(place()).toContain(1)
		arthur.session.select({ row: 2, col: 0 })
		await net.run(200)
		expect(place()).toContain(2)
		// (Neither pressed nor focused: typing alone says which is in use, in either.)
		for (const [device, cell] of [[arthur, 'C2'], [pane, 'C3'], [arthur, 'C4']] as const) {
			device.start(cell, 'x')
			await net.run(300)
			expect(basia.typing).toEqual([`${cell} x`])
			device.session.cancelEdit()
			await net.run(300)
		}
		pane.close()
	})

	test('after "Split right", moving in the new pane with the arrow keys: seen there, while a cell chosen in the pane beside it, not in use, isn’t', async () => {
		const [arthur, basia] = await three()
		arthur.session.select({ row: 1, col: 1 })
		await net.run(200)
		const pane = await net.split(arthur)
		// (Obsidian gives the new pane the focus by itself: nothing pressed, nothing typed.)
		let inUse = pane
		for (const one of [arthur, pane]) one.session.hasFocus = () => inUse === one
		const at = () => basia.presence.peers.filter(({ name }) => name === 'Arthur').map((peer) => peer.place as { row: number; col: number }).map(formatCell)
		expect(at()).toEqual(['B2'])
		pane.session.select({ row: 2, col: 0 })
		await net.run(300)
		expect(at()).toEqual(['A3'])
		arthur.session.select({ row: 4, col: 0 })
		await net.run(300)
		expect(at()).toEqual(['A3'])
		inUse = arthur
		arthur.session.select({ row: 5, col: 0 })
		await net.run(300)
		expect(at()).toEqual(['A6'])
		pane.close()
	})

	for (const typesIn of ['main window', 'other window'] as const) {
		test(`the note open in two windows, typed in the ${typesIn}, and somebody inserts a row above: the text and the place stay his, there`, async () => {
			const [arthur, basia, cleo] = await three()
			const pane = await net.split(arthur)
			const [used, idle] = typesIn === 'main window' ? [arthur, pane] : [pane, arthur]
			// (Each window remembers its own focused element, so both panes say they have the focus.)
			for (const one of [arthur, pane]) one.session.hasFocus = () => true
			idle.windowInUse = false
			idle.session.select({ row: 4, col: 1 })
			await net.run(200)
			used.presence.focus()
			used.start('C3', 'about')
			await net.run(400)
			expect(basia.typing).toEqual(['C3 about'])
			cleo.apply((s) => insertLines(s, 's1', 'row', 1, 1))
			await net.run(600)
			const placed = () => basia.presence.peers.filter(({ name }) => name === 'Arthur').map((peer) => formatCell(peer.place as { row: number; col: number }))
			expect([basia.typing, placed()]).toEqual([['C4 about'], ['C4']])
			used.type('about ink')
			await net.run(600)
			expect([basia.typing, placed()]).toEqual([['C4 about ink'], ['C4']])
			pane.close()
		})
	}

	test('two panes of one note: the one typed in is what the others see, and closing the other changes nothing', async () => {
		const [arthur, basia] = await three()
		const pane = await net.split(arthur)
		// (Typed in the first and then in the second, whichever was opened last.)
		arthur.presence.focus()
		arthur.start('C2', 'here')
		await net.run(400)
		expect(basia.typing).toEqual(['C2 here'])
		arthur.session.cancelEdit()
		await net.run(300)
		pane.presence.focus()
		pane.start('C4', 'there')
		await net.run(400)
		expect(basia.typing).toEqual(['C4 there'])
		arthur.close()
		await net.run(400)
		expect(basia.typing).toEqual(['C4 there'])
		pane.close()
		await net.run(400)
		expect(basia.typing).toEqual([])
	})
})
