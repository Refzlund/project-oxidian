import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import type { TFile } from 'obsidian'
import { setSegmentsText } from '@oxidian/notes'
import type { LiveNote, SyncEngine } from '@oxidian/sync-client'
import { offline, until, type TestDevice } from '../../../../server/tests/harness'
import { ben, fromHere, held, hide, move, pc, put, start, stop, texts, toldBen, world } from '../../../../server/tests/renaming'
import { defaultSettings } from '../../settings/settings'
import type { LiveHost } from '../../shared/live-view'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'
import { drawingBlock, readDrawingNote, writeDrawingNote, type ParsedDrawing } from '../drawings/format'
import type { DrawingElement } from '../drawings/model'
import { ViewBindings } from '../sync/view-binding'
import { ViewFiles } from '../sync/view-files'
import { parseCell } from './address'
import { setInput } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { Workbook } from './engine/workbook'
import { readSheetNote, sheetBlock } from './format'
import type { Spreadsheet } from './model'
import { writeSheetWithValues } from './note-values'

/*
	What another program saves into the file of a spreadsheet or a drawing that is open in its own tab, through the real views, bindings and server.
	Obsidian's part of the view is a stand-in that loads and saves as Obsidian 1.16.2's own `TextFileView` does (read from the app). The grid and the
	session's runes can't run here: the session is a stand-in that holds what is shown.
*/

const wait = (ms: number) => Bun.sleep(ms)
Object.assign(globalThis, { window: Object.assign(globalThis.window ?? {}, { setTimeout, clearTimeout }) })

/** Obsidian's `TextFileView`, as far as these views use it. */
class TextFileViewStandIn {
	app: { vault: Vault }
	file: TFile | null = null
	data: string | null = ''
	lastSavedData: string | null = null
	savePromise: Promise<void> | null = null
	dirty = false
	contentEl = { addClass() {}, empty() {} }
	private timer: ReturnType<typeof setTimeout> | null = null
	constructor(readonly leaf: { app: { vault: Vault } }) {
		this.app = leaf.app
	}
	registerEvent() {}
	register() {}
	getViewData = (): string => this.data ?? ''
	setViewData(_data: string, _clear: boolean) {}
	clear() {}
	/** (In truth two seconds after what was changed first since the last one.) */
	requestSave() {
		this.dirty = true
		this.timer ??= setTimeout(() => {
			this.timer = null
			void this.save()
		}, saveMs)
	}
	async save(clear?: boolean) {
		this.dirty = false
		while (this.savePromise !== null) await this.savePromise.catch(() => {})
		const { file, lastSavedData: before } = this
		if (!file) return
		const text = this.getViewData()
		if (before === text || before === null) return
		this.data = this.lastSavedData = text
		this.savePromise = this.writeData(file, text, before)
		try {
			await this.savePromise
		} finally {
			this.savePromise = null
		}
		if (!clear) return
		this.data = this.lastSavedData = null
		this.clear()
	}
	async writeData(file: TFile, text: string, before: string | null) {
		try {
			await this.app.vault.modify(file, text)
		} catch (error) {
			this.lastSavedData = before
			throw error
		}
	}
	async loadFile(file: TFile | null) {
		if (this.file) await this.onUnloadFile(this.file)
		this.file = file
		if (!file) return
		this.lastSavedData = this.data = await this.app.vault.read(file)
		this.setViewData(this.data, true)
	}
	async onRename(_file: TFile) {}
	async onUnloadFile(_file: TFile) {
		await this.save(true)
		if (this.timer) clearTimeout(this.timer)
		this.timer = null
	}
	async onClose() {
		await this.loadFile(null)
	}
}

