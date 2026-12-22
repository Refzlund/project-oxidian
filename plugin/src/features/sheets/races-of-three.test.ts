import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { compileRunes } from '../../testing/rune-modules'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'
import { parseCell } from './address'
import { setInput } from './edit'
import { setEmphasis } from './emphasis'
import { spreadsheetWith } from './engine/workbook-fixture'
import { cellLine, readSheetNote, sheetBlock } from './format'
import type { Spreadsheet } from './model'
import type { SheetSession as Session } from './session.svelte'
import { deleteLines, insertLines } from './structure'

/*
	──────────────────────────────
	  Races another repair broke
	──────────────────────────────
	Five things that hold when changes of rows or columns race, each broken once by a repair of another race (review 1 of the
	three-device lane, 2026-12-21, never released), silently, with every test of that repair green. Two or three people, each
	with a real view, a real session and a real live connection to one server; whatever they made at the same moment arrives
	in an order the test says.

	→ KEY: every cell of every screen is counted (`wrongIn`): a value there twice, beside no name, or gone is a fault, and so
	  is a screen that says something else than the note's text. The faults here passed checks that looked records up by name.
	→ NOTE: waits of a second or more end by hand (`waitsEnd`), once everything has arrived.
*/

const { Awareness } = await import('y-protocols/awareness')
const Y = await import('yjs')
const { LiveText } = await import('@oxidian/sync-client')

/** Every notice shown, in order, whoever's it is. */
const notices: string[] = []

/** What Obsidian's `TextFileView` does that a view bound live relies on. */
class TextFileViewStandIn {
	app: unknown
	file: unknown = null
	data: string | null = ''
	contentEl = { addClass() {}, empty() {} }
	scope: unknown = null
	constructor(leaf: { app: unknown }) {
		this.app = leaf.app
	}
	registerEvent() {}
	register() {}
	requestSave() {}
	onPaneMenu() {}
	clear() {}
	setEphemeralState() {}
	async save() {}
	async onUnloadFile() {}
}
/** An element a notice puts its Copy button in: takes anything, does nothing. */
const element = { classList: { add() {} }, addEventListener() {}, insertBefore() {}, ownerDocument: { createElement: () => ({ addEventListener() {} }) } }

const runes = await compileRunes(import.meta.dir, ['session', 'markdown-cells'])
const { SheetSession } = await runes.load<{ SheetSession: typeof Session }>('session')
mock.module('obsidian', () => ({
	...obsidianStandIns,
	TextFileView: TextFileViewStandIn,
	Component: class {},
	Scope: class {
		register() {}
		unregister() {}
		handleKey() {}
	},
	Notice: class {
		containerEl = element
		messageEl = element
		constructor(message: string) {
			notices.push(message)
		}
		hide() {}
	},
	MarkdownRenderer: {},
	debounce: (fn: () => void) => Object.assign(() => fn(), { cancel() {}, run() {} })
}))
mock.module('./mount', () => ({ mountSheet: () => () => {}, mountSheetTable: () => () => {} }))
mock.module('./session.svelte', () => ({ SheetSession, registerShortcuts: () => {} }))
mock.module('./formula-bar.svelte', () => ({ formulaBarOf: () => ({ shown: true, toggle() {} }) }))
const { SheetView } = await import('./view')

/** Waits of a second or more, not over yet, in the order they were set. */
const waits: { end: () => void }[] = []
const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, random: Math.random }
beforeAll(() => {
	globalThis.setTimeout = ((act: () => void, ms = 0, ...rest: unknown[]) => {
		if (ms < 1000) return real.setTimeout(act, ms, ...rest)
		const wait = { end: act }
		waits.push(wait)
		return wait
	}) as never
	globalThis.clearTimeout = ((wait: never) => {
		const at = waits.indexOf(wait)
		if (at === -1) real.clearTimeout(wait)
		else waits.splice(at, 1)
	}) as never
})
afterAll(() => {
	Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout })
	Math.random = real.random
	runes.remove()
})

