import { describe, expect, mock, spyOn, test } from 'bun:test'
import { EditorState, Transaction, type TransactionSpec } from '@codemirror/state'
import { appendLines, applyEdits, readLines, type Edit } from '@oxidian/comments/section'
import type { TFile } from 'obsidian'
import { spreadsheetWith } from './engine/workbook-fixture'
import * as format from './format'
import type { Spreadsheet } from './model'
import { parseCell } from './address'
import { clearRanges, mergeCells, setInput as input, setSizes, setStyle } from './edit'
import { createFilter, removeFilter, setColumnFilter } from './filter'
import { deleteLines, insertLines } from './structure'
import { addSheet, deleteSheet, duplicateSheet, moveSheet, renameSheetTo } from './tabs'

/*
	Embeds (`SheetEmbed`) and blocks (`BlockSheet`) against stand-ins: a vault in memory (text, links and
	embeds read from it as Obsidian's metadata cache would), elements that record nothing, and a session
	without runes (`session.svelte.ts` and the grid can't run here).
*/

/** An element: enough of Obsidian's DOM helpers for the embed's frame; draws nothing. */
class ElementStandIn {
	style: Record<string, string> = {}
	isConnected = true
	addClass() {}
	toggleClass() {}
	toggle() {}
	empty() {}
	addEventListener() {}
	/** (In no editor's own page: a block is found by its text alone here.) */
	closest() {
		return null
	}
	remove() {}
	querySelector() {
		return null
	}
	getAttribute() {
		return null
	}
	createDiv() {
		return new ElementStandIn()
	}
	createEl() {
		return new ElementStandIn()
	}
}

/** Every session made, newest last. */
const sessions: SessionStandIn[] = []

/** The session, without runes: a spreadsheet, and the calls that matter here counted. */
class SessionStandIn {
	spreadsheet: Spreadsheet = spreadsheetWith({})
	file: string | null = null
	path: string | null = null
	sheetId = 's1'
	options = {}
	version = 0
	editing = null
	refreshes = 0
	loads = 0
	markdown = { clear() {}, clearValues() {} }
	constructor(
		public host: { sheetRenamed?(from: string, to: string): void; showsSum?: boolean },
		public onChange: () => void = () => {}
	) {
		sessions.push(this)
	}
	load(spreadsheet: Spreadsheet) {
		this.spreadsheet = spreadsheet
		this.loads++
	}
	refreshExternal() {
		this.refreshes++
	}
	/** A cell being typed in, not committed yet: `commitEdit` puts it into the spreadsheet, as the grid does. */
	pendingEdit: ((spreadsheet: Spreadsheet) => Spreadsheet) | null = null
	commitEdit() {
		const edit = this.pendingEdit
		this.pendingEdit = null
		if (edit) this.apply(edit)
	}
	apply(change: (spreadsheet: Spreadsheet) => Spreadsheet) {
		this.spreadsheet = change(this.spreadsheet)
		this.onChange()
	}
	get workbook() {
		return new Workbook(this.spreadsheet)
	}
	/** The tab shown, as the session finds it. */
	get sheet() {
		return this.spreadsheet.sheets.find((s) => s.sheet === this.sheetId) ?? this.spreadsheet.sheets[0]
	}
	selection: unknown = null
	pendingReveal: unknown = null
	showSheet(sheetId: string) {
		this.sheetId = sheetId
	}
	usedSize() {
		return { rows: 1, cols: 1 }
	}
}

class ComponentStandIn {
	load() {}
	unload() {}
	addChild<T>(child: T) {
		return child
	}
	removeChild() {}
	registerEvent() {}
	register() {}
}

mock.module('obsidian', () => ({
	Component: ComponentStandIn,
	MarkdownRenderChild: class extends ComponentStandIn {
		constructor(public containerEl: unknown) {
			super()
		}
	},
	MarkdownRenderer: { render: async () => {} },
	MarkdownView: class {},
	Menu: class {},
	Modal: class {},
	Setting: class {},
	Notice: class {},
	Scope: class {},
	setIcon: () => {},
	// Runs at once: the waits don't matter here.
	debounce: (fn: () => void) => Object.assign(() => fn(), { cancel() {}, run() {} })
}))
/** What each read-only table drawn reads as the most it may grow to, in px, in the order they were drawn. */
const tableHeights: (() => number)[] = []
mock.module('./mount', () => ({ mountSheet: () => () => {}, mountSheetTable: (_target: unknown, _session: unknown, _area: unknown, maxHeight: () => number) => (tableHeights.push(maxHeight), () => {}) }))
mock.module('./session.svelte', () => ({ SheetSession: SessionStandIn, registerShortcuts: () => {} }))
mock.module('./SheetChartView.svelte', () => ({ default: {} }))
// A chart embed mounts its component through Svelte; nothing is drawn here.
mock.module('svelte', () => ({ mount: () => ({}), unmount: () => {}, flushSync: () => {}, untrack: <T>(fn: () => T) => fn() }))
/** What the rename notices said (Obsidian's `Notice`, with an undo button, needs the page). */
const notices: string[] = []
mock.module('../drawings/rename-notice', () => ({ renameNotice: (text: string) => void notices.push(text) }))

const { SheetEmbed, BlockSheet, blockAsMarkdown, joinedInNote } = await import('./inline-sheet')
const { MarkdownView } = await import('obsidian')
const { Workbook } = await import('./engine/workbook')

/** Links and embeds in a note's text, as Obsidian's metadata cache lists them. */
function linksIn(text: string) {
	const links: { link: string; original: string; position: { start: { offset: number }; end: { offset: number } } }[] = []
	const embeds: typeof links = []
	for (const match of text.matchAll(/(!?)\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)) {
		const ref = { link: match[2], original: match[0], position: { start: { offset: match.index! }, end: { offset: match.index! + match[0].length } } }
		;(match[1] ? embeds : links).push(ref)
	}
	return { links, embeds }
}

