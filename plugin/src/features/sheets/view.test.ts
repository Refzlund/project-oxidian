import { afterAll, describe, expect, mock, test } from 'bun:test'
import { join } from 'node:path'
import type { TFile } from 'obsidian'
import { compileRunes } from '../../testing/rune-modules'
import type { CommentsStore as Store } from '../comments/store.svelte'
import { formatCell, parseCell } from './address'
import { setInput } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { Workbook } from './engine/workbook'
import { readSheetNote, sheetBlock } from './format'
import type { Spreadsheet } from './model'
import { appendLines, readLines } from '@oxidian/comments/section'
import type { CommentLine } from '@oxidian/comments/lines'
import { withThreadOn } from './comment-cells'

/*
	`SheetView` against a stand-in for Obsidian's `TextFileView`, whose `save`, `onClose`, `loadFile`,
	`onUnloadFile` and `setData` copy Obsidian 1.15.1's own (read from the running app), over a vault
	held in memory. The grid (`mount.ts`) and the session's runes can't run here, so `SheetSession` is
	a stand-in holding a spreadsheet, a cell being typed and the selection.
*/

/** What Obsidian's `TextFileView` does that the spreadsheet view relies on (Obsidian 1.15.1). */
class TextFileViewStandIn {
	app: FakeApp
	file: TFile | null = null
	data: string | null = ''
	lastSavedData: string | null = null
	savePromise: Promise<void> | null = null
	dirty = false
	saveRequests = 0
	contentEl = { addClass() {}, empty() {} }
	scope: unknown = null
	constructor(public leaf: { app: FakeApp }) {
		this.app = leaf.app
	}
	get saving() {
		return this.savePromise !== null
	}
	registerEvent(ref: { off(): void }) {
		void ref
	}
	register(cleanup: () => void) {
		void cleanup
	}
	requestSave() {
		this.dirty = true
		this.saveRequests++
	}
	getViewData(): string {
		return this.data ?? ''
	}
	setViewData(_data: string, _clear: boolean) {}
	clear() {}
	setEphemeralState(_state: unknown) {}
	async onRename(_file: TFile) {}
	async save(clear?: boolean) {
		this.dirty = false
		while (this.savePromise !== null) await this.savePromise.catch(() => {})
		const file = this.file
		if (!file) return
		const text = this.getViewData()
		if (this.lastSavedData !== text && this.lastSavedData !== null) {
			this.data = text
			this.lastSavedData = text
			this.savePromise = this.app.vault.modify(file, text)
			try {
				await this.savePromise
			} finally {
				this.savePromise = null
			}
			if (clear) {
				this.data = null
				this.lastSavedData = null
				this.clear()
			}
		}
	}
	async onClose() {
		this.contentEl.empty()
		await this.loadFile(null)
	}
	async loadFile(file: TFile | null) {
		const previous = this.file
		if (previous === file) return false
		if (previous) await this.onUnloadFile(previous)
		this.file = null
		if (file) {
			this.file = file
			await this.onLoadFile(file)
		}
		return true
	}
	async onUnloadFile(_file: TFile) {
		await this.save(true)
	}
	async onLoadFile(file: TFile) {
		const text = await this.app.vault.read(file)
		this.lastSavedData = text
		this.setData(text, true)
	}
	setData(text: string, clear: boolean) {
		if (this.data === text && !clear) return
		this.data = text
		this.setViewData(text, clear)
	}
}

/** The session, without runes: a spreadsheet, a cell being typed, the selection, and calls counted. */
class SessionStandIn {
	spreadsheet: Spreadsheet = spreadsheetWith({})
	file: string | null = null
	path: string | null = null
	selection: unknown = null
	pendingScroll: unknown = null
	pendingReveal: unknown = null
	pendingChart: unknown = null
	sheetId = 's1'
	refreshes = 0
	/** A cell being typed in, not committed yet. */
	typing: { cell: string; text: string } | null = null
	markdown = { clear() {}, clearValues() {} }
	/** The next save's values section throws (as a stack overflow in it once did). */
	failNextSave = false
	constructor(
		public host: unknown,
		public onChange: (spreadsheet: Spreadsheet) => void
	) {}
	get workbook() {
		if (this.failNextSave) {
			this.failNextSave = false
			throw new RangeError('Maximum call stack size exceeded')
		}
		return new Workbook(this.spreadsheet)
	}
	load(spreadsheet: Spreadsheet, _fresh: boolean) {
		this.spreadsheet = spreadsheet
	}
	/** A change made in the grid. */
	type(cell: string, text: string) {
		this.spreadsheet = setInput(this.spreadsheet, 's1', parseCell(cell)!, text)
		this.onChange(this.spreadsheet)
	}
	/** A change made through the session (a comment's anchor). */
	apply(change: (spreadsheet: Spreadsheet) => Spreadsheet) {
		this.spreadsheet = change(this.spreadsheet)
		this.onChange(this.spreadsheet)
		return true
	}
	commitEdit(_then: unknown) {
		const typing = this.typing
		this.typing = null
		if (typing) this.type(typing.cell, typing.text)
	}
	refreshExternal() {
		this.refreshes++
	}
	showSheet(sheetId: string) {
		this.sheetId = sheetId
	}
	select(at: unknown) {
		this.selection = at
	}
}

/** Event callbacks by name, for `on`/`trigger` stand-ins. */
type Handlers = Map<string, (() => void)[]>
const on = (handlers: Handlers) => (name: string, callback: () => void) => {
	handlers.set(name, [...(handlers.get(name) ?? []), callback])
	return { off() {} }
}

/** Every notice shown, by its text. */
const notices: string[] = []
mock.module('obsidian', () => ({
	TextFileView: TextFileViewStandIn,
	Component: class {},
	Scope: class {},
	Notice: class {
		constructor(message: string) {
			notices.push(message)
		}
	},
	MarkdownRenderer: {},
	Menu: class {},
	Modal: class {},
	Setting: class {},
	setIcon: () => {},
	// Runs at once: the waits don't matter here.
	debounce: (fn: () => void) => Object.assign(() => fn(), { cancel() {}, run() {} })
}))
mock.module('./mount', () => ({ mountSheet: () => () => {}, mountSheetTable: () => () => {} }))
mock.module('./session.svelte', () => ({ SheetSession: SessionStandIn, registerShortcuts: () => {} }))

const { SheetView } = await import('./view')

/** A spreadsheet note's text holding `cells`. */
const noteText = (cells: Record<string, string>) => `---\noxidian-sheet: true\n---\n${sheetBlock(spreadsheetWith(cells))}\n`