/** Chance from `seed` on: the same for the same seed, in every run. */
function chanceFrom(seed: number): () => number {
	let state = seed
	return () => {
		state = (state * 1664525 + 1013904223) % 2 ** 32
		return state / 2 ** 32
	}
}

/** Lets what a step set off finish: a binding sends after the current task. */
const settle = async () => {
	for (let i = 0; i < 4; i++) await new Promise((resolve) => setImmediate(resolve))
}

/** One person: their view and session, bound live to their own copy of the note. */
class Person {
	readonly doc = new Y.Doc()
	readonly session: Session
	/** What they made that the server hasn't yet, and what the server has for them. */
	sent: Uint8Array[] = []
	waiting: Uint8Array[] = []
	online = true
	private readonly view: InstanceType<typeof SheetView>
	private readonly live: InstanceType<typeof LiveText>
	private readonly file = { path: 'Note.md', basename: 'Note', extension: 'md' }

	/** @param client - their document's Yjs id: of two lines put in one place at the same moment, the lower's stands first */
	constructor(start: Uint8Array, client: number) {
		Y.applyUpdate(this.doc, start)
		this.doc.clientID = client
		this.doc.on('update', (update: Uint8Array, origin: unknown) => void (origin === 'net' || this.sent.push(update)))
		const stored = new Map<string, unknown>([['oxidian-sheet-values-notice', true]])
		const on = () => ({ off() {} })
		const app = { vault: { read: async () => this.text, modify: async () => {} }, metadataCache: { on, getFileCache: () => null }, workspace: { on, trigger() {} }, scope: {}, loadLocalStorage: (key: string) => stored.get(key) ?? null, saveLocalStorage: (key: string, value: unknown) => void stored.set(key, value) }
		const plugin = { app, settings: { data: { wysiwyg: { formatBarHover: true, formatBarActive: true } }, onChange: () => () => {} } }
		this.view = new SheetView({ app } as never, plugin as never, {} as never, { openAsMarkdown() {} })
		this.view.file = this.file as never
		this.view.setViewData((this.view.data = this.text), true)
		this.session = this.view.session as never
		const awareness = new Awareness(this.doc)
		clearInterval((awareness as unknown as { _checkInterval: never })._checkInterval)
		const text = this.doc.getText('content')
		const note = { fileId: 'f1', doc: this.doc, text, segments: () => [text], keys: () => ['f1'], onLayout() {}, awareness, level: 'edit' as const, onClosed() {}, close() {} }
		this.view.liveAttach({ changed: () => this.live.changed(), awareness, readOnly: false, fileId: 'f1' } as never)
		this.live = new LiveText(note as never, { text: () => this.view.liveText(), incoming: (t, arrived) => this.view.liveIncoming(t, arrived), sent: (t) => this.view.liveSent(t), valid: () => true, ops: () => this.view.liveOps(), held: () => this.view.liveHeld(), momentary: (op) => this.view.liveMomentary(op) })
	}

	/** The note's text as this person has it. */
	get text(): string {
		return this.doc.getText('content').toString()
	}

	/** Makes a change; `rank` decides between racing changes of rows or columns: the lowest wins. */
	async does(change: (spreadsheet: Spreadsheet) => Spreadsheet, rank = 0.5): Promise<void> {
		const chance = Math.random
		Math.random = () => rank
		this.session.apply(change)
		await settle()
		Math.random = chance
	}

	/** Types `input` in the cell under column `col` beside the record `name`, where it stands on their screen now. */
	async types(name: string, col: string, input: string): Promise<void> {
		const { row } = parseCell(this.session.spreadsheet.cells.find((cell) => cell.input === name)!.cell)!
		await this.does((s) => setInput(s, 's1', { row, col: parseCell(`${col}1`)!.col }, input))
	}