/** A vault in memory, with events that can be fired by hand. */
function fakeVault(notes: Record<string, { text: string; frontmatter?: Record<string, unknown> }>) {
	const text = new Map(Object.entries(notes).map(([name, note]) => [`${name}.md`, note.text]))
	const frontmatter = new Map(Object.entries(notes).map(([name, note]) => [`${name}.md`, note.frontmatter ?? {}]))
	const files = new Map([...text.keys()].map((path) => [path, { path, basename: path.replace(/\.md$/, ''), extension: 'md' } as unknown as TFile]))
	const handlers = new Map<string, ((...args: unknown[]) => void)[]>()
	const on = (name: string, callback: (...args: unknown[]) => void) => {
		handlers.set(name, [...(handlers.get(name) ?? []), callback])
		return {}
	}
	const app = {
		vault: {
			getFileByPath: (path: string) => files.get(path) ?? null,
			getMarkdownFiles: () => [...files.values()],
			cachedRead: async (file: TFile) => text.get(file.path)!,
			process: async (file: TFile, fn: (text: string) => string) => {
				const next = fn(text.get(file.path)!)
				text.set(file.path, next)
				return next
			},
			on
		},
		metadataCache: {
			on,
			getFileCache: (file: TFile) => ({ frontmatter: frontmatter.get(file.path), ...linksIn(text.get(file.path) ?? '') }),
			getFirstLinkpathDest: (name: string) => [...files.values()].find((f) => f.basename === name) ?? null
		},
		workspace: { on, getLeavesOfType: () => [], trigger: () => {} },
		fileManager: { generateMarkdownLink: () => '' },
		keymap: { pushScope() {}, popScope() {} },
		scope: {}
	}
	const settingsListeners: (() => void)[] = []
	const plugin = {
		app,
		settings: {
			data: { wysiwyg: { formatBarHover: true, formatBarActive: true }, spreadsheets: { embedRows: 15 }, math: { enabled: true, typesetAnswers: 'needed' } },
			onChange: (listener: () => void) => {
				settingsListeners.push(listener)
				return () => {}
			}
		}
	}
	const cells = { resolver: () => ({ variable: () => undefined, reference: () => null }), resolverAt: () => ({ variable: () => undefined, reference: () => null }) }
	return {
		app,
		plugin,
		cells,
		file: (name: string) => files.get(`${name}.md`)!,
		text: (name: string) => text.get(`${name}.md`)!,
		write: (name: string, next: string) => void text.set(`${name}.md`, next),
		/** Tells everything listening that the plugin's settings changed. */
		settingsChanged: () => settingsListeners.forEach((listener) => listener()),
		/** Fires a workspace or metadata event (`changed` for any note). */
		fire: (name: string, ...args: unknown[]) => handlers.get(name)?.forEach((callback) => callback(...args))
	}
}

/** A spreadsheet note holding `cells` on a first sheet "Old". */
const sheetNote = (cells: Record<string, string>) => `---\noxidian-sheet: true\n---\n${format.sheetBlock({ ...spreadsheetWith(cells), sheets: [{ sheet: 's1', name: 'Old', order: 0 }] })}\n`

/** A note naming the spreadsheet `name`'s tab "Old" in a link, an embed and a cell reference. */
const naming = (name: string) => `See [[${name}#Old]], ![[${name}#Old]] and {{${name}:'Old'!A1}}.`

/** Lets fire-and-forget work (saves, renames) finish. */
const settle = () => Bun.sleep(5)

/**
 * A real editor state holding `text`, as Live Preview's editor: each dispatch applied, then `landed` told the
 * new text (where the test unloads the block Live Preview would draw anew).
 */
function liveEditorWith(text: string) {
	let state = EditorState.create({ doc: text })
	const editor = {
		landed: (_text: string) => {},
		get state() {
			return state
		},
		dispatch(...specs: TransactionSpec[]) {
			state = state.update(...specs).state
			editor.landed(state.doc.toString())
		}
	}
	return editor
}

/** `![[Budget]]` (or `![[Budget#subpath]]`) shown in a note. */
async function embed(vault: ReturnType<typeof fakeVault>, subpath = '') {
	const containerEl = new ElementStandIn()
	const shown = new SheetEmbed(vault.plugin as never, vault.cells as never, { containerEl: containerEl as never }, vault.file('Budget'), subpath)
	await shown.loadFile()
	return { shown, session: sessions.at(-1)! }
}

/** An `oxidian-sheet` block in the note `name`, drawn as the first block there. */
async function block(vault: ReturnType<typeof fakeVault>, name: string) {
	const noteText = vault.text(name)
	const found = format.findSheetBlocks(noteText)[0]
	const ctx = {
		sourcePath: `${name}.md`,
		getSectionInfo: () => ({ text: noteText, lineStart: noteText.slice(0, found.from).split('\n').length - 1 }),
		addChild() {}
	}
	const drawn = new BlockSheet(vault.plugin as never, vault.cells as never, new ElementStandIn() as never, found.source, ctx as never, async () => vault.file(name))
	drawn.onload()
	await settle()
	return { drawn, session: sessions.at(-1)! }
}

describe('renaming a tab while editing in place', () => {
	test('in an embed: links and cell references in other notes follow, as from the sheet view', async () => {
		const vault = fakeVault({ Budget: { text: sheetNote({ A1: '1' }), frontmatter: { 'oxidian-sheet': true } }, Report: { text: naming('Budget') } })
		const { session } = await embed(vault)
		notices.length = 0
		session.host.sheetRenamed?.('Old', 'New')
		await settle()
		expect(vault.text('Report')).toBe("See [[Budget#New]], ![[Budget#New]] and {{Budget:New!A1}}.")
		expect(notices).toEqual(['Oxidian: updated 2 links to the renamed frame.', 'Oxidian: updated 1 cell reference to the renamed sheet.'])
	})

	test('in a spreadsheet note’s own sheet shown as Markdown: they follow too', async () => {
		const vault = fakeVault({ Budget: { text: sheetNote({ A1: '1' }), frontmatter: { 'oxidian-sheet': true } }, Report: { text: naming('Budget') } })
		const { session } = await block(vault, 'Budget')
		session.host.sheetRenamed?.('Old', 'New')
		await settle()
		expect(vault.text('Report')).toBe("See [[Budget#New]], ![[Budget#New]] and {{Budget:New!A1}}.")
	})

	test('in a block of an ordinary note: nothing names its tabs, so nothing elsewhere changes', async () => {
		const vault = fakeVault({ Plain: { text: `# Plain\n\n${format.sheetBlock(spreadsheetWith({ A1: '1' }))}\n` }, Report: { text: naming('Plain') } })
		const { session } = await block(vault, 'Plain')
		session.host.sheetRenamed?.('Old', 'New')
		await settle()
		expect(vault.text('Report')).toBe(naming('Plain'))
	})
})

describe('the selection’s sum', () => {
	test('is left out of embeds and blocks edited in place (only the sheet view shows it)', async () => {
		const vault = fakeVault({ Budget: { text: sheetNote({ A1: '1' }), frontmatter: { 'oxidian-sheet': true } } })
		expect((await embed(vault)).session.host.showsSum).toBeUndefined()
		expect((await block(vault, 'Budget')).session.host.showsSum).toBeUndefined()
	})
})