/** What the session of either view holds: what is shown, and a change made in it. */
class SessionStandIn<Shown> {
	static last: SessionStandIn<never>
	file: string | null = null
	path: string | null = null
	gate: unknown = null
	markdown = { clear() {}, clearValues() {} }
	/** How often another version was put in the place of what is shown. */
	loads = 0
	/** What is being typed into a cell. */
	typing: { cell: string; text: string } | null = null
	constructor(
		_host: unknown,
		readonly onChange: (shown: Shown) => void
	) {
		SessionStandIn.last = this as never
	}
	spreadsheet: Spreadsheet = spreadsheetWith({})
	get workbook() {
		return new Workbook(this.spreadsheet)
	}
	load(spreadsheet: Spreadsheet) {
		this.loads++
		this.spreadsheet = spreadsheet
	}
	commitEdit() {
		const { typing } = this
		this.typing = null
		if (typing) this.type(typing.cell, typing.text)
	}
	noteClosing() {}
	noteResumed() {}
	type(cell: string, text: string) {
		this.spreadsheet = setInput(this.spreadsheet, 's1', parseCell(cell)!, text)
		this.onChange(this.spreadsheet as never)
	}
	drawing: ParsedDrawing = { version: 1, elements: [] }
	draw(...elements: DrawingElement[]) {
		this.drawing = { ...this.drawing, elements: [...this.drawing.elements, ...elements] }
		this.onChange(this.drawing as never)
	}
}

/** Every notice shown in a test. */
const notices: string[] = []
/** Whether this device was told already that a sheet's table of values is written from its cells. */
let toldOfValues = true
mock.module('obsidian', () => ({
	...obsidianStandIns,
	TextFileView: TextFileViewStandIn,
	Scope: class {
		register() {}
	},
	Notice: class {
		constructor(message: string) {
			notices.push(message)
		}
	},
	debounce: (fn: () => void) => Object.assign(() => fn(), { cancel() {}, run() {} })
}))
mock.module('./mount', () => ({ mountSheet: () => () => {}, mountSheetTable: () => () => {} }))
mock.module('../drawings/mount', () => ({ mountDrawing: () => () => {} }))
mock.module('./session.svelte', () => ({ SheetSession: SessionStandIn, registerShortcuts: () => {} }))
const drawingSession = await import('../drawings/session.svelte')
mock.module('../drawings/session.svelte', () => ({ ...drawingSession, DrawingSession: SessionStandIn }))
mock.module('./formula-bar.svelte', () => ({ formulaBarOf: () => ({ shown: true }) }))
const { SheetView } = await import('./view')
const { DrawingView } = await import('../drawings/view')

type View = LiveHost & InstanceType<typeof TextFileViewStandIn> & { onModify(file: TFile): void; onRename(file: TFile): Promise<void>; onOpen(): Promise<void>; onLoadFile?: never }

/** How long after a change a view saves by itself. */
let saveMs = 60_000
/** Obsidian's vault over her laptop's files. */
class Vault {
	private readonly files = new Map<string, TFile>()
	readonly views: View[] = []
	constructor() {
		// Sync's own renames move the file that the views show.
		const { fs } = pc
		const rename = fs.rename.bind(fs)
		fs.rename = async (from: string, to: string) => {
			await rename(from, to)
			const file = this.files.get(from)
			if (!file) return
			this.files.delete(from)
			this.files.set(to, Object.assign(file, { path: to }))
			views.fileRenamed(from, to)
			for (const view of this.views) await view.onRename(file)
		}
	}
	readonly adapter = { read: async (path: string) => textOf(pc, path), exists: async (path: string) => pc.fs.files.has(path) }
	file(path: string): TFile {
		const file = this.files.get(path) ?? ({ path, basename: path.replace(/^.*\/|\.md$/g, ''), extension: 'md' } as TFile)
		this.files.set(path, file)
		return file
	}
	read = async (file: TFile) => textOf(pc, file.path)
	/** Obsidian empties the file, and then fills it. */
	async modify(file: TFile, text: string) {
		put({ [file.path]: '' })
		await wait(1)
		put({ [file.path]: text })
		this.changed(file.path)
	}
	changed(path: string) {
		if (engine()) pc.engine.fileChanged(path)
		views.fileSaved(path)
		for (const view of [...this.views]) view.onModify(this.file(path))
	}
}
const textOf = (d: TestDevice, path: string) => {
	const text = d.fs.text(path)
	if (text === undefined) throw new Error(`no such file: ${path}`)
	return text
}