/** A cell's input in a note's text. */
const inputIn = (text: string, cell: string) => readSheetNote(text).spreadsheet.cells.find((c) => c.cell === cell)?.input

type FakeApp = ReturnType<typeof fakeApp>['app']

/**
 * A vault in memory: `outside()` writes a note as sync or another pane would. `holdReads()` makes reads
 * wait until `releaseReads()`, answering with the text on disk when they were asked. `duringWrite` runs
 * while a save's write is under way (after the text landed, before the save finishes).
 */
function fakeApp(notes: Record<string, string>) {
	const disk = new Map(Object.entries(notes).map(([name, text]) => [`${name}.md`, text]))
	const files = new Map([...disk.keys()].map((path) => [path, { path, basename: path.replace(/\.md$/, ''), extension: 'md' } as unknown as TFile]))
	const workspaceHandlers: Handlers = new Map()
	let holding = false
	const held: (() => void)[] = []
	let views: { onModify(file: TFile): void }[] = []
	const state = { duringWrite: null as (() => Promise<void>) | null }
	const modified = (file: TFile) => {
		for (const view of views) view.onModify(file)
	}
	const app = {
		vault: {
			read: (file: TFile) =>
				new Promise<string>((resolve) => {
					const text = disk.get(file.path)!
					if (holding) held.push(() => resolve(text))
					else resolve(text)
				}),
			modify: async (file: TFile, text: string) => {
				// Obsidian writes through the adapter before it says the file changed (the save is under way then).
				await Promise.resolve()
				disk.set(file.path, text)
				modified(file)
				const during = state.duringWrite
				state.duringWrite = null
				await during?.()
			}
		},
		metadataCache: { on: on(new Map()) },
		workspace: { on: on(workspaceHandlers), trigger: (name: string) => workspaceHandlers.get(name)?.forEach((callback) => callback()) },
		scope: {},
		loadLocalStorage: () => true,
		saveLocalStorage: () => {}
	}
	return {
		app,
		state,
		file: (name: string) => files.get(`${name}.md`)!,
		disk: (name: string) => disk.get(`${name}.md`)!,
		/** Another device or pane writes the note. */
		outside: (name: string, text: string) => {
			disk.set(`${name}.md`, text)
			modified(files.get(`${name}.md`)!)
		},
		holdReads: () => void (holding = true),
		releaseReads: async () => {
			holding = false
			for (const answer of held.splice(0)) answer()
			await Bun.sleep(0)
		},
		watch: (view: { onModify(file: TFile): void }) => void (views = [view])
	}
}

/** What `TextFileView` has at run time beyond Obsidian's typings (`loadFile` opens a note in the view). */
type LoadsFiles = { loadFile(file: TFile | null): Promise<boolean> }

/** A spreadsheet view in the stand-in vault, with the note `name` open. */
async function openView(notes: Record<string, string>, name: string) {
	const vault = fakeApp(notes)
	const plugin = { settings: { data: { wysiwyg: { formatBarHover: true, formatBarActive: true } }, onChange: () => () => {} } }
	const view = new SheetView({ app: vault.app } as never, plugin as never, {} as never, { openAsMarkdown() {} })
	await view.onOpen()
	vault.watch(view)
	const opened = view as typeof view & LoadsFiles
	await opened.loadFile(vault.file(name))
	const session = view.session as unknown as SessionStandIn
	return { vault, view: opened, session }
}

/** Lets queued saves and outside changes run. */
const settle = () => Bun.sleep(5)

describe('the selection’s sum', () => {
	test('the view shows it beside its own tabs, not in Obsidian’s status bar', async () => {
		const { session } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
		const host = session.host as { showsSum?: boolean; setStatus?: unknown }
		expect(host.showsSum).toBe(true)
		expect(host.setStatus).toBeUndefined()
	})
})

describe('a save that throws', () => {
	test('leaves the change unsaved, so the next save writes it', async () => {
		const { vault, view, session } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
		session.type('A2', '2')
		session.failNextSave = true
		await expect(view.save()).rejects.toThrow('Maximum call stack size exceeded')
		expect(inputIn(vault.disk('Budget'), 'A2')).toBeUndefined()
		await view.save()
		expect(inputIn(vault.disk('Budget'), 'A2')).toBe('2')
	})
})

describe('closing the view', () => {
	test('saves what was changed and what is being typed, as Obsidian’s own close does', async () => {
		const { vault, view, session } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
		session.type('A2', '2')
		session.typing = { cell: 'A3', text: '3' }
		await view.onClose()
		expect(inputIn(vault.disk('Budget'), 'A2')).toBe('2')
		expect(inputIn(vault.disk('Budget'), 'A3')).toBe('3')
	})
})

describe('values another spreadsheet sends once read in the background', () => {
	test('formulas reading outside values are calculated again', async () => {
		const { vault, session } = await openView({ Budget: noteText({ B1: '={{Rates:A1}}*2' }) }, 'Budget')
		const before = session.refreshes
		vault.app.workspace.trigger('oxidian:values-arrived')
		expect(session.refreshes).toBe(before + 1)
	})
})

describe('renaming the open note', () => {
	test('a link to a cell still selects it; a link that came before the read never reaches the next note shown', async () => {
		const { vault, view, session } = await openView({ Budget: noteText({ A1: '1' }), Other: noteText({ A1: '2' }) }, 'Budget')
		const file = vault.file('Budget') as unknown as { path: string; basename: string }
		file.path = 'Budget 2026.md'
		file.basename = 'Budget 2026'
		await view.onRename(file as unknown as TFile)
		expect(session.path).toBe('Budget 2026.md')
		view.setEphemeralState({ subpath: '#B12' })
		expect(session.selection).toMatchObject({ active: { row: 11, col: 1 } })
		// Another note opened in the same pane shows its own last view, not B12.
		session.selection = null
		await view.loadFile(vault.file('Other'))
		expect(session.selection).toBeNull()
	})
})

describe('a link’s cell waiting for its note to be read', () => {
	test('is shown in that note only', async () => {
		const { vault, view, session } = await openView({ Budget: noteText({ A1: '1' }), Other: noteText({ A1: '2' }) }, 'Budget')
		// As when the link arrives before Budget is shown (the session still shows another note).
		session.file = 'Elsewhere.md'
		view.setEphemeralState({ subpath: '#B12' })
		session.selection = null
		await view.loadFile(vault.file('Other'))
		expect(session.selection).toBeNull()
	})
})