	/** Makes what stands under column `col` beside `name` bold, or not. */
	async bolds(name: string, col: string, bold: boolean): Promise<void> {
		const { row } = parseCell(this.session.spreadsheet.cells.find((cell) => cell.input === name)!.cell)!
		const at = { row, col: parseCell(`${col}1`)!.col }
		await this.does((s) => setEmphasis(s, 's1', [{ start: at, end: at }], 'bold', bold))
	}

	/** Takes in what the server has for them, all at once or one change at a time. */
	async receives(one = false): Promise<void> {
		const updates = this.waiting.splice(0, one ? 1 : Infinity)
		if (updates.length) Y.applyUpdate(this.doc, Y.mergeUpdates(updates), 'net')
		await settle()
	}

	/** Closes the note as sync lets it go: once the view waits for nothing, its last changes sent. */
	async closes(): Promise<void> {
		void this.view.onUnloadFile(this.file as never)
		while (this.view.liveSettling()) {
			waits.shift()?.end()
			await settle()
		}
		this.view.liveLeaving()
		this.live.sync()
		this.live.close()
		this.view.liveAttach(null as never)
	}

	/** Whether their view holds back what arrived, waiting for somebody's answer. */
	get holds(): boolean {
		return this.view.liveHeld()
	}
}

/** People with one note open, and the server between them. */
class Race {
	readonly people: Person[]

	/**
	 * @param clients - each person's Yjs id
	 * @param seed - what chance decides after this, a change done again after a lost race among it
	 */
	constructor(spreadsheet: Spreadsheet, clients: readonly number[], seed = 1) {
		Math.random = chanceFrom(seed)
		const start = new Y.Doc()
		start.clientID = 1
		start.getText('content').insert(0, `---\noxidian-sheet: true\n---\n${sheetBlock(spreadsheet)}\n`)
		const first = Y.encodeStateAsUpdate(start)
		this.people = clients.map((client) => new Person(first, client))
		notices.length = 0
	}

	/** What `from` made reaches the server, which has it for everybody else. */
	sends(from: Person): void {
		const updates = from.sent.splice(0)
		for (const to of this.people) if (to !== from) to.waiting.push(...updates)
	}

	/** Everything arrives with everybody online, one person after another, until nobody has anything left. */
	async arrives(): Promise<void> {
		const online = this.people.filter((person) => person.online)
		for (let round = 0; round < 60 && online.some((person) => person.sent.length || person.waiting.length); round++) {
			for (const person of online) this.sends(person)
			for (const person of online) await person.receives()
		}
	}

	/** Everything arrives, and every wait runs out. */
	async ends(): Promise<void> {
		await this.arrives()
		while (waits.length) {
			waits.shift()!.end()
			await settle()
			await this.arrives()
		}
	}
}

/** What stands beside each name, by column letter. */
type Records = Record<string, Record<string, string>>
/** Six records: `name1` to `name6` in column A, each with its value `v1` to `v6` in B. */
const six = (): Records => Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`name${n}`, { B: `v${n}` }]))
/** A spreadsheet of `records`, from the first row down. */
const sheetOf = (records: Records) => spreadsheetWith(Object.fromEntries(Object.entries(records).flatMap(([name, cells], row) => [[`A${row + 1}`, name], ...Object.entries(cells).map(([col, input]) => [`${col}${row + 1}`, input])])))
/** A spreadsheet's cells, a line each. */
const linesOf = (spreadsheet: Spreadsheet) => spreadsheet.cells.flatMap((cell) => cellLine(cell) ?? []).sort()