const PATH = 'Open/budget.md'
const FIRST = { A1: 'first', B1: '10', B2: '=B1*2' }
const noteOf = (cells: Record<string, string>) => written('---\noxidian-sheet: true\n---\n', spreadsheetWith(cells))
const written = (text: string, sheet: Spreadsheet) => writeSheetWithValues(text || `${sheetBlock(sheet)}\n`, sheet, new Workbook(sheet))
/** The cells in a note's text. */
const cellsOf = (text: string) => Object.fromEntries(readSheetNote(text).spreadsheet.cells.map(({ cell, input }) => [cell, String(input)]))
/** What a program makes of the text it has read: a line for each cell, as the last ones of the block. Or the whole note as Oxidian writes it (`values`). */
const withCells = (text: string, cells: Record<string, string>, values = false) => {
	if (values)
		return written(
			text,
			Object.entries(cells).reduce((sheet, [cell, input]) => setInput(sheet, 's1', parseCell(cell)!, input), readSheetNote(text).spreadsheet)
		)
	const lines = Object.entries(cells).map(([cell, input]) => `${JSON.stringify({ sheet: 's1', cell, input })}\n`)
	return text.replace(/^```$/m, () => `${lines.join('')}\`\`\``)
}

let vault: Vault
let views: ViewBindings
let engine: () => SyncEngine | null
let changedAtOnce = true

/** Another program saves the file. Over it, or by putting a new one in its place, which is away for a moment before. */
async function saves(text: string, how: 'over' | 'in its place' = 'over', path = PATH) {
	if (how === 'in its place') {
		pc.fs.files.delete(path)
		await wait(3)
	}
	put({ [path]: text })
	if (changedAtOnce) vault.changed(path)
	else setTimeout(() => vault.changed(path), 4)
}

/** Reads the file all the time, as another program may, and counts how often it was empty. */
function reading() {
	let [on, empty] = [true, 0]
	const run = (async () => {
		for (; on; await wait(0)) for (const [path, { bytes }] of pc.fs.files) if (path.startsWith('Open/') && !bytes.length) empty++
	})()
	return { stop: async () => ((on = false), await run, empty) }
}

/** @param isLive - with sync, and the note open live. Else this device has no sync */
async function begin(isLive: boolean, files: Record<string, string>) {
	await start({})
	put(files)
	await world.settle()
	if (!isLive) await offline(pc)
	saveMs = 60_000
	changedAtOnce = true
	toldOfValues = true
	notices.length = 0
	engine = () => (isLive ? pc.engine : null)
	vault = new Vault()
	views = new ViewBindings({ workspace: { iterateAllLeaves: (fn: (leaf: unknown) => void) => vault?.views.forEach((view) => fn({ view })) } } as never, engine)
}
beforeEach(() => void (vault = undefined as never))
afterEach(async () => {
	benLeaves()
	views.unbindAll()
	for (const view of vault.views) await view.onClose()
	await stop()
})

/** Opens the note in a tab. */
async function tab(kind: 'sheet' | 'drawing' = 'sheet', path = PATH) {
	const files = new ViewFiles(engine, async (path, expected, text) => {
		await wait(1)
		const wrote = await pc.fs.replaceText(path, expected, text)
		if (wrote) vault.changed(path)
		return wrote
	})
	const app = {
		vault,
		metadataCache: { on() {}, getFileCache: () => null },
		workspace: { on() {}, trigger() {} },
		scope: {},
		loadLocalStorage: (key: string) => (key === 'oxidian-sheet-values-notice' && toldOfValues ? true : null),
		saveLocalStorage: (key: string) => void (toldOfValues ||= key === 'oxidian-sheet-values-notice')
	}
	const settings = { data: { ...defaultSettings, variables: { ...defaultSettings.variables, enabled: false } }, onChange: () => () => {} }
	const plugin = { app, settings, sync: { files, onChange: () => () => {}, refreshViews: () => void views.refresh() } }
	const view = new (kind === 'sheet' ? SheetView : DrawingView)({ app } as never, plugin as never, {} as never, { openAsMarkdown() {} }) as unknown as View
	const session = SessionStandIn.last as unknown as SessionStandIn<unknown>
	await view.onOpen()
	vault.views.push(view)
	await view.loadFile(vault.file(path))
	await views.refresh()
	return { view, session, cells: () => Object.fromEntries(session.spreadsheet.cells.map(({ cell, input }) => [cell, String(input)])) }
}
type Tab = Awaited<ReturnType<typeof tab>>