describe('saving while a change arrives from elsewhere', () => {
	test('a save due while an outside change is being read waits for it, and both changes are kept', async () => {
		const { vault, view, session } = await openView({ Budget: noteText({ A1: '1', B1: 'b' }) }, 'Budget')
		session.type('A1', 'ours')
		vault.holdReads()
		vault.outside('Budget', noteText({ A1: '1', B1: 'theirs' }))
		// The 2 s save fires while the outside change is still being read (a big note: the read takes longer).
		const saving = view.save()
		await settle()
		await vault.releaseReads()
		await saving
		await settle()
		// The merge asked for a save of its own (the debounced one); run it as Obsidian would.
		await view.save()
		await settle()
		expect(inputIn(vault.disk('Budget'), 'A1')).toBe('ours')
		expect(inputIn(vault.disk('Budget'), 'B1')).toBe('theirs')
		expect(session.spreadsheet.cells.find((c) => c.cell === 'A1')?.input).toBe('ours')
		expect(session.spreadsheet.cells.find((c) => c.cell === 'B1')?.input).toBe('theirs')
	})

	test('a change landing while our save is under way is taken in once the save is done', async () => {
		const { vault, view, session } = await openView({ Budget: noteText({ A1: '1', B1: 'b' }) }, 'Budget')
		session.type('A1', 'ours')
		// Another device saw our save and changed B1 before ours had finished.
		vault.state.duringWrite = async () => vault.outside('Budget', noteText({ A1: 'ours', B1: 'theirs' }))
		await view.save()
		await settle()
		expect(session.spreadsheet.cells.find((c) => c.cell === 'B1')?.input).toBe('theirs')
		expect(session.spreadsheet.cells.find((c) => c.cell === 'A1')?.input).toBe('ours')
	})

	test('our own save’s write isn’t taken for an outside change', async () => {
		const { vault, view, session } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
		session.type('A1', '2')
		const loads: Spreadsheet[] = []
		const load = session.load.bind(session)
		session.load = (spreadsheet, fresh) => {
			loads.push(spreadsheet)
			load(spreadsheet, fresh)
		}
		await view.save()
		await settle()
		expect(loads).toEqual([])
		expect(inputIn(vault.disk('Budget'), 'A1')).toBe('2')
	})
})

describe('writing comments through the view’s own save path', () => {
	/** A thread's line, or a message in it, by `name` (another device's or ours). */
	const thread = (id: string): CommentLine => ({ type: 'thread', id, by: 'p1', name: 'Ann', at: '2026-12-01T10:00:00Z' })
	const message = (id: string, threadId: string, text: string): CommentLine => ({ type: 'message', id, thread: threadId, by: 'p1', name: 'Ann', at: '2026-12-01T10:00:00Z', text })
	/** Messages in the note's comments section, by text. */
	const messages = (text: string) => readLines(text).flatMap((line) => (line.type === 'message' ? [line.text] : []))
	/** Counts the vault's writes. */
	const countWrites = (vault: ReturnType<typeof fakeApp>) => {
		const counter = { writes: [] as string[] }
		const modify = vault.app.vault.modify
		vault.app.vault.modify = async (file, text) => {
			counter.writes.push(text)
			await modify(file, text)
		}
		return counter
	}
	const withThread = (cells: Record<string, string>) => `${noteText(cells)}
<!-- oxidian-comments
{"type":"thread","id":"t0000001","by":"p1","name":"Ann","at":"2026-12-01T10:00:00Z"}
-->
`

	test('a reply goes out in a save of its own, after unsaved cell changes went out in theirs', async () => {
		const { vault, view, session } = await openView({ Budget: withThread({ A1: '1' }) }, 'Budget')
		const counter = countWrites(vault)
		session.type('A1', '2')
		await view.writeComments({ section: (text) => [appendLines(text, [message('m0000001', 't0000001', 'ours')])] })
		expect(counter.writes).toHaveLength(2)
		expect(inputIn(counter.writes[0], 'A1')).toBe('2')
		expect(messages(counter.writes[0])).toEqual([])
		expect(messages(counter.writes[1])).toEqual(['ours'])
		expect(inputIn(vault.disk('Budget'), 'A1')).toBe('2')
	})

	test('a new thread’s anchor and its lines go out in one save', async () => {
		const { vault, view, session } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
		const counter = countWrites(vault)
		await view.writeComments({
			section: (text) => [appendLines(text, [thread('t0000002'), message('m0000002', 't0000002', 'first')])],
			cells: (s) => withThreadOn(s, { sheet: 's1', cell: 'B2' }, 't0000002')
		})
		expect(counter.writes).toHaveLength(1)
		expect(messages(counter.writes[0])).toEqual(['first'])
		expect(readSheetNote(counter.writes[0]).spreadsheet.cells.find((c) => c.cell === 'B2')?.comments).toEqual([{ thread: 't0000002' }])
		expect(session.spreadsheet.cells.find((c) => c.cell === 'B2')?.comments).toEqual([{ thread: 't0000002' }])
	})

	test('two devices replying: each reply is written against the text the other’s arrived in, and both are kept', async () => {
		const { vault, view, session } = await openView({ Budget: withThread({ A1: '1' }) }, 'Budget')
		// Another device's reply arrives (sync wrote it into the note) while this one has a cell change unsaved.
		session.type('A1', 'ours')
		vault.outside('Budget', applyAppend(vault.disk('Budget'), message('mtheirs1', 't0000001', 'theirs')))
		// Our reply, sent at once: it waits for the outside change to be read, then is applied to that text.
		await view.writeComments({ section: (text) => [appendLines(text, [message('mours001', 't0000001', 'ours')])] })
		await settle()
		expect(messages(vault.disk('Budget'))).toEqual(['theirs', 'ours'])
		expect(inputIn(vault.disk('Budget'), 'A1')).toBe('ours')

		// And a reply landing while our reply's save is under way is taken in, not written over.
		vault.state.duringWrite = async () => vault.outside('Budget', applyAppend(vault.disk('Budget'), message('mtheirs2', 't0000001', 'theirs again')))
		await view.writeComments({ section: (text) => [appendLines(text, [message('mours002', 't0000001', 'ours again')])] })
		await settle()
		await view.writeComments({ section: (text) => [appendLines(text, [message('mours003', 't0000001', 'last')])] })
		await settle()
		expect(messages(vault.disk('Budget'))).toEqual(['theirs', 'ours', 'ours again', 'theirs again', 'last'])
	})

	test('a note whose sheet block is unclosed refuses, writing nothing', async () => {
		const unclosed = '---\noxidian-sheet: true\n---\n```oxidian-sheet\n{"type":"header","version":1}\n\nAfter the block\n'
		const { vault, view } = await openView({ Budget: unclosed }, 'Budget')
		const counter = countWrites(vault)
		await expect(view.writeComments({ section: (text) => [appendLines(text, [thread('t0000003')])] })).rejects.toThrow(/closing/)
		expect(counter.writes).toEqual([])
		expect(vault.disk('Budget')).toBe(unclosed)
	})
})