/** Everything on anybody's screen that isn't as `wanted`, every cell counted; and devices that differ. */
function wrongIn(people: readonly Person[], wanted: Records): string[] {
	const wrong: string[] = []
	for (const [i, person] of people.entries()) {
		const who = `person ${i + 1}`
		const { spreadsheet } = person.session
		if (person.text !== people[0].text) wrong.push(`${who} has another text than person 1`)
		if (linesOf(spreadsheet).join('\n') !== linesOf(readSheetNote(person.text).spreadsheet).join('\n')) wrong.push(`${who}'s screen says something else than the text`)
		const rows = new Map<number, Record<string, string>>()
		for (const { cell, input } of spreadsheet.cells) if (input) rows.set(parseCell(cell)!.row, { ...rows.get(parseCell(cell)!.row), [cell.replace(/\d+$/, '')]: input })
		const found = [...rows].sort(([a], [b]) => a - b).map(([, { A, ...rest }]) => `${A ?? 'no name'}: ${JSON.stringify(rest)}`)
		const left = Object.entries(wanted).map(([name, cells]) => `${name}: ${JSON.stringify(cells)}`)
		for (const row of found) {
			const at = left.indexOf(row)
			if (at === -1) wrong.push(`${who} sees ${row}`)
			else left.splice(at, 1)
		}
		for (const row of left) wrong.push(`${who} doesn't see ${row}`)
	}
	return wrong
}

/** Inserts a row above everything. */
const rowOnTop = (s: Spreadsheet) => insertLines(s, 's1', 'row', 0, 1)
/** Deletes the row `name` is in. */
const without = (name: string) => (s: Spreadsheet) => deleteLines(s, 's1', 'row', parseCell(s.cells.find((cell) => cell.input === name)!.cell)!.row, 1)
/** Records without one of them. */
const but = (records: Records, name: string): Records => Object.fromEntries(Object.entries(records).filter(([key]) => key !== name))

/** Each order of the Yjs ids, for as many people. */
const pairs = [[2, 9], [9, 2]]
const threes = [[2, 5, 9], [2, 9, 5], [5, 2, 9], [5, 9, 2], [9, 2, 5], [9, 5, 2]]
/** Who wins the race of two changes of rows: the first person's rank, and the other's. */
const winners = [['his wins', 0.1, 0.9], ['the other wins', 0.9, 0.1]] as const
/** Each screen's faults the same: what `wrongIn` says of everybody where all see `faults`. */
const everybody = (count: number, faults: readonly string[]) => Array.from({ length: count }, (_, i) => faults.map((fault) => `person ${i + 1} ${fault}`)).flat()

describe('a change that races one whose author has closed the note since', () => {
	const cases = threes.flatMap((clients) => winners.map((winner) => ({ clients, wins: winner[0], his: winner[1], theirs: winner[2] })))

	test.each(cases)('Arthur put a row on top, everybody online has it, and closed the note; Carl, offline since before, deletes a row: ids $clients, $wins', async ({ clients, his, theirs, wins }) => {
		const race = new Race(sheetOf(six()), clients)
		const [arthur, basia, carl] = race.people
		carl.online = false
		await carl.does(without('name3'), theirs)
		await arthur.does(rowOnTop, his)
		await race.arrives()
		await arthur.closes()
		race.sends(arthur)
		race.people.splice(0, 1)
		carl.online = true
		await race.ends()

		const wrong = wrongIn([basia, carl], but(six(), 'name3'))
		if (wins === 'his wins') return void expect(wrong).toEqual([])
		// (A known limit, in 0.8.0 too: there is nobody left to do Arthur's change again after Carl's. With Arthur's id the lower
		// than Carl's, Carl's row is back; with the higher, name2 is gone and the two last rows stand twice. Unsaid.)
		const known = clients[0] < clients[2] ? ['sees name3: {"B":"v3"}'] : ['sees name5: {"B":"v5"}', 'sees name6: {"B":"v6"}', 'doesn\'t see name2: {"B":"v2"}']
		expect(wrong).toEqual(everybody(2, known))
	})
})