/** The sheet as it's open live with Ben. */
let his: LiveNote | null = null
/** Ben fills cells on his device, and the tab shows them. */
async function benFills(open: Tab, cells: Record<string, string>) {
	his ??= (await ben.engine.openNote(PATH))!
	const [text] = his.segments()
	setSegmentsText([text!], withCells(text!.toString(), cells), 'ben', true)
	await until(() => Object.keys(cells).every((cell) => cell in open.cells()))
}
const benLeaves = () => {
	his?.release()
	his = null
}
const quiet = async () => {
	await wait(40)
	await pc.engine.idle().catch(() => {})
	await world.settle(3)
}

for (const isLive of [true, false])
	describe(`a sheet that is open ${isLive ? 'live' : 'in a tab, with no sync'}`, () => {
		beforeEach(() => begin(isLive, { [PATH]: noteOf(FIRST) }))
		/** These cells are there, and no others: in the tab, in the file, and with Ben. */
		async function allThere(open: Tab, cells: Record<string, string>) {
			await open.view.save()
			await quiet()
			benLeaves()
			await open.view.save()
			await quiet()
			const all = { ...FIRST, ...cells }
			expect(open.cells()).toEqual(all)
			for (const d of isLive ? [pc, ben] : [pc]) expect([d.name, cellsOf(textOf(d, PATH))]).toEqual([d.name, all])
			expect([...pc.fs.files.keys()].filter((path) => path.startsWith('Open/'))).toEqual([PATH])
		}
		const HERS = { A2: 'one', A3: 'two', A4: 'three' }
		const HIS: Record<string, string> = isLive ? { C1: 'his', C2: '7' } : {}
		/** Cells of hers, typed one by one, and Ben's. */
		async function filled(open: Tab) {
			for (const [cell, text] of Object.entries(HERS)) open.session.type(cell, text)
			if (isLive) await benFills(open, HIS)
		}

		for (const how of ['over', 'in its place'] as const)
			for (const values of [false, true]) {
				const saved = `writes ${how === 'over' ? 'over the file' : 'a new file in its place'}${values ? ', values and all' : ''}`
				test(`a program had read it before the tab saved, and ${saved}: every cell stays`, async () => {
					const open = await tab()
					const read = textOf(pc, PATH)
					await filled(open)
					await open.view.save()
					expect(cellsOf(textOf(pc, PATH))).toEqual({ ...FIRST, ...HERS, ...HIS })
					await saves(withCells(read, { E5: 'its' }, values), how)
					// (Nothing else makes the tab save.)
					await until(() => 'A4' in cellsOf(textOf(pc, PATH)) && 'E5' in cellsOf(textOf(pc, PATH)))
					await allThere(open, { ...HERS, ...HIS, E5: 'its' })
					// (Its table of values is as its cells are.)
					expect(textOf(pc, PATH)).toBe(written(textOf(pc, PATH), readSheetNote(textOf(pc, PATH)).spreadsheet))
					expect(textOf(pc, PATH)).not.toContain('\n\n\n')
				})

				test(`the tab saves before Obsidian has told it that a program ${saved}: every cell stays`, async () => {
					const open = await tab()
					await filled(open)
					changedAtOnce = false
					void saves(withCells(textOf(pc, PATH), { E5: 'its' }, values), how)
					await open.view.save()
					await wait(10)
					await allThere(open, { ...HERS, ...HIS, E5: 'its' })
				})
			}

		test('one cell alone was typed since, and the program adds one with the same in it', async () => {
			const open = await tab()
			const read = textOf(pc, PATH)
			open.session.type('A2', '1')
			await open.view.save()
			await saves(withCells(read, { E5: '1' }))
			await wait(10)
			await allThere(open, { A2: '1', E5: '1' })
		})

		test('nearly all of its cells were changed since the program read it', async () => {
			const open = await tab()
			const read = textOf(pc, PATH)
			for (const cell of Object.keys(FIRST)) open.session.type(cell, `new ${cell}`)
			await open.view.save()
			await saves(withCells(read, { E5: 'its' }))
			await wait(10)
			await allThere(open, { A1: 'new A1', B1: 'new B1', B2: 'new B2', E5: 'its' })
		})

		test('the program had read what was just typed, and changes, adds and takes out cells: as it wrote it', async () => {
			const open = await tab()
			await filled(open)
			await open.view.save()
			const read = textOf(pc, PATH)
			await saves(withCells(read.replace('"two"', '"2"').replace(/^.*"A4".*\n/m, ''), { E5: 'its' }))
			await wait(10)
			const { A4: _, ...left } = HERS
			await allThere(open, { ...left, ...HIS, A3: '2', E5: 'its' })
		})

		test('both change the same cell: one of the two is there, and all else', async () => {
			const open = await tab()
			const read = textOf(pc, PATH)
			await filled(open)
			open.session.type('B1', '11')
			await open.view.save()
			await saves(withCells(read.replace('"10"', '"12"'), { E5: 'its' }))
			await wait(10)
			const { B1 } = open.cells()
			expect(['11', '12']).toContain(B1!)
			await allThere(open, { ...HERS, ...HIS, B1: B1!, E5: 'its' })
		})

		test('nothing is typed any more: what the program writes is taken in, and the tab writes nothing over it', async () => {
			const open = await tab()
			const text = withCells(textOf(pc, PATH), { E5: 'its' })
			await saves(text)
			await until(() => 'E5' in open.cells())
			await open.view.save()
			expect(textOf(pc, PATH)).toBe(text)
			expect(open.view.lastSavedData).toBe(text)
		})

		test('a cell is being typed in as that comes: it stays open, and what is in it is saved as it is done', async () => {
			const open = await tab()
			const read = textOf(pc, PATH)
			open.session.type('A2', 'one')
			await open.view.save()
			open.session.typing = { cell: 'A3', text: 'tw' }
			await saves(withCells(read, { E5: 'its' }))
			await until(() => 'E5' in cellsOf(textOf(pc, PATH)) && 'A2' in cellsOf(textOf(pc, PATH)))
			expect(open.session.typing).toEqual({ cell: 'A3', text: 'tw' })
			open.session.typing.text += 'o'
			open.session.commitEdit()
			await allThere(open, { A2: 'one', A3: 'two', E5: 'its' })
		})

		test('the tab is closed just then', async () => {
			const open = await tab()
			await filled(open)
			open.session.typing = { cell: 'A5', text: 'four' }
			changedAtOnce = false
			void saves(withCells(textOf(pc, PATH), { E5: 'its' }))
			vault.views.length = 0
			await open.view.onClose()
			void views.refresh()
			benLeaves()
			await quiet()
			await quiet()
			for (const d of isLive ? [pc, ben] : [pc])
				expect([d.name, cellsOf(textOf(d, PATH))]).toEqual([d.name, { ...FIRST, ...HERS, ...HIS, A5: 'four', E5: 'its' }])
		})

		test('the program empties the file first, and fills it a moment later', async () => {
			const open = await tab()
			await filled(open)
			const text = withCells(textOf(pc, PATH), { E5: 'its' }).replace('"10"', '"12"')
			put({ [PATH]: '' })
			vault.changed(PATH)
			const saved = open.view.save()
			await wait(60)
			await saves(text)
			await saved
			await wait(30)
			await allThere(open, { ...HERS, ...HIS, B1: '12', E5: 'its' })
		})

		test('nobody who reads the file as the tab saves it finds it empty', async () => {
			const open = await tab()
			const reads = reading()
			for (let row = 2; row < 12; row++) {
				open.session.type(`A${row}`, 'more')
				await open.view.save()
			}
			expect(await reads.stop()).toBe(0)
			expect(Object.keys(cellsOf(textOf(pc, PATH))).length).toBe(13)
		})

		test('again and again, with every save of the tab and every cell somewhere in between', async () => {
			const open = await tab()
			const all: Record<string, string> = {}
			let on = true
			const fills = async (column: string, ms: number, each: (cells: Record<string, string>, n: number) => unknown) => {
				for (let n = 5; on; n++) {
					const cells = { [`${column}${n}`]: `${column}-${n}` }
					Object.assign(all, cells)
					await each(cells, n)
					await wait(ms + ((n * 7) % 11))
				}
			}
			saveMs = 30
			changedAtOnce = false
			await Promise.all([
				fills('A', 9, (cells) => Object.entries(cells).forEach((cell) => open.session.type(...cell))),
				isLive ? fills('C', 25, (cells) => benFills(open, cells)) : null,
				fills('E', 40, async (cells, n) => {
					const read = textOf(pc, PATH)
					await wait([0, 5, 15, 40][n % 4]!)
					const there = Object.keys({ ...cellsOf(textOf(pc, PATH)), ...cells })
					await saves(withCells(read, cells, n % 3 === 0), n % 2 ? 'over' : 'in its place')
					// (What it hadn't read is put back once. It reads the file again when all of that is in it.)
					await until(() => !on || (!!pc.fs.text(PATH) && there.every((one) => one in cellsOf(textOf(pc, PATH)))))
				}),
				wait(2_000).then(() => (on = false))
			])
			await allThere(open, all)
			expect(Object.keys(all).length).toBeGreaterThan(80)
		}, 20_000)
	})

