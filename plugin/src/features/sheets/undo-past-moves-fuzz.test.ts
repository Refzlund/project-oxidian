import { afterAll, beforeAll, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { columnName, formatCell, parseCell } from './address'
import { withoutThread, withThreadOn } from './comment-cells'
import { mergeCells, setFrozen, setHidden, setInput, setSizes } from './edit'
import { fillRange } from './fill'
import { parseSheet, serializeSheet } from './format'
import type { Spreadsheet } from './model'
import { moveCells } from './move'
import { replayOp } from './op-replay'
import { duplicateRows, removeDuplicateRows } from './remove-duplicates'
import type { SheetSession as Session } from './session.svelte'
import { lineOpBetween, type LineOp } from './sheet-ops'
import { sortRange } from './sort'
import { deleteLines, insertLines, moveLines } from './structure'
import { renameSheetTo, setSheetColor } from './tabs'

/*
	──────────────────────────────
	  Undo among others' changes of rows and columns, at random
	──────────────────────────────
	Two or three people take turns on one table of tagged records under headers: each types, pastes, cuts, sorts, removes
	duplicates, moves, inserts and deletes rows and columns, now and then resizes, merges or renames the tab, and undoes and
	redoes its own steps; in one kind of run each also fills, puts comments on cells and takes them off, and leaves a cell
	open, typed in, while the others go on. Every action reaches the others before the next, live (its change of rows and
	columns named) or at rest (as text alone); in two kinds now and then several at once, some made and undone before they
	arrive. At the end each undoes all it still can.

	What must hold, read from the records, from what was done and from the cells before and after it, never from the code
	under test (`undo-past-moves.ts`, `SheetSession.#keepHistory`, `#travel`):
	- an undo or redo that isn't made changes nothing and says why, and what it says changed elsewhere since did;
	- a history ends only for a tab renamed or cells merged elsewhere, exactly when its person is told so;
	- no undo or redo is made past an arrival 0.8.0 ended the history at, and none is said to be held back by one that
	  0.8.0 didn't end it at (`endedIn080`);
	- a value stands under its record and header, whoever moved them, or is gone by its own typist's undo (I3), and a sort
	  or move undone or redone puts its records in the order that step had them in;
	- an undo or redo of cells gives back what its step changed, each beside the record and header it was at, and changes
	  nothing else; what someone else changed since stays, and it says so. One of rows or columns changes no value
	  (`givesBack`). Comments the same, each where it was, and one taken off by someone else stays off;
	- an undo or redo of what isn't rows or columns gives back of everything besides cells (`partsOf`) what its step
	  changed, as it was before that, and leaves the rest as it is;
	- text left open while others' changes arrive is saved beside the record and header it was typed for, or told not saved;
	- no record or header is ever there twice, and every device shows the same;
	- once everyone undid all they could, only what steps still held back, or that left a history, made is left.

	→ NOTE: trimmed from the prototype's fuzz of the history rebase (`sweep-out/history-rebase`, `zz-hr-fuzz2.test.ts`). Left
	  out: a column inserted at the table's right edge while a sort can be undone (O-hr-sort-edge-column, filed), and the
	  values of a record or column deleted and brought back.
*/

let runes: CompiledRunes
let SheetSession: typeof Session

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['session', 'markdown-cells'])
	SheetSession = (await runes.load<{ SheetSession: typeof Session }>('session')).SheetSession
})

afterAll(() => runes.remove())

/** One of a person's steps, as the test models their history. */
interface Step {
	/** Typing: its key (`record/header`) and value, or the tag or header it gave a new line. */
	key?: string
	value?: string
	/** Another kind of step, for the log. */
	what?: string
	/** A sort's or move's records, in row order just before it and just after it. */
	order?: { before: string[]; after: string[] }
	/** The records and headers it deleted: they stay away if it leaves the history. */
	deleted?: string[]
	/** What was done elsewhere since it was last made or undone, as a refusal may say it (`claimsOf`). */
	since: Set<string>
	/** 0.8.0 would have ended the history since it was made (`endedIn080`): it is never gone to. */
	lost?: boolean
	/** What going to it gives back, by key (`keyed`), for a step of cells; absent: it changes rows or columns. */
	back?: Map<string, string>
	/** The keys someone else changed since it was last made or undone. */
	others: Set<string>
	/** What going to it gives back of what there is besides cells (`partsOf`), for one that changes no rows or columns. */
	parts?: Map<string, string>
}

/** One person's device, and their history as the test models it. */
interface Device {
	session: Session
	text: string
	notices: string[]
	steps: Step[]
	undone: Step[]
	/** The sheet as it was once its last change was made or taken in. */
	seen: Spreadsheet
	/** The cell it types in, by key, and what. */
	open?: { key: string; value: string }
}

/** What one action did, as it reaches the others: its changes of rows and columns. */
interface Done {
	ops: LineOp[]
}

/**
 * @description Whether 0.8.0 ended the undo history as `after` arrived over `before`: its own condition, word for word
 * (`arrivedCells` at 71b8964a, whose `serializeSheet` is today's).
 */
const endedIn080 = (before: Spreadsheet, after: Spreadsheet) => serializeSheet({ ...before, cells: [] }) !== serializeSheet({ ...after, cells: [] })

/**
 * How often each action is drawn: people at work on a table, or everything at once; or (`settings`) on a table with a
 * named range, a height and a width of their own and a hidden row, which its rows and columns take along.
 */
