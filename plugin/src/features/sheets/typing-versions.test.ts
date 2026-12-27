import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { join } from 'node:path'
import { loadSheetCode, SheetDevices, type SheetCode, type SheetDevice } from '../../testing/sheet-devices'
import { spreadsheetWith } from './engine/workbook-fixture'
import { sheetBlock } from './format'
import type { Spreadsheet } from './model'

/*
	Live typing beside Oxidian 0.8.0, which shows only the frame and "Arthur (typing)": each must go on as it did, the
	older one passing over what it doesn't know and the newer one making do without it.

	→ NOTE: the messages below are 0.8.0's, as its real code sent them. With `OXIDIAN_080` set to a checkout of 0.8.0
	  (71b8964a, installed), its real view, session and presence run beside these as well.
*/

setDefaultTimeout(60_000)

const old = process.env.OXIDIAN_080
const text = `---\noxidian-sheet: true\n---\n${sheetBlock(spreadsheetWith({ A1: 'name', B1: 'qty', A2: 'pen', B2: '3', A3: 'ink', B3: '1', A4: 'cap', B4: '2' }))}\n`

let now: SheetCode
let net: SheetDevices
beforeAll(async () => {
	now = await loadSheetCode()
})
afterEach(() => net?.close())
afterAll(() => now?.remove())

/** Who a device draws where, as 0.8.0 does: `Arthur r3 c2 typing`. */
const places = (device: SheetDevice) =>
	device.presence.peers.map((peer) => {
		const place = peer.place as { row?: number; col?: number; editing?: boolean } | null
		return `${peer.name} ${place ? `r${place.row} c${place.col}${place.editing ? ' typing' : ''}` : 'nowhere'}`
	})

describe('a device of 0.8.0 in the note', () => {
	test('its typing shows as its place with “typing”, and no text; what it says once it writes shows as ever', async () => {
		net = new SheetDevices()
		const basia = await net.join(now, 'Basia', text)
		const awareness = new now.protocol.Awareness(new now.Y.Doc())
		const say = async (editing: boolean) => {
			// (Its whole state, as sent while it types in C4.)
			awareness.setLocalState({ user: { name: 'Arthur', color: '#3949ab' }, sheetLive: { barrier: 1, writes: true }, place: { kind: 'sheet', sheet: 's1', ranges: [{ r1: 3, c1: 2, r2: 3, c2: 2 }], row: 3, col: 2, editing } })
			now.protocol.applyAwarenessUpdate(basia.awareness, now.protocol.encodeAwarenessUpdate(awareness, [awareness.clientID]), 'remote')
			await net.run(300)
		}
		await say(true)
		expect([places(basia), basia.typing]).toEqual([['Arthur r3 c2 typing'], []])
		await say(false)
		expect([places(basia), basia.typing]).toEqual([['Arthur r3 c2'], []])
	})

	test('what this version says of its place is what 0.8.0 reads, field for field, with the text beside it', async () => {
		net = new SheetDevices()
		const arthur = await net.join(now, 'Arthur', text)
		// (Nobody is sent what is typed while nobody else is there.)
		await net.join(now, 'Basia', text)
		arthur.start('C4', 'hel')
		await net.run(300)
		const { place, sheetLive, draft, ...rest } = arthur.awareness.getLocalState()!
		expect(place).toEqual({ kind: 'sheet', sheet: 's1', ranges: [{ r1: 3, c1: 2, r2: 3, c2: 2 }], row: 3, col: 2, editing: true })
		expect(sheetLive).toEqual({ barrier: 1, writes: true })
		expect(draft).toMatchObject({ kind: 'sheet', state: 'held', body: { text: 'hel' } })
		expect(rest).toEqual({ user: { name: 'Arthur', color: '#3949ab' }, motion: null })
	})
})

describe.if(!!old)('the real 0.8.0 beside this version (OXIDIAN_080)', () => {
	let before: SheetCode
	let structure: { insertLines(s: Spreadsheet, sheetId: string, axis: string, at: number, count: number): Spreadsheet }
	beforeAll(async () => {
		before = await loadSheetCode(old)
		structure = await import(join(old!, 'features', 'sheets', 'structure'))
	})
	afterAll(() => before?.remove())

	for (const first of ['0.8.0', 'this version'] as const) {
		test(`${first} opening the note first: typing, committing and inserting rows go on for both, and nothing is thrown`, async () => {
			const errors: unknown[] = []
			const report = console.error
			console.error = (...what) => void errors.push(what)
			try {
				net = new SheetDevices()
				const one = await net.join(first === '0.8.0' ? before : now, 'One', text)
				const two = await net.join(first === '0.8.0' ? now : before, 'Two', text)
				const [older, newer] = first === '0.8.0' ? [one, two] : [two, one]
				expect(['typing' in older.presence, 'typing' in newer.presence]).toEqual([false, true])

				newer.start('C4', 'h')
				for (const typed of ['he', 'hel', 'hell', 'hello']) {
					await net.run(80)
					newer.type(typed)
				}
				await net.run(300)
				expect(places(older)).toEqual([`${newer.name} r3 c2 typing`])
				expect(older.note).toBe(newer.note)
				expect(older.note).not.toContain('hello')

				older.start('C2', 'x')
				older.type('xyz')
				await net.run(400)
				expect([places(newer), newer.typing]).toEqual([[`${older.name} r1 c2 typing`], []])
				older.session.commitEdit(null)
				await net.run(200)
				expect(newer.input('C2')).toBe('xyz')

				older.apply((s) => structure.insertLines(s, 's1', 'row', 1, 1))
				await net.run(400)
				expect([newer.input('A5'), newer.session.editing?.row]).toEqual(['cap', 4])
				newer.type('hello!')
				await net.run(200)
				expect(places(older)).toEqual([`${newer.name} r4 c2 typing`])
				newer.session.commitEdit('enter')
				await net.run(400)
				expect([older.input('C5'), older.note === newer.note, places(older)]).toEqual(['hello!', true, [`${newer.name} r5 c2`]])
				newer.close()
				await net.run(300)
				expect(places(older)).toEqual([`${newer.name} nowhere`])
			} finally {
				console.error = report
			}
			expect(errors).toEqual([])
		})
	}

	test('three together, one of them 0.8.0 changing rows: the text stays on its record at the third', async () => {
		net = new SheetDevices()
		const arthur = await net.join(now, 'Arthur', text)
		const basia = await net.join(now, 'Basia', text)
		const older = await net.join(before, 'Cleo', text)
		const wrong: string[] = []
		const check = () => {
			for (const { row, text } of basia.presence.typing) if (basia.input(`A${row + 1}`) !== 'cap') wrong.push(`${text} in row ${row + 1}`)
		}
		arthur.start('C4', 'h')
		await net.run(300, check)
		net.hold(arthur, 'presence')
		older.apply((s) => structure.insertLines(s, 's1', 'row', 1, 1))
		await net.run(400, check)
		expect(basia.typing).toEqual(['C5 h'])
		await net.release()
		arthur.type('he')
		await net.run(400, check)
		expect([wrong, basia.typing]).toEqual([[], ['C5 he']])
	})
})