describe('two tabs of a sheet that is open live', () => {
	beforeEach(() => begin(true, { [PATH]: noteOf(FIRST) }))

	test('a program had read it before one of them saved: every cell stays, in both', async () => {
		const [one, two] = [await tab(), await tab()]
		const read = textOf(pc, PATH)
		one.session.type('A2', 'one')
		two.session.type('A3', 'two')
		await until(() => 'A3' in one.cells() && 'A2' in two.cells())
		changedAtOnce = false
		const saved = one.view.save()
		void saves(withCells(read, { E5: 'its' }))
		await Promise.all([saved, two.view.save()])
		await wait(20)
		await Promise.all([one.view.save(), two.view.save()])
		await quiet()
		const all = { ...FIRST, A2: 'one', A3: 'two', E5: 'its' }
		expect([one.cells(), two.cells(), cellsOf(textOf(pc, PATH)), cellsOf(textOf(ben, PATH))]).toEqual([all, all, all, all])
	})

	test('a program adds cells, and brings the table of values along that it had read: nobody is told of an edit in it', async () => {
		const [one, two] = [await tab(), await tab()]
		toldOfValues = false
		// (The first cell is saved by nobody: its tab does that by itself, a moment later.)
		saveMs = 100
		for (const [i, open] of [one, two, one].entries()) {
			const read = textOf(pc, PATH)
			open.session.type(`A${i + 2}`, 'hers')
			if (i) await open.view.save()
			await saves(withCells(read, { [`E${i + 5}`]: 'its' }))
			await until(() => [one, two].every((tab) => `E${i + 5}` in tab.cells()) && `A${i + 2}` in cellsOf(textOf(pc, PATH)))
			await quiet()
		}
		expect(notices).toEqual([])
	})

	test('somebody writes into the table of values: she is told that it is made from the cells', async () => {
		await tab()
		toldOfValues = false
		his ??= (await ben.engine.openNote(PATH))!
		const [text] = his.segments()
		setSegmentsText([text!], text!.toString().replace('| 1 | first |', '| 1 | by hand |'), 'ben')
		await until(() => notices.length > 0)
		expect(notices).toEqual([expect.stringContaining('is written from the sheet')])
	})
})

