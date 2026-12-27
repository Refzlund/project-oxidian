import { describe, expect, mock, spyOn, test } from 'bun:test'
import { EditorState, Transaction, type TransactionSpec } from '@codemirror/state'
import { appendLines, applyEdits, readLines, type Edit } from '@oxidian/comments/section'
import type { TFile } from 'obsidian'
import { spreadsheetWith } from './engine/workbook-fixture'
import * as format from './format'
import type { Spreadsheet } from './model'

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

const { SheetEmbed, BlockSheet, blockAsMarkdown } = await import('./inline-sheet')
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