describe('the colour pickers’ palette', () => {
	// Mutant killed: an embed's or a block's host made without the plugin's colour host (no tabs, no palette).
	test('an embed and a block edited in place offer the person’s own colours, from the settings', async () => {
		const vault = fakeVault({ Budget: { text: sheetNote({ A1: '1' }), frontmatter: { 'oxidian-sheet': true } } })
		Object.assign(vault.plugin.settings.data, { colors: { palette: ['#abcdef'] } })
		for (const { session } of [await embed(vault), await block(vault, 'Budget')]) {
			expect((session.host as { colors?: { palette(): readonly string[] } }).colors?.palette()).toEqual(['#abcdef'])
		}
	})
})

describe('an embed of a sheet hiding its headings', () => {
	test('is drawn as tall as its rows only: the column letters it hides take no room (mutant: their room kept)', async () => {
		/** The most an embed of Budget grows to when its sheet line has `extra`. */
		const capWith = async (extra: object) => {
			const note = `---\noxidian-sheet: true\n---\n${format.sheetBlock({ ...spreadsheetWith({ A1: '1' }), sheets: [{ sheet: 's1', name: 'Old', order: 0, ...extra }] })}\n`
			await embed(fakeVault({ Budget: { text: note, frontmatter: { 'oxidian-sheet': true } } }))
			return tableHeights.at(-1)!()
		}
		const shown = await capWith({})
		// (15 rows shown, the vault's setting, at 24px, under 24px of letters and over 16px of scrollbar and borders.)
		expect(shown).toBe(24 + 15 * 24 + 16)
		expect(await capWith({ headings: false })).toBe(shown - 24)
		expect(await capWith({ gridlines: false })).toBe(shown)
	})

	test('hidden or shown while the embed is open, it is read again: the table follows (mutant: worked out once, as drawn)', async () => {
		const { session } = await embed(fakeVault({ Budget: { text: sheetNote({ A1: '1' }), frontmatter: { 'oxidian-sheet': true } } }))
		const maxHeight = tableHeights.at(-1)!
		const shown = maxHeight()
		session.load({ ...session.spreadsheet, sheets: session.spreadsheet.sheets.map((sheet) => ({ ...sheet, headings: false as const })) })
		expect(maxHeight()).toBe(shown - 24)
	})
})

describe('following the settings', () => {
	test('a changed setting reaches an embed’s and a block’s cells, as it does the sheet view’s', async () => {
		const vault = fakeVault({ Budget: { text: sheetNote({ A1: '1' }), frontmatter: { 'oxidian-sheet': true } } })
		const shown = (await embed(vault)).session
		const drawn = (await block(vault, 'Budget')).session
		expect(shown.options).toMatchObject({ typesetAnswers: 'needed' })
		vault.plugin.settings.data.math.typesetAnswers = 'never'
		vault.settingsChanged()
		expect(shown.options).toMatchObject({ typesetAnswers: 'never' })
		expect(drawn.options).toMatchObject({ typesetAnswers: 'never' })
	})
})

describe('reloading on every metadata change', () => {
	test('an embed parses its note again only when the note’s text changed', async () => {
		const vault = fakeVault({ Budget: { text: sheetNote({ A1: '1' }), frontmatter: { 'oxidian-sheet': true } }, Other: { text: '' } })
		const { session } = await embed(vault)
		const parses = spyOn(format, 'readSheetNote')
		try {
			const refreshes = session.refreshes
			vault.fire('changed', vault.file('Other'))
			await settle()
			expect(parses).not.toHaveBeenCalled()
			expect(session.refreshes).toBe(refreshes + 1)
			// Budget itself changed: read and shown.
			vault.write('Budget', sheetNote({ A1: '2' }))
			vault.fire('changed', vault.file('Budget'))
			await settle()
			expect(parses).toHaveBeenCalledTimes(1)
			expect(session.spreadsheet.cells.find((c) => c.cell === 'A1')?.input).toBe('2')
		} finally {
			parses.mockRestore()
		}
	})

	test('a chart embed parses its note again only when the note’s text changed', async () => {
		const chart = { chart: 'c1', name: 'Spending', sheet: 's1', anchor: { cell: 'C1', dx: 0, dy: 0, width: 300, height: 200 }, definition: { type: 'column', data: { range: 'A1:A2' } } }
		const withChart = (a1: string) => `---\noxidian-sheet: true\n---\n${format.sheetBlock({ ...spreadsheetWith({ A1: a1 }), charts: [chart as never] })}\n`
		const vault = fakeVault({ Budget: { text: withChart('1'), frontmatter: { 'oxidian-sheet': true } }, Other: { text: '' } })
		const { session } = await embed(vault, 'Spending')
		const parses = spyOn(format, 'readSheetNote')
		try {
			const refreshes = session.refreshes
			vault.fire('changed', vault.file('Other'))
			await settle()
			expect(parses).not.toHaveBeenCalled()
			expect(session.refreshes).toBe(refreshes + 1)
			vault.write('Budget', withChart('2'))
			vault.fire('changed', vault.file('Budget'))
			await settle()
			expect(session.spreadsheet.cells.find((c) => c.cell === 'A1')?.input).toBe('2')
		} finally {
			parses.mockRestore()
		}
	})

	test('a block parses its text again only when it changed', async () => {
		const vault = fakeVault({ Note: { text: `# Note\n\n${format.sheetBlock(spreadsheetWith({ A1: '1' }))}\n` }, Other: { text: '' } })
		const { session } = await block(vault, 'Note')
		const parses = spyOn(format, 'parseSheet')
		try {
			const refreshes = session.refreshes
			vault.fire('changed', vault.file('Other'))
			await settle()
			expect(parses).not.toHaveBeenCalled()
			expect(session.refreshes).toBe(refreshes + 1)
		} finally {
			parses.mockRestore()
		}
	})
})

describe('turning a block into a Markdown table', () => {
	test("a cell's Markdown emphasis comes along round its value", () => {
		const spreadsheet = spreadsheetWith({ A1: '**Total**', B1: '**=SUM(B2:B3)**', B2: '*2*', B3: '3' })
		const table = blockAsMarkdown(spreadsheet, new Workbook(spreadsheet))
		expect(table).toContain('| **Total** | **5** |')
		expect(table).toContain('| *2* |')
	})
})