const SKETCH = 'Open/sketch.md'
const shape = (id: string, x = 0): DrawingElement => ({ id, type: 'rectangle', x, y: 0, w: 100, h: 50 })
const drawn = (...elements: DrawingElement[]) => writeDrawingNote(`---\noxidian-drawing: true\n---\n${drawingBlock({ version: 1, elements })}\n`, { version: 1, elements })

/** What is in either kind of note, and what she makes in it. */
const KINDS = {
	sheet: {
		shared: noteOf(FIRST),
		own: noteOf({ D1: 'plum', D2: 'plum too' }),
		makes: ({ session }: Tab, name: string) => session.type(name, 'hers'),
		has: (text: string) => Object.keys(cellsOf(text))
	},
	drawing: {
		shared: drawn(shape('r1')),
		own: drawn(shape('plum1'), shape('plum2')),
		makes: ({ session }: Tab, name: string) => session.draw(shape(name)),
		has: (text: string) => readDrawingNote(text).drawing.elements.map(({ id }) => id)
	}
}

describe('another file is put over one that is open in its tab', () => {
	/** What was made in the tab by then, and who comes first. */
	const WHEN = ['is saved', 'is not saved yet', 'is not saved yet, and the tab saves right after', 'is not saved yet, and the tab saves before Obsidian has told it'] as const
	const [OVER, HERS] = [PATH, 'Diary/hers.md']

	/** In a folder that nobody else has, there is one of her own. One of the two is open in a tab, she makes something in it, and another program moves the other one there. */
	async function putOver(kind: keyof typeof KINDS, isLive: boolean, when: (typeof WHEN)[number], opened: 'shared' | 'own' = 'shared', whole: 'Open' | null = null) {
		const { shared, own, makes } = KINDS[kind]
		await begin(true, {})
		if (whole) await pc.engine.api.call('folders/exact', { method: 'POST', body: JSON.stringify({ path: whole, on: true }) })
		await world.settle()
		put({ [OVER]: shared })
		pc.engine.fileCreated(OVER, shared.length)
		await world.settle()
		await hide('Diary')
		put({ [HERS]: own })
		pc.engine.fileCreated(HERS, own.length)
		await quiet()
		if (!isLive) views.refresh = async () => {}
		const [to, from] = opened === 'shared' ? [OVER, HERS] : [HERS, OVER]
		const open = await tab(kind, to)
		makes(open, 'A2')
		if (when === 'is saved') {
			await open.view.save()
			await quiet()
		}
		fromHere()
		move(from, to)
		const saved = when.endsWith('told it') ? open.view.save() : null
		await wait(3)
		vault.changed(to)
		if (when.endsWith('right after')) await wait(3)
		if (when.endsWith('right after')) await open.view.save()
		await saved
		await wait(20)
		pc.engine.fileDeleted(from)
		await quiet()
		await open.view.save()
		await quiet()
		return open
	}

	for (const kind of ['sheet', 'drawing'] as const)
		for (const isLive of [true, false])
			for (const when of WHEN) {
				const { own, has } = KINDS[kind]
				const it = `a ${kind} that is ${isLive ? 'open live' : 'not live yet'}, and what she made in it ${when}`
				test(`${it}: what is put there waits in its place, and nobody else gets any of it`, async () => {
					await putOver(kind, isLive, when)
					const now = texts(pc)
					const its = Object.keys(now).filter((path) => now[path]!.includes('plum'))
					expect(its).toHaveLength(1)
					expect(await held()).toEqual({ [its[0]!]: 'was-closed' })
					// (Not saved and not live, what she made is in no other file.)
					if (isLive || when === 'is saved') expect(now[its[0]!]).toBe(own)
					else expect(has(now[its[0]!]!).sort()).toEqual([...has(own), 'A2'].sort())
					if (when !== 'is saved') expect(Object.values(now).some((text) => has(text).includes('A2'))).toBe(true)
					expect(toldBen()).not.toContain('plum')
					expect(JSON.stringify(texts(ben))).not.toContain('plum')
				})
				test(`${it}: one of hers that a shared one is put over: nobody else gets any of it`, async () => {
					await putOver(kind, isLive, when, 'own')
					expect(toldBen()).not.toContain('plum')
					expect(JSON.stringify(texts(ben))).not.toContain('plum')
					expect(JSON.stringify(texts(ben))).not.toContain('A2')
				})
			}

	for (const when of WHEN)
		test(`a sheet that is synced as a whole file, and what she made in it ${when}: the same`, async () => {
			await putOver('sheet', false, when, 'shared', 'Open')
			expect(await held()).toEqual({ [OVER]: 'was-closed' })
			expect(texts(pc)[OVER]).toContain('plum')
			expect(toldBen()).not.toContain('plum')
			expect(JSON.stringify(texts(ben))).not.toContain('plum')
		})

	test('what was there is put back before sync has looked at it: it is the sheet that it was, and is live again', async () => {
		await begin(true, { [OVER]: KINDS.sheet.shared })
		await hide('Diary')
		put({ [HERS]: KINDS.sheet.own })
		await quiet()
		const refresh = views.refresh.bind(views)
		views.refresh = async () => {}
		const open = await tab()
		const was = pc.fs.files.get(OVER)!
		move(HERS, OVER)
		open.view.onModify(vault.file(OVER))
		await until(() => 'D1' in open.cells())
		move(OVER, HERS)
		pc.fs.files.set(OVER, was)
		vault.changed(OVER)
		await quiet()
		expect(open.cells()).toEqual(FIRST)
		views.refresh = refresh
		await views.refresh()
		await benFills(open, { C1: 'his' })
		open.session.type('A2', 'hers')
		await open.view.save()
		await quiet()
		benLeaves()
		await quiet()
		expect(cellsOf(textOf(ben, OVER))).toEqual({ ...FIRST, C1: 'his', A2: 'hers' })
	})
})