const mixes = {
	wide: { type: 14, open: 9, paste: 3, cut: 7, fill: 7, comment: 6, uncomment: 5, sort: 6, dedupe: 4, move: 5, insert: 6, delete: 5, colInsert: 1, colDelete: 1, colMove: 1, beyond: 1, undo: 22, redo: 8 },
	settings: { type: 24, paste: 3, cut: 3, sort: 5, dedupe: 1, move: 4, insert: 5, delete: 7, colInsert: 1, colDelete: 2, colMove: 1, beyond: 8, undo: 26, redo: 10 },
	ordinary: { type: 62, paste: 6, cut: 3, sort: 4, dedupe: 1, move: 2, insert: 4, delete: 3, colInsert: 1, colDelete: 0.5, colMove: 0.5, beyond: 1, undo: 10, redo: 4 },
	mixed: { type: 18, paste: 4, cut: 5, sort: 9, dedupe: 5, move: 8, insert: 9, delete: 6, colInsert: 4, colDelete: 3, colMove: 2, beyond: 2, undo: 23, redo: 7 }
}

const startTags = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6']
const startHeads = ['tag', 'h1', 'h2', 'h3']
/** The values there from the start, by key. */
const startValues = new Map(startTags.flatMap((tag, i): [string, string][] => [[`${tag}/h1`, String((i * 7) % 5)], [`${tag}/h2`, `c${i}`]]))
const startText = serializeSheet(
	parseSheet(
		[
			'{"type":"oxidian-sheet","version":1}',
			'{"sheet":"s1","name":"Sheet 1","order":0}',
			...startHeads.map((head, col) => JSON.stringify({ sheet: 's1', cell: `${columnName(col)}1`, input: head })),
			...startTags.flatMap((tag, i) => ['tag', 'h1', 'h2'].map((head, col) => JSON.stringify({ sheet: 's1', cell: `${columnName(col)}${i + 2}`, input: head === 'tag' ? tag : startValues.get(`${tag}/${head}`) })))
		].join('\n')
	)
)

/** The same table with settings its lines place (`mixes`). */
const settledText = serializeSheet(
	[(s: Spreadsheet) => setSizes(s, 's1', 'row', [6], 60), (s: Spreadsheet) => setSizes(s, 's1', 'col', [3], 90), (s: Spreadsheet) => setHidden(s, 's1', 'row', [12], true)].reduce((s, change) => change(s), {
		...parseSheet(startText),
		names: [{ name: 'Area', range: "'Sheet 1'!A1:D7" }]
	})
)
/** How often, in a kind of run, several actions go before any reaches the others, and one of them is undone at once. */
const together: Partial<Record<keyof typeof mixes, [several: number, undone: number]>> = { wide: [0.25, 0.2], settings: [0.35, 0.4] }