/*
	A block's comments go into the note holding it (`comments/hosts/note-comments.ts`): while the note is open in an
	editor, through it and outside its undo, never on disk under it nor as an ordinary edit; and a note this
	person may only read (its editor read-only, as sync binds such a share) refuses them, as the note host does.
*/
describe('a block’s comments with its note open in an editor (mutant: written on disk, or as an ordinary edit)', () => {
	/** An editor holding `text`: what it was asked to change, applied. */
	function editorWith(text: string, readOnly = false) {
		const dispatched: { changes: Edit[]; annotations?: unknown; userEvent?: string }[] = []
		const cm = {
			dispatched,
			state: { readOnly, doc: { toString: () => text } },
			dispatch(spec: { changes: Edit[]; annotations?: unknown; userEvent?: string }) {
				dispatched.push(spec)
				text = applyEdits(text, spec.changes)
			}
		}
		return cm
	}

	/** A block in `Plan`, with `Plan` open in an editor (read-only when asked; `live`: a real editor state) and comments set up. */
	async function blockInOpenNote(readOnly = false, isLive = false) {
		const vault = fakeVault({ Plan: { text: `# Plan\n\n${format.sheetBlock(spreadsheetWith({ A1: '1' }))}\n` } })
		const onDisk = vault.text('Plan')
		const cm = editorWith(onDisk, readOnly)
		const live = isLive ? liveEditorWith(onDisk) : null
		const shown = live ?? cm
		const view = Object.assign(Object.create(MarkdownView.prototype), { containerEl: { contains: () => true }, file: { path: 'Plan.md' }, getMode: () => 'source', editor: { cm: shown, getValue: () => shown.state.doc.toString() } })
		vault.app.workspace.getLeavesOfType = ((type: string) => (type === 'markdown' ? [{ view }] : [])) as never
		Object.assign(vault.plugin, { comments: { attach: () => () => {}, gate: () => null } })
		Object.assign(globalThis, { createDiv: () => new ElementStandIn() })
		const { drawn, session } = await block(vault, 'Plan')
		const comments = (session.host as { comments?: { write(change: unknown): Promise<void>; cannotWrite(): string | null } }).comments!
		return { vault, onDisk, cm, comments, drawn, session, live }
	}

	const thread = { type: 'thread' as const, id: 't0000001', by: 'p1', name: 'Ann', at: '2026-12-01T10:00:00Z' }

	test('go into the editor outside its undo; the note on disk is left to the editor’s own save', async () => {
		const { vault, onDisk, cm, comments } = await blockInOpenNote()
		await comments.write({ section: (text: string) => [appendLines(text, [thread])], undoable: false })
		expect(vault.text('Plan')).toBe(onDisk)
		expect(cm.dispatched).toHaveLength(1)
		expect(cm.dispatched[0].userEvent).toBe('oxidian.comments')
		expect(cm.dispatched[0].annotations).toMatchObject({ type: Transaction.addToHistory, value: false })
		expect(readLines(cm.state.doc.toString()).map((line) => line.id)).toEqual(['t0000001'])
	})

	test('a read-only note (a share this person may only read) refuses, writing nothing', async () => {
		const { vault, onDisk, cm, comments } = await blockInOpenNote(true)
		expect(comments.cannotWrite()).toBe('This note is read-only.')
		await expect(comments.write({ section: (text: string) => [appendLines(text, [thread])], undoable: false })).rejects.toThrow('read-only')
		expect(cm.dispatched).toEqual([])
		expect(vault.text('Plan')).toBe(onDisk)
	})

	test('in Live Preview, one step carries its cell, the cell being typed in and its lines; the old block, unloaded as that lands, saves nothing (mutant: the block still unsaved when it goes, or the typing left out)', async () => {
		const { vault, onDisk, comments, drawn, session, live } = await blockInOpenNote(false, true)
		// A cell being typed in when Send is pressed: the write takes it, as Done would.
		session.pendingEdit = (spreadsheet) => ({ ...spreadsheet, cells: [...spreadsheet.cells, { sheet: 's1', cell: 'B1', input: 'typed' }] })
		const blockOf = (text: string) => format.findSheetBlocks(text)[0].source
		// Live Preview: the change that rewrites the block destroys the old one while it lands.
		let unloaded = false
		live!.landed = (text) => {
			if (unloaded || blockOf(text) === blockOf(onDisk)) return
			unloaded = true
			drawn.onunload()
		}
		const thread = { type: 'thread' as const, id: 't0000003', by: 'p1', name: 'Ann', at: '2026-12-01T10:00:00Z' }
		await comments.write({ section: (text: string) => [appendLines(text, [thread])], anchor: { kind: 'add', thread: 't0000003', draft: { at: { x: 0, y: 0 }, spot: { sheet: session.sheetId, cell: 'A1' } } }, undoable: true })
		await settle()

		expect(unloaded).toBe(true)
		// Nothing on disk: the old block's way out would write the sheet there, then merged into the editor.
		expect(vault.text('Plan')).toBe(onDisk)
		const text = live!.state.doc.toString()
		expect(blockOf(text)).toContain('t0000003')
		expect(blockOf(text)).toContain('"cell":"B1","input":"typed"')
		expect(readLines(text).map((line) => line.id)).toEqual(['t0000003'])
	})
})

/** What sync's files on demand answer, for a note that is only its placeholder here. */
const placeholderEngine = { placeholderOf: () => ({ size: 10 }), placeholderMayChange: () => false, downloadNow: async () => false }

describe("a sheet block's comment into a note that is only sync's placeholder (mutant: the block's own guard dropped)", () => {
	test('refuses before its cell is changed, so the block has nothing to save into the placeholder when it goes', async () => {
		const vault = fakeVault({ Plan: { text: `# Plan\n\n${format.sheetBlock(spreadsheetWith({ A1: '1' }))}\n` } })
		const onDisk = vault.text('Plan')
		Object.assign(vault.plugin, { comments: { attach: () => () => {}, gate: () => null }, sync: { engine: placeholderEngine } })
		Object.assign(globalThis, { createDiv: () => new ElementStandIn() })
		const { drawn, session } = await block(vault, 'Plan')
		const comments = (session.host as { comments?: { write(change: unknown): Promise<void> } }).comments!
		const before = session.spreadsheet
		const thread = { type: 'thread' as const, id: 't0000004', by: 'p1', name: 'Ann', at: '2026-12-01T10:00:00Z' }
		const write = comments.write({ section: (text: string) => [appendLines(text, [thread])], anchor: { kind: 'add', thread: 't0000004', draft: { at: { x: 0, y: 0 }, spot: { sheet: session.sheetId, cell: 'A1' } } }, undoable: true })
		await expect(write).rejects.toMatchObject({ name: 'NotOnDevice' })
		expect(session.spreadsheet).toBe(before)
		drawn.onunload()
		await settle()
		expect(vault.text('Plan')).toBe(onDisk)
	})
})