describe('a program empties the file as the tab saves it and is closed, and fills it a moment later', () => {
	for (const kind of ['sheet', 'drawing'] as const)
		for (const isLive of [true, false])
			for (const ms of [30, 160])
				for (const adds of [false, true])
					test(`a ${kind}, ${isLive ? 'open live' : 'with no sync'}, ${ms} ms later, with ${adds ? 'something of its own as well' : 'the same text'}: what was made is there`, async () => {
						const { shared, makes, has } = KINDS[kind]
						await begin(isLive, { [PATH]: shared })
						const open = await tab(kind)
						makes(open, 'A2')
						put({ [PATH]: '' })
						// (Emptied just now, by the time that the disk gives it: sync goes by that.)
						pc.fs.files.get(PATH)!.mtime = Date.now()
						vault.changed(PATH)
						const its = kind === 'sheet' ? withCells(shared, { E5: 'its' }) : drawn(shape('r1'), shape('E5'))
						const filled = wait(ms).then(() => saves(adds ? its : shared))
						const saved = open.view.save()
						await wait(2)
						vault.views.length = 0
						const closed = open.view.onClose()
						void views.refresh()
						await Promise.all([filled, saved, closed])
						await quiet()
						await quiet()
						const all = [...has(shared), 'A2', ...(adds ? ['E5'] : [])].sort()
						const files = Object.entries(texts(pc)).filter(([path]) => path.startsWith('Open/'))
						expect([...new Set(files.flatMap(([, text]) => has(text)))].sort()).toEqual(all)
						for (const d of isLive ? [pc, ben] : [pc]) expect(has(textOf(d, PATH))).toEqual(expect.arrayContaining([...has(shared), 'A2']))
						// (Of a note that nobody has open any more, two lines that were added at one place are a clash, and the program's text is a copy beside it.)
						if (!adds || !isLive) expect(files.map(([path]) => path)).toEqual([PATH])
					})
})