describe('a change of rows or columns that races something else than an edit of a few cells', () => {
	/** Six records, a widened column, a chart and a named range. */
	const start = (): Spreadsheet => {
		const s = sheetOf(six())
		const chart = { chart: 'c1', sheet: 's1', name: 'Spending', anchor: { cell: 'D5', dx: 0, dy: 0, width: 300, height: 200 }, definition: { type: 'bar', data: 'A1:B6' } }
		return { ...s, sheets: s.sheets.map((one) => ({ ...one, cols: { '1': 180 } })), charts: [chart as never], names: [{ name: 'Totals', range: "'Sheet 1'!B4:B6" }] }
	}
	/** What Basia does, and what says that it stands. */
	const hers: { does: string; change: (s: Spreadsheet) => Spreadsheet; stands: (s: Spreadsheet) => boolean }[] = [
		{ does: 'renames the tab', change: (s) => ({ ...s, sheets: s.sheets.map((one) => ({ ...one, name: 'Budget 2027' })) }), stands: (s) => s.sheets[0].name === 'Budget 2027' },
		{ does: 'widens a column', change: (s) => ({ ...s, sheets: s.sheets.map((one) => ({ ...one, cols: { ...one.cols, '0': 333 } })) }), stands: (s) => s.sheets[0].cols?.['0'] === 333 },
		{ does: 'freezes the header', change: (s) => ({ ...s, sheets: s.sheets.map((one) => ({ ...one, frozenRows: 1 })) }), stands: (s) => s.sheets[0].frozenRows === 1 },
		{ does: 'titles the chart', change: (s) => ({ ...s, charts: s.charts.map((one) => ({ ...one, definition: { ...one.definition, title: 'Mine' } as never })) }), stands: (s) => JSON.stringify(s.charts).includes('Mine') },
		{ does: 'widens the named range', change: (s) => ({ ...s, names: s.names.map((one) => ({ ...one, range: "'Sheet 1'!B1:B6" })) }), stands: (s) => /![BC][12]:/.test(s.names[0].range) }
	]
	const his: { racing: string; change: (s: Spreadsheet) => Spreadsheet }[] = [
		{ racing: 'inserts a column', change: (s) => insertLines(s, 's1', 'col', 1, 1) },
		{ racing: 'deletes a row', change: without('name3') },
		{ racing: 'inserts a row', change: rowOnTop }
	]

	test.each(pairs.flatMap((clients) => hers.flatMap((one) => his.map((other) => ({ ...one, clients, racing: other.racing, racer: other.change })))))('Basia $does while Arthur $racing: hers stands on both screens, ids $clients', async ({ clients, does, change, stands, racing, racer }) => {
		const race = new Race(start(), clients)
		const [arthur, basia] = race.people
		await basia.does(change)
		await arthur.does(racer)
		await race.ends()
		const screens = race.people.map(({ session: { spreadsheet: s } }) => JSON.stringify([s.sheets, s.charts, s.names]))
		expect(screens[1]).toBe(screens[0])
		// (A known limit, in 0.8.0 too: Arthur's change moves the chart, whose line is one; with his id the lower, his is read.)
		const lost = does === 'titles the chart' && racing !== 'inserts a row' && clients[0] < clients[1]
		expect(race.people.map(({ session }) => stands(session.spreadsheet))).toEqual([!lost, !lost])
	})

	/** `rows` records, each with ten cells: `<what><row>-<col>`. */
	const wide = (rows: number, what: string) => (s: Spreadsheet) => {
		let next = s
		for (let row = 0; row < rows; row++) for (let col = 1; col <= 10; col++) next = setInput(next, 's1', { row, col }, `${what}${row}-${col}`)
		return next
	}
	const names = (rows: number) => spreadsheetWith(Object.fromEntries(Array.from({ length: rows }, (_, row) => [`A${row + 1}`, `name${row}`])))
	/** How many cells of each person's screen begin with `what`. */
	const count = (race: Race, what: string) => race.people.map(({ session }) => session.spreadsheet.cells.filter((cell) => cell.input?.startsWith(what)).length)

	// (More than a device follows cell by cell, `maxChanged`: a paste over the whole table.)
	test.each(pairs.flatMap((clients) => [true, false].map((types) => ({ clients, types }))))('300 cells pasted over a table while a row is deleted: none is lost, no old value is back, ids $clients, he types meanwhile: $types', async ({ clients, types }) => {
		const race = new Race(wide(30, 'old')(names(30)), clients)
		const [arthur, basia] = race.people
		await basia.does(wide(30, 'new'))
		await arthur.does(without('name1'))
		if (types) await arthur.types('name9', 'M', 'typed')
		await race.ends()
		expect([count(race, 'new'), count(race, 'old')]).toEqual([[300, 300], [0, 0]])
		if (types) expect(count(race, 'typed')).toEqual([1, 1])
	})

	// (More edits than a device follows, `maxEdits`.)
	test.each(pairs.map((clients) => ({ clients })))('250 cells typed offline while a row is deleted: the row\'s ten are told lost, every other stands, ids $clients', async ({ clients }) => {
		const race = new Race(wide(25, 'old')(names(25)), clients)
		const [arthur, basia] = race.people
		for (let row = 0; row < 25; row++) for (let col = 1; col <= 10; col++) await basia.does((s) => setInput(s, 's1', { row, col }, `new${row}-${col}`))
		await arthur.does(without('name1'))
		await race.ends()
		expect([count(race, 'new'), count(race, 'old')]).toEqual([[240, 240], [0, 0]])
		expect(notices.filter((notice) => notice.includes("wasn't saved: new"))).toHaveLength(10)
	})
})