describe("a sheet block's new comment (mutant: the cell saved as an edit of its own)", () => {
	test('its cell and its first lines go into the note in one write; the block drawn anew goes on editing', async () => {
		const vault = fakeVault({ Plan: { text: `# Plan\n\n${format.sheetBlock(spreadsheetWith({ A1: '1' }))}\n` } })
		let writes = 0
		const process = vault.app.vault.process
		vault.app.vault.process = ((file: TFile, fn: (text: string) => string) => (writes++, process(file, fn))) as never
		let scopes = 0
		vault.app.keymap.pushScope = () => void scopes++
		const replies: string[] = []
		Object.assign(vault.plugin, { comments: { attach: () => () => {}, gate: () => null, reply: (_host: unknown, thread: string) => void replies.push(thread) } })
		Object.assign(globalThis, { createDiv: () => new ElementStandIn() })
		const { session } = await block(vault, 'Plan')
		const comments = (session.host as { comments?: { write(change: unknown): Promise<void> } }).comments!
		const thread = { type: 'thread' as const, id: 't0000002', by: 'p1', name: 'Ann', at: '2026-12-01T10:00:00Z' }
		await comments.write({ section: (text: string) => [appendLines(text, [thread])], anchor: { kind: 'add', thread: 't0000002', draft: { at: { x: 0, y: 0 }, spot: { sheet: session.sheetId, cell: 'A1' } } }, undoable: true })

		expect(writes).toBe(1)
		const text = vault.text('Plan')
		const found = format.findSheetBlocks(text)[0]
		expect(found.source).toContain('t0000002')
		expect(readLines(text).map((line) => line.id)).toEqual(['t0000002'])

		// Live Preview draws the block anew with its new text: that block starts editing at once (once only).
		const before = scopes
		const redrawn = async () => {
			const ctx = { sourcePath: 'Plan.md', getSectionInfo: () => null, addChild() {} }
			new BlockSheet(vault.plugin as never, vault.cells as never, new ElementStandIn() as never, found.source, ctx as never, async () => vault.file('Plan')).onload()
			await settle()
		}
		await redrawn()
		expect(scopes).toBe(before + 1)
		// Its card open, to reply at once.
		expect(replies).toEqual(['t0000002'])
		await redrawn()
		expect(scopes).toBe(before + 1)
	})
})