describe('a note ending inside an unclosed code block', () => {
	test('refuses comments, writing nothing', async () => {
		const text = `${noteText({ A1: '1' })}\nSome code:\n\n\`\`\`js\nlet x = 1\n`
		const { vault, view } = await openView({ Budget: text }, 'Budget')
		await expect(view.writeComments({ section: (t) => [appendLines(t, [{ type: 'thread', id: 't0000004', by: 'p1', name: 'Ann', at: '2026-12-01T10:00:00Z' }])] })).rejects.toThrow(/never closed/)
		expect(vault.disk('Budget')).toBe(text)
	})
})

/** `text` with `line` added to its comments section. */
function applyAppend(text: string, line: CommentLine): string {
	const edit = appendLines(text, [line])
	return text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
}

/*
	The comments store keys a host by its path when it attaches (`CommentsStore.attach`), and Obsidian opens a
	view before it reads the note into it: these use the REAL store, so a host attached under '' (or under the
	old name after a rename) shows and saves nothing.
*/

const runes = await compileRunes(join(import.meta.dir, '../comments'), ['store'])
const { CommentsStore } = await runes.load<{ CommentsStore: typeof Store }>('store')
afterAll(() => runes.remove())

/** A spreadsheet view opened with comments set up (before its note is read, as Obsidian does), over the real store. */
async function openWithStore(notes: Record<string, string>, name: string) {
	const store = new CommentsStore({ author: () => ({ by: 'p1', name: 'Ann' }), gate: () => null })
	const attached: string[] = []
	const ui = {
		attach: (host: { path: string }) => {
			attached.push(host.path)
			return store.attach(host as never)
		},
		gate: () => null
	}
	const vault = fakeApp(notes)
	const plugin = { settings: { data: { wysiwyg: { formatBarHover: true, formatBarActive: true } }, onChange: () => () => {} }, comments: ui }
	const view = new SheetView({ app: vault.app } as never, plugin as never, {} as never, { openAsMarkdown() {} }) as InstanceType<typeof SheetView> & LoadsFiles
	// (The comment layers are made in the view's own element.)
	const element = () => ({ className: '', remove() {} })
	Object.assign(view.contentEl, { ownerDocument: { createElement: element }, appendChild() {} })
	await view.onOpen()
	vault.watch(view)
	await view.loadFile(vault.file(name))
	/** The ids of the threads the store holds for `path`, or null when it holds nothing there. */
	const threadsAt = (path: string) => store.fileFor(path)?.threads.map((t) => t.id) ?? null
	return { vault, view, store, attached, threadsAt }
}

describe('the comments of the note shown (mutant: the host attached under the path it had when the view opened)', () => {
	const withThread = (id: string) => `${noteText({ A1: '1' })}\n<!-- oxidian-comments\n{"type":"thread","id":"${id}","by":"p1","name":"Ann","at":"2026-12-01T10:00:00Z"}\n-->\n`

	test('a thread is found under the note’s path once it is read, and nothing is kept under no path', async () => {
		const { threadsAt, attached } = await openWithStore({ Budget: withThread('t0000001') }, 'Budget')
		expect(threadsAt('Budget.md')).toEqual(['t0000001'])
		expect(threadsAt('')).toBeNull()
		expect(attached).toEqual(['Budget.md'])
	})

	test('renamed, its threads follow it to the new path', async () => {
		const { vault, view, threadsAt } = await openWithStore({ Budget: withThread('t0000001') }, 'Budget')
		const file = vault.file('Budget') as unknown as { path: string; basename: string }
		file.path = 'Money/Budget 2026.md'
		file.basename = 'Budget 2026'
		await view.onRename(file as never)
		expect(threadsAt('Money/Budget 2026.md')).toEqual(['t0000001'])
		expect(threadsAt('Budget.md')).toBeNull()
	})

	test('another note opened in the same tab shows its own threads, and the first note’s are let go untouched', async () => {
		const { vault, view, store, threadsAt } = await openWithStore({ Budget: withThread('t0000001'), Costs: withThread('t0000009') }, 'Budget')
		const first = store.fileFor('Budget.md')!
		await view.loadFile(vault.file('Costs'))
		expect(threadsAt('Costs.md')).toEqual(['t0000009'])
		expect(threadsAt('Budget.md')).toBeNull()
		expect(first.threads.map((t) => t.id)).toEqual(['t0000001'])
	})
})

/*
	Two people with one spreadsheet open, each in a real `SheetView` bound live (`LiveText`, as sync's
	`ViewBindings` binds it) to their own copy of the note's Yjs document. The copies reach each other after
	a few milliseconds, as the server passes updates on; nothing waits for a save or the disk.
*/
const { Awareness } = await import('y-protocols/awareness')
const Y = await import('yjs')
const { LiveText } = await import('@oxidian/sync-client')