for (const isLive of [true, false])
	describe(`a drawing that is open ${isLive ? 'live' : 'in a tab, with no sync'}`, () => {
		const withShapes = (text: string, ...more: DrawingElement[]) =>
			writeDrawingNote(text, { version: 1, elements: [...readDrawingNote(text).drawing.elements, ...more] })
		const idsIn = (text: string) =>
			readDrawingNote(text)
				.drawing.elements.map(({ id, x }) => `${id} ${x}`)
				.sort()
		beforeEach(() => begin(isLive, { [SKETCH]: drawn(shape('r1')) }))

		for (const before of [true, false])
			test(`a program ${before ? 'had read it before the tab saved' : 'saves it just before the tab does'}: every shape stays`, async () => {
				const { view, session } = await tab('drawing', SKETCH)
				const read = textOf(pc, SKETCH)
				session.draw(shape('hers1'), shape('hers2'))
				changedAtOnce = before
				if (before) await view.save()
				void saves(withShapes(read, shape('its')), 'over', SKETCH)
				if (!before) await view.save()
				await until(() => ['hers1 0', 'its 0'].every((one) => idsIn(textOf(pc, SKETCH)).includes(one)))
				await quiet()
				const all = ['hers1 0', 'hers2 0', 'its 0', 'r1 0']
				expect(session.drawing.elements.map(({ id, x }) => `${id} ${x}`).sort()).toEqual(all)
				for (const d of isLive ? [pc, ben] : [pc]) expect([d.name, idsIn(textOf(d, SKETCH))]).toEqual([d.name, all])
			})
	})