/*
	What she typed in a block and what somebody else made of it meanwhile, in one (`joinedInNote`). Hers is always the first of the
	two; `clash` is that she is told, with hers to copy.
*/
describe('what two people make of the same spreadsheet block', () => {
	const type = (spreadsheet: Spreadsheet, cells: Record<string, string>, sheet = 's1') => Object.entries(cells).reduce((all, [cell, text]) => input(all, sheet, parseCell(cell)!, text), spreadsheet)
	const range = (from: string, to = from) => ({ start: parseCell(from)!, end: parseCell(to)! })
	/** What each cell holds, by tab and place; in the order of the tabs. */
	const held = ({ sheets, cells }: Spreadsheet) => Object.fromEntries(cells.map(({ sheet, cell, input }) => [`${sheets.find((one) => one.sheet === sheet)!.name}!${cell}`, input]).sort(([a], [b]) => (a! < b! ? -1 : 1)))
	const tabs = ({ sheets }: Spreadsheet) => sheets.map(({ name }) => name)
	/** What a cell shows. */
	const shows = (spreadsheet: Spreadsheet, cell: string, sheet = 's1') => new Workbook(spreadsheet).value(sheet, parseCell(cell)!.row, parseCell(cell)!.col)
	const saved = (spreadsheet: Spreadsheet) => format.parseSheet(format.serializeSheet(spreadsheet))
	const join = (base: Spreadsheet, hers: Spreadsheet, his: Spreadsheet) => joinedInNote(saved(base), saved(hers), saved(his))

	describe('lines that read the same', () => {
		const counts = () => spreadsheetWith({ A1: 'Count', A2: '0', A3: '0', A4: '0' })

		// Mutant killed: a line that is there once less counted as one that is elsewhere.
		test('of three counts of 0, two are filled in: hers is in too', () => {
			for (const [hers, his] of [[{ C1: 'hers' }, { A2: '3', A3: '4' }], [{ A2: '3', A3: '4' }, { C1: 'hers' }]] as Record<string, string>[][]) {
				const joined = join(counts(), type(counts(), hers), type(counts(), his))!
				expect([held(joined.value), joined.clash]).toEqual([{ 'Sheet 1!A1': 'Count', 'Sheet 1!A2': '3', 'Sheet 1!A3': '4', 'Sheet 1!A4': '0', 'Sheet 1!C1': 'hers' }, false])
			}
		})

		test('the same across: of three columns of 0, two are filled in', () => {
			const base = spreadsheetWith({ A1: '0', B1: '0', C1: '0' })
			expect(held(join(base, type(base, { A3: 'hers' }), type(base, { A1: '3', B1: '4' }))!.value)).toEqual({ 'Sheet 1!A1': '3', 'Sheet 1!A3': 'hers', 'Sheet 1!B1': '4', 'Sheet 1!C1': '0' })
		})

		test('rows that read a tab he renames: hers is in, and all of them read it', () => {
			const base = spreadsheetWith({ A1: '=Costs!B9', A2: '=Costs!B9', A3: '=Costs!B9', 'Costs!B9': '7' }, ['Costs'])
			const { value, clash } = join(base, type(base, { C1: '=Costs!B9*2' }), renameSheetTo(base, 's2', 'Plan'))!
			expect([shows(value, 'A1'), shows(value, 'A3'), shows(value, 'C1'), tabs(value), clash]).toEqual([7, 7, 14, ['Sheet 1', 'Plan'], false])
		})

		test('he deletes a tab with three rows of 0: hers on another tab is in', () => {
			const base = spreadsheetWith({ A1: 'Sum', 'Costs!A1': '0', 'Costs!A2': '0', 'Costs!A3': '0' }, ['Costs'])
			const { value, clash } = join(base, type(base, { C1: 'hers' }), deleteSheet(base, 's2'))!
			expect([held(value), clash]).toEqual([{ 'Sheet 1!A1': 'Sum', 'Sheet 1!C1': 'hers' }, false])
		})

		// (Which of them are gone nobody can tell: it reads as if the last were cleared, and every value stands beside its own.)
		test('he deletes two of four rows of 0, the last there are: joined, and what she typed beside one of them stays', () => {
			const base = type(counts(), { A5: '0' })
			const { value, clash } = join(base, type(base, { B2: 'first', B5: 'last' }), deleteLines(base, 's1', 'row', 1, 2))!
			expect([held(value), clash]).toEqual([{ 'Sheet 1!A1': 'Count', 'Sheet 1!A2': '0', 'Sheet 1!A3': '0', 'Sheet 1!B2': 'first', 'Sheet 1!B5': 'last' }, false])
		})

		// Mutant killed: joined, and her number not in the sum, which has got shorter with the rows.
		test('he deletes two of four rows of 0 that a sum adds up: not joined, as a number typed in the last would be left out of it', () => {
			const base = type(counts(), { A5: '0', C1: '=SUM(A2:A5)' })
			const deleted = deleteLines(base, 's1', 'row', 1, 2)
			expect(held(deleted)['Sheet 1!C1']).toBe('=SUM(A2:A3)')
			expect(join(base, type(base, { A5: '9' }), deleted)).toBeNull()
			expect(join(base, deleted, type(base, { A5: '9' }))).toBeNull()
		})

		test('the same for a sum on another tab, and for columns', () => {
			const rows = spreadsheetWith({ A1: '=SUM(Costs!A1:A3)', 'Costs!A1': '0', 'Costs!A2': '0', 'Costs!A3': '0' }, ['Costs'])
			expect(join(rows, type(rows, { A3: '9' }, 's2'), deleteLines(rows, 's2', 'row', 0, 2))).toBeNull()
			const cols = spreadsheetWith({ A3: '=SUM(A1:C1)', A1: '0', B1: '0', C1: '0' })
			expect(join(cols, type(cols, { C1: '9' }), deleteLines(cols, 's1', 'col', 1, 2))).toBeNull()
		})

		// Mutants killed: any formula that reads other cells now taken for one that followed a deleted row; one that got shorter by hand.
		test('he only changes what a formula reads, or clears a cell too: joined', () => {
			const base = type(counts(), { C1: '=SUM(A2:A3)' })
			for (const his of [type(base, { C1: '=SUM(A2:A4)', A4: '' }), type(base, { C1: '=SUM(A2:A2)' })]) expect(held(join(base, type(base, { D1: 'hers' }), his)!.value)).toEqual({ ...held(his), 'Sheet 1!D1': 'hers' })
		})

		// Mutants killed: refused where a range is only pointed elsewhere, or begins later; a time in a text read as rows; a note's value as columns.
		test('he points a formula elsewhere while she types in what it read: joined', () => {
			const base = type(spreadsheetWith({ B1: 'Amount', B2: '1', B3: '2', B4: '3', B5: '4', C2: '9', H1: 'x' }), { A1: '=SUM(B2:B5)' })
			for (const [was, now, hers] of [
				['=SUM(B2:B5)', '=SUM(C2:C5)', 'B3'],
				['=SUM(B1:B5)', '=SUM(B2:B5)', 'B1'],
				['=SUM(B2:B3)', '=SUM(B4:B5)', 'B2'],
				['="Open 9:30"', '="Open 9:15"', 'B20'],
				['=TEXT(B2,"h:mm")', '=TEXT(B2,"hh:mm")', 'H1'],
				['={{Budget:B2}}', '={{Budget:C2}}', 'B3']
			]) {
				const [begun, his] = [type(base, { A1: was }), type(base, { A1: now })]
				expect(held(join(begun, type(begun, { [hers]: 'hers' }), his)!.value)).toEqual({ ...held(his), [`Sheet 1!${hers}`]: 'hers' })
			}
		})

		test('he deletes some of them with another row below, or puts one in between: not joined, as rows moved', () => {
			const base = type(counts(), { A5: 'Total' })
			for (const his of [deleteLines(base, 's1', 'row', 1, 1), deleteLines(base, 's1', 'row', 1, 2), insertLines(base, 's1', 'row', 2, 1)]) expect(join(base, type(base, { C1: 'hers' }), his)).toBeNull()
			expect(join(counts(), type(counts(), { C1: 'hers' }), insertLines(counts(), 's1', 'row', 2, 1))).toBeNull()
		})
	})

	describe('tabs', () => {
		/** Three tabs; the first reads the two others. */
		const base = () => spreadsheetWith({ A1: '=Costs!A1', B1: "='Costs new'!A1", 'Costs!A1': '7', 'Costs!A2': 'old', 'Costs new!A1': '100' }, ['Costs', 'Costs new'])
		/** The tab Costs gone, and the other named so. */
		const replaced = (spreadsheet: Spreadsheet) => renameSheetTo(deleteSheet(spreadsheet, 's2'), 's3', 'Costs')
		const chart = (on: string, title: string) => ({ chart: 'c1', sheet: on, anchor: { cell: 'D1', dx: 0, dy: 0, width: 9, height: 9 }, definition: { type: 'bar', data: { range: 'Costs!A1:A2' }, title } }) as never
		const withChart = (title: string) => ({ ...base(), charts: [chart('s2', title)] })

		// Mutant killed: names settled after the formulas, his reading the old tab.
		test('he puts another tab in the place of one she types in: his formula reads what he meant, that tab stays gone, and she is told', () => {
			const { value, clash } = join(base(), type(base(), { C1: '5' }, 's2'), replaced(base()))!
			expect([shows(value, 'B1'), tabs(value), clash]).toEqual([100, ['Sheet 1', 'Costs'], true])
			expect(held(value)).toEqual({ 'Costs!A1': '100', 'Sheet 1!A1': '=#REF!', 'Sheet 1!B1': '=Costs!A1' })
		})

		// Mutant killed: her new formula reading the tab that has the name now.
		test('and a formula she typed meanwhile to read the old one doesn’t read the new one: she is told', () => {
			const { value, clash } = join(base(), type(base(), { C1: '=Costs!A1', C2: "='Costs new'!A1" }), replaced(base()))!
			expect([held(value)['Sheet 1!C1'], shows(value, 'C2'), clash]).toEqual(['=#REF!', 100, true])
		})

		test('she puts another tab in the place of one he types in: his is whole, both read what was meant, and she is told', () => {
			const { value, clash } = join(base(), type(replaced(base()), { C2: '=Costs!A1' }), type(base(), { C1: '5', A1: '8' }, 's2'))!
			expect([shows(value, 'A1'), shows(value, 'B1'), shows(value, 'C2'), tabs(value), clash]).toEqual([8, 100, 100, ['Sheet 1', 'Costs', 'Costs new'], true])
			expect(held(value)).toMatchObject({ 'Costs!A1': '8', 'Costs!A2': 'old', 'Costs!C1': '5' })
		})

		// Mutant killed: a tab in another place taken for one that was changed.
		test.each([
			['drags a tab', (one: Spreadsheet) => moveSheet(one, 's3', 0)],
			['copies one', (one: Spreadsheet) => duplicateSheet(one, 's3', () => 0.3).spreadsheet]
		])('one deletes a tab, the other only %s: it stays deleted, and nothing is said', (_, other) => {
			for (const [hers, his] of [[other(base()), deleteSheet(base(), 's2')], [deleteSheet(base(), 's2'), other(base())]]) {
				const { value, clash } = join(base(), hers, his)!
				expect([value.sheets.some(({ sheet }) => sheet === 's2'), Object.keys(held(value)).filter((at) => at.startsWith('Costs!')), clash]).toEqual([false, [], false])
				expect(value.sheets.length).toBe(other(base()).sheets.length - 1)
			}
		})

		// Mutants killed: the tab back with nothing in it but her cell; back though only its look or a chart on it was changed.
		test.each([
			['types a cell in it', (one: Spreadsheet) => type(one, { C1: '5' }, 's2')],
			['types over one in it', (one: Spreadsheet) => type(one, { A2: 'new' }, 's2')],
			['makes a column wider in it', (one: Spreadsheet) => setSizes(one, 's2', 'col', [0], 200)],
			['renames it', (one: Spreadsheet) => renameSheetTo(one, 's2', 'Plan')],
			['changes a chart on it', (one: Spreadsheet) => ({ ...one, charts: [chart('s2', 'New title')] })]
		])('he deletes a tab, she %s: it stays deleted, and she is told', (_, hers) => {
			const { value, clash } = join(withChart('Costs'), hers(withChart('Costs')), deleteSheet(withChart('Costs'), 's2'))!
			expect([tabs(value), held(value), value.charts, clash]).toEqual([['Sheet 1', 'Costs new'], { 'Costs new!A1': '100', 'Sheet 1!A1': '=#REF!', 'Sheet 1!B1': "='Costs new'!A1" }, [], true])
		})

		test('one deletes a tab, the other only clears a cell in it, or deletes it too: it stays deleted, and nothing is said, as nothing is missing', () => {
			for (const other of [clearRanges(base(), 's2', [range('A2')], 'contents'), deleteSheet(base(), 's2')])
				for (const [hers, his] of [[other, deleteSheet(base(), 's2')], [deleteSheet(base(), 's2'), other]]) {
					const { value, clash } = join(base(), hers, his)!
					expect([tabs(value), clash]).toEqual([['Sheet 1', 'Costs new'], false])
				}
		})

		test.each([
			['types a cell in it', (one: Spreadsheet) => type(one, { C1: '5' }, 's2')],
			['makes a column wider in it', (one: Spreadsheet) => setSizes(one, 's2', 'col', [0], 200)],
			['types a formula that reads it', (one: Spreadsheet) => type(one, { C1: '=Costs!A1' })],
			['makes a chart that reads it', (one: Spreadsheet) => ({ ...one, charts: [...one.charts, { ...(chart('s1', 'Mine') as object), chart: 'c2' } as never] })],
			['renames it', (one: Spreadsheet) => renameSheetTo(one, 's2', 'Plan')],
			['changes a chart on it', (one: Spreadsheet) => ({ ...one, charts: [chart('s2', 'New title')] })]
		])('she deletes a tab, he %s: it is there as he has it, all that reads it still does, and she is told', (_, his) => {
			const there = saved(his(withChart('Costs')))
			const { value, clash } = join(withChart('Costs'), type(deleteSheet(withChart('Costs'), 's2'), { D1: 'hers' }), there)!
			expect([held(value), value.charts, tabs(value), shows(value, 'A1'), clash]).toEqual([{ ...held(there), 'Sheet 1!D1': 'hers' }, there.charts, tabs(there), 7, true])
		})

		test('each deletes the only tab that the other one leaves: his is there, and she is told', () => {
			const two = spreadsheetWith({ A1: '1', 'Costs!A1': '7' }, ['Costs'])
			const { value, clash } = join(two, deleteSheet(two, 's2'), deleteSheet(two, 's1'))!
			expect([held(value), clash]).toEqual([{ 'Costs!A1': '7' }, true])
		})

		test('he deletes every tab there was for a new one, she types in one of them: his is there alone, and she is told', () => {
			const one = spreadsheetWith({ A1: '1' })
			const { value, clash } = join(one, type(one, { B1: 'hers' }), deleteSheet(addSheet(one, () => 0.5).spreadsheet, 's1'))!
			expect([tabs(value), held(value), clash]).toEqual([['Sheet 2'], {}, true])
		})

		test('she deletes a tab, and he clears the cell that reads it, or deletes one that it reads: nothing is said', () => {
			const read = type(base(), { B1: "='Costs new'!A1" }, 's2')
			for (const his of [clearRanges(read, 's1', [range('A1')], 'contents'), deleteSheet(read, 's3')]) {
				const { value, clash } = join(read, deleteSheet(read, 's2'), his)!
				expect([tabs(value), clash]).toEqual([tabs(his).filter((name) => name !== 'Costs'), false])
			}
		})

		test('he takes the one text that a tab has to another, and deletes it: joined, as no rows moved', () => {
			expect(join(base(), type(base(), { D1: 'hers' }), type(deleteSheet(base(), 's2'), { D9: 'old' }))).toMatchObject({ clash: false })
		})

		test('he deletes a tab that a chart reads, she gives its name to another: the chart doesn’t read that one', () => {
			const on = (one: Spreadsheet) => ({ ...one, charts: [chart('s1', 'T')] })
			const { value } = join(on(base()), renameSheetTo(renameSheetTo(on(base()), 's2', 'Old'), 's3', 'Costs'), on(deleteSheet(base(), 's2')))!
			expect([tabs(value), value.charts[0]]).toMatchObject([['Sheet 1', 'Costs'], { definition: { data: { range: "'Costs (2)'!A1:A2" } } }])
		})

		/** A new tab, and a formula of the first that reads it. */
		const added = (spreadsheet: Spreadsheet, id: string, text: string, cell: string) => type({ ...spreadsheet, sheets: [...spreadsheet.sheets, { sheet: id, name: 'New', order: 3 }], cells: [...spreadsheet.cells, { sheet: id, cell: 'A1', input: text }] }, { [cell]: '=New!A1' })

		// Mutant killed: hers named after how many tabs there are.
		test('each puts in a tab of the same name: hers is named near it, and each formula reads its own', () => {
			const { value, clash } = join(base(), added(base(), 'n1', 'hers', 'D1'), added(base(), 'n2', 'his', 'D2'))!
			expect([tabs(value).sort(), shows(value, 'D1'), shows(value, 'D2'), clash]).toEqual([['Costs', 'Costs new', 'New', 'New (2)', 'Sheet 1'], 'hers', 'his', false])
		})

		test('and where there is one named so already, hers is named after that', () => {
			const three = { ...base(), sheets: [...base().sheets, { sheet: 's4', name: 'new (2)', order: 3 }] }
			expect(tabs(join(three, added(three, 'n1', 'hers', 'D1'), added(three, 'n2', 'his', 'D2'))!.value).sort()).toEqual(['Costs', 'Costs new', 'New', 'New (3)', 'Sheet 1', 'new (2)'])
		})

		// Mutant killed: the chart reading the tab that has the name now.
		test('she makes a chart of a tab he puts another in the place of: it doesn’t read that one, and she is told', () => {
			const { value, clash } = join(base(), { ...base(), charts: [chart('s1', 'Hers')] }, replaced(base()))!
			expect([value.charts.map(({ definition }) => (definition as { data: { range: string } }).data.range), tabs(value), clash]).toEqual([["'Costs (2)'!A1:A2"], ['Sheet 1', 'Costs'], true])
		})

		test('she gives a tab the name that he gives another: it keeps the one it had, each formula reads its own, and she is told', () => {
			const { value, clash } = join(base(), renameSheetTo(base(), 's2', 'Plan'), renameSheetTo(base(), 's3', 'plan'))!
			expect([tabs(value), shows(value, 'A1'), shows(value, 'B1'), clash]).toEqual([['Sheet 1', 'Costs', 'plan'], 7, 100, true])
		})

		test('she gives two tabs each other’s name while he types formulas reading them: they read what he meant', () => {
			const swapped = renameSheetTo(renameSheetTo(renameSheetTo(base(), 's2', 'x'), 's3', 'Costs'), 's2', 'Costs new')
			const { value, clash } = join(base(), swapped, type(base(), { C1: '=Costs!A1', C2: "='Costs new'!A1" }))!
			expect([tabs(value), shows(value, 'C1'), shows(value, 'C2'), clash]).toEqual([['Sheet 1', 'Costs new', 'Costs'], 7, 100, false])
		})
	})

	describe('what she is told of', () => {
		const list = () => createFilter(spreadsheetWith({ A1: 'Name', B1: 'Kr', A2: 'Bo', B2: '5', A3: 'Ann', B3: '3' }), 's1', range('A1', 'B3'))
		const only = (spreadsheet: Spreadsheet, col: number, ...hidden: string[]) => setColumnFilter(spreadsheet, 's1', col, { hidden })

		// Mutant killed: her choice gone with the filter, without a word.
		test('she filters a column, he takes the filter off: it is off, and she is told', () => {
			const { value, clash } = join(list(), only(list(), 0, 'Bo'), removeFilter(list(), 's1'))!
			expect([value.sheets[0].filter, clash]).toEqual([undefined, true])
		})

		test('he filters a column, she takes the filter off: his is there, and she is told', () => {
			const { value, clash } = join(list(), removeFilter(list(), 's1'), only(list(), 0, 'Bo'))!
			expect([value.sheets[0].filter, clash]).toEqual([{ range: 'A1:B3', columns: { 0: { hidden: ['Bo'] } } }, true])
		})

		test('one takes the filter off, the other does nothing to it: it is off, and nothing is said', () => {
			for (const [hers, his] of [[removeFilter(list(), 's1'), type(list(), { D1: 'his' })], [type(list(), { D1: 'hers' }), removeFilter(list(), 's1')]]) {
				const { value, clash } = join(list(), hers, his)!
				expect([value.sheets[0].filter, clash]).toEqual([undefined, false])
			}
		})

		test('both put a comment on one cell: both are there, and nothing is said', () => {
			const on = (thread: string) => ({ ...list(), cells: list().cells.map((cell) => (cell.cell === 'A2' ? { ...cell, comments: [{ thread }] } : cell)) })
			const { value, clash } = join(list(), on('hers'), on('his'))!
			expect([value.cells.find(({ cell }) => cell === 'A2')!.comments!.map(({ thread }) => thread).sort(), clash]).toEqual([['hers', 'his'], false])
		})

		test('she puts a row in and nobody else changes anything: hers is there', () => {
			const hers = insertLines(list(), 's1', 'row', 1, 1)
			expect(join(list(), hers, list())).toEqual({ value: saved(hers), clash: false })
		})

		// Mutant killed: told of a clash as the two lists differ.
		test('he merged the cells that she merged, and more; or hides what she hides, and more: hers is all in, and nothing is said', () => {
			const merged = (...rows: number[]) => mergeCells(list(), 's1', rows.map((row) => range(`A${row}`, `B${row}`)))
			expect(join(list(), merged(5), merged(5, 6))).toMatchObject({ value: { sheets: [{ merges: ['A5:B5', 'A6:B6'] }] }, clash: false })
			expect(join(list(), only(list(), 0, 'Bo'), only(list(), 0, 'Ann', 'Bo'))!.clash).toBe(false)
			// (Hers isn't in here.)
			expect(join(list(), merged(5), merged(6))).toMatchObject({ value: { sheets: [{ merges: ['A6:B6'] }] }, clash: true })
		})

		test('a chart, or a named range, that he takes out while she changes it: it stays out, and she is told', () => {
			const chart = (title: string) => ({ chart: 'c1', sheet: 's1', anchor: { cell: 'D1', dx: 0, dy: 0, width: 9, height: 9 }, definition: { type: 'bar', data: { range: 'A1:B3' }, title } }) as never
			const withBoth = (title: string, to: string) => ({ ...list(), charts: [chart(title)], names: [{ name: 'All', range: `'Sheet 1'!A1:${to}` }] })
			for (const hers of [withBoth('Hers', 'B3'), withBoth('T', 'B2')]) {
				const { value, clash } = join(withBoth('T', 'B3'), hers, list())!
				expect([value.charts, value.names, clash]).toEqual([[], [], true])
			}
			expect(join(withBoth('T', 'B3'), type(withBoth('T', 'B3'), { C1: 'hers' }), list())).toMatchObject({ value: { charts: [], names: [] }, clash: false })
		})

		test('she clears a cell whole, he gives it a colour: his colour is there, and of the rest nothing comes back', () => {
			const base = setStyle(list(), 's1', [range('A2')], { bold: true })
			const { value, clash } = join(base, { ...base, cells: base.cells.filter(({ cell }) => cell !== 'A2') }, setStyle(base, 's1', [range('A2')], { color: 'red' }))!
			expect([value.cells.find(({ cell }) => cell === 'A2'), clash]).toEqual([{ sheet: 's1', cell: 'A2', style: { color: 'red' } }, false])
			expect(join(base, { ...base, cells: base.cells.filter(({ cell }) => cell !== 'A2') }, list())!.value.cells.some(({ cell }) => cell === 'A2')).toBe(false)
		})

		test('both type in one cell, or drag the same tab elsewhere: his stands, and she is told', () => {
			expect(join(list(), type(list(), { A2: 'hers' }), type(list(), { A2: 'his' }))).toMatchObject({ clash: true })
			const three = spreadsheetWith({ A1: '1' }, ['Two', 'Three'])
			const { value, clash } = join(three, moveSheet(three, 's3', 0), moveSheet(three, 's3', 1))!
			expect([tabs(value), clash]).toEqual([['Sheet 1', 'Three', 'Two'], true])
		})
	})
})