describe('two people in one spreadsheet, live', () => {
	/** How one person's device binds: `carries: false` is an older version, which carries no structural changes beside the text. */
	interface Device {
		carries?: boolean
	}

	/** One person: their view and vault, bound live to `doc` (their copy of the note's document). */
	async function person(text: string, doc: InstanceType<typeof Y.Doc>, { carries = true }: Device = {}) {
		const opened = await openView({ Budget: text }, 'Budget')
		const ytext = doc.getText('content')
		const note = { fileId: 'f1', doc, text: ytext, segments: () => [ytext], keys: () => ['f1'], onLayout() {}, awareness: new Awareness(new Y.Doc()), level: 'edit' as const, onClosed() {}, close() {} }
		const { view } = opened
		view.liveAttach({ changed: () => live.changed(), awareness: note.awareness, readOnly: false })
		// (As `ViewBindings` binds it; an older version's binding has no `ops`, so nothing goes beside the text or comes from it.)
		const ops = carries ? { ops: () => view.liveOps() } : {}
		const live = new LiveText(note as never, { text: () => view.liveText(), incoming: (t, arrived) => view.liveIncoming(t, arrived), sent: (t) => view.liveSent(t), valid: () => view.liveFile() === 'Budget.md', ...ops })
		return { ...opened, doc, ytext, live }
	}

	/**
	 * Two people with the same starting document (the server's), whose updates reach each other after `ms`. While
	 * `offline()`, each one's updates wait, in order, until `online()`.
	 */
	async function pair(text: string, ms = 3, devices: { a?: Device; b?: Device } = {}) {
		const first = new Y.Doc()
		first.getText('content').insert(0, text)
		const second = new Y.Doc()
		Y.applyUpdate(second, Y.encodeStateAsUpdate(first))
		const held: (() => void)[] = []
		let away = false
		const relay = (from: InstanceType<typeof Y.Doc>, to: InstanceType<typeof Y.Doc>) =>
			from.on('update', (update: Uint8Array, origin: unknown) => {
				if (origin === 'net') return
				const deliver = () => setTimeout(() => Y.applyUpdate(to, update, 'net'), ms)
				if (away) held.push(deliver)
				else deliver()
			})
		relay(first, second)
		relay(second, first)
		const offline = () => void (away = true)
		const online = () => {
			away = false
			for (const deliver of held.splice(0)) deliver()
		}
		return { a: await person(text, first, devices.a), b: await person(text, second, devices.b), offline, online }
	}

	const cells = (s: { session: SessionStandIn }) => Object.fromEntries(s.session.spreadsheet.cells.map((c) => [c.cell, c.input]))

	test("a cell committed while someone inserts a row above it stays with its record, on both sides", async () => {
		const names = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`A${n}`, `name${n}`]))
		const { a, b } = await pair(noteText(names), 20)
		const { insertLines } = await import('./structure')
		// At the same moment: Arthur inserts a row at row 3; Basia sets name5's B cell.
		a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
		b.session.type('B5', 'for name5')
		await Bun.sleep(150)
		expect(a.ytext.toString()).toBe(b.ytext.toString())
		for (const side of [a, b]) {
			const byCell = cells(side)
			// name5 moved to row 6: Basia's value is beside it, and nothing was lost.
			expect(byCell.A6).toBe("name5")
			expect(byCell.B6).toBe('for name5')
			expect(Object.values(byCell)).toContain('for name5')
		}
	})

	/** Names in A1:A6, each a record; with `values`, its value beside it in B (`v1`…). */
	const records = (values = false) => noteText(Object.fromEntries([1, 2, 3, 4, 5, 6].flatMap((n) => [[`A${n}`, `name${n}`], ...(values ? [[`B${n}`, `v${n}`]] : [])])))

	/** Every row's cells by column letter, keyed by the name in its A cell: where each record's cells are. */
	const byRecord = (side: { session: SessionStandIn }) => {
		const rows = new Map<number, Record<string, string>>()
		for (const { cell, input } of side.session.spreadsheet.cells) {
			const at = parseCell(cell)!
			rows.set(at.row, { ...rows.get(at.row), [cell.replace(/\d+$/, '')]: input ?? '' })
		}
		return Object.fromEntries([...rows.values()].filter((row) => row.A).map(({ A, ...rest }) => [A, rest]))
	}

	/** One of `pair`'s people. */
	type Person = Awaited<ReturnType<typeof pair>>['a']

	/** Arthur's change and Basia's at the same moment; then their updates meet. Both end with the same text. */
	async function race(start: string, arthur: (a: Person) => void, basia: (b: Person) => void, devices: { a?: Device; b?: Device } = {}) {
		const people = await pair(start, 20, devices)
		arthur(people.a)
		basia(people.b)
		await Bun.sleep(200)
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		return people
	}

	test('a cell committed while someone deletes a row above it stays with its record, on both sides', async () => {
		const { deleteLines } = await import('./structure')
		const { a, b } = await race(records(), (a) => a.session.apply((s) => deleteLines(s, 's1', 'row', 2, 1)), (b) => b.session.type('B5', 'for name5'))
		for (const side of [a, b]) {
			expect(byRecord(side).name5).toEqual({ B: 'for name5' })
			expect(cells(side).A4).toBe('name5')
		}
	})

	test('a cell committed while someone moves its row up stays with its record, on both sides', async () => {
		const { moveLines } = await import('./structure')
		const { a, b } = await race(records(), (a) => a.session.apply((s) => moveLines(s, 's1', 'row', 4, 1, 3)), (b) => b.session.type('B5', 'for name5'))
		for (const side of [a, b]) {
			expect(cells(side)).toMatchObject({ A4: 'name5', B4: 'for name5', A5: 'name4' })
			expect(cells(side).B5).toBeUndefined()
		}
	})

	test('a cell committed while someone sorts the range holding its record stays with its record, on both sides', async () => {
		const { sortRange } = await import('./sort')
		const range = { start: { row: 0, col: 0 }, end: { row: 5, col: 2 } }
		const sorted = (s: Spreadsheet) => sortRange(s, 's1', range, [{ col: 0, descending: true }], false, (row, col) => s.cells.find((c) => c.cell === formatCell({ row, col }))?.input ?? null)
		const { a, b } = await race(records(true), (a) => a.session.apply(sorted), (b) => b.session.type('C5', 'for name5'))
		for (const side of [a, b]) {
			expect(cells(side).A2).toBe('name5')
			expect(byRecord(side).name5).toEqual({ B: 'v5', C: 'for name5' })
			expect(byRecord(side).name4).toEqual({ B: 'v4' })
		}
	})

	test('a cell committed while someone inserts a column left of it stays with its record, on both sides', async () => {
		const { insertLines } = await import('./structure')
		const { a, b } = await race(records(true), (a) => a.session.apply((s) => insertLines(s, 's1', 'col', 1, 1)), (b) => b.session.type('C5', 'for name5'))
		for (const side of [a, b]) {
			expect(byRecord(side).name5).toEqual({ C: 'v5', D: 'for name5' })
			expect(byRecord(side).name4).toEqual({ C: 'v4' })
		}
	})

	test('a cell committed in a row someone deletes at the same moment is written nowhere, and its author is told', async () => {
		const { deleteLines } = await import('./structure')
		const told = notices.length
		const { a, b } = await race(records(), (a) => a.session.apply((s) => deleteLines(s, 's1', 'row', 4, 1)), (b) => b.session.type('B5', 'for the deleted name5'))
		for (const side of [a, b]) {
			expect(Object.values(cells(side))).not.toContain('for the deleted name5')
			expect(cells(side)).toMatchObject({ A4: 'name4', A5: 'name6' })
		}
		expect(notices.slice(told).filter((n) => n.includes("wasn't saved: for the deleted name5"))).toHaveLength(1)
	})

	test("a cell the inserting person had already received moves with their insert and is left there (guard: only raced edits move)", async () => {
		const { insertLines } = await import('./structure')
		// B4 and Basia's B5 read the same: put back twice, B5 would lose the copy the insert moved down from B4.
		const { a, b } = await pair(noteText({ ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`A${n}`, `name${n}`])), B4: 'yes' }), 20)
		b.session.type('B5', 'yes')
		await Bun.sleep(80)
		a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
		await Bun.sleep(150)
		expect(a.ytext.toString()).toBe(b.ytext.toString())
		for (const side of [a, b]) expect(byRecord(side)).toMatchObject({ name4: { B: 'yes' }, name5: { B: 'yes' } })
	})

	test("a cell whose record's new place someone else wrote at the same moment keeps theirs, and its author is told (guard: never written over)", async () => {
		const { insertLines } = await import('./structure')
		const told = notices.length
		// (Arthur's value goes out in the same send as his insert, so it is as new to Basia as the insert is.)
		const arthur = (a: Person) => {
			a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
			a.session.type('B6', "Arthur's")
		}
		const { a, b } = await race(records(), arthur, (b) => b.session.type('B5', "Basia's"))
		for (const side of [a, b]) {
			expect(byRecord(side).name5).toEqual({ B: "Arthur's" })
			expect(Object.values(cells(side))).not.toContain("Basia's")
		}
		expect(notices.slice(told).filter((n) => n.includes("wasn't saved: Basia's"))).toHaveLength(1)
	})

	/**
	 * Runs `fn` with structural changes given ids in the order they are made ('first wins': the first person to make
	 * one wins every race) or the reverse, so both sides of a race are each tested.
	 */
	async function idsInOrder<T>(order: Order, fn: () => Promise<T>): Promise<T> {
		const random = Math.random
		let n = order === 'first wins' ? 1 : 997
		Math.random = () => (order === 'first wins' ? n++ : n--) / 1000 + 0.0000123
		try {
			return await fn()
		} finally {
			Math.random = random
		}
	}
	type Order = 'first wins' | 'last wins'
	const orders: Order[] = ['first wins', 'last wins']

	/** Cells by address, with what they hold. */
	const byAddress = (s: Spreadsheet) => Object.fromEntries(s.cells.map((c) => [c.cell, c.input]))

	/** Notices since `told` that say something was lost or undone. */
	const losses = (told: number) => notices.slice(told).filter((n) => n.includes("wasn't") || n.includes('undone') || n.includes('check'))

	test.each(orders)('two people changing the rows at the same moment both see both changes, every value beside its record (%s)', async (order) => {
		const { deleteLines, insertLines } = await import('./structure')
		const told = notices.length
		const start = records(true)
		const people = await idsInOrder(order, async () => {
			const both = await pair(start, 20)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
			both.b.session.apply((s) => deleteLines(s, 's1', 'row', 3, 1))
			await Bun.sleep(250)
			return both
		})
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		const before = readSheetNote(start).spreadsheet
		expect(cells(people.a)).toEqual(byAddress(insertLines(deleteLines(before, 's1', 'row', 3, 1), 's1', 'row', 2, 1)))
		expect(cells(people.b)).toEqual(cells(people.a))
		expect(losses(told)).toEqual([])
	})

	test.each(orders)('what each typed right after their own row change stays beside its record, both changes applied (%s)', async (order) => {
		const { deleteLines, insertLines } = await import('./structure')
		const told = notices.length
		const people = await idsInOrder(order, async () => {
			const both = await pair(records(), 20)
			// Each types beside name5 as their own change left it: row 6 after the insert, row 4 after the deletion.
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
			both.a.session.type('B6', 'by Arthur')
			both.b.session.apply((s) => deleteLines(s, 's1', 'row', 3, 1))
			both.b.session.type('C4', 'by Basia')
			await Bun.sleep(250)
			return both
		})
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		for (const side of [people.a, people.b]) {
			expect(byRecord(side)).toEqual({ name1: {}, name2: {}, name3: {}, name5: { B: 'by Arthur', C: 'by Basia' }, name6: {} })
			expect(cells(side).A3).toBeUndefined()
		}
		expect(losses(told)).toEqual([])
	})

	test.each(orders)('rows inserted by both at one place at the same moment: both kept, the winner’s first, typing kept (%s)', async (order) => {
		const { insertLines } = await import('./structure')
		const told = notices.length
		const people = await idsInOrder(order, async () => {
			const both = await pair(records(), 20)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
			both.a.session.type('B3', 'new by Arthur')
			both.b.session.apply((s) => insertLines(s, 's1', 'row', 2, 2))
			both.b.session.type('B4', 'new by Basia')
			await Bun.sleep(250)
			return both
		})
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		const rowsOf = (side: typeof people.a) => [1, 2, 3, 4, 5, 6, 7, 8, 9].map((row) => cells(side)[`A${row}`] ?? cells(side)[`B${row}`] ?? '')
		const winnerFirst = order === 'first wins' ? ['new by Arthur', '', 'new by Basia'] : ['', 'new by Basia', 'new by Arthur']
		for (const side of [people.a, people.b]) expect(rowsOf(side)).toEqual(['name1', 'name2', ...winnerFirst, 'name3', 'name4', 'name5', 'name6'])
		expect(losses(told)).toEqual([])
	})

	test.each(orders)('a column inserted while someone inserts a row: both apply, and what each typed stays beside its record (%s)', async (order) => {
		const { insertLines } = await import('./structure')
		const told = notices.length
		const people = await idsInOrder(order, async () => {
			const both = await pair(records(true), 20)
			// Each types beside name5 as their own change left it: in the new column B, and right of v5 in row 6.
			both.a.session.apply((s) => insertLines(s, 's1', 'col', 1, 1))
			both.a.session.type('B5', 'by Arthur')
			both.b.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
			both.b.session.type('C6', 'by Basia')
			await Bun.sleep(250)
			return both
		})
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		for (const side of [people.a, people.b]) {
			expect(byRecord(side).name5).toEqual({ B: 'by Arthur', C: 'v5', D: 'by Basia' })
			expect(byRecord(side).name4).toEqual({ C: 'v4' })
		}
		expect(losses(told)).toEqual([])
	})

	test.each(orders)("offline, a row inserted and two cells typed above it, against a column inserted right of everything: nothing is lost (%s)", async (order) => {
		const { insertLines } = await import('./structure')
		const told = notices.length
		const start = records(true)
		const people = await idsInOrder(order, async () => {
			const both = await pair(start, 5)
			both.offline()
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 4, 1))
			await Bun.sleep(10)
			both.a.session.type('C1', 'c1 by Arthur')
			await Bun.sleep(10)
			both.a.session.type('C2', 'c2 by Arthur')
			both.b.session.apply((s) => insertLines(s, 's1', 'col', 5, 1))
			await Bun.sleep(10)
			both.online()
			await Bun.sleep(250)
			return both
		})
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		const before = readSheetNote(start).spreadsheet
		const expected = { ...byAddress(insertLines(insertLines(before, 's1', 'row', 4, 1), 's1', 'col', 5, 1)), C1: 'c1 by Arthur', C2: 'c2 by Arthur' }
		for (const side of [people.a, people.b]) expect(cells(side)).toEqual(expected)
		expect(losses(told)).toEqual([])
	})

	test.each(orders)("a sort racing a sort of the same rows: the loser's is undone and told, and what it typed outside them stays (%s)", async (order) => {
		const { sortRange } = await import('./sort')
		const told = notices.length
		const range = { start: { row: 0, col: 0 }, end: { row: 5, col: 1 } }
		const sortBy = (col: number, descending: boolean) => (s: Spreadsheet) => sortRange(s, 's1', range, [{ col, descending }], false, (row, c) => s.cells.find((cell) => cell.cell === formatCell({ row, col: c }))?.input ?? null)
		const start = noteText(Object.fromEntries([1, 2, 3, 4, 5, 6].flatMap((n) => [[`A${n}`, `name${n}`], [`B${n}`, String((n * 7) % 6)]])))
		const people = await idsInOrder(order, async () => {
			const both = await pair(start, 20)
			both.a.session.apply(sortBy(0, true))
			both.a.session.type('D1', 'note by Arthur')
			both.b.session.apply(sortBy(1, false))
			both.b.session.type('D2', 'note by Basia')
			await Bun.sleep(250)
			return both
		})
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		const before = readSheetNote(start).spreadsheet
		const winner = order === 'first wins' ? sortBy(0, true) : sortBy(1, false)
		for (const side of [people.a, people.b]) expect(cells(side)).toEqual({ ...byAddress(winner(before)), D1: 'note by Arthur', D2: 'note by Basia' })
		expect(losses(told)).toEqual(['Oxidian: Someone changed the rows of Sheet 1 at the same moment, so your change to its rows was undone.'])
	})

	test.each(orders)('a cell typed just before one’s own row insert, raced by a column insert, stays beside its record (%s)', async (order) => {
		const { insertLines } = await import('./structure')
		const told = notices.length
		const people = await idsInOrder(order, async () => {
			const both = await pair(records(true), 20)
			// Basia acts first here, so 'first wins' is hers.
			both.b.session.apply((s) => insertLines(s, 's1', 'col', 1, 1))
			both.a.session.type('C5', 'note for name5')
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
			await Bun.sleep(250)
			return both
		})
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		for (const side of [people.a, people.b]) expect(byRecord(side).name5).toEqual({ C: 'v5', D: 'note for name5' })
		expect(losses(told)).toEqual([])
	})

	test("a winner's two changes sent together: the loser's is done again after both, nothing told (guard: the winner's batch is one)", async () => {
		const { deleteLines, insertLines } = await import('./structure')
		const told = notices.length
		const start = records(true)
		const people = await idsInOrder('first wins', async () => {
			const both = await pair(start, 20)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
			both.a.session.apply((s) => insertLines(s, 's1', 'col', 1, 1))
			both.b.session.apply((s) => deleteLines(s, 's1', 'row', 3, 1))
			await Bun.sleep(250)
			return both
		})
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		const before = readSheetNote(start).spreadsheet
		const expected = byAddress(deleteLines(insertLines(insertLines(before, 's1', 'row', 2, 1), 's1', 'col', 1, 1), 's1', 'row', 4, 1))
		for (const side of [people.a, people.b]) expect(cells(side)).toEqual(expected)
		expect(losses(told)).toEqual([])
	})

	test("a race is settled once for all of one author's changes in it, both devices alike (guard: the first two changes decide)", async () => {
		const { deleteLines, insertLines } = await import('./structure')
		const told = notices.length
		const both = await pair(records(), 20)
		const random = Math.random
		// Ids by the order changes are made: Arthur's, then Basia's two: hers beat his only by her second's.
		const ids = [0.5, 0.7, 0.3]
		let next = 0.8
		Math.random = () => ids.shift() ?? (next += 0.001)
		try {
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
			both.b.session.apply((s) => insertLines(s, 's1', 'row', 5, 1))
			both.b.session.apply((s) => deleteLines(s, 's1', 'row', 0, 1))
			await Bun.sleep(250)
		} finally {
			Math.random = random
		}
		expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
		// Arthur's insert at row 3 won: Basia's insert (before name6) and deletion (of name1) done after it.
		for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'name2', A3: 'name3', A4: 'name4', A5: 'name5', A7: 'name6' })
		expect(losses(told)).toEqual([])
	})

	/**
	 * Arthur inserts a row below the last record, a change that leaves the note's text as it was (asserted: it is what
	 * the two tests below are about), and Basia receives it; then Arthur types B5 while Basia makes `theirs`.
	 */
	async function rowBelowRecordsThenB5(order: Order, theirs: (s: Spreadsheet) => Spreadsheet) {
		const { insertLines } = await import('./structure')
		return idsInOrder(order, async () => {
			const both = await pair(records(), 20)
			// (A view's first send also writes the note's table of values: one made first leaves the row alone in the next.)
			both.a.session.type('E1', 'ready')
			await Bun.sleep(80)
			const before = both.a.ytext.toString()
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 20, 1))
			await Bun.sleep(80)
			expect(both.a.ytext.toString()).toBe(before)
			both.a.session.type('B5', 'for name5')
			both.b.session.apply(theirs)
			await Bun.sleep(200)
			return both
		})
	}

	test("a row inserted below the last record (the text left as it was) doesn't make the next edit look raced", async () => {
		const { insertLines } = await import('./structure')
		const told = notices.length
		// (Arthur's change wins every race here: the one the edit was wrongly taken to race never got a say.)
		const people = await rowBelowRecordsThenB5('first wins', (s) => insertLines(s, 's1', 'row', 2, 1))
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		for (const side of [people.a, people.b]) expect(byRecord(side).name5).toEqual({ B: 'for name5' })
		expect(losses(told)).toEqual([])
	})

	test("nor makes that row change lose a race the other person's change never ran with it", async () => {
		const { sortRange } = await import('./sort')
		const told = notices.length
		// (Arthur's row loses to Basia's sort, which has no exact way to compose with a row inside it: credited to B5's send, it
		// would be undone, with a notice saying so. Basia sorted with the row already in her sheet, so nothing raced it.)
		const range = { start: { row: 0, col: 0 }, end: { row: 25, col: 2 } }
		const people = await rowBelowRecordsThenB5('last wins', (s) => sortRange(s, 's1', range, [{ col: 0, descending: true }], false, (row, col) => s.cells.find((c) => c.cell === formatCell({ row, col }))?.input ?? null))
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		for (const side of [people.a, people.b]) {
			expect(cells(side).A1).toBe('name6')
			expect(byRecord(side).name5).toEqual({ B: 'for name5' })
		}
		expect(notices.slice(told)).toEqual([])
	})

	test('with a device of an older version on either side, the race ends as it did before', async () => {
		const { insertLines } = await import('./structure')
		const ending = async (devices: { a?: Device; b?: Device }) => cells((await race(records(), (a) => a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1)), (b) => b.session.type('B5', 'for name5'), devices)).a)
		const before = await ending({ a: { carries: false }, b: { carries: false } })
		// (Before: the value stays at B5, beside name4, which took name5's place.)
		expect(before).toMatchObject({ A5: 'name4', B5: 'for name5' })
		expect(await ending({ a: { carries: false } })).toEqual(before)
		expect(await ending({ b: { carries: false } })).toEqual(before)
	})

	test('edits made offline while the other person inserted a row and sorted each end beside their record when the two meet', async () => {
		const { insertLines } = await import('./structure')
		const { sortRange } = await import('./sort')
		const people = await pair(records(), 5)
		const { a, b } = people
		people.offline()
		b.session.type('B5', 'by name5')
		await Bun.sleep(10)
		b.session.type('C3', 'by name3')
		await Bun.sleep(10)
		b.session.type('B2', 'by name2')
		a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
		await Bun.sleep(10)
		const range = { start: { row: 0, col: 0 }, end: { row: 6, col: 2 } }
		a.session.apply((s) => sortRange(s, 's1', range, [{ col: 0, descending: true }], false, (row, col) => s.cells.find((c) => c.cell === formatCell({ row, col }))?.input ?? null))
		await Bun.sleep(10)
		people.online()
		await Bun.sleep(200)
		expect(a.ytext.toString()).toBe(b.ytext.toString())
		for (const side of [a, b]) {
			expect(cells(side).A1).toBe('name6')
			expect(byRecord(side)).toMatchObject({ name5: { B: 'by name5' }, name3: { C: 'by name3' }, name2: { B: 'by name2' } })
			expect(Object.values(byRecord(side)).flatMap((row) => Object.values(row))).toHaveLength(3)
		}
	})

	test("one person's cell shows in the other's sheet at once, before any save", async () => {
		const { a, b } = await pair(noteText({ A1: '1' }))
		a.session.type('A2', 'from Arthur')
		await Bun.sleep(30)
		expect(cells(b).A2).toBe('from Arthur')
		// Nobody saved: it came live, not through the disk.
		expect(inputIn(b.vault.disk('Budget'), 'A2')).toBeUndefined()
	})

	test('two people typing in different cells at the same moment both keep both', async () => {
		const { a, b } = await pair(noteText({ A1: '1' }), 20)
		a.session.type('A2', 'Arthur')
		b.session.type('B5', 'Basia')
		a.session.type('A3', 'Arthur again')
		await Bun.sleep(150)
		expect(cells(a)).toMatchObject({ A1: '1', A2: 'Arthur', A3: 'Arthur again', B5: 'Basia' })
		expect(cells(b)).toEqual(cells(a))
		expect(a.ytext.toString()).toBe(b.ytext.toString())
		// Each one's save writes the same sheet to their disk.
		await a.view.save()
		await b.view.save()
		expect(readSheetNote(a.vault.disk('Budget')).spreadsheet.cells).toEqual(readSheetNote(b.vault.disk('Budget')).spreadsheet.cells)
	})

	test('two people changing the same cell at the same moment end up with one value, whole, and one line for it', async () => {
		const { a, b } = await pair(noteText({ A1: '40' }), 20)
		a.session.type('A1', '25')
		b.session.type('A1', '70')
		await Bun.sleep(150)
		expect(['25', '70']).toContain(cells(a).A1!)
		expect(cells(b).A1).toBe(cells(a).A1)
		// No stale second line for A1 is written back by either side.
		a.session.type('C1', 'later')
		await Bun.sleep(80)
		expect(a.ytext.toString().split('\n').filter((l) => l.includes('"cell":"A1"')).length).toBe(1)
	})

	test("this person's own save coming back from the disk doesn't undo a change that arrived live meanwhile", async () => {
		const { a, b } = await pair(noteText({ A1: '1' }))
		a.session.type('A2', 'mine')
		await Bun.sleep(20)
		// While Arthur's save is writing (older text: no B3), Basia's change arrives live.
		a.vault.state.duringWrite = async () => {
			b.session.type('B3', 'hers')
			await Bun.sleep(20)
		}
		await a.view.save()
		await Bun.sleep(30)
		expect(cells(a)).toMatchObject({ A2: 'mine', B3: 'hers' })
		expect(cells(b)).toMatchObject({ A2: 'mine', B3: 'hers' })
	})

	test('an edit of the file from elsewhere (the properties sidebar) is merged in and reaches the other person', async () => {
		const { a, b } = await pair(noteText({ A1: '1' }))
		const disk = a.vault.disk('Budget')
		a.vault.outside('Budget', disk.replace('oxidian-sheet: true\n', 'oxidian-sheet: true\nstatus: done\n'))
		await Bun.sleep(40)
		expect(b.ytext.toString()).toContain('status: done')
		expect(cells(b).A1).toBe('1')
	})
})

test("someone who may only read a live spreadsheet can't write comments into it (they would vanish)", async () => {
	const { view, vault } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
	view.liveAttach({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: true })
	await expect(view.writeComments({ section: () => [{ from: 0, to: 0, insert: 'x' }] } as never)).rejects.toThrow('only read')
	expect(vault.disk('Budget')).toBe(noteText({ A1: '1' }))
})

test("a reader's edit of a live spreadsheet's file (the properties sidebar) isn't taken in, where it would be lost unsaid", async () => {
	const { view, vault } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
	view.liveAttach({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: true })
	const before = view.liveText()
	vault.outside('Budget', before.replace('oxidian-sheet: true\n', 'oxidian-sheet: true\nstatus: done\n'))
	await Bun.sleep(20)
	expect(view.liveText()).toBe(before)
	// And it's said, not lost without a word.
	expect(notices.some((n) => n.includes("isn't kept"))).toBe(true)
})