describe('something taken away on purpose, by somebody who had seen it, before their change of rows lost or won a race', () => {
	const ways = [
		{ way: 'clears it', before: null, after: '' },
		{ way: 'puts the old value back', before: 'old', after: 'old' },
		{ way: 'types another value', before: null, after: 'other' }
	]

	test.each(pairs.flatMap((clients) => ways.flatMap((one) => winners.map(([wins, his, theirs]) => ({ ...one, clients, wins, his, theirs })))))('Arthur puts a row on top and $way; Basia, whose text it was, deletes a row: it stays so, ids $clients, $wins', async ({ clients, before, after, his, theirs }) => {
		const start = six()
		if (before) start.name5.C = before
		const race = new Race(sheetOf(start), clients)
		const [arthur, basia] = race.people
		await basia.types('name5', 'C', 'call the bank')
		await race.arrives()
		await arthur.does(rowOnTop, his)
		await arthur.types('name5', 'C', after)
		await basia.does(without('name3'), theirs)
		await race.ends()
		const wanted = but(six(), 'name3')
		if (after) wanted.name5.C = after
		expect(wrongIn(race.people, wanted)).toEqual([])
		expect(notices).toEqual([])
	})

	test.each(threes.flatMap((clients) => (['takes it off', 'types another value', 'clears the cell'] as const).map((way) => ({ clients, way }))))('Basia makes a value bold and Arthur, who has that, $way; Carl, who hasn\'t, changes the rows: ids $clients', async ({ clients, way }) => {
		const race = new Race(sheetOf(six()), clients)
		const [arthur, basia, carl] = race.people
		await basia.bolds('name5', 'B', true)
		race.sends(basia)
		await arthur.receives()
		if (way === 'takes it off') await arthur.bolds('name5', 'B', false)
		else await arthur.types('name5', 'B', way === 'clears the cell' ? '' : 'new')
		await carl.does(without('name3'))
		await carl.does(rowOnTop)
		race.sends(arthur)
		race.sends(carl)
		await basia.receives()
		await race.ends()
		const wanted = but(six(), 'name3')
		// (A known limit, in 0.8.0 too: a cell cleared leaves no line to move with its row, so v5 is back, without the bold.)
		wanted.name5.B = way === 'types another value' ? 'new' : 'v5'
		expect(wrongIn(race.people, wanted)).toEqual([])
	})
})