/** Numbers from 0 to 1, the same ones for the same seed. */
function randomFrom(seed: number): () => number {
	let state = seed >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = Math.imul(state ^ (state >>> 15), state | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

/** The inputs of the sheet, by address. */
const inputsOf = (s: Spreadsheet) => new Map(s.cells.filter((cell) => cell.sheet === 's1' && cell.input).map((cell) => [cell.cell, cell.input!]))

/** The table as it stands: the row of each tag, the column of each header, every input, and the last filled row and column. */
function layout(s: Spreadsheet) {
	const shown = inputsOf(s)
	const at = [...shown].map(([address, input]) => ({ ...parseCell(address)!, input }))
	const header = at.find(({ input, col }) => input === 'tag' && col === 0)?.row ?? -1
	const tags = at.filter(({ input, col }) => col === 0 && /^[rn]\d+$/.test(input))
	const heads = at.filter(({ input, row }) => row === header && /^[hk]\d+$/.test(input))
	return {
		shown,
		header,
		tags,
		heads,
		rowOf: new Map(tags.map(({ input, row }) => [input, row])),
		colOf: new Map(heads.map(({ input, col }) => [input, col])),
		lastRow: Math.max(...at.map(({ row }) => row)),
		lastCol: Math.max(...at.map(({ col }) => col))
	}
}

/**
 * @description What everything on the sheet says, by what it belongs to: each value by its record and header (`r1/h2`), and
 * the place of each comment (`#t1`), a record and header too, or `@` where it is on a cell of neither.
 */
function keyed(s: Spreadsheet): Map<string, string> {
	const { shown, tags, heads } = layout(s)
	const at = new Map<string, string>()
	const keys = new Map<string, string>()
	for (const { input: tag, row } of tags) for (const { input: head, col } of heads) {
		const cell = formatCell({ row, col })
		at.set(cell, `${tag}/${head}`)
		keys.set(`${tag}/${head}`, shown.get(cell) ?? '')
	}
	for (const cell of s.cells) for (const { thread } of cell.comments ?? []) keys.set(`#${thread}`, (keys.has(`#${thread}`) ? `${keys.get(`#${thread}`)} and ` : '') + (at.get(cell.cell) ?? '@'))
	return keys
}

/** Everything there is besides cells, each part as text: of each tab, and the named ranges and charts. */
function partsOf(s: Spreadsheet): Map<string, string> {
	return new Map([
		...s.sheets.flatMap((tab) => Object.entries(tab).flatMap(([part, value]): [string, string][] => (value === undefined ? [] : [[`${tab.sheet} ${part}`, JSON.stringify(value)]]))),
		...s.names.map(({ name, range }): [string, string] => [`range ${name}`, range]),
		...s.charts.map((chart): [string, string] => [`chart ${chart.chart}`, JSON.stringify(chart)])
	])
}

/** The parts (`partsOf`) that `now` has otherwise than `was`, each as `was` has it ('': not there). */
const partsBack = (was: ReadonlyMap<string, string>, now: ReadonlyMap<string, string>) =>
	new Map([...new Set([...was.keys(), ...now.keys()])].filter((part) => was.get(part) !== now.get(part)).map((part) => [part, was.get(part) ?? '']))

/** The keys that say something else in `now` than in `was`, of those both have; a comment is on every sheet, or nowhere (''). */
function changedKeys(was: ReadonlyMap<string, string>, now: ReadonlyMap<string, string>): string[] {
	return [...new Set([...was.keys(), ...now.keys()])].filter((key) => (key.startsWith('#') || (was.has(key) && now.has(key))) && (was.get(key) ?? '') !== (now.get(key) ?? ''))
}

/**
 * @description The keys someone else's change from `was` to `now` changed, as an undo takes it: by whole cells. A cell typed
 * in counts for the comments on it, and one a comment was put on or taken off for its value; and so does one that came or
 * went with its row or column, holding something.
 */
function theirKeys(was: ReadonlyMap<string, string>, now: ReadonlyMap<string, string>): Set<string> {
	const keys = new Set([...was.keys(), ...now.keys()].filter((key) => (was.get(key) ?? '') !== (now.get(key) ?? '')))
	for (const key of [...keys]) if (key.startsWith('#')) for (const sheet of [was, now]) for (const place of (sheet.get(key) ?? '').split(' and ')) if (place) keys.add(place)
	for (const sheet of [was, now]) for (const [key, place] of sheet) if (key.startsWith('#') && keys.has(place)) keys.add(key)
	return keys
}

/** The inputs of each row or column, by index, each by its place across it. */
function linesOf(inputs: ReadonlyMap<string, string>, axis: 'row' | 'column'): Map<number, Map<number, string>> {
	const lines = new Map<number, Map<number, string>>()
	for (const [address, input] of inputs) {
		const { row, col } = parseCell(address)!
		const [line, across] = axis === 'row' ? [row, col] : [col, row]
		lines.set(line, (lines.get(line) ?? new Map<number, string>()).set(across, input))
	}
	return lines
}

/**
 * @description Everything a refusal may say of what reached a device: of the changes of rows and columns, as they were
 * done; of what the lines hold, from the cells before and after.
 */
function claimsOf(before: Spreadsheet, after: Spreadsheet, done: Done): string[] {
	const claims = done.ops.map((op) => {
		const line = op.kind === 'rows' ? 'row' : op.axis === 'row' ? 'row' : 'column'
		const did = op.kind === 'move' ? 'moved' : op.kind === 'lines' ? (op.count > 0 ? 'inserted' : 'deleted') : op.order.includes(-1) ? 'removed' : 'reordered'
		return `${line}s were ${did} elsewhere since that change`
	})
	if (endedIn080(before, after)) claims.push("something besides the cells of this spreadsheet was changed elsewhere since, such as a column's width")
	for (const line of ['row', 'column'] as const) {
		const [was, now] = [linesOf(inputsOf(before), line), linesOf(inputsOf(after), line)]
		const holds = (cells: ReadonlyMap<number, string> | undefined, part: Iterable<[number, string]>) => !!cells && [...part].every(([across, input]) => cells.get(across) === input)
		const changed = (at: number) => [...was.get(at)!].filter(([across, input]) => now.get(at)?.get(across) !== input)
		const elsewhere = (at: number, part: [number, string][]) => part.length > 0 && [...now].some(([to, held]) => to !== at && holds(held, part) && !holds(was.get(to), part))
		if ([...was].some(([at, cells]) => elsewhere(at, [...cells]))) claims.push(`what one ${line} of this spreadsheet held was in another ${line} after a change made elsewhere`)
		if ([...was.keys()].some((at) => elsewhere(at, changed(at)))) claims.push(`what one ${line} of this spreadsheet held in some of its ${line === 'row' ? 'columns' : 'rows'} was in another ${line} after a change made elsewhere`)
		if ([...was].some(([at, cells]) => cells.size > 0 && changed(at).length === cells.size)) claims.push(`every cell of a ${line} of this spreadsheet was changed elsewhere`)
	}
	return claims
}

/** Runs one seed: every fault found, with the log of what was done, how much was graded, and the rows in the end. */
function run(seed: number, mix: keyof typeof mixes, people: number, live: boolean) {
	const random = randomFrom(seed)
	const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]
	const upTo = (count: number) => Math.floor(random() * Math.max(1, count))
	const log: string[] = []
	const faults: string[] = []
	const graded = { refusals: 0, travels: 0, orders: 0, lost: 0 }
	const opened = mix === 'settings' ? settledText : startText
	const fault = (text: string) => void faults.push(`${text} (after: ${log.at(-1)})`)
	let serial = 0

	/** Each key one person alone typed in, and the values of theirs that stand, latest last; null once two did or a paste or cut met it. */
	const owners = new Map<string, { by: Device; values: string[] } | null>()
	/** Records and headers deleted at some time: what an undo brings back of them isn't graded (see the section note). */
	const deleted = new Set<string>()
	/** The record each value was first in, where only one ever had it. */
	const homes = new Map([...startValues].filter(([, value]) => value.startsWith('c')).map(([key, value]) => [value, key.split('/')[0]]))
	/** What steps that left a history made (values, tags, headers), or took away: it may stay so. */
	const left = new Set<string>()
	const leaves = (step: Step) => {
		if (step.value) left.add(step.value)
		for (const line of step.deleted ?? []) left.add(line)
	}

	/** Whether `device` undid the name of a row it inserted, and not the row. */
	const unnamed = (device: Device) => /^n\d/.test(device.undone.at(-1)?.value ?? '')
	/** Whether such a row can't be named again by a redo: it stays without. */
	let unnamedLeft = false

	const devices = Array.from({ length: people }, (): Device => {
		const notices: string[] = []
		const device: Device = { text: opened, notices, session: undefined as unknown as Session, steps: [], undone: [], seen: parseSheet(opened) }
		device.session = new SheetSession({ openLink() {}, notify: (message: string) => notices.push(message) } as unknown as ConstructorParameters<typeof Session>[0], (spreadsheet) => {
			device.text = serializeSheet(spreadsheet)
		})
		device.session.load(parseSheet(opened), true)
		return device
	})

	/** Runs `act` on a device: the changes of rows and columns it made, one after another (an insertion, then its tag typed). */
	const doing = (device: Device, act: () => void): LineOp[] => {
		const ops: LineOp[] = []
		const { onChange } = device.session as unknown as { onChange: (s: Spreadsheet) => void }
		let from = device.session.spreadsheet
		;(device.session as unknown as { onChange: (s: Spreadsheet) => void }).onChange = (next) => {
			const op = lineOpBetween(from, next)
			if (op) ops.push(op)
			from = next
			onChange(next)
		}
		act()
		;(device.session as unknown as { onChange: (s: Spreadsheet) => void }).onChange = onChange
		return ops
	}

	/** What `by` did reaches everyone else: noted against their steps, and whose history ends, told. */
	const reach = (by: Device, done: Done) => {
		for (const to of devices) {
			if (to === by) continue
			const before = to.session.spreadsheet
			const { history } = to.session
			const had = history.canUndo || history.canRedo
			const told = to.notices.length
			to.session.load(parseSheet(by.text), false, { ops: live ? done.ops : [] })
			to.text = serializeSheet(to.session.spreadsheet)
			const ended = had && !history.canUndo && !history.canRedo
			const ends = to.notices.slice(told).filter((notice) => /^your (earlier changes can't be undone|undone changes can't be made again) any more:/.test(notice))
			if (ends.length !== (ended ? 1 : 0)) fault(ended ? 'a history ended unsaid' : 'an end told where nothing ended')
			// (Merged cells that moved with their rows were not changed besides: at rest that is seen only where a row shows it.)
			const differs = (from: Spreadsheet) => (['name', 'merges'] as const).some((part) => JSON.stringify(from.sheets[0][part]) !== JSON.stringify(to.session.spreadsheet.sheets[0][part]))
			const changed = had && differs(done.ops.reduce(replayOp, before))
			if (ended !== changed && (live || !ended || !differs(before))) fault('a history ended, or stood, that should not')
			const unsaved = to.open && !to.session.editing ? to.notices.slice(told).filter((notice) => notice.endsWith(`so your text wasn't saved: ${to.open!.value}`)) : []
			if (to.open && !to.session.editing) {
				if (unsaved.length !== 1) fault(`the text open at ${to.open.key} is gone, told ${unsaved.length} times`)
				to.open = undefined
			}
			if (to.notices.length > told + ends.length + unsaved.length) fault(`told as it arrived: ${to.notices.slice(told).join('; ')}`)
			const theirs = theirKeys(keyed(before), keyed(to.session.spreadsheet))
			to.seen = to.session.spreadsheet
			const claims = claimsOf(before, to.session.spreadsheet, done)
			for (const step of [...to.steps, ...to.undone]) {
				for (const claim of claims) step.since.add(claim)
				step.lost ||= endedIn080(before, to.session.spreadsheet)
				for (const key of theirs) step.others.add(key)
			}
			if (!ended) continue
			unnamedLeft ||= unnamed(to)
			for (const step of [...to.steps, ...to.undone]) leaves(step)
			to.steps = []
			to.undone = []
		}
		check()
	}

	const check = () => {
		if (new Set(devices.map((device) => device.text)).size > 1) fault('the devices differ')
		const { shown, tags, heads, rowOf, colOf, header } = layout(devices[0].session.spreadsheet)
		if (header < 0) fault('the header row is gone')
		if (rowOf.size < tags.length || colOf.size < heads.length) fault('a record or header is there twice')
		for (const [key, owner] of owners) {
			const [tag, head] = key.split('/')
			const [row, col] = [rowOf.get(tag), colOf.get(head)]
			if (!owner || row === undefined || col === undefined || deleted.has(tag) || deleted.has(head)) continue
			const wanted = owner.values.at(-1) ?? startValues.get(key) ?? ''
			const got = shown.get(formatCell({ row, col })) ?? ''
			if (got !== wanted) fault(`${key} holds ${got || 'nothing'}, not ${wanted || 'nothing'}`)
		}
		// (A row with no tag is no record's: nobody here types, pastes or cuts under a header in one. Only an inserted row whose
		// name its typist undid has none, rightly.)
		if (unnamedLeft || devices.some(unnamed)) return
		const [tagged, headed] = [new Set(rowOf.values()), new Set(colOf.values())]
		for (const [address, input] of shown) {
			const { row, col } = parseCell(address)!
			if (row <= header || !headed.has(col) || tagged.has(row)) continue
			// (At rest, a last row deleted looks cleared: what was cut from it goes back there alone, as in 0.8.0.)
			if (!live && (!homes.has(input) || deleted.has(homes.get(input)!))) continue
			fault(`${input} stands at ${address}, beside no record`)
		}
	}

	/** A step of `device`'s: its newest, with nothing left to redo. */
	const made = (device: Device, step: Omit<Step, 'since' | 'others'> = {}) => {
		unnamedLeft ||= unnamed(device)
		const { spreadsheet } = device.session
		const [was, now] = [keyed(device.seen), keyed(spreadsheet)]
		const cells = !lineOpBetween(device.seen, spreadsheet)
		device.steps.push({ ...step, since: new Set(), others: new Set(), ...(cells && { parts: partsBack(partsOf(device.seen), partsOf(spreadsheet)), back: new Map(changedKeys(was, now).map((key) => [key, was.get(key) ?? ''])) }) })
		device.seen = spreadsheet
		// (What was undone and can't be redone now stays undone.)
		device.undone = []
	}

	/** Everyone's sheet and text, and what `device` can undo and redo. */
	const stateOf = (device: Device) => JSON.stringify([devices.map(({ session, text }) => [serializeSheet(session.spreadsheet), text]), device.session.history.canUndo, device.session.history.canRedo])

	/**
	 * @description Checks what an undo or redo of `step` made of `was`, and notes what the way back is to give. A step of
	 * cells gives back what it changed but what someone else changed since, told; one of rows or columns changes no value,
	 * nor takes a comment off its cell. (Of a record or header only one side has, nothing is graded.)
	 */
	const givesBack = (device: Device, step: Step, before: Spreadsheet, told: readonly string[]) => {
		const [was, now] = [keyed(before), keyed(device.session.spreadsheet)]
		if (step.parts) {
			const [had, has] = [partsOf(before), partsOf(device.session.spreadsheet)]
			// (No one else changed a part since, or it would not have been made: `lost`.)
			const wanted = new Map([...new Map([...had, ...step.parts])].filter(([, value]) => value))
			for (const [part, value] of partsBack(wanted, has)) fault(`besides cells: ${part} should be ${value || 'none'}, is ${has.get(part) ?? 'none'}${step.parts.has(part) ? '' : ', which the step never changed'}`)
			step.parts = partsBack(had, has)
		}
		const stands = (place: string, on: ReadonlyMap<string, string>) => place === '@' || on.has(place)
		const wanted = new Map(was)
		const leaves: string[] = []
		for (const [key, value] of step.back ?? []) {
			// (A comment goes back on its cell only where nobody changed that cell since.)
			if (!step.others.has(key) && !(key.startsWith('#') && step.others.has(value))) wanted.set(key, value)
			// (→ NOTE: a known limit, as in 0.8.0 (the same ruling): his comment cut to another cell elsewhere stays there as he
			// undoes putting it on, unsaid.)
			else if ((was.has(key) || (key.startsWith('#') && value)) && (was.get(key) ?? '') !== value) leaves.push(key)
		}
		for (const key of changedKeys(wanted, now)) {
			const [should, does] = [wanted.get(key) ?? '', now.get(key) ?? '']
			// (Gone with its record, or back with it: an insertion undone, a deletion undone.)
			if (key.startsWith('#') && ((!does && !stands(should, now)) || (!should && !stands(does, was)) || should === '@' || does === '@')) continue
			// → NOTE: a known limit, as in 0.8.0 (ruling, 2026-12-22): a comment cut along to a cell someone else changed since
			//   stands on both cells once the cut is undone.
			if (step.back && does.includes(' and ')) continue
			fault(`${step.back ? 'cells' : 'lines'}: ${key} should ${key.startsWith('#') ? 'be on' : 'hold'} ${should || 'nothing'}, ${key.startsWith('#') ? 'is on' : 'holds'} ${does || 'nothing'}${step.others.has(key) ? ', changed elsewhere since' : ''}${told.length ? `; told ${told.join('; ')}` : ', untold'}`)
		}
		if (leaves.length && step.back && !told.length) fault(`left as someone else made it, untold: ${leaves.join(', ')}`)
		if (step.back) step.back = new Map(changedKeys(was, now).map((key) => [key, was.get(key) ?? '']))
		step.others = new Set()
		device.seen = device.session.spreadsheet
	}

	const travel = (device: Device, back: boolean): Done | null => {
		const list = back ? device.steps : device.undone
		const step = list.at(-1)
		if (!step) return null
		const told = device.notices.length
		const was = device.text
		const state = stateOf(device)
		const stood = device.session.spreadsheet
		const go = () => doing(device, () => (back ? device.session.undo() : device.session.redo()))
		const ops = go()
		// (Not made, said why: it stays the next one.)
		const refusal = device.notices.slice(told).find((notice) => notice.includes("wasn't made"))
		if (refusal) {
			// (As if the key had never been pressed, on every device: and pressed again, the same step says the same.)
			if (stateOf(device) !== state) fault(`not made, but changed: ${refusal}`)
			const said = device.notices.slice(told)
			if (said.length !== 1) fault(`not made, told ${said.length} notices: ${said.join('; ')}`)
			go()
			const again = device.notices.splice(told + said.length)
			if (again.join() !== said.join() || stateOf(device) !== state) fault(`not made, and pressed again: ${again.join('; ') || 'nothing said'}`)
			if (!/could end up in the wrong|could read the wrong|can't be sure where its (values|changes) belong/.test(refusal)) return null
			graded.refusals++
			if (step.lost) graded.lost++
			if (![...step.since].some((claim) => refusal.includes(claim))) fault(`untrue: ${refusal}`)
			return null
		}
		graded.travels++
		if (step.lost) fault(`${back ? 'an undo' : 'a redo'} made where 0.8.0 had ended the history`)
		step.since = new Set()
		list.pop()
		;(back ? device.undone : device.steps).push(step)
		log.push(`${devices.indexOf(device)} ${back ? 'undoes' : 'redoes'} ${step.key ?? (step.order ? 'an order' : (step.what ?? 'a step'))}`)

		// (Left as it is where someone else changed the cell since, if only by a comment on it: `givesBack` grades that.)
		if (step.key && step.others.has(step.key)) owners.set(step.key, null)
		const owner = step.key ? owners.get(step.key) : null
		if (owner && back) owner.values.pop()
		else if (owner) owner.values.push(step.value!)
		if (step.order) {
			graded.orders++
			// (Nobody else reordered them since, or it would not have been made: they stand as the step had them.)
			const { rowOf } = layout(device.session.spreadsheet)
			const wanted = step.order[back ? 'before' : 'after'].filter((tag) => rowOf.has(tag))
			const stand = [...wanted].sort((a, b) => rowOf.get(a)! - rowOf.get(b)!)
			if (stand.join() !== wanted.join()) fault(`records stand ${stand.join()}, not ${wanted.join()}`)
		}
		givesBack(device, step, stood, device.notices.slice(told))
		return { ops }
	}

	const weights = Object.entries(mixes[mix])
	const total = weights.reduce((sum, [, weight]) => sum + weight, 0)

	/** `device` writes what it left open: beside the record and header it was typed for, whatever arrived meanwhile. */
	const commit = (device: Device): Done | null => {
		const { key, value } = device.open!
		device.open = undefined
		const told = device.notices.length
		const ops = doing(device, () => device.session.commitEdit(null))
		const is = keyed(device.session.spreadsheet)
		const said = device.notices.slice(told)
		log.push(`${devices.indexOf(device)} types ${key} = ${value}, left open`)
		// (→ NOTE: a known limit, as in 0.8.0 (ruling, 2026-12-22): a column deleted that held only its title, the last one,
		// keeps an open cell of it where it was, and its text is saved beside its record under no header.)
		const headed = [...is.keys()].some((other) => other.endsWith(`/${key.split('/')[1]}`))
		if (is.has(key) ? is.get(key) !== value : headed && [...inputsOf(device.session.spreadsheet).values()].includes(value)) fault(`${value}, typed for ${key}, stands at ${[...inputsOf(device.session.spreadsheet)].find(([, input]) => input === value)?.[0] ?? 'nowhere'}${said.length ? '' : ', untold'}`)
		const owner = owners.get(key)
		if (owner === undefined) owners.set(key, { by: device, values: [value] })
		else if (owner?.by === device) owner.values.push(value)
		else owners.set(key, null)
		made(device, { key, value })
		return { ops }
	}

	/** One action of `device`; null when what was drawn can't be done now. */
	const act = (device: Device): Done | null => {
		// (It types on, or saves what it typed: nothing else is done with a cell open.)
		if (device.open) return random() < 0.4 ? commit(device) : null
		const { session } = device
		const s = session.spreadsheet
		const { shown, header, tags, heads, rowOf, colOf, lastRow, lastCol } = layout(s)
		const valueAt = (row: number, col: number) => shown.get(formatCell({ row, col })) ?? ''
		const who = devices.indexOf(device)
		let roll = random() * total
		const kind = weights.find(([, weight]) => (roll -= weight) < 0)?.[0] ?? 'undo'
		if (kind === 'undo' || kind === 'redo') return travel(device, kind === 'undo')
		if (tags.length < 2 || heads.length < 2) return null
		const record = pick(tags)
		const other = pick(tags.filter((tag) => tag !== record))
		const head = pick(heads)
		/** Makes a change; whether it changed anything. */
		let changed = false
		const make = (change: (spreadsheet: Spreadsheet) => Spreadsheet): LineOp[] => doing(device, () => (changed = session.apply(change)))
		/** Cells of records no one person's typing decides any more. */
		const share = (rows: readonly string[], cols: readonly number[]) => {
			for (const tag of rows) for (const [name, col] of colOf) if (cols.includes(col)) owners.set(`${tag}/${name}`, null)
		}
		const order = (rows: ReadonlyMap<string, number>) => [...rows].sort((a, b) => a[1] - b[1]).map(([tag]) => tag)

		if (kind === 'type') {
			const key = `${record.input}/${head.input}`
			const value = `v${serial++}`
			homes.set(value, record.input)
			make((x) => setInput(x, 's1', { row: record.row, col: head.col }, value))
			const owner = owners.get(key)
			if (owner === undefined) owners.set(key, { by: device, values: [value] })
			else if (owner?.by === device) owner.values.push(value)
			else owners.set(key, null)
			made(device, { key, value })
			log.push(`${who} types ${key} = ${value}`)
			return { ops: [] }
		}
		if (kind === 'open') {
			const key = `${record.input}/${head.input}`
			const value = `v${serial++}`
			homes.set(value, record.input)
			session.select({ row: record.row, col: head.col })
			session.startEdit({ text: value })
			device.open = { key, value }
			log.push(`${who} opens ${key} and types ${value}`)
			return null
		}
		if (kind === 'fill') {
			// (Down, over records alone, or to the right, over headers alone.)
			const down = random() < 0.7
			const length = 1 + upTo(3)
			const over = Array.from({ length }, (_, i) => (down ? tags.find(({ row }) => row === record.row + i + 1) : heads.find(({ col }) => col === head.col + i + 1)))
			if (over.some((line) => !line) || !valueAt(record.row, head.col)) return null
			const source = { start: { row: record.row, col: head.col }, end: { row: record.row, col: head.col } }
			const to = { start: source.start, end: { row: record.row + (down ? length : 0), col: head.col + (down ? 0 : length) } }
			make((x) => fillRange(x, 's1', source, to, { series: false }))
			if (!changed) return null
			share(down ? over.map((line) => line!.input) : [record.input], down ? [head.col] : over.map((line) => line!.col))
			made(device, { what: 'a fill' })
			log.push(`${who} fills ${length} ${down ? 'down' : 'right'} from ${record.input}/${head.input}`)
			return { ops: [] }
		}
		if (kind === 'comment' || kind === 'uncomment') {
			const threads = s.cells.flatMap((cell) => cell.comments?.map(({ thread }) => thread) ?? [])
			if (kind === 'uncomment' && !threads.length) return null
			const thread = kind === 'comment' ? `t${serial++}` : pick(threads)
			make((x) => (kind === 'comment' ? withThreadOn(x, { sheet: 's1', cell: formatCell({ row: record.row, col: head.col }) }, thread) : withoutThread(x, thread)))
			made(device, { what: `the comment ${thread}` })
			log.push(kind === 'comment' ? `${who} puts comment ${thread} on ${record.input}/${head.input}` : `${who} takes comment ${thread} off`)
			return { ops: [] }
		}
		if (kind === 'paste') {
			make((x) => heads.reduce((sheet, { col }) => setInput(sheet, 's1', { row: other.row, col }, valueAt(record.row, col)), x))
			if (!changed) return null
			share([other.input], [...colOf.values()])
			made(device)
			log.push(`${who} pastes ${record.input} over ${other.input}`)
			return { ops: [] }
		}
		if (kind === 'cut') {
			const width = 1 + upTo(Math.min(2, lastCol - head.col + 1))
			const to = random() < 0.5 ? { row: other.row, col: head.col } : { row: lastRow + 2, col: lastCol + 2 }
			make((x) => moveCells(x, 's1', { start: { row: record.row, col: head.col }, end: { row: record.row, col: head.col + width - 1 } }, 's1', to))
			if (!changed) return null
			share([record.input, other.input], Array.from({ length: width }, (_, i) => head.col + i))
			made(device)
			log.push(`${who} cuts ${width} from ${record.input}/${head.input} to ${formatCell(to)}`)
			return { ops: [] }
		}
		if (kind === 'sort' || kind === 'dedupe') {
			const range = { start: { row: header + 1, col: 0 }, end: { row: lastRow, col: lastCol } }
			const before = order(rowOf)
			const choice = { header: false, columns: [head.col] }
			if (kind === 'dedupe' && !duplicateRows(range, choice, valueAt).length) return null
			const ops = make((x) => (kind === 'sort' ? sortRange(x, 's1', range, [{ col: head.col, descending: random() < 0.5 }], false, valueAt) : removeDuplicateRows(x, 's1', range, choice, valueAt).spreadsheet))
			if (!changed) return null
			const after = order(layout(session.spreadsheet).rowOf)
			const gone = before.filter((tag) => !after.includes(tag))
			for (const tag of gone) deleted.add(tag)
			made(device, { order: { before, after }, deleted: gone })
			log.push(`${who} ${kind === 'sort' ? 'sorts' : 'removes duplicates'} by ${head.input}`)
			return { ops }
		}
		if (kind === 'move') {
			const before = order(rowOf)
			const ops = make((x) => moveLines(x, 's1', 'row', record.row, 1, header + 1 + upTo(lastRow - header)))
			if (!changed) return null
			made(device, { order: { before, after: order(layout(session.spreadsheet).rowOf) } })
			log.push(`${who} moves ${record.input}`)
			return { ops }
		}
		if (kind === 'insert' || kind === 'colInsert') {
			// (A new row anywhere, below everything too; a new column never past the last: see the section note.)
			const at = kind === 'insert' ? header + 1 + upTo(lastRow - header + 1) : 1 + upTo(lastCol)
			const name = `${kind === 'insert' ? 'n' : 'k'}${serial++}`
			const ops = make((x) => insertLines(x, 's1', kind === 'insert' ? 'row' : 'col', at, 1))
			made(device)
			ops.push(...make((x) => setInput(x, 's1', kind === 'insert' ? { row: at, col: 0 } : { row: header, col: at }, name)))
			made(device, { value: name })
			log.push(`${who} inserts ${name}`)
			return { ops }
		}
		if (kind === 'delete' || kind === 'colDelete') {
			const line = kind === 'delete' ? record : head
			const ops = make((x) => deleteLines(x, 's1', kind === 'delete' ? 'row' : 'col', kind === 'delete' ? line.row : line.col, 1))
			deleted.add(line.input)
			made(device, { deleted: [line.input] })
			log.push(`${who} deletes ${line.input}`)
			return { ops }
		}
		if (kind === 'colMove') {
			const ops = make((x) => moveLines(x, 's1', 'col', head.col, 1, 1 + upTo(lastCol)))
			if (!changed) return null
			made(device)
			log.push(`${who} moves ${head.input}`)
			return { ops }
		}
		const beyond = pick(mix === 'settings' ? (['resize', 'height', 'hide', 'freeze', 'colour'] as const) : (['resize', 'rename', 'merge'] as const))
		const far = { start: { row: lastRow + 3, col: 0 }, end: { row: lastRow + 3, col: 1 } }
		make((x) => (beyond === 'freeze' ? setFrozen(x, 's1', { rows: upTo(3) }) : beyond === 'colour' ? setSheetColor(x, 's1', pick(['red', 'blue', 'green'] as const)) : beyond === 'height' ? setSizes(x, 's1', 'row', [upTo(lastRow + 3)], 40 + upTo(80)) : beyond === 'hide' ? setHidden(x, 's1', 'row', [lastRow + 4 + upTo(3)], true) : beyond === 'resize' ? setSizes(x, 's1', 'col', [upTo(4)], 60 + upTo(200)) : beyond === 'rename' ? renameSheetTo(x, 's1', `Sheet ${serial++}`) : mergeCells(x, 's1', [far])))
		if (!changed) return null
		made(device)
		log.push(`${who} does a ${beyond}`)
		return { ops: [] }
	}

	/** What `device` does in its turn, before any of it reaches the others. */
	const turn = (device: Device): Done | null => {
		const [several, undone] = together[mix] ?? [0, 0]
		const before = device.text
		const ops: LineOp[] = []
		let did = false
		for (let left = several && random() < several ? 2 + upTo(2) : 1; left > 0; left--) {
			const done = act(device)
			const back = done && undone && random() < undone ? travel(device, true) : null
			for (const one of [done, back]) if (one) ops.push(...one.ops)
			did ||= !!done
		}
		return did && (ops.length || device.text !== before) ? { ops } : null
	}

	for (let round = 0; round < (mix === 'ordinary' ? 30 : 16); round++) {
		for (const device of devices) {
			const done = turn(device)
			if (done) reach(device, done)
		}
	}

	for (const device of devices) {
		const done = device.open ? commit(device) : null
		if (done) reach(device, done)
	}

	// Everyone undoes all they still can, until nothing more goes back.
	for (let undid = true; undid; ) {
		undid = false
		for (const device of devices) {
			const done = travel(device, true)
			if (!done) continue
			undid = true
			reach(device, done)
		}
	}
	for (const device of devices) for (const step of device.steps) leaves(step)
	const { shown, rowOf, colOf } = layout(devices[0].session.spreadsheet)
	for (const line of [...startTags, ...startHeads.slice(1)]) if (!rowOf.has(line) && !colOf.has(line) && !left.has(line)) fault(`${line} is missing in the end`)
	for (const line of [...rowOf.keys(), ...colOf.keys()]) if (/^[nk]/.test(line) && !left.has(line) && !deleted.has(line)) fault(`${line} is left in the end`)
	for (const [key, owner] of owners) {
		const [tag, head] = key.split('/')
		if (!owner || deleted.has(tag) || deleted.has(head) || !rowOf.has(tag) || !colOf.has(head)) continue
		const input = shown.get(formatCell({ row: rowOf.get(tag)!, col: colOf.get(head)! })) ?? ''
		if (/^v\d+$/.test(input) && !left.has(input)) fault(`${key} still holds ${input} in the end`)
	}
	const rows = [...linesOf(shown, 'row')].sort(([a], [b]) => a - b).map(([row, cells]) => `${row + 1}: ${[...cells].sort(([a], [b]) => a - b).map(([, input]) => input).join(' ')}`)
	return { faults, log, graded, rows }
}

/**
 * Seeds of mixed editing by three people, at rest, that go wrong and stay so: a known limit (the coordinator's ruling,
 * 2026-12-22). Records end in another order than an undo or redo should give them, unsaid, each value with its record but
 * for one (1328: `v4`, typed for r3, alone on row 2). Over the same steps 0.8.0 ends worse: values beside other records,
 * and a record gone (1328, 2155), there twice (2155), or a value twice (1371). At rest a row deleted at the table's end
 * looks like cleared cells: put back by an undo, it leaves an empty row the sort undone next then moves.
 * → KEY: each with the faults and the rows it ends in, so that one going wrong otherwise fails.
 */
const known = new Map<number, { faults: string[]; rows: string[] }>([
	[1328, { faults: ['records stand r1,r3, not r3,r1 (after: 2 undoes an order)', 'cells: r3/h2 should hold v4, holds nothing, untold (after: 2 undoes a step)', 'records stand r1,r3, not r3,r1 (after: 2 undoes an order)'], rows: ['1: tag h1 h3 h2', '2: v4', '3: r1 0 v2', '7: r3 4 v5'] }],
	[1371, { faults: ['records stand r3,r2,r5, not r5,r3,r2 (after: 1 undoes an order)'], rows: ['1: tag h1 h3', '3: r3 4 v9', '4: r2 v6 v1', '5: r5'] }],
	[2155, { faults: ['records stand r1,r5,r6,r3,r4,r2, not r1,r4,r5,r6,r3,r2 (after: 1 redoes an order)'], rows: ['1: tag k5 h2 k1 k7 h1 h3', '2: r5 v3 v0', '3: n2', '4: r1 c0', '5: r3 v9 c2 0 v6', '6: r4 c3 1', '7: n4', '8: r2 c1 2', '9: n10'] }]
])

test.each([...known])('seed %i, a known limit: it ends as it did, no worse', (seed, ends) => {
	const { faults, rows } = run(seed, 'mixed', 3, false)
	expect({ faults, rows }).toEqual(ends)
})

/** Seeds per run: `HISTORY_FUZZ=first,count` runs others, or more. */
const [first, count] = (Bun.env.HISTORY_FUZZ ?? '0,25').split(',').map(Number)

test.each([
	['ordinary', 2, true],
	['ordinary', 2, false],
	['mixed', 2, true],
	['mixed', 2, false],
	['mixed', 3, true],
	['mixed', 3, false],
	['settings', 2, true],
	['settings', 2, false],
	['wide', 2, true],
	['wide', 2, false],
	['wide', 3, true]
] as const)(
	'%s editing, %i people, live %p: no undo or redo misplaces a value, and one not made says why, truly',
	(mix, people, live) => {
		const failed: string[] = []
		const total = { refusals: 0, travels: 0, orders: 0, lost: 0 }
		for (let seed = first; seed < first + count; seed++) {
			// (Those in `known` have a test of their own.)
			if (mix === 'mixed' && people === 3 && !live && known.has(seed)) continue
			const { faults, log, graded } = run(seed, mix, people, live)
			for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += graded[key]
			if (faults.length) failed.push(`seed ${seed}: ${faults.slice(0, 3).join('; ')}\n  ${log.slice(-12).join('\n  ')}`)
		}
		expect(failed).toEqual([])
		// (Something was graded: undos and redos not made, and made past what arrived; and past what 0.8.0 ended the history
		// at, which is rare but where her rows take a range, a height or a width along.)
		const { lost, ...often } = total
		for (const graded of Object.values(often)) expect(graded).toBeGreaterThan(count / 2)
		if (mix === 'settings') expect(lost).toBeGreaterThan(count * 3)
	},
	60_000 * Math.max(1, count / 25)
)