describe('a value of a third person, whose record two racing changes of rows both move', () => {
	/*
		0.8.0 gets few of these orders right (a known fault; its repair, `fix/sheets-three-device-race`, isn't released): three people change the sheet before anybody has anything of
		the others', and rows done again on one device leave copies of lines on another. What must not get worse is counted here,
		over the same 60 orders.
	*/
	/** How the 60 orders end in 0.8.0. */
	const in080 = { right: 3, 'v5 there twice': 27, 'a value beside no name': 6, 'another value gone': 39 }

	test('60 orders of a row put on top, a row deleted and a value made bold: no more wrong than in 0.8.0', async () => {
		const ends = { right: 0, 'v5 there twice': 0, 'a value beside no name': 0, 'another value gone': 0, 'the devices differ': 0 }
		for (const clients of threes) for (let seed = 0; seed < 10; seed++) {
			const race = new Race(sheetOf(six()), clients, seed * 7919 + 13)
			const chance = chanceFrom(seed * 104729 + 7)
			const [arthur, basia, carl] = race.people
			await arthur.does(rowOnTop, chance())
			await basia.bolds('name5', 'B', true)
			await carl.does(without('name3'), chance())
			while (race.people.some((person) => person.sent.length || person.waiting.length)) {
				const moves = race.people.flatMap((person) => [...(person.sent.length ? [() => race.sends(person)] : []), ...(person.waiting.length ? [() => person.receives(chance() < 0.5)] : [])])
				await moves[Math.floor(chance() * moves.length)]()
				await settle()
			}
			await race.ends()

			const wanted = but(six(), 'name3')
			wanted.name5.B = '**v5**'
			const wrong = wrongIn(race.people, wanted)
			const { cells } = arthur.session.spreadsheet
			const inputs = cells.flatMap(({ input }) => input ?? [])
			if (!wrong.length) ends.right++
			if (inputs.filter((input) => input === 'v5' || input === '**v5**').length > 1) ends['v5 there twice']++
			if (wrong.some((fault) => fault.includes('no name'))) ends['a value beside no name']++
			if (['v1', 'v2', 'v4', 'v6'].some((value) => !inputs.includes(value))) ends['another value gone']++
			if (wrong.some((fault) => /another text|says something else/.test(fault))) ends['the devices differ']++
		}
		expect(ends['the devices differ']).toBe(0)
		expect(ends.right).toBeGreaterThanOrEqual(in080.right)
		for (const fault of ['v5 there twice', 'a value beside no name', 'another value gone'] as const) expect([fault, ends[fault] <= in080[fault]]).toEqual([fault, true])
	})
})

describe('a third person, while two others settle a race that has a second change in it', () => {
	test.each(threes.map((clients) => ({ clients })))('she waits for nobody once everything has arrived, and what she types stays beside its record: ids $clients', async ({ clients }) => {
		const race = new Race(sheetOf(six()), clients)
		const [arthur, basia, carl] = race.people
		// Carl's deletion beats Arthur's row on top. Before Arthur's answer Carl puts a row on top too, which loses to Arthur's done again.
		await arthur.does(rowOnTop, 0.9)
		await carl.does(without('name3'), 0.5)
		race.sends(arthur)
		await carl.receives()
		await carl.does(rowOnTop, 0.4)
		race.sends(carl)
		Math.random = () => 0.3
		await arthur.receives()
		race.sends(arthur)
		Math.random = () => 0.6
		await carl.receives()
		race.sends(carl)
		await arthur.receives()
		while (basia.waiting.length) await basia.receives(true)
		expect(basia.holds).toBe(false)

		await basia.types('name5', 'C', 'X')
		await race.ends()
		const wanted = but(six(), 'name3')
		wanted.name5.C = 'X'
		// (A known limit, in 0.8.0 too: the last record stands twice, unsaid.)
		expect(wrongIn(race.people, wanted)).toEqual(everybody(3, ['sees name6: {"B":"v6"}']))
	})
})
