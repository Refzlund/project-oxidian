import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test'
import { Window } from 'happy-dom'
import { join } from 'node:path'
import type { TFile } from 'obsidian'
import { compileRunes } from '../../testing/rune-modules'
import type { CommentsStore as Store } from '../comments/store.svelte'
import { formatCell, parseCell, parseRange } from './address'
import { setInput, setStyle } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { Workbook } from './engine/workbook'
import { cellLine, findSheetBlocks, readSheetNote, serializeSheet, sheetBlock } from './format'
import { lineOpBetween, madeBy, type LineOp } from './sheet-ops'
import type { CellValue, Spreadsheet } from './model'
import type { Selection } from './selection'
import type { Arrival, SheetSession } from './session.svelte'
import { appendLines, readLines } from '@oxidian/comments/section'
import type { CommentLine } from '@oxidian/comments/lines'
import { withThreadOn } from './comment-cells'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'
import { heldTimers, throwingPlaces, throwingView, until } from '../../testing/throwing-view'
import { toldAfter } from '../../shared/not-saved'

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
	onPaneMenu(_menu: unknown, _source: string) {}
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
			const before = this.lastSavedData
			this.data = text
			this.lastSavedData = text
			this.savePromise = this.app.vault.modify(file, text)
			try {
				await this.savePromise
			} catch (error) {
				this.lastSavedData = before
				throw error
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
	/**
	 * Obsidian 1.15.1's `View.close`, as a tab closing or `WorkspaceLeaf.open` (another kind of note in the pane) runs
	 * it: the view detached and unloaded (nothing here to detach), then `onClose`.
	 */
	async close() {
		await this.onClose()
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
	load(spreadsheet: Spreadsheet, _fresh: boolean, arrival?: Arrival) {
		this.spreadsheet = spreadsheet
		this.arrivals.push(arrival)
	}
	/** What came with each spreadsheet loaded, in order (`SheetSession.load`). */
	arrivals: (Arrival | undefined)[] = []
	/** A change made in the grid. */
	type(cell: string, text: string) {
		this.spreadsheet = setInput(this.spreadsheet, 's1', parseCell(cell)!, text)
		this.onChange(this.spreadsheet)
	}
	/** Nothing typed in the cell editor: a command acts on the selection (`toggleEmphasis`). */
	editing = null
	/** The ranges a command acts on, as `SheetSession.targetRanges` gives them: here the selection's, unclipped. */
	targetRanges() {
		return (this.selection as Selection).ranges
	}
	/** As `SheetSession.gate`: asked before a change made through `apply` (the view's structural barrier). */
	gate: ((before: Spreadsheet, next: Spreadsheet, retry: () => boolean, travel?: boolean) => boolean) | null = null
	/** As undo or redo over a structural change (`SheetSession.#travel`): `change` is the step, asked as one. */
	travel(change: (spreadsheet: Spreadsheet) => Spreadsheet): boolean {
		const before = this.spreadsheet
		const next = change(before)
		// (Once agreed, as `#travel` goes again: refused, it says why itself, as when a formula would read apart.)
		const again = () => {
			if (this.refuseAgreedTravel === null) return this.apply(change, {}, false)
			;(this.host as { notify(message: string): void }).notify(this.refuseAgreedTravel)
			return false
		}
		if (this.gate && !this.gate(before, next, again, true)) return false
		return this.apply(change, {}, false)
	}
	/** What a held undo or redo says, not made once agreed (`travel`), as `SheetSession.#travel` refuses one; null: made. */
	refuseAgreedTravel: string | null = null
	/** A change made through the session (a comment's anchor, a structural change), held back as `SheetSession.apply` holds it. */
	apply(change: (spreadsheet: Spreadsheet) => Spreadsheet, after: unknown = {}, gated = true): boolean {
		const before = this.spreadsheet
		const next = change(before)
		if (next === before) return void (gated && this.unchanged++), false
		if (gated && lineOpBetween(before, next)) this.asked++
		if (gated && this.gate && !this.gate(before, next, () => this.apply(change, after, false))) return false
		this.spreadsheet = next
		if (lineOpBetween(before, next)) this.structural++
		this.onChange(next)
		return true
	}
	/** The structural changes made through `apply` (asked for here, or made once the others agreed). */
	structural = 0
	/** Changes asked for through `apply` that changed nothing (a sort of rows already in order). */
	unchanged = 0
	/** Structural changes asked for through `apply` (made then or later, or not at all). */
	asked = 0
	commitEdit(_then: unknown) {
		const typing = this.typing
		this.typing = null
		if (typing) this.type(typing.cell, typing.text)
		this.calls.push('commitEdit')
		const after = this.afterCommit
		this.afterCommit = null
		after?.()
	}
	/** As `SheetSession.noteClosing`: no more input until the next note loads. Recorded in `calls`. */
	noteClosing() {
		this.calls.push('noteClosing')
	}
	/** As `SheetSession.noteResumed`: input taken in again. Recorded in `calls`. */
	noteResumed() {
		this.calls.push('noteResumed')
	}
	/** The calls made of `commitEdit`, `noteClosing` and `noteResumed`, in order. */
	calls: string[] = []
	/** Run once after the next `commitEdit`, then forgotten: a test's typing begun just after a commit. */
	afterCommit: (() => void) | null = null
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
/**
 * Every notice shown, with whose device showed it: the stepped probe says whose turn it is (`acting`) before each
 * step, and before handing someone what the server passes on, so a notice their view shows then is theirs.
 */
const noticesBy: { who: string | null; message: string }[] = []
let acting: string | null = null
/** happy-dom's, for the notices' elements alone, which `sheetNotice` adds a Copy button to: no globals are set. */
const noticeWindow = new Window()

/**
 * Obsidian's Notice, as far as the view's use it: each one's sentence and who showed it (`notices`, `noticesBy`), and
 * the elements a notice offering text to copy adds its Copy button to (`sheet-notice.ts`), kept in `noticesShown`.
 */
class NoticeStandIn {
	/** The notice's element, where `sheetNotice` puts a Copy button. */
	containerEl: HTMLElement
	/** Its sentence's element. */
	messageEl: HTMLElement
	/** How long it shows, as given (undefined: Obsidian's 4 s; 0: until dismissed). */
	duration: number | undefined
	constructor(message: string, duration?: number) {
		this.duration = duration
		notices.push(message)
		noticesBy.push({ who: acting, message })
		const document = noticeWindow.document as unknown as Document
		this.containerEl = document.createElement('div')
		this.messageEl = document.createElement('div')
		this.messageEl.textContent = message
		this.containerEl.appendChild(this.messageEl)
		noticesShown.push(this)
	}
	/** Taken off the screen: one refreshed takes its place (`NoticeOptions.refreshed`), or what it says is over (`NotSaved`). */
	hide() {
		this.hidden = true
	}
	hidden = false
}
/** Every notice shown, in the order of `noticesBy`. */
const noticesShown: NoticeStandIn[] = []

/**
 * @description What each notice shown since `from` offers to copy, its Copy button pressed: the text it writes to the
 * clipboard, exactly (`sheet-notice.ts`), or undefined for a notice with no Copy button.
 * @param from - where the notices begin (`noticesBy.length` before what told them)
 * @returns each one's sentence, who showed it, and the text it offers
 */
async function offered(from: number): Promise<{ who: string | null; message: string; copy: string | undefined }[]> {
	const told: Awaited<ReturnType<typeof offered>> = []
	for (const [index, notice] of noticesShown.slice(from).entries()) {
		const written: string[] = []
		Object.defineProperty(noticeWindow.navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void written.push(text) } })
		const button = notice.containerEl.querySelector('button.oxidian-notice-copy') as HTMLButtonElement | null
		button?.click()
		await Bun.sleep(0)
		// (A button that wrote nothing offers '', never the text.)
		told.push({ ...noticesBy[from + index], copy: button ? written.join('') : undefined })
	}
	return told
}

mock.module('obsidian', () => ({
	...obsidianStandIns,
	TextFileView: TextFileViewStandIn,
	Component: class {},
	Scope: class {},
	Notice: NoticeStandIn,
	MarkdownRenderer: {},
	Menu: class {},
	Modal: class {},
	Setting: class {},
	setIcon: () => {},
	// Runs at once: the waits don't matter here.
	debounce: (fn: () => void) => Object.assign(() => fn(), { cancel() {}, run() {} })
}))
mock.module('./mount', () => ({ mountSheet: () => () => {}, mountSheetTable: () => () => {} }))
/** What a view opened next makes its session with: the stand-in, but where a test needs a real undo history (`realSessions`). */
let sessionClass: new (host: never, onChange: never) => object = SessionStandIn
mock.module('./session.svelte', () => ({
	SheetSession: function (host: never, onChange: never) {
		return new sessionClass(host, onChange)
	},
	registerShortcuts: () => {}
}))
/** This device's formula bar choice (`formula-bar.svelte.ts`, whose rune can't run here): shown until switched. */
const deviceBar = {
	shown: true,
	toggle() {
		this.shown = !this.shown
	}
}
mock.module('./formula-bar.svelte', () => ({ formulaBarOf: () => deviceBar }))

const { SheetView, tellHeldSaves } = await import('./view')
const { OwnChanges } = await import('./own-changes')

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
	/** Obsidian's per-vault storage (`loadLocalStorage`). */
	const local = new Map<string, unknown>()
	let holding = false
	const held: (() => void)[] = []
	const views: { onModify(file: TFile): void }[] = []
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
		// (The values-table notice is taken as shown already: it would come up in many tests.)
		loadLocalStorage: (key: string) => (local.has(key) ? local.get(key) : key === 'oxidian-sheet-values-notice' ? true : null),
		saveLocalStorage: (key: string, value: unknown) => void local.set(key, value)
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
		/** Another view of this vault told of every modify, as Obsidian tells every open view of the file. */
		watch: (view: { onModify(file: TFile): void }) => void views.push(view),
		/** A view that closed, whose events ended with it. */
		unwatch: (view: { onModify(file: TFile): void }) => void views.splice(views.indexOf(view), 1)
	}
}

/** Runs `act` with nothing in the console: errors put in by a test are said there. */
async function withoutConsole(act: () => Promise<void>): Promise<void> {
	const said = spyOn(console, 'error').mockImplementation(() => {})
	try {
		await act()
	} finally {
		said.mockRestore()
	}
}

/** What `TextFileView` has at run time beyond Obsidian's typings (`loadFile` opens a note in the view). */
type LoadsFiles = { loadFile(file: TFile | null): Promise<boolean>; saveRequests: number }

/**
 * A spreadsheet view in the stand-in vault, with the note `name` open.
 * @param into - a vault already open (another pane of it), its notes left as they are; a new one holding `notes` by default
 */
async function openView(notes: Record<string, string>, name: string, prepare?: (app: ReturnType<typeof fakeApp>['app']) => void, into?: ReturnType<typeof fakeApp>) {
	const vault = into ?? fakeApp(notes)
	// (What the device had before this opening: its storage, say.)
	prepare?.(vault.app)
	const plugin = { app: vault.app, settings: { data: { wysiwyg: { formatBarHover: true, formatBarActive: true } }, onChange: () => () => {} } }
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

describe('the colour pickers’ memory', () => {
	// Mutant killed: the view's host made without the plugin's colour host (its pickers would have no tabs).
	test('the view’s pickers keep the tab last shown on the device', async () => {
		const { vault, session } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
		const host = session.host as { colors?: { setTab(tab: string): void } }
		host.colors!.setTab('vibrant')
		expect(vault.app.loadLocalStorage('oxidian-color-tab')).toBe('vibrant')
	})
})

describe('the View toggles', () => {
	/** A menu as Obsidian's builds it: each item's title, section, tick and click. */
	function menuStandIn() {
		const items: { title: unknown; section: string; checked: boolean | null; click: () => void }[] = []
		const menu = {
			items,
			addItem(build: (item: unknown) => void) {
				const made = { title: '' as unknown, section: '', checked: null as boolean | null, click: () => {} }
				const item = {
					setTitle: (title: unknown) => ((made.title = title), item),
					setIcon: () => item,
					setSection: (section: string) => ((made.section = section), item),
					setChecked: (checked: boolean) => ((made.checked = checked), item),
					setDisabled: () => item,
					onClick: (run: () => void) => ((made.click = run), item)
				}
				build(item)
				items.push(made)
				return menu
			}
		}
		return menu
	}

	test('the pane’s “More options” menu offers them, ticked while shown, and a click switches one (mutant: left out of the pane menu)', async () => {
		deviceBar.shown = true
		const { view, session } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
		const menu = menuStandIn()
		view.onPaneMenu(menu as never, 'more-options')
		const toggles = menu.items.filter((item) => item.section === 'view')
		expect(toggles.map((item) => `${String(item.title)}: ${item.checked}`)).toEqual(['Show gridlines: true', 'Show headings: true', 'Show formula bar: true'])
		toggles[0].click()
		expect(session.spreadsheet.sheets[0].gridlines).toBe(false)
		toggles[2].click()
		expect(deviceBar.shown).toBe(false)
		deviceBar.shown = true
	})

	test('the palette lists them as spreadsheet commands, acting on the spreadsheet in the active pane (mutant: not listed)', async () => {
		deviceBar.shown = true
		const { view, session } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
		const { registerSheetCommands } = await import('./palette')
		const commands: { id: string; name: string; checkCallback(checking: boolean): boolean }[] = []
		registerSheetCommands({ app: { workspace: { getActiveViewOfType: () => view } }, addCommand: (command: (typeof commands)[number]) => commands.push(command) } as never)
		const command = (id: string) => commands.find((c) => c.id === `spreadsheet-${id}`)!
		expect(['toggle-gridlines', 'toggle-headings', 'toggle-formula-bar'].map((id) => command(id).name)).toEqual([
			'Spreadsheet: toggle gridlines',
			'Spreadsheet: toggle headings (row numbers and column letters)',
			'Spreadsheet: toggle formula bar'
		])
		expect(command('toggle-headings').checkCallback(true)).toBe(true)
		command('toggle-headings').checkCallback(false)
		expect(session.spreadsheet.sheets[0].headings).toBe(false)
		command('toggle-formula-bar').checkCallback(false)
		expect(deviceBar.shown).toBe(false)
		deviceBar.shown = true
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

	/*
		During a switch to another note: Obsidian's `loadFile` awaits `onUnloadFile` outside its try, so the switch is
		cancelled and the pane keeps the note. Input must come back (`noteResumed`), and the person be told, unless
		Obsidian's own failed write told them.
	*/
	const keptHere = 'Oxidian: this spreadsheet couldn\u2019t be saved, so it stays open here with your changes.'
	const lostOnClose = 'Oxidian: \u201cBudget\u201d couldn\u2019t be saved as it closed, so your latest changes aren\u2019t in the note. Copy gives the note\u2019s text with them in, but it may lack what others changed since.'

	/*
		Closing, or another kind of note opened in the pane, the view is gone before its last save runs (`View.close`
		detaches it first; `WorkspaceLeaf.open` replaces it even when its close fails): the note can't stay open here. It
		is saved once more two seconds later (`#saveLate`), and where that fails too, the notice says the changes aren't in it
		and offers the note with them to copy (0.6.1 review, 3-delta 🟡A).
	*/
	for (const [how, leave] of [
		['the tab closed (onClose)', (view: { onClose(): Promise<void> }) => view.onClose()],
		['a Markdown note opened in the pane (View.close)', (view: { close(): Promise<void> }) => view.close()]
	] as const) {
		test(`${how}, the values section failing, and again after it: told once that the changes aren't in the note, offered the note with them to copy`, async () => {
			const { vault, view, session } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
			session.type('A2', '2')
			session.failNextSave = true
			const from = noticesBy.length
			await expect(leave(view as never)).rejects.toThrow('Maximum call stack size exceeded')
			expect([noticesBy.length, view.saveRequests]).toEqual([from, 2])
			session.failNextSave = true
			await expect(view.save()).rejects.toThrow('Maximum call stack size exceeded')
			await view.save()
			const told = await offered(from)
			expect([inputIn(vault.disk('Budget'), 'A2'), told.map((one) => one.message), told.map((one) => inputIn(one.copy ?? '', 'A2'))]).toEqual([undefined, [lostOnClose], ['2']])
		})
	}

	test("the tab closed, the note's text not even writable without its values: no Copy clause, no button, kept until dismissed", async () => {
		const { vault, view, session } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
		session.type('A2', '2')
		// (A spreadsheet that nothing can write out: the save's text and the text to copy both throw, as `writeSheetNote` would.)
		session.spreadsheet = { ...session.spreadsheet, cells: null as never }
		const logged: unknown[][] = []
		const error = console.error
		console.error = (...args: unknown[]) => void logged.push(args)
		const from = noticesBy.length
		try {
			await expect(view.onClose()).rejects.toThrow()
			await expect(view.save()).rejects.toThrow()
		} finally {
			console.error = error
		}
		const told = await offered(from)
		const lostOnly = 'Oxidian: \u201cBudget\u201d couldn\u2019t be saved as it closed, so your latest changes aren\u2019t in the note.'
		expect([inputIn(vault.disk('Budget'), 'A2'), told.map((one) => [one.message, one.copy]), noticesShown.at(-1)?.duration, logged.length]).toEqual([undefined, [[lostOnly, undefined]], 0, 1])
	})

	// Mutants killed: the save after the close writes what the view had as it closed; written again later still.
	test('the tab closed while another program holds the file for a moment: the save after it writes hers beside what came since', async () => {
		const { vault, view, session } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
		session.type('A2', '2')
		const { modify } = vault.app.vault
		vault.app.vault.modify = () => Promise.reject(new Error('EBUSY'))
		const from = noticesBy.length
		await expect(view.onClose()).rejects.toThrow('EBUSY')
		vault.app.vault.modify = modify
		// (Closed, it hears of no change any more.)
		vault.unwatch(view)
		vault.outside('Budget', noteText({ A1: '1', B1: 'his' }))
		await view.save()
		expect([inputIn(vault.disk('Budget'), 'A2'), inputIn(vault.disk('Budget'), 'B1')]).toEqual(['2', 'his'])
		vault.outside('Budget', noteText({ A1: 'his too' }))
		await view.save()
		expect([inputIn(vault.disk('Budget'), 'A1'), inputIn(vault.disk('Budget'), 'A2')]).toEqual(['his too', undefined])
		expect(noticesBy.length).toBe(from)
	})

	// Mutants killed: an open spreadsheet always counts as unsaved, or never; a cell being typed doesn't.
	test('it counts as unsaved while a cell is typed and until that is saved, and not for being open', async () => {
		const { anythingUnsaved } = await import('../../shared/quit-saves')
		// (What the tests before left unsaved is saved.)
		await (await import('../../testing/quit')).quitObsidian()
		const { view, session } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
		// (Its own say alone: Obsidian's `dirty` is asked of the panes.)
		const isUnsaved = () => anythingUnsaved({ app: { workspace: { iterateAllLeaves() {} } } } as never)
		expect(isUnsaved()).toBe(false)
		// (Only begun: nothing of it is in the spreadsheet yet.)
		;(session as { editing?: unknown }).editing = { text: '2' }
		expect(isUnsaved()).toBe(true)
		;(session as { editing?: unknown }).editing = null
		session.type('A2', '2')
		expect(isUnsaved()).toBe(true)
		await view.save()
		expect(isUnsaved()).toBe(false)
	})

	// Mutant killed: left to the save two seconds later, which never comes.
	test('the same, and Obsidian quits before that save: both are in the note by then', async () => {
		const { quitObsidian } = await import('../../testing/quit')
		const { vault, view, session } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
		session.type('A2', '2')
		const { modify } = vault.app.vault
		vault.app.vault.modify = () => Promise.reject(new Error('EBUSY'))
		await expect(view.onClose()).rejects.toThrow('EBUSY')
		vault.app.vault.modify = modify
		vault.unwatch(view)
		vault.outside('Budget', noteText({ A1: '1', B1: 'his' }))
		await quitObsidian()
		expect([inputIn(vault.disk('Budget'), 'A2'), inputIn(vault.disk('Budget'), 'B1')]).toEqual(['2', 'his'])
	})

	test('the tab closed while another program holds the file for longer: told once, with the note’s text to copy', async () => {
		const { vault, view, session } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
		session.type('A2', '2')
		vault.app.vault.modify = () => Promise.reject(new Error('EBUSY'))
		const from = noticesBy.length
		await expect(view.onClose()).rejects.toThrow('EBUSY')
		expect(noticesBy.length).toBe(from)
		await expect(view.save()).rejects.toThrow('EBUSY')
		await view.save()
		const told = await offered(from)
		expect(told.map((one) => [one.message, inputIn(one.copy ?? '', 'A2')])).toEqual([['Oxidian: “Budget” couldn’t be saved as it closed, so your latest changes aren’t in the note. Copy gives the note’s text with them in.', '2']])
	})

	test('switching to another spreadsheet, the values section failing: told it stays open, nothing to copy', async () => {
		const { vault, view, session } = await openView({ Budget: noteText({ A1: '1' }), Other: noteText({ A1: '2' }) }, 'Budget')
		session.type('A2', '2')
		session.failNextSave = true
		const from = noticesBy.length
		await expect(view.loadFile(vault.file('Other'))).rejects.toThrow('Maximum call stack size exceeded')
		const told = await offered(from)
		expect([view.file?.path, told.map((one) => [one.message, one.copy])]).toEqual(['Budget.md', [[keptHere, undefined]]])
	})

	test('during a switch, the values section failing: the note stays, input comes back, told; the next save writes it', async () => {
		const { vault, view, session } = await openView({ Budget: noteText({ A1: '1' }), Other: noteText({ A1: '2' }) }, 'Budget')
		session.type('A2', '2')
		session.failNextSave = true
		const from = notices.length
		await expect(view.loadFile(vault.file('Other'))).rejects.toThrow('Maximum call stack size exceeded')
		expect([view.file?.path, session.calls.slice(-2), notices.slice(from)]).toEqual(['Budget.md', ['noteClosing', 'noteResumed'], [keptHere]])
		await view.save()
		expect(inputIn(vault.disk('Budget'), 'A2')).toBe('2')
	})

	test("during a switch, Obsidian's own write failing: input comes back, and Obsidian's notice is left to tell it", async () => {
		const { vault, view, session } = await openView({ Budget: noteText({ A1: '1' }), Other: noteText({ A1: '2' }) }, 'Budget')
		session.type('A2', '2')
		vault.state.duringWrite = async () => {
			throw new Error('EBUSY: the file is locked')
		}
		const from = notices.length
		await expect(view.loadFile(vault.file('Other'))).rejects.toThrow('EBUSY')
		expect([view.file?.path, session.calls.slice(-2), notices.slice(from)]).toEqual(['Budget.md', ['noteClosing', 'noteResumed'], []])
	})
})

describe('an ordinary save', () => {
	// (Only the last save, as the note is let go, commits what is being typed and stops input: `#saveNow`'s `clear`.)
	test('a save asked for, or the timer\u2019s, commits nothing being typed and leaves input open', async () => {
		const { view, session } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
		session.type('A2', '2')
		session.typing = { cell: 'A3', text: 'still typing' }
		await view.save()
		view.requestSave()
		await settle()
		expect([session.calls, session.typing]).toEqual([[], { cell: 'A3', text: 'still typing' }])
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

/*
	Another note opened in the pane: Obsidian's unload (`onUnloadFile` → `save(true)`). What is typed after the view's
	own commit, before that save takes the text, goes into the save; nothing after it is taken in
	(`SheetSession.noteClosing`) until the next note loads.
*/
describe('letting a note go while typing', () => {
	test("typing begun after the unload's commit is saved with the note, and the session takes no more input after", async () => {
		const { vault, view, session } = await openView({ Budget: noteText({ A1: '1' }), Other: noteText({ A1: '2' }) }, 'Budget')
		// (Typing begun just after `onUnloadFile` commits: Obsidian's save has not taken the text yet.)
		session.afterCommit = () => (session.typing = { cell: 'B1', text: 'late' })
		await view.loadFile(vault.file('Other'))
		expect([inputIn(vault.disk('Budget'), 'B1'), session.calls]).toEqual(['late', ['commitEdit', 'commitEdit', 'noteClosing']])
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

	test.each([
		['bold here, a new text in the file', '**b**', 'new'],
		['a new text here, bold in the file', 'new', '**b**']
	])('%s, before it is saved: both are kept, here and in the file', async (_, here, there) => {
		const { vault, view, session } = await openView({ Budget: noteText({ A1: '1', B2: 'b' }) }, 'Budget')
		session.type('B2', here)
		vault.outside('Budget', noteText({ A1: '1', B2: there }))
		await settle()
		await view.save()
		await settle()
		expect(inputIn(vault.disk('Budget'), 'B2')).toBe('**new**')
		expect(session.spreadsheet.cells.find((c) => c.cell === 'B2')?.input).toBe('**new**')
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

describe('a sheet without sync that can\'t be written', () => {
	test('is told of after five seconds, once, and the notice goes once it is saved', async () => {
		const timers = heldTimers(toldAfter)
		const from = noticesShown.length
		try {
			const { vault, view, session } = await openView({ Budget: noteText({ A1: '1' }) }, 'Budget')
			let throws = true
			Object.defineProperty(session, 'workbook', {
				get() {
					if (throws) throw new RangeError('put in by a test')
					return new Workbook(session.spreadsheet)
				}
			})
			session.type('A2', 'ours')
			for (let i = 0; i < 2; i++) await expect(view.save()).rejects.toThrow('put in by a test')
			expect(noticesShown.slice(from)).toHaveLength(0)
			timers.run()
			await settle()
			expect(noticesBy.slice(from).map(({ message }) => message)).toEqual(["Oxidian: Budget can't be saved right now. Copy what you've typed since, then close it and open it again."])
			throws = false
			await view.save()
			expect(noticesShown[from].hidden).toBe(true)
			expect(vault.disk('Budget')).toContain('ours')
		} finally {
			timers.stop()
		}
	})
})

describe('a change from elsewhere that can\'t be taken in', () => {
	/** The view on `Budget`, its sheet throwing at each load until `throws.now` is false, and another's change of it in the file. */
	async function opened() {
		const made = await openView({ Budget: noteText({ A1: '1' }), Costs: noteText({ A1: '9' }) }, 'Budget')
		const { load } = made.session
		const throws = { now: true }
		made.session.load = (...args) => {
			if (throws.now) throw new TypeError('put in by a test')
			load.apply(made.session, args)
		}
		const theirs = noteText({ A1: '1', B1: 'theirs' })
		made.vault.outside('Budget', theirs)
		await settle()
		return { ...made, throws, theirs }
	}

	test('isn\'t written over by the next save: it is taken in first, or nothing is written', async () => {
		await withoutConsole(async () => {
			const { vault, view, session, throws, theirs } = await opened()
			session.type('A2', 'ours')
			for (let i = 0; i < 2; i++) await expect(view.save()).rejects.toThrow('put in by a test')
			expect(vault.disk('Budget')).toBe(theirs)
			throws.now = false
			await view.save()
			expect(readSheetNote(vault.disk('Budget')).spreadsheet.cells.map((c) => [c.cell, c.input]).sort()).toEqual([['A1', '1'], ['A2', 'ours'], ['B1', 'theirs']])
			expect(session.spreadsheet.cells.map((c) => c.input).sort()).toEqual(['1', 'ours', 'theirs'])
		})
	})

	// Mutant killed: the notice of a sheet that can't be saved, which advises closing it, comes for one that is closed.
	test('nor as the sheet is closed, and what was typed is offered to copy; nothing more is said after', async () => {
		const timers = heldTimers(toldAfter)
		await withoutConsole(async () => {
			const { vault, view, session, theirs } = await opened()
			session.type('A2', 'ours')
			const from = noticesBy.length
			await expect(view.onClose()).rejects.toThrow('put in by a test')
			await expect(view.save()).rejects.toThrow('put in by a test')
			expect(vault.disk('Budget')).toBe(theirs)
			const told = await offered(from)
			expect(told.map(({ message }) => message)).toEqual(['Oxidian: “Budget” couldn’t be saved as it closed, so your latest changes aren’t in the note. Copy gives the note’s text with them in, but it may lack what others changed since.'])
			expect(told[0].copy).toContain('"input":"ours"')
			expect(timers.run()).toBe(0)
		}).finally(timers.stop)
	})

	test('nor does it keep her on the note, with everything of hers saved: she goes to another, or closes it, told nothing', async () => {
		for (const leave of ['another note', 'closed']) {
			await withoutConsole(async () => {
				const { vault, view, session } = await openView({ Budget: noteText({ A1: '1' }), Costs: noteText({ A1: '9' }) }, 'Budget')
				session.type('A2', 'ours')
				await view.save()
				await settle()
				const { load } = session
				session.load = (next, fresh) => {
					if (next.cells.some((cell) => cell.input === 'theirs')) throw new TypeError('put in by a test')
					load.call(session, next, fresh)
				}
				const theirs = vault.disk('Budget').replace('"input":"1"', '"input":"theirs"')
				vault.outside('Budget', theirs)
				await settle()
				const from = noticesBy.length
				if (leave === 'closed') await view.onClose()
				else await view.loadFile(vault.file('Costs'))
				expect(view.file?.path).toBe(leave === 'closed' ? undefined : 'Costs.md')
				expect(vault.disk('Budget')).toBe(theirs)
				expect(noticesBy.slice(from)).toEqual([])
			})
		}
	})

	test('once the file is taken in, saves don\'t read it again', async () => {
		await withoutConsole(async () => {
			const { vault, view, session, throws } = await opened()
			throws.now = false
			await view.save()
			let reads = 0
			const { read } = vault.app.vault
			vault.app.vault.read = (file) => (reads++, read(file))
			session.type('A2', 'ours')
			await view.save()
			// (Its own save coming back is read once.)
			await settle()
			expect(reads).toBe(1)
			expect(vault.disk('Budget')).toContain('ours')
		})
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
const { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } = await import('y-protocols/awareness')
const Y = await import('yjs')
const { LiveText } = await import('@oxidian/sync-client')
const { awayAfter, holdWait, intentWait } = await import('./barrier')

describe('two people in one spreadsheet, live', () => {
	/** How one person's device binds: `carries: false` is an older version, which carries no structural changes beside the text. */
	interface Device {
		carries?: boolean
		/** The note's awareness as this person's device has it (default: one of its own, so nobody else is present). */
		awareness?: InstanceType<typeof Awareness>
		/** The device's vault, for another pane of it (default: a vault of its own, holding the note's text). */
		vault?: ReturnType<typeof fakeApp>
	}

	/** One person: their view and vault, bound live to `doc` (their copy of the note's document). */
	const person = async (text: string, doc: InstanceType<typeof Y.Doc>, device: Device = {}) => boundTo(await openView({ Budget: text }, 'Budget', undefined, device.vault), doc, device)

	/** An open view, bound live to `doc`, as sync does once it has the note. */
	function boundTo(opened: Awaited<ReturnType<typeof openView>>, doc: InstanceType<typeof Y.Doc>, { carries = true, awareness = new Awareness(new Y.Doc()) }: Device = {}) {
		const ytext = doc.getText('content')
		const note = { fileId: 'f1', doc, text: ytext, segments: () => [ytext], keys: () => ['f1'], onLayout() {}, awareness, level: 'edit' as const, onClosed() {}, close() {}, release() {} }
		const { view } = opened
		/** What sync says of a text another program put into the file, and the texts it was asked about. */
		const asked: string[] = []
		const outside = { mayTakeIn: true, asked }
		const mayTakeIn = async (now: string) => {
			asked.push(now)
			// (Every view is let go of by the time it says no: `ViewBindings`.)
			if (!outside.mayTakeIn) {
				live.release()
				view.liveAttach(null)
			}
			return outside.mayTakeIn
		}
		view.liveAttach({ changed: () => live.changed(), awareness: note.awareness, readOnly: false, fileId: note.fileId, mayTakeIn })
		// (As `ViewBindings` binds it; an older version's binding has no `ops`, so nothing goes beside the text or comes from it.)
		const ops = carries ? { ops: () => view.liveOps(), held: () => view.liveHeld(), momentary: (op: unknown) => view.liveMomentary(op) } : {}
		// (Against the bound path, which a rename moves, as `ViewBindings` keeps it: `renamed`.)
		const binding = { path: 'Budget.md' }
		const bound = throwingView({ text: () => view.liveText(), incoming: (t, arrived) => view.liveIncoming(t, arrived), sent: (t) => view.liveSent(t), failing: (now) => view.liveFailing(now), valid: () => view.liveFile() === binding.path, ...ops })
		const live = new LiveText(note as never, bound.view)
		return { ...opened, doc, ytext, live, binding, outside, throws: bound.throws }
	}

	/**
	 * `who`'s note is renamed to `to` as Obsidian and `ViewBindings.fileRenamed` rename it: the file moves, the bound
	 * path follows, and the view is told (`liveRenamed`). Its own `onRename` is left out: a closing view gets none.
	 */
	function renamed(who: { vault: { file(name: string): TFile }; view: { liveRenamed(path: string): void }; binding: { path: string } }, to: string) {
		const file = who.vault.file('Budget') as unknown as { path: string; basename: string }
		file.path = `${to}.md`
		file.basename = to
		who.binding.path = `${to}.md`
		who.view.liveRenamed(`${to}.md`)
	}

	/** One person's view and binding, as `closePane` and `unload` let them go. */
	interface Leaver {
		view: { onClose(): Promise<void>; liveSettling(): Promise<void> | null; liveLeaving(): void }
		live: { sync(): void; close(): void }
	}

	/**
	 * `who`'s pane closes as Obsidian closes it (`onClose`, whose last save waits for a change the view holds its sends
	 * for), and the binding lets the note go as `ViewBindings.unbind` does once the view settled (`liveSettling`):
	 * what it holds back, then its last send. Its `liveAttach(null)` is left to the caller: this harness hands
	 * awareness over at once, so a view dropping out waits for its last updates' delivery.
	 * @returns what settles once the note was let go
	 */
	function closePane(who: Leaver): Promise<void> {
		void who.view.onClose()
		const settling = who.view.liveSettling()
		return settling ? settling.then(() => unload(who)) : Promise.resolve(unload(who))
	}

	/**
	 * Sync stops under `who` (the plugin unloading or updating): let go at once, as `unbindAll` does. (Not Obsidian
	 * quitting, which unbinds nothing: its last save is all that's left.)
	 */
	function unload(who: Leaver) {
		who.view.liveLeaving()
		who.live.sync()
		who.live.close()
	}

	/** Updates of the latest `pair` sent and not delivered yet (`atRest`); those held back while offline aren't on the way. */
	let onTheWay = 0

	/**
	 * Two people with the same starting document (the server's), whose updates reach each other after `ms`. While
	 * `offline()`, each one's updates wait, in order, until `online()`.
	 * @param clients - each document's Yjs client id (random by default): of two lines put in one place at the same
	 *   moment, Yjs orders them by these
	 */
	async function pair(text: string, ms = 3, devices: { a?: Device; b?: Device } = {}, clients?: [number, number]) {
		onTheWay = 0
		const first = new Y.Doc()
		if (clients) first.clientID = clients[0]
		first.getText('content').insert(0, text)
		const second = new Y.Doc()
		if (clients) second.clientID = clients[1]
		Y.applyUpdate(second, Y.encodeStateAsUpdate(first))
		const held: (() => void)[] = []
		let away = false
		const relay = (from: InstanceType<typeof Y.Doc>, to: InstanceType<typeof Y.Doc>) =>
			from.on('update', (update: Uint8Array, origin: unknown) => {
				if (origin === 'net') return
				const deliver = () => {
					onTheWay++
					setTimeout(() => {
						onTheWay--
						Y.applyUpdate(to, update, 'net')
					}, ms)
				}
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
	/** What each line for `cell` in a person's text says, in order: the first is shown, any other is hidden. */
	const linesOf = (s: { ytext: { toString(): string } }, cell: string) =>
		s.ytext
			.toString()
			.split('\n')
			.filter((line) => line.includes(`"cell":"${cell}"`))
			.map((line) => (JSON.parse(line) as { input: string }).input)

	test("a cell committed while someone inserts a row above it stays with its record, on both sides", async () => {
		const names = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`A${n}`, `name${n}`]))
		const people = await pair(noteText(names), 20)
		const { a, b } = people
		const { insertLines } = await import('./structure')
		// At the same moment: Arthur inserts a row at row 3; Basia sets name5's B cell.
		a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
		b.session.type('B5', 'for name5')
		await atRest(people)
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

	/**
	 * Every row's cells by column letter, keyed by the name in its A cell: where each record's cells are. Every cell of the
	 * sheet is counted: a row with no name holding something, or a name standing in two rows, fails here unless `expected`
	 * says so.
	 * → GOTCHA: such a row was once left out, and a second row with a name written over the first: a value shown twice, once
	 *   beside no name, passed every check made through this.
	 * @param expected - the cells a test expects in rows with no name, row by row, and the names it expects twice
	 */
	const byRecord = (side: { session: SessionStandIn }, expected: { nameless?: Record<string, string>[]; twice?: string[] } = {}) => {
		const rows = new Map<number, Record<string, string>>()
		for (const { cell, input } of side.session.spreadsheet.cells) {
			const at = parseCell(cell)!
			rows.set(at.row, { ...rows.get(at.row), [cell.replace(/\d+$/, '')]: input ?? '' })
		}
		const inOrder = [...rows].sort(([a], [b]) => a - b).map(([, row]) => row)
		const names = inOrder.flatMap((row) => (row.A ? [row.A] : []))
		const nameless = inOrder.filter((row) => !row.A && Object.values(row).some((value) => value !== ''))
		const twice = [...new Set(names.filter((name, i) => names.indexOf(name) !== i))]
		expect({ nameless, twice }).toEqual({ nameless: expected.nameless ?? [], twice: expected.twice ?? [] })
		return Object.fromEntries([...rows.values()].filter((row) => row.A).map(({ A, ...rest }) => [A, rest]))
	}

	/** One of `pair`'s people. */
	type Person = Awaited<ReturnType<typeof pair>>['a']

	/**
	 * @description Waits until both are at rest: nothing on the way between them, neither view holding anything back
	 * (`liveHeld`), and neither text changing nor anything told, for 20 turns of 20 ms. (Turns, not a time: a machine
	 * under load does less in each, and a fixed wait compared the texts before they had met.)
	 * → KEY: whether the two agree is never asked here: two that stay apart come to rest too, and the test says so.
	 * @throws where they aren't at rest after four seconds, with both texts
	 */
	async function atRest({ a, b }: { a: Person; b: Person }): Promise<void> {
		const until = Date.now() + 4000
		const texts = () => [a.ytext.toString(), b.ytext.toString()]
		let last = ''
		for (let still = 0; still < 20; ) {
			await Bun.sleep(20)
			const now = [...texts(), notices.length].join('\0')
			const moving = onTheWay > 0 || a.view.liveHeld() || b.view.liveHeld() || now !== last
			still = moving ? 0 : still + 1
			last = now
			if (Date.now() > until) throw new Error(`not at rest: ${onTheWay} on the way, held by a ${a.view.liveHeld()}, by b ${b.view.liveHeld()}\n\na has\n${texts().join('\n\nb has\n')}`)
		}
	}

	/*
		A view that throws. Up to 0.9.6 an error as another person's text arrived took it as read: the next cell typed here
		wrote the old sheet over theirs, for everybody. And nothing of the note was stored or sent any more (`LiveText`), so
		one date too large to be one ended the whole sheet.
	*/
	describe('an error in one of the two views', () => {
		/** The console's errors are read by the tests, not shown: what `act` had said there. */
		const quietly = async (act: () => Promise<void>) => {
			const said = spyOn(console, 'error').mockImplementation(() => {})
			try {
				await act()
				return said.mock.calls.map((call) => String(call[0]))
			} finally {
				said.mockRestore()
			}
		}
		/** The notes of `sides` hold each of `values`. */
		const reached = async (sides: Person[], ...values: string[]) => {
			await until(() => sides.every((side) => values.every((value) => side.ytext.toString().includes(value))))
			for (const side of sides) for (const value of values) expect(side.ytext.toString()).toContain(value)
		}
		/** Both rest with one text, in which every record has what `expected` says, and both show it. */
		const bothHave = async (people: { a: Person; b: Person }, expected: Record<string, Record<string, string>>) => {
			await atRest(people)
			expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
			for (const side of [people.a, people.b]) expect(byRecord(side)).toEqual({ name1: {}, name2: {}, name3: {}, name4: {}, name5: {}, name6: {}, ...expected })
		}
		/** `session`'s sheet can't be written while `throws.now` holds, as when a date was too large to be one. */
		const unwritable = (session: SessionStandIn, now = true) => {
			const throws = { now }
			Object.defineProperty(session, 'workbook', {
				get() {
					if (throws.now) throw new RangeError('put in by a test')
					return new Workbook(session.spreadsheet)
				}
			})
			return throws
		}

		test.each(throwingPlaces)('%s: nobody loses a value, and the note goes on being sent', async (place) => {
			const said = await quietly(async () => {
				const people = await pair(records())
				const { a, b, offline, online } = people
				offline()
				a.session.type('B1', 'hers1')
				b.session.type('B2', 'his1')
				await until(() => a.ytext.toString().includes('hers1') && b.ytext.toString().includes('his1'))
				a.throws.add(place)
				online()
				// (Her note has his value whatever her view does, and she goes on typing.)
				await reached([a, b], 'his1')
				a.session.type('B3', 'hers2')
				b.session.type('B4', 'his2')
				await reached([a, b], 'his1', 'his2')
				a.throws.clear()
				a.session.type('B5', 'hers3')
				await bothHave(people, { name1: { B: 'hers1' }, name2: { B: 'his1' }, name3: { B: 'hers2' }, name4: { B: 'his2' }, name5: { B: 'hers3' } })
			})
			expect(said.join('\n')).not.toContain('put in by a test')
		})

		test.each(throwingPlaces)('%s: the rows others changed meanwhile are moved once each, every value beside its record', async (place) => {
			const { insertLines, deleteLines } = await import('./structure')
			await quietly(async () => {
				const people = await pair(records())
				const { a, b, offline, online } = people
				offline()
				a.session.type('B5', 'for name5')
				b.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
				await until(() => a.ytext.toString().includes('for name5'))
				a.throws.add(place)
				online()
				await reached([b], 'for name5')
				b.session.apply((s) => insertLines(s, 's1', 'row', 0, 2))
				b.session.type('B3', 'for name1')
				await reached([a], 'for name1')
				b.session.apply((s) => deleteLines(s, 's1', 'row', 0, 1))
				await Bun.sleep(20)
				a.throws.clear()
				a.session.select(null)
				a.live.sync()
				await bothHave(people, { name1: { B: 'for name1' }, name5: { B: 'for name5' } })
			})
		})

		test('one change of rows followed but not sent, and two more missed: the value stands once, beside its record', async () => {
			const { insertLines } = await import('./structure')
			await quietly(async () => {
				const people = await pair(records())
				const { a, b, offline, online } = people
				offline()
				a.session.type('B5', 'for name5')
				b.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
				await until(() => a.ytext.toString().includes('for name5'))
				a.throws.add('as its text is read')
				online()
				await until(() => cells(a).B6 === 'for name5' && b.ytext.toString().includes('for name5'))
				a.throws.add('before a text is taken in')
				b.session.apply((s) => insertLines(s, 's1', 'row', 0, 2))
				await settle()
				b.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
				b.session.type('B4', 'for name1')
				await reached([a], 'for name1')
				a.throws.clear()
				a.live.sync()
				await bothHave(people, { name1: { B: 'for name1' }, name5: { B: 'for name5' } })
			})
		})

		test('an error in the middle of following a change of rows: the text alone is taken in, each value once, and she is asked to look', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			await quietly(async () => {
				const people = await pair(records())
				const { a, b, offline, online } = people
				offline()
				a.session.type('B5', 'hers')
				b.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
				await until(() => a.ytext.toString().includes('hers'))
				const arrived = spyOn(OwnChanges.prototype, 'arrived').mockImplementationOnce(() => {
					throw new TypeError('put in by a test')
				})
				try {
					online()
					await atRest(people)
				} finally {
					arrived.mockRestore()
				}
				b.session.type('C1', 'his')
				await atRest(people)
				expect(a.ytext.toString()).toBe(b.ytext.toString())
				for (const side of [a, b]) {
					const inputs = Object.values(cells(side))
					expect(inputs.filter((input) => ['hers', 'his'].includes(input!)).sort()).toEqual(['hers', 'his'])
					expect(inputs.filter((input) => input!.startsWith('name')).sort()).toEqual(['name1', 'name2', 'name3', 'name4', 'name5', 'name6'])
				}
			})
			expect(notices.slice(told)).toEqual(['Oxidian: Someone changed the rows of Sheet 1 at the same moment as you: check that its cells are where they should be.'])
		})

		test('one that can\'t be written nor followed as it gives up waiting: what she typed is still there once his next value comes', async () => {
			const { insertLines } = await import('./structure')
			await quietly(async () => {
				const both = await idsInOrder('first wins', () => steppedPair(records(), [2, 7]))
				// (Rows below the names change no text, so what she holds reads as her note did before she typed.)
				await idsInOrder('first wins', async () => {
					both.a.session.apply((s) => insertLines(s, 's1', 'row', 30, 1))
					both.b.session.apply((s) => insertLines(s, 's1', 'row', 40, 1))
				})
				await settle()
				both.deliver('b', true)
				await settle()
				expect(both.a.view.liveHeld()).toBe(true)
				const throws = unwritable(both.a.session)
				both.a.session.type('C1', 'hers')
				const arrived = spyOn(OwnChanges.prototype, 'arrived').mockImplementation(() => {
					throw new TypeError('put in by a test')
				})
				await Bun.sleep(3200)
				arrived.mockRestore()
				expect(cells(both.a).C1).toBe('hers')
				// (It can be written again just as his next value comes.)
				throws.now = false
				both.b.session.type('C2', 'his')
				await settle()
				both.deliver('b', true)
				await settle()
				expect(cells(both.a)).toMatchObject({ C1: 'hers', C2: 'his' })
				await drain(both)
				expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
				expect(cells(both.b)).toMatchObject({ C1: 'hers', C2: 'his' })
			})
		}, 20_000)

		test('own changes that can\'t be followed are given up at the first error: the next change of rows is followed as ever, and she is asked to look once', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			await quietly(async () => {
				const people = await pair(records())
				const { a, b, offline, online } = people
				const { arrived, reset } = OwnChanges.prototype
				let given = false
				const hers = [
					spyOn(OwnChanges.prototype, 'arrived').mockImplementation(function (this: InstanceType<typeof OwnChanges>, ...args) {
						if (!given) throw new TypeError('put in by a test')
						return arrived.apply(this, args)
					}),
					spyOn(OwnChanges.prototype, 'reset').mockImplementation(function (this: InstanceType<typeof OwnChanges>, ...args) {
						given = true
						return reset.apply(this, args)
					})
				]
				try {
					b.session.apply((s) => insertLines(s, 's1', 'row', 5, 1))
					await atRest(people)
					offline()
					a.session.type('B4', 'for name4')
					b.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
					await until(() => a.ytext.toString().includes('for name4'))
					online()
					await bothHave(people, { name4: { B: 'for name4' } })
				} finally {
					for (const spy of hers) spy.mockRestore()
				}
			})
			expect(notices.slice(told)).toEqual(['Oxidian: Someone changed the rows of Sheet 1 at the same moment as you: check that its cells are where they should be.'])
		})

		test('a sheet that can\'t be written is handed nothing it would have to merge unwritten, and then all of it', async () => {
			const { insertLines } = await import('./structure')
			await quietly(async () => {
				const people = await pair(records())
				const { a, b } = people
				const throws = unwritable(a.session)
				a.session.type('B5', 'for name5')
				b.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
				b.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
				b.session.type('B2', 'for name1')
				await reached([a], 'for name1')
				expect(cells(a)).toMatchObject({ A1: 'name1', B5: 'for name5' })
				throws.now = false
				a.live.sync()
				await bothHave(people, { name1: { B: 'for name1' }, name5: { B: 'for name5' } })
			})
		})

		test('one that can\'t be written only once it has taken a change of rows in: nothing is unknown, so she isn\'t asked to look', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			await quietly(async () => {
				const people = await pair(records())
				const { a, b, offline, online } = people
				offline()
				a.session.type('B5', 'for name5')
				b.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
				await until(() => a.ytext.toString().includes('for name5'))
				const throws = unwritable(a.session)
				online()
				await until(() => cells(a).A6 === 'name5')
				expect(byRecord(a).name5).toEqual({ B: 'for name5' })
				throws.now = false
				a.session.type('C1', 'more')
				await bothHave(people, { name1: { C: 'more' }, name5: { B: 'for name5' } })
			})
			expect(notices.slice(told)).toEqual([])
		})

		test.each([
			['among the names', 4, 0],
			['below them, which changes no text', 30, 40]
		])('one that can\'t be written as it gives up waiting for a race\'s answer, rows put in %s: what she typed meanwhile is kept, and sent once it can be', async (_, hersAt, hisAt) => {
			const { insertLines } = await import('./structure')
			await quietly(async () => {
				const both = await idsInOrder('first wins', () => steppedPair(records(), [2, 7]))
				// (Change ids drawn in order: hers is the lower, and wins, so she holds his until his answer.)
				await idsInOrder('first wins', async () => {
					both.a.session.apply((s) => insertLines(s, 's1', 'row', hersAt, 1))
					both.b.session.apply((s) => insertLines(s, 's1', 'row', hisAt, 1))
				})
				await settle()
				both.deliver('b', true)
				await settle()
				expect(both.a.view.liveHeld()).toBe(true)
				const throws = unwritable(both.a.session)
				both.a.session.type('C1', 'typed while held')
				// (The view holds a race's answer for 3 s: `maxAnswerWait`.)
				await Bun.sleep(3200)
				expect(both.a.view.liveHeld()).toBe(false)
				expect(Object.values(cells(both.a))).toContain('typed while held')
				throws.now = false
				both.a.session.type('D1', 'more')
				await drain(both)
				expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
				for (const side of [both.a, both.b]) {
					const inputs = Object.values(cells(side))
					expect(inputs.filter((input) => input === 'typed while held')).toHaveLength(1)
					expect(inputs.filter((input) => input!.startsWith('name')).sort()).toEqual(['name1', 'name2', 'name3', 'name4', 'name5', 'name6'])
				}
			})
		}, 20_000)

		test('an error as the sheet is shown: the next cell typed writes nothing old over the others', async () => {
			await quietly(async () => {
				const people = await pair(records())
				const { a, b } = people
				const { load } = a.session
				a.session.load = () => {
					throw new TypeError('put in by a test')
				}
				b.session.type('B1', 'his')
				await reached([a], 'his')
				a.session.type('B2', 'hers1')
				await Bun.sleep(20)
				a.session.load = load
				a.session.type('B3', 'hers2')
				await bothHave(people, { name1: { B: 'his' }, name2: { B: 'hers1' }, name3: { B: 'hers2' } })
			})
		})

		test('a sheet that can\'t be written: the cell in the way cleared after his change came, his value stays and hers go out', async () => {
			await quietly(async () => {
				const people = await pair(records())
				const { a, b } = people
				const throws = unwritable(a.session)
				a.session.type('B1', 'hers1')
				a.session.type('C1', 'in the way')
				b.session.type('B2', 'his1')
				await reached([a], 'his1')
				expect(b.ytext.toString()).not.toContain('hers1')
				throws.now = false
				a.session.type('C1', '')
				await bothHave(people, { name1: { B: 'hers1' }, name2: { B: 'his1' } })
			})
		})

		test('a sheet that can\'t be written, closed and opened again: his value is there, and what she types then goes out', async () => {
			await quietly(async () => {
				const people = await pair(records())
				const { a, b } = people
				unwritable(a.session)
				a.session.type('B1', 'hers1')
				b.session.type('B2', 'his1')
				await reached([a], 'his1')
				await expect(a.view.onClose()).rejects.toThrow('put in by a test')
				unload(a)
				a.view.liveAttach(null)
				const again = await person(a.ytext.toString(), a.doc)
				again.session.type('B3', 'hers2')
				await bothHave({ a: again, b }, { name2: { B: 'his1' }, name3: { B: 'hers2' } })
			})
		})

		test('two panes of one device, one throwing: the other shows what comes, and sends', async () => {
			await quietly(async () => {
				const people = await pair(records())
				const { a, b } = people
				const second = await person(records(), a.doc)
				a.throws.add('before a text is taken in')
				b.session.type('B1', 'his1')
				await reached([a], 'his1')
				second.session.type('B2', 'hers1')
				await bothHave({ a: second, b }, { name1: { B: 'his1' }, name2: { B: 'hers1' } })
				a.throws.clear()
				b.session.type('B3', 'his2')
				await bothHave(people, { name1: { B: 'his1' }, name2: { B: 'hers1' }, name3: { B: 'his2' } })
			})
		})

		test('a view that throws every time: nothing of it is sent, the other goes on, and the console is told once', async () => {
			const said = await quietly(async () => {
				const { a, b } = await pair(records())
				for (const place of throwingPlaces) a.throws.add(place)
				for (let i = 0; i < 10; i++) {
					a.session.type('B1', `hers${i}`)
					b.session.type('B2', `his${i}`)
					await reached([a], `his${i}`)
				}
				await atRest({ a: b, b })
				expect(b.ytext.toString()).not.toContain('hers')
				expect(cells(b)).toMatchObject({ B2: 'his9', A6: 'name6' })
			})
			expect(said.length).toBeLessThanOrEqual(2)
		})

		const cantBeSaved = "Oxidian: Budget can't be saved right now. Copy what you've typed since, then close it and open it again."

		test('after five seconds of it she is told, once; and the notice goes as soon as it works again', async () => {
			const timers = heldTimers(toldAfter)
			const from = noticesShown.length
			try {
				await quietly(async () => {
					const people = await pair(records())
					const { a, b } = people
					a.throws.add('before a text is taken in')
					b.session.type('B1', 'his1')
					await reached([a], 'his1')
					a.session.type('B2', 'hers1')
					await settle()
					expect(noticesShown.slice(from)).toHaveLength(0)
					expect(timers.run()).toBe(1)
					await settle()
					expect(noticesBy.slice(from).map(({ message }) => message)).toEqual([cantBeSaved])
					expect(noticesShown[from]).toMatchObject({ duration: 0, hidden: false })
					// (Once, however long it goes on.)
					b.session.type('B3', 'his2')
					await reached([a], 'his2')
					timers.run()
					await settle()
					expect(noticesShown.slice(from)).toHaveLength(1)
					a.throws.clear()
					a.session.type('B4', 'hers2')
					await bothHave(people, { name1: { B: 'his1' }, name2: { B: 'hers1' }, name3: { B: 'his2' }, name4: { B: 'hers2' } })
					expect(noticesShown[from].hidden).toBe(true)
					expect(timers.run()).toBe(0)
				})
			} finally {
				timers.stop()
			}
			expect(noticesShown.slice(from)).toHaveLength(1)
		})

		test('an error of a moment isn\'t told: it works again before, or as it is tried once more', async () => {
			const timers = heldTimers(toldAfter)
			const from = noticesShown.length
			try {
				await quietly(async () => {
					const people = await pair(records())
					const { a, b } = people
					a.throws.add('as its text is read')
					a.session.type('B1', 'hers1')
					await settle()
					a.throws.clear()
					a.session.type('B2', 'hers2')
					await atRest(people)
					expect(timers.run()).toBe(0)
					// (Nothing happens any more until the five seconds are over.)
					a.throws.add('before a text is taken in')
					b.session.type('B3', 'his')
					await reached([a], 'his')
					await settle()
					a.throws.clear()
					expect(timers.run()).toBe(1)
					await bothHave(people, { name1: { B: 'hers1' }, name2: { B: 'hers2' }, name3: { B: 'his' } })
				})
			} finally {
				timers.stop()
			}
			expect(noticesShown.slice(from)).toHaveLength(0)
		})

		// Mutant killed: the second merged against the text the first left, which this view never took in.
		test.each(['before the second', 'only after it'])('a program edits the file twice, the first can\'t be taken in, and the error is gone %s: both have both edits, and hers', async (gone) => {
			await quietly(async () => {
				const people = await pair(records())
				const { a, b } = people
				a.session.type('B1', 'hers')
				await atRest(people)
				await a.view.save()
				await settle()
				const { load } = a.session
				a.session.load = () => {
					throw new TypeError('put in by a test')
				}
				const first = a.vault.disk('Budget').replace('"cell":"A2","input":"name2"', '"cell":"A2","input":"by hand"')
				a.vault.outside('Budget', first)
				await settle()
				if (gone === 'before the second') a.session.load = load
				const second = first.replace('"cell":"A5","input":"name5"', '"cell":"A5","input":"by hand too"')
				a.vault.outside('Budget', second)
				await settle()
				a.session.load = load
				await a.view.save()
				await atRest(people)
				for (const side of [a, b]) expect(cells(side)).toMatchObject({ A2: 'by hand', A5: 'by hand too', B1: 'hers' })
				expect(a.vault.disk('Budget')).toContain('"by hand"')
				expect(a.vault.disk('Budget')).toContain('"by hand too"')
			})
		})

		test('someone who may only read is told nothing: there is nothing of theirs to save', async () => {
			const timers = heldTimers(toldAfter)
			const from = noticesShown.length
			try {
				await quietly(async () => {
					const { a, b } = await pair(records())
					a.view.liveAttach({ changed: () => a.live.changed(), awareness: new Awareness(new Y.Doc()), readOnly: true })
					a.throws.add('before a text is taken in')
					b.session.type('B1', 'his1')
					await reached([a], 'his1')
					expect(timers.run()).toBe(0)
				})
			} finally {
				timers.stop()
			}
			expect(noticesShown.slice(from)).toHaveLength(0)
		})

		test('closed while what she typed reaches nobody: told at once, with the note\'s text to copy; with nothing typed, not', async () => {
			for (const typed of [true, false]) {
				await quietly(async () => {
					const { a, b } = await pair(records())
					a.throws.add('before a text is taken in')
					b.session.type('B1', 'his1')
					await reached([a], 'his1')
					if (typed) a.session.type('B2', 'hers1')
					await settle()
					const from = noticesBy.length
					await a.view.onClose()
					const told = await offered(from)
					expect(told.map(({ message }) => message)).toEqual(typed ? ['Oxidian: “Budget” couldn’t be saved as it closed, so your latest changes aren’t in the note. Copy gives the note’s text with them in, but it may lack what others changed since.'] : [])
					if (typed) expect(told[0].copy).toContain('"input":"hers1"')
					unload(a)
				})
			}
		})

		test('closed while the file can\'t be taken in: told nothing where what she typed has reached him, told where it can\'t', async () => {
			for (const sent of [true, false]) {
				await quietly(async () => {
					const { a, b } = await pair(records())
					a.session.load = () => {
						throw new TypeError('put in by a test')
					}
					a.vault.outside('Budget', a.vault.disk('Budget').replace('"input":"name2"', '"input":"by hand"'))
					await settle()
					if (!sent) {
						a.throws.add('before a text is taken in')
						b.session.type('B2', 'his')
						await reached([a], 'his')
					}
					a.session.type('B1', 'hers')
					if (sent) await reached([b], 'hers')
					const from = noticesBy.length
					await expect(a.view.onClose()).rejects.toThrow('put in by a test')
					// (Sync lets the note go once the pane is gone; then the save after the close.)
					a.view.liveAttach(null)
					await a.view.save().catch(() => {})
					expect(noticesBy.slice(from).map(({ message }) => message.includes('aren’t in the note'))).toEqual(sent ? [] : [true])
					unload(a)
				})
			}
		})

		test('a change of rows that throws once the others agreed: they are let go on, and he is told it wasn\'t made', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			await quietly(async () => {
				const both = await steppedPair(records(), [10, 5], true)
				both.a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
				both.a.session.apply = () => {
					throw new TypeError('put in by a test')
				}
				await settle()
				both.deliver('a', true)
				await settle()
				both.b.session.type('B5', 'hers')
				await drain(both)
				expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
				for (const side of [both.a, both.b]) {
					expect(byRecord(side)).toEqual({ name1: {}, name2: {}, name3: {}, name4: {}, name5: { B: 'hers' }, name6: {} })
					expect(side.view.liveAgreeing).toBe(false)
				}
			})
			expect(notices.slice(told)).toEqual(["Oxidian: your change of rows or columns wasn't made. Try again."])
		})

		test('one that throws only once it is made: he isn\'t told that it wasn\'t, and both have it', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			await quietly(async () => {
				const both = await steppedPair(records(), [10, 5], true)
				both.a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
				const { apply } = SessionStandIn.prototype
				both.a.session.apply = (...args) => {
					apply.apply(both.a.session, args)
					throw new TypeError('put in by a test')
				}
				await settle()
				both.deliver('a', true)
				await settle()
				await drain(both)
				expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
				for (const side of [both.a, both.b]) {
					expect(cells(side)).toMatchObject({ A2: 'name2', A4: 'name3' })
					expect(side.view.liveAgreeing).toBe(false)
				}
			})
			expect(notices.slice(told)).toEqual([])
		})
	})

	// Mutant killed: `#diskChange` giving the view the merged text before the sheet has it (the file then counts as taken in).
	test('bound live, an edit another program made in the file that can\'t be taken in at first, nothing typed here: it shows once it is tried again, and what is typed then goes beside it', async () => {
		const said = spyOn(console, 'error').mockImplementation(() => {})
		try {
			const people = await pair(records())
			const { a, b } = people
			const { load } = a.session
			a.session.load = () => {
				throw new TypeError('put in by a test')
			}
			a.vault.outside('Budget', a.vault.disk('Budget').replace('"cell":"A2","input":"name2"', '"cell":"A2","input":"by hand"'))
			await settle()
			a.session.load = load
			await a.view.save()
			expect(cells(a)).toMatchObject({ A2: 'by hand' })
			a.session.type('B1', 'hers')
			await atRest(people)
			for (const side of [a, b]) expect(cells(side)).toMatchObject({ A2: 'by hand', B1: 'hers' })
		} finally {
			said.mockRestore()
		}
	})

	test('bound live, another sheet that a program puts over this one is shown, and none of it goes to the others', async () => {
		const people = await pair(records())
		const { a, b } = people
		a.outside.mayTakeIn = false
		a.vault.outside('Budget', noteText({ A1: 'hers alone' }))
		await until(() => cells(a).A1 === 'hers alone')
		await settle()
		expect(a.outside.asked).toEqual([noteText({ A1: 'hers alone' })])
		a.session.type('B1', 'typed in it')
		await a.view.save()
		await atRest(people)
		expect(cells(a)).toEqual({ A1: 'hers alone', B1: 'typed in it' })
		expect(a.vault.disk('Budget')).toContain('typed in it')
		expect(b.ytext.toString()).toBe(records())
	})

	// Mutant killed: `#outsideChange` noting the file's text before it is taken in (bound, that text is then the base).
	test('an edit another program made in the file that can\'t be taken in before sync has the sheet is taken in once it does, and sent', async () => {
		const said = spyOn(console, 'error').mockImplementation(() => {})
		try {
			const doc = new Y.Doc()
			doc.getText('content').insert(0, records())
			const opened = await openView({ Budget: records() }, 'Budget')
			const { load } = opened.session
			opened.session.load = () => {
				throw new TypeError('put in by a test')
			}
			opened.vault.outside('Budget', records().replace('"input":"name2"', '"input":"by hand"'))
			await settle()
			opened.session.load = load
			const a = boundTo(opened, doc)
			a.session.type('B1', 'hers')
			await settle()
			await a.view.save()
			await until(() => a.ytext.toString().includes('by hand'))
			expect(cells(a)).toMatchObject({ A2: 'by hand', B1: 'hers' })
			for (const text of [a.ytext.toString(), a.vault.disk('Budget')]) expect(cells({ session: { spreadsheet: readSheetNote(text).spreadsheet } as never })).toMatchObject({ A2: 'by hand', B1: 'hers' })
		} finally {
			said.mockRestore()
		}
	})

	test('bound live, an edit another program made in the file that can\'t be taken in isn\'t written over by a save: it is taken in later, and sent', async () => {
		const said = spyOn(console, 'error').mockImplementation(() => {})
		try {
			const people = await pair(records())
			const { a, b } = people
			const { load } = a.session
			a.session.load = () => {
				throw new TypeError('put in by a test')
			}
			const theirs = a.vault.disk('Budget').replace('"cell":"A2","input":"name2"', '"cell":"A2","input":"by hand"')
			a.vault.outside('Budget', theirs)
			await settle()
			a.session.type('B1', 'hers')
			await expect(a.view.save()).rejects.toThrow('put in by a test')
			expect(a.vault.disk('Budget')).toBe(theirs)
			a.session.load = load
			await a.view.save()
			await atRest(people)
			for (const side of [a, b]) expect(cells(side)).toMatchObject({ A2: 'by hand', B1: 'hers' })
			expect(cells({ session: { spreadsheet: readSheetNote(a.vault.disk('Budget')).spreadsheet } as never })).toMatchObject({ A2: 'by hand', B1: 'hers' })
		} finally {
			said.mockRestore()
		}
	})

	test('waiting for rest never waits for two devices to agree: one update lost, they come to rest apart (guard: of every test that compares after it)', async () => {
		const people = await pair(records(), 20)
		people.offline()
		people.a.session.type('B5', 'never arrives')
		await atRest(people)
		expect(people.a.ytext.toString()).toContain('never arrives')
		expect(people.b.ytext.toString()).not.toContain('never arrives')
	})

	/** Arthur's change and Basia's at the same moment; then their updates meet. Both end with the same text. */
	async function race(start: string, arthur: (a: Person) => void, basia: (b: Person) => void, devices: { a?: Device; b?: Device } = {}) {
		const people = await pair(start, 20, devices)
		arthur(people.a)
		basia(people.b)
		await atRest(people)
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
		await atRest({ a, b })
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
			await atRest(both)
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
			await atRest(both)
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
			await atRest(both)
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
			await atRest(both)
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
			await atRest(both)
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
			await atRest(both)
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
			await atRest(both)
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
			await atRest(both)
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
			await atRest(both)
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
			await atRest(both)
			expect(both.a.ytext.toString()).toBe(before)
			both.a.session.type('B5', 'for name5')
			both.b.session.apply(theirs)
			await atRest(both)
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

	/** The row `name` is on in what `side` shows now, as its person would find it. */
	const rowOf = (side: Person, name: string) => Number(side.session.spreadsheet.cells.find((c) => c.input === name && c.cell.startsWith('A'))!.cell.slice(1))

	/** Arthur's row 3 inserted while Basia sorts by name, or inserts row 5; Arthur types into name5's row `ms` after. */
	const windowRaces = (['a sort', 'an insertion'] as const).flatMap((theirs) => orders.flatMap((order) => [0, 25, 40, 80].map((ms) => [theirs, order, ms] as const)))

	test.each(windowRaces)('a row change racing %s (%s), with typing %i ms after it: nothing vanishes, every value beside its record', async (theirs, order, ms) => {
		const { insertLines } = await import('./structure')
		const { sortRange } = await import('./sort')
		const told = notices.length
		const range = { start: { row: 0, col: 0 }, end: { row: 5, col: 2 } }
		const sorted = (s: Spreadsheet) => sortRange(s, 's1', range, [{ col: 0, descending: true }], false, (row, col) => s.cells.find((c) => c.cell === formatCell({ row, col }))?.input ?? null)
		// (At 30 ms each way, 25 ms is before the other's change arrives, 40 between it and the answer to it, 80 after both.)
		const people = await idsInOrder(order, async () => {
			const both = await pair(records(true), 30)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
			both.b.session.apply(theirs === 'a sort' ? sorted : (s) => insertLines(s, 's1', 'row', 4, 1))
			await Bun.sleep(ms)
			both.a.session.type(`C${rowOf(both.a, 'name5')}`, 'by Arthur')
			await atRest(both)
			return both
		})
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		for (const side of [people.a, people.b]) {
			expect(byRecord(side)).toEqual({
				name1: { B: 'v1' },
				name2: { B: 'v2' },
				name3: { B: 'v3' },
				name4: { B: 'v4' },
				name5: { B: 'v5', C: 'by Arthur' },
				name6: { B: 'v6' }
			})
		}
		expect(notices.slice(told).filter((n) => n.includes("wasn't") || n.includes('check'))).toEqual([])
	})

	test.each(orders)('a row inserted on one sheet while someone inserts one on a sheet whose formulas read it: both kept, every formula reading its own row (%s)', async (order) => {
		const { insertLines } = await import('./structure')
		const told = notices.length
		// Sheet 1's row k names a record and reads Data's row k, whose A holds `datak`.
		const start = Object.fromEntries([1, 2, 3, 4, 5, 6].flatMap((k) => [[`A${k}`, `name${k}`], [`B${k}`, `=Data!A${k}`], [`Data!A${k}`, `data${k}`]]))
		const people = await idsInOrder(order, async () => {
			const both = await pair(`---\noxidian-sheet: true\n---\n${sheetBlock(spreadsheetWith(start, ['Data']))}\n`, 20)
			both.a.session.apply((s) => insertLines(s, 's2', 'row', 2, 1))
			both.b.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
			await atRest(both)
			return both
		})
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		for (const side of [people.a, people.b]) {
			const on = (sheet: string) => side.session.spreadsheet.cells.filter((c) => c.sheet === sheet)
			const dataRow = (k: number) => on('s2').find((c) => c.input === `data${k}`)!.cell.slice(1)
			const records = Object.fromEntries(on('s1').filter((c) => c.cell.startsWith('A')).map((c) => [c.input, on('s1').find((b) => b.cell === `B${c.cell.slice(1)}`)?.input]))
			expect(records).toEqual(Object.fromEntries([1, 2, 3, 4, 5, 6].map((k) => [`name${k}`, `=Data!A${dataRow(k)}`])))
			// (Nothing in Sheet 1's new row: no formula left there by the other's change.)
			expect(on('s1').filter((c) => c.cell.endsWith('3') && c.cell.length === 2)).toEqual([])
		}
		expect(notices.slice(told)).toEqual([])
	})

	test.each([[1, 2], [2, 1]] as const)("an edit the race's winner sent before the answer stays, and the line the loser's undo put back beside it goes (clients %i, %i)", async (first, second) => {
		const { insertLines } = await import('./structure')
		const { sortRange } = await import('./sort')
		const told = notices.length
		const start = Object.fromEntries([1, 2, 3, 4, 5, 6].flatMap((k) => [[`A${k}`, `name${k}`], [`D${k}`, `d${k}`]]))
		const range = { start: { row: 0, col: 0 }, end: { row: 5, col: 3 } }
		const sorted = (s: Spreadsheet) => sortRange(s, 's1', range, [{ col: 0, descending: true }], false, (row, col) => s.cells.find((c) => c.cell === formatCell({ row, col }))?.input ?? null)
		// Offline: Arthur's row inside Basia's sort (no exact way: hers is undone), then his D2. She takes in his row before his
		// D2 arrives, and her undo puts d2 back where her sort had rewritten it: beside his D2 line, once that arrives.
		const people = await idsInOrder('first wins', async () => {
			const both = await pair(noteText(start), 20, {}, [first, second])
			both.offline()
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 5, 1))
			await Bun.sleep(10)
			both.a.session.type('D2', 'by Arthur')
			both.b.session.apply(sorted)
			await Bun.sleep(10)
			both.online()
			await atRest(both)
			return both
		})
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		for (const side of [people.a, people.b]) expect(byRecord(side)).toEqual({ name1: { D: 'd1' }, name2: { D: 'by Arthur' }, name3: { D: 'd3' }, name4: { D: 'd4' }, name5: { D: 'd5' }, name6: { D: 'd6' } })
		// (Nor left in the text below it: the winner writes its sheet out once the answer is in.)
		expect(people.a.ytext.toString().split('\n').filter((line) => line.includes('"cell":"D2"'))).toHaveLength(1)
		expect(losses(told).filter((n) => !n.includes('was undone'))).toEqual([])
	})

	test("the loser's edit of a cell it had edited before its undone change is kept, not taken for someone else's (guard: its own earlier edit put back)", async () => {
		const { deleteLines, moveLines } = await import('./structure')
		const told = notices.length
		const start = Object.fromEntries([1, 2, 3, 4, 5, 6].flatMap((k) => [[`A${k}`, `name${k}`], [`B${k}`, `v${k}`], [`C${k}`, `c${k}`]]))
		// Arthur deletes column C while Basia, who had typed in name5's B, moves column B past it and types there again:
		// no exact way, so her move is undone, and her undo puts back B5 as she had it before the move (her first value).
		const people = await idsInOrder('first wins', async () => {
			const both = await pair(noteText(start), 20)
			both.b.session.type('B5', 'first')
			both.a.session.apply((s) => deleteLines(s, 's1', 'col', 2, 1))
			both.b.session.apply((s) => moveLines(s, 's1', 'col', 1, 1, 2))
			both.b.session.type(`C${rowOf(both.b, 'name5')}`, 'second')
			await atRest(both)
			return both
		})
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		for (const side of [people.a, people.b]) {
			expect(byRecord(side)).toEqual(Object.fromEntries([1, 2, 3, 4, 5, 6].map((k) => [`name${k}`, { B: k === 5 ? 'second' : `v${k}` }])))
		}
		expect(losses(told).filter((n) => !n.includes('was undone'))).toEqual([])
	})

	// (-1: in the same send as the row, so the loser has it when doing its change again.)
	test.each([-1, 0, 25, 40])("the winner's edit in a row the loser's change, done again, deletes is told of, typed %i ms after its own change", async (ms) => {
		const { deleteLines, insertLines } = await import('./structure')
		const told = notices.length
		// Arthur's row 3 wins over Basia's deletion of name5's row: both apply, and Arthur's C in name5's row goes with it.
		const people = await idsInOrder('first wins', async () => {
			const both = await pair(records(true), 30)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
			if (ms === -1) both.a.session.type(`C${rowOf(both.a, 'name5')}`, 'by Arthur')
			both.b.session.apply((s) => deleteLines(s, 's1', 'row', 4, 1))
			if (ms >= 0) {
				await Bun.sleep(ms)
				both.a.session.type(`C${rowOf(both.a, 'name5')}`, 'by Arthur')
			}
			await atRest(both)
			return both
		})
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		for (const side of [people.a, people.b]) {
			expect(byRecord(side)).toEqual({ name1: { B: 'v1' }, name2: { B: 'v2' }, name3: { B: 'v3' }, name4: { B: 'v4' }, name6: { B: 'v6' } })
		}
		expect(notices.slice(told)).toEqual(["Oxidian: The row or column of C6 was deleted elsewhere at the same moment, so your text wasn't saved: by Arthur"])
	})

	test("the loser's edit follows the winner's change as done after the loser's, not as first made (guard: where the two differ)", async () => {
		const { insertLines } = await import('./structure')
		const told = notices.length
		// Arthur's row 5 wins over Basia's row 3. After hers, his goes in at row 6: name4, on Basia's row 5, stays there.
		// Taken through his row 5 as he made it, her C5 would end on the empty new row.
		const people = await idsInOrder('first wins', async () => {
			const both = await pair(records(true), 20)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 4, 1))
			both.b.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
			both.b.session.type(`C${rowOf(both.b, 'name4')}`, 'by Basia')
			await atRest(both)
			return both
		})
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		for (const side of [people.a, people.b]) {
			expect(byRecord(side)).toEqual({ name1: { B: 'v1' }, name2: { B: 'v2' }, name3: { B: 'v3' }, name4: { B: 'v4', C: 'by Basia' }, name5: { B: 'v5' }, name6: { B: 'v6' } })
		}
		expect(notices.slice(told)).toEqual([])
	})

	/** A note: Sheet 1's row k names a record, and Data's row k holds `datak`. */
	const withData = () => {
		const cells = Object.fromEntries([1, 2, 3, 4, 5, 6].flatMap((k) => [[`A${k}`, `name${k}`], [`Data!A${k}`, `data${k}`]]))
		return `---\noxidian-sheet: true\n---\n${sheetBlock(spreadsheetWith(cells, ['Data']))}\n`
	}

	/** A cell's input on Sheet 1, by its address. */
	const onSheet1 = (side: Person, address: string) => side.session.spreadsheet.cells.find((c) => c.sheet === 's1' && c.cell === address)?.input

	test("a formula typed on one sheet while someone inserts a row on the sheet it reads goes on reading its row (own edits on every sheet follow)", async () => {
		const { insertLines } = await import('./structure')
		const { a, b } = await race(withData(), (a) => a.session.apply((s) => insertLines(s, 's2', 'row', 2, 1)), (b) => b.session.type('B5', '=Data!A5'))
		for (const side of [a, b]) expect(onSheet1(side, 'B5')).toBe('=Data!A6')
	})

	test("a formula typed before one's own row change on the sheet it reads is carried through it, so it follows its record when that change loses", async () => {
		const { insertLines } = await import('./structure')
		const told = notices.length
		// Arthur's Sheet 1 row 3 wins over Basia's Data row 3. Her formula, typed first, read Data's A5, which her row
		// made A6; her row is done again after his, and the formula goes with name5 to B6.
		const people = await idsInOrder('first wins', async () => {
			const both = await pair(withData(), 20)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
			both.b.session.type('B5', '=Data!A5')
			both.b.session.apply((s) => insertLines(s, 's2', 'row', 2, 1))
			await atRest(both)
			return both
		})
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		for (const side of [people.a, people.b]) {
			expect(onSheet1(side, 'A6')).toBe('name5')
			expect(onSheet1(side, 'B6')).toBe('=Data!A6')
			expect(onSheet1(side, 'B5')).toBeUndefined()
		}
		expect(notices.slice(told)).toEqual([])
	})

	/** Rows 1 to 7 of columns A to F sorted by name, the other way round. */
	const sortedByName = async () => {
		const { sortRange } = await import('./sort')
		const range = { start: { row: 0, col: 0 }, end: { row: 6, col: 5 } }
		return (s: Spreadsheet) => sortRange(s, 's1', range, [{ col: 0, descending: true }], false, (row, col) => s.cells.find((c) => c.cell === formatCell({ row, col }))?.input ?? null)
	}

	test("what the winner types while it waits, over the loser's edit of the same cell, ends and is told of (guard: not kept as merged in, over hers)", async () => {
		const { insertLines } = await import('./structure')
		const sorted = await sortedByName()
		const told = notices.length
		// Arthur's row 5 wins over Basia's sort, which is undone. She had typed in name5's C first; he types there too
		// while he waits for her answer, which brings her C back to name5.
		const people = await idsInOrder('first wins', async () => {
			const both = await pair(records(true), 30)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 4, 1))
			both.b.session.apply(sorted)
			both.b.session.type(`C${rowOf(both.b, 'name5')}`, 'by Basia')
			await Bun.sleep(40)
			both.a.session.type(`C${rowOf(both.a, 'name5')}`, 'by Arthur')
			await atRest(both)
			return both
		})
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		for (const side of [people.a, people.b]) expect(byRecord(side).name5).toEqual({ B: 'v5', C: 'by Basia' })
		expect(losses(told).filter((n) => !n.includes('was undone'))).toEqual(["Oxidian: C6 was changed elsewhere at the same moment, so your text wasn't saved: by Arthur"])
	})

	test("a cell the race's winner cleared with its change stays cleared once the loser's change is undone (guard: the undo puts back what it had)", async () => {
		const { insertLines } = await import('./structure')
		const sorted = await sortedByName()
		const told = notices.length
		const people = await idsInOrder('first wins', async () => {
			const both = await pair(records(true), 30)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 4, 1))
			both.a.session.type('B2', '')
			both.b.session.apply(sorted)
			await atRest(both)
			return both
		})
		expect(people.a.ytext.toString()).toBe(people.b.ytext.toString())
		for (const side of [people.a, people.b]) {
			expect(byRecord(side)).toEqual({ name1: { B: 'v1' }, name2: {}, name3: { B: 'v3' }, name4: { B: 'v4' }, name5: { B: 'v5' }, name6: { B: 'v6' } })
		}
		expect(losses(told).filter((n) => !n.includes('was undone'))).toEqual([])
	})

	/*
		A randomized probe: two people (in a quarter of trials three), one random structural change each at the same
		moment, then 0 to 2 cells typed each (and in a quarter of trials one cell typed by all), in a third of trials a
		cell's value cleared, and in a third of trials a second change of one's own after the first, anywhere among the
		typing; offline in 40% of trials. Each trial is graded against what the changes and the typing could make of
		it, from the records alone, never from the code under test. It runs stepped (the seed decides every step),
		with the others present in the note's awareness, so structural changes are agreed first (`barrier.ts`), or
		without (each device moves its own edits after the fact: `own-changes.ts`); and, on request, with real delays.
	*/

	/** A seeded random number in [0, n) (mulberry32). */
	function seeded(seed: number) {
		let state = seed >>> 0
		return (n: number) => {
			state = (state + 0x6d2b79f5) >>> 0
			let t = state
			t = Math.imul(t ^ (t >>> 15), t | 1)
			t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
			return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n)
		}
	}

	/** One structural change of the probe's: what it is in words, and what it does. */
	interface Change {
		label: string
		change: (s: Spreadsheet) => Spreadsheet
		/** The column it inserts, which its author labels in the same change (see `stepsOf`). */
		inserted?: number
	}

	/**
	 * One random structural change on Sheet 1's records (never column A, which names them; a sort takes whole rows). A
	 * column goes in anywhere up to J, among the typed ones; columns are deleted and moved among B to D, where L2 and
	 * L3 are typed in.
	 */
	async function randomChange(pick: (n: number) => number): Promise<Change> {
		const { deleteLines, insertLines, moveLines } = await import('./structure')
		const { sortRange } = await import('./sort')
		const kind = pick(7)
		if (kind === 0) {
			const at = pick(7)
			return { label: `insert row ${at}`, change: (s) => insertLines(s, 's1', 'row', at, 1) }
		}
		if (kind === 1) {
			const at = pick(6)
			return { label: `delete row ${at}`, change: (s) => deleteLines(s, 's1', 'row', at, 1) }
		}
		if (kind === 2) {
			const at = pick(6)
			const to = (at + 1 + pick(5)) % 6
			return { label: `move row ${at}→${to}`, change: (s) => moveLines(s, 's1', 'row', at, 1, to) }
		}
		if (kind === 3) {
			const at = 1 + pick(9)
			return { label: `insert col ${at}`, change: (s) => insertLines(s, 's1', 'col', at, 1), inserted: at }
		}
		if (kind === 4) {
			const at = 1 + pick(3)
			return { label: `delete col ${at}`, change: (s) => deleteLines(s, 's1', 'col', at, 1) }
		}
		if (kind === 5) {
			const at = 1 + pick(3)
			const to = 1 + ((at + pick(2)) % 3)
			return { label: `move col ${at}→${to}`, change: (s) => moveLines(s, 's1', 'col', at, 1, to) }
		}
		const descending = !!pick(2)
		const range = { start: { row: 0, col: 0 }, end: { row: 6, col: 24 } }
		return {
			label: `sort ${descending ? 'down' : 'up'}`,
			change: (s) => sortRange(s, 's1', range, [{ col: 0, descending }], false, (row, col) => s.cells.find((c) => c.cell === formatCell({ row, col }))?.input ?? null)
		}
	}

	/*
		The same probe, stepped: no timers. Two or three people (a quarter of trials); each one's updates pass through
		one server, as Oxidian's do (`steppedGroup`), and the seed decides every step: who acts next, which update the
		server takes or passes on next, and whether one goes or all waiting there, merged into one frame (as a client
		sends a batch), each in a task of its own; how long all stay offline (with the others
		present, updates still wait: a slow link, not an absent one); the ids and the Yjs client ids. So a seed always
		plays the same, and a failing one can be replayed (`LIVE_PROBE_STEPPED=1 LIVE_PROBE_SEED=<seed>
		LIVE_PROBE_DEBUG=1`, `LIVE_PROBE_BARRIER=0` without the others present, and `LIVE_PROBE_ARMS=two` with two people and
		no cell cleared, as the fallback slice runs).
		Every column carries a label in row 10, below the records, so each value typed is graded by its record AND its
		column; a column one inserts is labelled in the same change (`Na1`…). People type side by side in the same
		columns (L7, L8 and L9: H, I and J before any change), in columns that may be moved or deleted (L2 and L3), and
		in the column they insert, on any record, so a column change takes one's cell onto another's address, as real
		ones do; and in a quarter of trials all type in one record's L22 (W). Two typing in one cell at the same moment:
		one of the values must show, and the person whose value went must be told, with the text (`noticesBy`: to
		them, not anyone), unless it is still in the text as a second line nobody wrote over yet, or someone typed over
		it having seen it. In an eighth of trials someone closes the spreadsheet among their steps (in a quarter of those,
		sync stops under them instead, as the plugin unloading does: the binding lets go at once, racing a change they held
		their sends for), in an eighth
		someone's view is bound again to the note, and in an eighth someone opens it in a second pane while they hold
		or wait (`Arms.pane`). A change not made, with a notice to its author, is not a fault, but it
		is counted and reported: refusals are a cost, not a pass. Nobody clears a cell but where the probe says so, so a
		notice that one was cleared is a fault.
		→ NOTE: drafts and undo during a wait need the real session (`session.test.ts` grades them), not this stand-in.
	*/

	/** The probe's note: six records with a value each, and row 10 labelling every column (`L1`… after A). */
	const probeStart = () =>
		noteText(Object.fromEntries([...[1, 2, 3, 4, 5, 6].flatMap((k) => [[`A${k}`, `name${k}`], [`B${k}`, `v${k}`]]), ...Array.from({ length: 24 }, (_, i) => [formatCell({ row: 9, col: i + 1 }), `L${i + 1}`])]))

	/** While `oneFrame` runs: the awareness changes made in it, which go out together once it is done. */
	let framing: Map<() => void, true> | null = null

	/**
	 * Runs `fn` with every awareness change it makes going out as one frame once it is done, as `live-notes.ts` sends
	 * the changes of one task (a pane letting go clears the device's `sheetLive`, and another pane sets it again).
	 */
	function oneFrame(fn: () => void) {
		framing = new Map()
		try {
			fn()
		} finally {
			const sends = [...framing.keys()]
			framing = null
			for (const send of sends) send()
		}
	}

	/** Joins people's awareness: each one's own state reaches the others at once (who is there doesn't race). */
	function joinAwareness(all: readonly InstanceType<typeof Awareness>[]) {
		for (const from of all) {
			// (Read when it goes: in one frame, the state as the task left it.)
			const send = () => {
				for (const to of all) if (to !== from) applyAwarenessUpdate(to, encodeAwarenessUpdate(from, [from.clientID]), 'remote')
			}
			from.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
				if (origin === 'remote') return
				const changed = [...added, ...updated, ...removed]
				if (framing && changed.every((client) => client === from.clientID)) return void framing.set(send, true)
				for (const to of all) if (to !== from) applyAwarenessUpdate(to, encodeAwarenessUpdate(from, changed), 'remote')
			})
		}
	}

	/** Two people whose updates wait, in order, until `deliver` passes them on; with `present`, each sees the other in the note's awareness. */
	async function steppedPair(text: string, clients: [number, number], present = false) {
		const first = new Y.Doc()
		first.clientID = clients[0]
		first.getText('content').insert(0, text)
		const second = new Y.Doc()
		second.clientID = clients[1]
		Y.applyUpdate(second, Y.encodeStateAsUpdate(first))
		const queued = { a: [] as Uint8Array[], b: [] as Uint8Array[] }
		first.on('update', (update: Uint8Array, origin: unknown) => void (origin === 'net' || queued.a.push(update)))
		second.on('update', (update: Uint8Array, origin: unknown) => void (origin === 'net' || queued.b.push(update)))
		const awareness = [new Awareness(first), new Awareness(second)]
		if (present) joinAwareness(awareness)
		/** Passes the oldest update `from` sent on to the other person, or (`all`) everything it holds, as one frame. */
		const deliver = (from: 'a' | 'b', all: boolean) => {
			const updates = queued[from].splice(0, all ? queued[from].length : 1)
			if (updates.length) Y.applyUpdate(from === 'a' ? second : first, Y.mergeUpdates(updates), 'net')
		}
		return { a: await person(text, first, { awareness: awareness[0] }), b: await person(text, second, { awareness: awareness[1] }), queued, deliver, awareness }
	}

	/** Lets what a step set off finish: a binding sends after the current task. */
	const settle = async () => {
		for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve))
	}

	/** Everything both sent, delivered a frame at a time, until neither has anything left to send. */
	async function drain(both: Awaited<ReturnType<typeof steppedPair>>) {
		for (let round = 0; round < 50 && (both.queued.a.length || both.queued.b.length); round++) {
			for (const from of ['a', 'b'] as const) {
				if (!both.queued[from].length) continue
				both.deliver(from, true)
				await settle()
			}
		}
	}

	/** One person of a probe trial. */
	type Who = 'a' | 'b' | 'c'

	/** One step a group's updates can take on their way (see `steppedGroup`): one update, or (`all`) all waiting. */
	interface Hop {
		label: string
		run: (all: boolean) => void
	}

	/**
	 * People (two or three) whose updates pass through one server, as Oxidian's do: it takes each device's updates in
	 * the order sent and passes each on to every other device in the order it took them (`applyNoteUpdates`,
	 * `server/src/core/vault.ts`), over one socket each. So each update waits twice, until the server takes it and
	 * until its receiver gets it; and no one gets a change before what it was made from, as queues per pair of people
	 * would allow (a third device getting A's structural change before the edit B sent A first).
	 */
	async function steppedGroup(text: string, clients: readonly number[], present: boolean) {
		const names = (['a', 'b', 'c'] as const).slice(0, clients.length)
		const docs = clients.map((client) => {
			const doc = new Y.Doc()
			doc.clientID = client
			return doc
		})
		docs[0].getText('content').insert(0, text)
		for (const doc of docs.slice(1)) Y.applyUpdate(doc, Y.encodeStateAsUpdate(docs[0]))
		const sent = new Map(names.map((who) => [who as Who, [] as Uint8Array[]]))
		const passed = new Map(names.map((who) => [who as Who, [] as Uint8Array[]]))
		docs.forEach((doc, i) => doc.on('update', (update: Uint8Array, origin: unknown) => void (origin === 'net' || sent.get(names[i])!.push(update))))
		const awareness = docs.map((doc) => new Awareness(doc))
		if (present) joinAwareness(awareness)
		const people: Partial<Record<Who, Person>> = {}
		for (const [i, who] of names.entries()) people[who] = await person(text, docs[i], { awareness: awareness[i] })
		/** The server takes the oldest update `from` sent, or all it sent: each then waits for every other person. */
		/** Whose each update is (for `waitingFrom`). */
		const origins = new Map<Uint8Array, Who>()
		const take = (from: Who, all: boolean) => {
			acting = from
			for (const update of sent.get(from)!.splice(0, all ? Infinity : 1)) {
				origins.set(update, from)
				for (const to of names) if (to !== from) passed.get(to)!.push(update)
			}
		}
		/** Passes `to` the oldest update the server has for it, or everything it has, as one frame. */
		const deliver = (to: Who, all: boolean) => {
			acting = to
			const updates = passed.get(to)!.splice(0, all ? Infinity : 1)
			if (updates.length) Y.applyUpdate(docs[names.indexOf(to as never)], Y.mergeUpdates(updates), 'net')
		}
		/** Every step an update waiting somewhere can take next. */
		const hops = (): Hop[] => [
			...names.filter((who) => sent.get(who)!.length).map((who) => ({ label: `${who} → server`, run: (all: boolean) => take(who, all) })),
			...names.filter((who) => passed.get(who)!.length).map((who) => ({ label: `server → ${who}`, run: (all: boolean) => deliver(who, all) }))
		]
		/** How many of `from`'s updates still wait, to be taken by the server or passed on. */
		const waitingFrom = (from: Who) => sent.get(from)!.length + names.reduce((sum, to) => sum + passed.get(to)!.filter((update) => origins.get(update) === from).length, 0)
		return { names: names as readonly Who[], people: people as Record<Who, Person>, hops, awareness, waitingFrom }
	}

	/** Everything everyone sent, delivered a frame at a time, until nobody has anything left to send. */
	async function drainGroup(group: Awaited<ReturnType<typeof steppedGroup>>) {
		for (let round = 0; round < 50 && group.hops().length; round++) {
			for (const hop of group.hops()) {
				hop.run(true)
				await settle()
			}
		}
	}

	/** A value one person typed: into a record's cell in the column labelled `label`. */
	interface Typed {
		who: Who
		value: string
		record: string
		label: string
		/** What the cell showed its typist then: a value typed over, seen, is no conflict lost. */
		over?: string
	}

	/** How the trial's cells typed by several into one cell ended. */
	interface Conflicts {
		/** One of the values shows (a notice of another's loss is not a value kept). */
		'one kept': number
		'both lost': number
		/** Several lines still in the text, the first read (until someone next writes the sheet). */
		'two lines left': number
	}

	/** What one trial ended with that it shouldn't have, in words, and how its same-cell conflicts ended. */
	function gradeStepped(people: readonly Person[], typed: readonly Typed[], told: readonly string[], changes: readonly Change[], labels: readonly string[], cleared: readonly string[], toldBy?: readonly { who: string | null; message: string }[], left: ReadonlySet<string> = new Set()): { faults: string[]; conflicts: Conflicts } {
		const faults: string[] = []
		const conflicts: Conflicts = { 'one kept': 0, 'both lost': 0, 'two lines left': 0 }
		if (people.some((person) => person.ytext.toString() !== people[0].ytext.toString())) faults.push('the texts differ')
		// (One still holding what arrived, or who closed the note, shows something older, rightly.)
		const lines = (s: Spreadsheet) => s.cells.flatMap((cell) => cellLine(cell) ?? []).sort().join('\n')
		for (const person of people) {
			const settled = person.view.file && !person.view.liveHeld()
			if (settled && lines(person.session.spreadsheet) !== lines(readSheetNote(person.ytext.toString()).spreadsheet)) faults.push(`the screen of person ${people.indexOf(person) + 1} differs from the text`)
		}
		const deletions = changes.filter((c) => c.label.startsWith('delete row')).length
		const columnDeleted = changes.some((c) => c.label.startsWith('delete col'))
		const sheet = people[0].session.spreadsheet.cells.filter((c) => c.sheet === 's1')
		const position = (cell: string) => parseCell(cell)!
		const recordOn = new Map(sheet.filter((c) => /^name\d$/.test(c.input ?? '')).map((c) => [position(c.cell).row, c.input!]))
		const labelOf = new Map(sheet.filter((c) => /^(L\d+|N[abc]\d)$/.test(c.input ?? '')).map((c) => [position(c.cell).col, c.input!]))
		const labelRow = sheet.find((c) => c.input === 'L22') ?? sheet.find((c) => c.input === 'L23')
		const alive = new Set(recordOn.values())
		const shownLabels = new Set(labelOf.values())
		if (alive.size !== recordOn.size) faults.push('a record shows twice')
		if (alive.size < 6 - deletions) faults.push(`${6 - alive.size} records gone, for ${deletions} rows deleted`)
		/** Where a value is: the record and the column label of each cell holding it. */
		const places = (value: string) => sheet.filter((c) => c.input === value).map((c) => ({ record: recordOn.get(position(c.cell).row) ?? null, label: labelOf.get(position(c.cell).col), row: position(c.cell).row }))
		const values = [1, 2, 3, 4, 5, 6].map((k) => ({ value: `v${k}`, record: `name${k}` }))
		const anyValue = values.some(({ value }) => places(value).length)
		for (const { value, record } of values) {
			const at = places(value)
			if (at.length > 1) faults.push(`${value} shows twice`)
			else if (at.length && cleared.includes(value)) faults.push(`${value} came back after it was cleared`)
			else if (at.length === 1 && at[0].record !== record) faults.push(`${value} is beside ${at[0].record ?? 'no record'}, not ${record}`)
			else if (!at.length && anyValue && alive.has(record) && !cleared.includes(value)) faults.push(`${value} vanished though ${record} is there`)
		}
		for (const label of labels) {
			const at = places(label)
			if (at.length > 1) faults.push(`${label} shows twice`)
			else if (at.length && labelRow && at[0].row !== position(labelRow.cell).row) faults.push(`${label} is off the labels' row`)
		}
		const cellOf = (t: Typed) => `${t.record}|${t.label}`
		const shared = new Map<string, Typed[]>()
		for (const t of typed) shared.set(cellOf(t), [...(shared.get(cellOf(t)) ?? []), t])
		// (Told to the person who typed it, of that value, where the probe knows who was shown what: `noticesBy`.)
		const toldOf = (t: Typed) => (toldBy ? toldBy.some(({ who, message }) => who === t.who && message.includes(t.value)) : told.some((notice) => notice.includes(t.value)))
		// (A value passed over is still in the text, a second line for its cell, until someone next writes the sheet.)
		const text = people[0].ytext.toString()
		for (const t of typed) {
			const at = places(t.value)
			// (One who closed the spreadsheet can't be told its value lost to another typed in its cell at the same moment.)
			const lostAway = left.has(t.who) && shared.get(cellOf(t))!.some((o) => o.who !== t.who && places(o.value).some((at) => at.record === t.record && at.label === t.label))
			// (Gone with its record, or with its column where one was deleted.)
			const gone = !alive.has(t.record) || (!shownLabels.has(t.label) && columnDeleted)
			if (at.length > 1) faults.push(`${t.value} shows twice`)
			else if (at.length === 1 && (at[0].record !== t.record || at[0].label !== t.label)) faults.push(`${t.value} is at ${at[0].record ?? 'no record'} under ${at[0].label ?? 'no label'}, not ${t.record} under ${t.label}`)
			// One that lost to another typed in its cell at the same moment is told so, as any other (one typed over by
			// someone who saw it is an edit, not a loss).
			else if (!at.length && !gone && !lostAway && !toldOf(t) && !text.includes(JSON.stringify(t.value)) && !typed.some((o) => o.over === t.value)) faults.push(`${t.value} vanished without a word`)
		}
		for (const group of shared.values()) {
			// (A cell gone with its record or its column is no conflict lost: nobody's value had anywhere to be.)
			const gone = !alive.has(group[0].record) || (!shownLabels.has(group[0].label) && columnDeleted)
			if (new Set(group.map((t) => t.who)).size < 2 || gone) continue
			const kept = group.some((t) => places(t.value).length)
			conflicts[kept ? 'one kept' : 'both lost']++
		}
		// Two lines for one cell: only where several typed it, by design; anywhere else, a line someone should have taken out.
		const addresses = people[0].ytext.toString().split('\n').filter((line) => line.startsWith('{"sheet":"s1","cell"')).map((line) => (JSON.parse(line) as { cell: string }).cell)
		for (const address of new Set(addresses.filter((address, i) => addresses.indexOf(address) !== i))) {
			const key = `${recordOn.get(position(address).row) ?? null}|${labelOf.get(position(address).col)}`
			const group = shared.get(key)
			if (group && new Set(group.map((t) => t.who)).size > 1) conflicts['two lines left']++
			else faults.push(`${address} has two lines`)
		}
		if (told.some((notice) => notice.includes('check'))) faults.push('a "check" notice')
		if (told.some((notice) => notice.includes('cleared elsewhere'))) faults.push('a notice of a cell cleared elsewhere (only the probe clears, with nobody typing there)')
		return { faults, conflicts }
	}

	/**
	 * The cells one person types in a trial, in order: 0 to 2 records' cells under L2, L3, L7, L8, L9 or `own` (the
	 * column they insert), never one twice, and `same` (a record all type in, under L22) at a random place among them.
	 */
	function cellsToType(pick: (n: number) => number, same: string | null, own: string | null): { record: string; label: string }[] {
		const labels = ['L2', 'L3', 'L7', 'L8', 'L9', ...(own ? [own] : [])]
		const cells: { record: string; label: string }[] = []
		for (let i = pick(3); i > 0; i--) {
			const cell = { record: `name${1 + pick(6)}`, label: labels[pick(labels.length)] }
			if (!cells.some((c) => c.record === cell.record && c.label === cell.label)) cells.push(cell)
		}
		if (same) cells.splice(pick(cells.length + 1), 0, { record: same, label: 'L22' })
		return cells
	}

	/** `who` types its `i`th value into `cell` where they see its record and its column now (nothing if either is gone). */
	function typeInto(person: Person, who: Who, cell: { record: string; label: string }, i: number, typed: Typed[], log: (line: string) => void): void {
		const on = person.session.spreadsheet.cells.filter((c) => c.sheet === 's1')
		const at = on.find((c) => c.input === cell.record)
		const column = on.find((c) => c.input === cell.label)
		if (!at || !column) return log(`${who} would type in ${cell.record} under ${cell.label}, but it is gone`)
		const address = formatCell({ row: parseCell(at.cell)!.row, col: parseCell(column.cell)!.col })
		const value = `${who}${i}-${cell.record}-${cell.label}`
		const over = on.find((c) => c.cell === address)?.input
		typed.push({ who, value, record: cell.record, label: cell.label, ...(over ? { over } : {}) })
		log(`${who} types ${address} = ${value}`)
		person.session.type(address, value)
	}

	/** `who` clears the cell holding `value`, where they see it now (nothing if it is gone). */
	function clearIn(person: Person, who: Who, value: string, cleared: string[], log: (line: string) => void): void {
		const at = person.session.spreadsheet.cells.find((c) => c.sheet === 's1' && c.input === value)
		if (!at) return log(`${who} would clear ${value}, but it is gone`)
		cleared.push(value)
		log(`${who} clears ${at.cell} (${value})`)
		person.session.type(at.cell, '')
	}

	/** `change`, labelling the column it inserts `label` in the same change (in the labels' row, as it is then). */
	function labelling(change: Change, label: string): Change {
		const inserted = change.inserted
		if (inserted === undefined) return change
		return {
			...change,
			change: (s) => {
				const next = change.change(s)
				const op = lineOpBetween(s, next)
				const row = next.cells.find((c) => c.sheet === 's1' && c.input === 'L22')
				return op && row ? madeBy(setInput(next, 's1', { row: parseCell(row.cell)!.row, col: inserted }, label), s, op) : next
			}
		}
	}

	/**
	 * One person's steps in a trial, in order: their change, then the cells they type (`cellsToType`), in a third of
	 * trials a value cleared, and in a third of trials a second change after the first, anywhere among the rest.
	 */
	async function stepsOf(pick: (n: number) => number, person: Person, who: Who, first: Change, same: string | null, typed: Typed[], cleared: string[], log: (line: string) => void, clears = true) {
		const second = pick(3) === 0 ? await randomChange(pick) : null
		const changes = [labelling(first, `N${who}1`), ...(second ? [labelling(second, `N${who}2`)] : [])]
		const change = (made: Change) => () => (log(`${who}: ${made.label}`), person.session.apply(made.change))
		const steps = [change(changes[0]), ...cellsToType(pick, same, first.inserted === undefined ? null : `N${who}1`).map((cell, i) => () => typeInto(person, who, cell, i, typed, log))]
		if (clears && pick(3) === 0) {
			const value = `v${1 + pick(6)}`
			steps.splice(1 + pick(steps.length), 0, () => clearIn(person, who, value, cleared, log))
		}
		if (second) steps.splice(1 + pick(steps.length), 0, change(changes[1]))
		return { steps, changes, labels: changes.flatMap((made, i) => (made.inserted === undefined ? [] : [`N${who}${i + 1}`])) }
	}

	/** What one stepped trial ended with. */
	interface Stepped {
		label: string
		faults: string[]
		conflicts: Conflicts
		/** Changes of rows or columns asked for, and those refused with a notice. */
		changes: { asked: number; refused: number }
		/** The arms (`Arms`) that came up in it: what its faults are counted under. */
		arm: 'closes' | 'unloads' | 'rebound' | 'pane' | 'pane, first closes' | 'pane, second closes' | null
	}

	/**
	 * Which of the probe's arms a run uses (all, by default). With nobody present, three people and cleared cells
	 * meet the races of races the fallback doesn't settle exactly (see `own-changes.ts`): the fallback slice leaves
	 * them out, to grade the rest of it at none.
	 */
	interface Arms {
		/** Three people in a quarter of trials. */
		three: boolean
		/** A value cleared in a third of each person's trials. */
		clears: boolean
		/**
		 * In an eighth of trials, one person closes the spreadsheet among their steps (`closePane`); in a quarter of
		 * those, sync stops under them instead (`unload`), which can't wait for a change they hold their sends for.
		 */
		close?: boolean
		/** In an eighth of trials, one person's view is bound again to the same note among their steps (its level came). */
		rebind?: boolean
		/**
		 * In an eighth of trials (drawn from a random stream of its own, so the other trials play as before), one person
		 * opens the spreadsheet in a second pane while their first holds its sends or waits for answers (`liveAgreeing`):
		 * bound to the same document and awareness, as `ViewBindings` binds it. It types 1 or 2 cells; in a quarter of
		 * those trials the first pane then closes, in another quarter the second (`secondPane`).
		 */
		pane?: boolean
	}

	/**
	 * The probe's second pane (`Arms.pane`): one person's device opens the spreadsheet again while its first pane holds
	 * its sends or waits for answers, bound to the same document and awareness, on the same vault (as `ViewBindings`
	 * binds a second view of a note). It types 1 or 2 cells under L12 or L13, where nobody else types, so two panes of
	 * one device never write one cell, and Obsidian saves each pane once among those steps, telling the other pane of the
	 * file's change. In a quarter of trials the first pane then closes among its steps, and in another quarter the second
	 * does, as Obsidian closes a pane; once one let go, the other advertises again in the same frame
	 * (`ViewBindings.unbind`'s relink).
	 * @param pick - a random stream of its own (the trial's other steps play as without it until the pane opens)
	 */
	function secondPane(pick: (n: number) => number, group: Awaited<ReturnType<typeof steppedGroup>>, steps: Record<Who, (() => unknown)[]>, typed: Typed[], log: (line: string) => void) {
		const who = group.names[pick(group.names.length)]
		const first = group.people[who]
		const awareness = group.awareness[group.names.indexOf(who)]
		const cells = Array.from({ length: 1 + pick(2) }, () => ({ record: `name${1 + pick(6)}`, label: pick(2) ? 'L12' : 'L13' }))
		const closing = (['first', 'second', null, null] as const)[pick(4)]
		let second: Person | null = null
		/** The pane that closed (`closed`), and whether its binding let the note go once its wait was over (`unbound`). */
		const closed = { pane: null as 'first' | 'second' | null, unbound: false }
		const paneSteps: (() => unknown)[] = []
		/** `leaver` closes as Obsidian closes a pane; once it let go, `stays` advertises again, in one frame. */
		const close = (which: 'first' | 'second', leaver: Person, stays: Person) => () => {
			log(`${who} closes the ${which} pane`)
			closed.pane = which
			if (which === 'first') steps[who].length = 0
			else paneSteps.length = 0
			void closePane(leaver).then(() =>
				oneFrame(() => {
					closed.unbound = true
					leaver.view.liveAttach(null)
					stays.view.liveAttach({ changed: () => stays.live.changed(), awareness, readOnly: false })
				})
			)
		}
		return {
			who,
			/** The second pane's steps once it opened, in order. */
			steps: paneSteps,
			/** Whether it may open now: not yet, and its device holds or waits. */
			mayOpen: () => !second && first.view.liveAgreeing,
			pending: () => paneSteps.length > 0,
			async open() {
				log(`${who} opens a second pane`)
				acting = who
				const pane = await person(first.ytext.toString(), first.doc, { awareness, vault: first.vault })
				second = pane
				paneSteps.push(...cells.map((cell, i) => () => typeInto(pane, who, cell, 50 + i, typed, log)))
				// Obsidian saves each pane among them (one vault: the other pane is told of the file's change).
				for (const [which, saved] of [['first', first], ['second', pane]] as const) {
					paneSteps.splice(pick(paneSteps.length + 1), 0, () => {
						log(`${who} saves the ${which} pane`)
						void saved.view.save()
					})
				}
				if (closing === 'first') paneSteps.splice(pick(paneSteps.length + 1), 0, close('first', first, pane))
				// (After what it types, or among it.)
				if (closing === 'second') paneSteps.splice(1 + pick(paneSteps.length), 0, close('second', pane, first))
			},
			/** The pane `who`'s device is graded on: the second, once the first closed. */
			gradedFor: (graded: Who) => (graded === who && closed.pane === 'first' ? second : null),
			/** Whether the pane that typed `who`'s values in shared cells closed (it can't be told one lost then). */
			firstClosed: () => closed.pane === 'first',
			/** What the two panes ended with that they shouldn't have. */
			faults(): string[] {
				if (!second) return []
				const faults: string[] = []
				const staying = closed.pane === 'first' ? second : first
				if (staying.view.liveAgreeing) faults.push(`the ${closed.pane === 'first' ? 'second' : 'first'} pane still waits for a change of rows or columns`)
				if (closed.pane && !closed.unbound) faults.push(`the ${closed.pane} pane never let the note go`)
				// (Cell by cell: the two may hold the same cells in another order.)
				const one = byAddress(first.session.spreadsheet)
				const two = byAddress(second.session.spreadsheet)
				const differ = [...new Set([...Object.keys(one), ...Object.keys(two)])].filter((cell) => one[cell] !== two[cell])
				if (!closed.pane && differ.length) faults.push(`the two panes of one device show ${differ.join(', ')} otherwise`)
				return faults
			},
			label: () => (second ? `${who} opens a second pane${closed.pane ? ` and closes the ${closed.pane}` : ''}` : ''),
			arm: () => (second ? (closed.pane ? `pane, ${closed.pane} closes` : 'pane') : null) as Stepped['arm']
		}
	}

	/** One stepped trial (see above): with `present`, everyone sees the others in the note's awareness. */
	async function steppedTrial(seed: number, present: boolean, arms: Arms = { three: true, clears: true, close: true, rebind: true, pane: true }): Promise<Stepped> {
		const pick = seeded(seed)
		const ids = seeded(seed ^ 0x5bd1e995)
		const random = Math.random
		Math.random = () => ids(2 ** 30) / 2 ** 30
		const log = (line: string) => void (Bun.env.LIVE_PROBE_DEBUG && console.log(`  ${line}`))
		try {
			const count = pick(4) === 0 && arms.three ? 3 : 2
			const clients: number[] = []
			while (clients.length < count) {
				const client = 1 + pick(2000)
				if (!clients.includes(client)) clients.push(client)
			}
			const group = await steppedGroup(probeStart(), clients, present)
			await drainGroup(group)
			const told = notices.length
			const toldBy = noticesBy.length
			const firsts = await Promise.all(group.names.map(() => randomChange(pick)))
			const offline = pick(10) < 4
			const typed: Typed[] = []
			const cleared: string[] = []
			const same = pick(4) === 0 ? `name${1 + pick(6)}` : null
			const plans: Partial<Record<Who, Awaited<ReturnType<typeof stepsOf>>>> = {}
			for (const [i, who] of group.names.entries()) plans[who] = await stepsOf(pick, group.people[who], who, firsts[i], same, typed, cleared, log, arms.clears)
			const steps = Object.fromEntries(group.names.map((who) => [who, plans[who]!.steps])) as Record<Who, (() => unknown)[]>
			/** Those who closed the spreadsheet; `gone`, once all they sent was passed on and their awareness went too. */
			const left = new Set<Who>()
			const gone = new Set<Who>()
			/** Those of `left` whose binding let the note go (a pane closed while holding waits for the change first). */
			const unbound = new Set<Who>()
			/** Those of `left` under whom sync stopped instead. */
			const unloaders = new Set<Who>()
			/** Someone closes the spreadsheet among their steps (no second pane opens then: `Arms.pane`). */
			let closing = false
			if (arms.close && pick(8) === 0) {
				closing = true
				const who = group.names[pick(group.names.length)]
				const unloads = pick(4) === 0
				steps[who].splice(1 + pick(steps[who].length), 0, () => {
					log(`${who} ${unloads ? 'unloads (sync stops)' : 'closes the spreadsheet'}`)
					const person = group.people[who]
					if (unloads) {
						unload(person)
						unbound.add(who)
					} else void closePane(person).then(() => unbound.add(who))
					left.add(who)
					if (unloads) unloaders.add(who)
					steps[who].length = 0
				})
			}
			let rebound = false
			if (arms.rebind && pick(8) === 0) {
				rebound = true
				const who = group.names[pick(group.names.length)]
				steps[who].splice(1 + pick(steps[who].length), 0, () => {
					log(`${who} is bound again`)
					const person = group.people[who]
					person.view.liveAttach({ changed: () => person.live.changed(), awareness: group.awareness[group.names.indexOf(who)], readOnly: false })
				})
			}
			const panePick = seeded(seed ^ 0x2545f491)
			const pane = arms.pane && !closing && panePick(8) === 0 ? secondPane(panePick, group, steps, typed, log) : null
			// (One who closed drops out of the others' awareness after its last updates, as one socket passes both on.)
			const goneOnceSent = () => {
				for (const who of left) {
					if (gone.has(who) || !unbound.has(who) || group.waitingFrom(who)) continue
					gone.add(who)
					group.people[who].view.liveAttach(null)
					group.awareness[group.names.indexOf(who)].setLocalState(null)
				}
			}
			// Offline: nothing is delivered until everyone has done all they will.
			const pending = () => group.names.some((who) => steps[who].length) || !!pane?.pending()
			while (pending() || (!offline && group.hops().length)) {
				// (A second pane opens while its device holds or waits, taken at once half the times it may be.)
				if (pane?.mayOpen() && panePick(2) === 0) {
					await pane.open()
					await settle()
					goneOnceSent()
					continue
				}
				const choices = [
					...(pane?.steps.length ? [() => ((acting = pane.who), pane.steps.shift()!())] : []),
					...group.names.filter((who) => steps[who].length).map((who) => () => ((acting = who), steps[who].shift()!())),
					...(offline ? [] : group.hops()).map((hop) => () => {
						const all = !!pick(2)
						log(`${hop.label}${all ? ' (all waiting)' : ''}`)
						hop.run(all)
					})
				]
				if (!choices.length) break
				choices[pick(choices.length)]()
				await settle()
				goneOnceSent()
			}
			await drainGroup(group)
			goneOnceSent()
			// (What its going sets off is sent after the current task.)
			await settle()
			await drainGroup(group)
			// (Graded on those still there: one who closed takes in nothing more. A device whose first pane closed while a
			// second stayed is graded on the second.)
			const everyone = group.names.map((who) => group.people[who])
			const people = group.names.filter((who) => !left.has(who)).map((who) => (pane?.gradedFor(who) ?? group.people[who]))
			const changes = group.names.flatMap((who) => plans[who]!.changes)
			const labels = group.names.flatMap((who) => plans[who]!.labels)
			// (A first pane that closed can't be told its value lost either, though its device stays.)
			const untold = pane?.firstClosed() ? new Set([...left, pane.who]) : left
			const { faults, conflicts } = gradeStepped(people, typed, notices.slice(told), changes, labels, cleared, noticesBy.slice(toldBy), untold)
			if (pane) faults.push(...pane.faults())
			if (people.some((person) => person.view.liveAgreeing)) faults.push('a change of rows or columns still waits for answers')
			// With the others present, each change asked for is made once, or a notice says it wasn't.
			const asked = everyone.reduce((sum, person) => sum + person.session.asked + person.session.unchanged, 0)
			const made = everyone.reduce((sum, person) => sum + person.session.structural + person.session.unchanged, 0)
			const refused = notices.slice(told).reduce((sum, notice) => sum + (Number(/^Oxidian: (\d+) changes of rows or columns weren't made/.exec(notice)?.[1]) || (/wasn't made|can't be changed/.test(notice) ? 1 : 0)), 0)
			if (present && made + refused !== asked) faults.push(`${asked} changes of rows or columns asked for, ${made} made and ${refused} refused with a notice`)
			if (Bun.env.LIVE_PROBE_DEBUG) console.log(`${people[0].ytext.toString()}\n${notices.slice(told).join('\n')}`)
			const label = group.names.map((who) => plans[who]!.changes.map((c) => c.label).join(' + ')).join(' / ')
			const more = [offline ? 'offline' : '', same ? `all type ${same}` : '', cleared.length ? `clears ${cleared.join(' ')}` : '', left.size ? `${[...left].join('')} ${unloaders.size ? 'unloads' : 'closes'}` : '', pane?.label() ?? ''].filter(Boolean)
			const arm = unloaders.size ? 'unloads' : left.size ? 'closes' : pane?.arm() ?? (rebound ? 'rebound' : null)
			return { label: [label, ...more].join(', '), faults, conflicts, changes: { asked, refused }, arm }
		} finally {
			Math.random = random
		}
	}

	/** Runs `trials` stepped trials from seed `first`: the clean count, those that weren't, and the same-cell conflicts. */
	async function steppedRun(first: number, trials: number, present: boolean, arms?: Arms) {
		const dirty: string[] = []
		const conflicts: Conflicts = { 'one kept': 0, 'both lost': 0, 'two lines left': 0 }
		const changes = { asked: 0, refused: 0 }
		/** Per arm (a trial with a close and a rebind counts as the close): its trials, and those with a fault. */
		const byArm: Record<string, { trials: number; faulty: number }> = {}
		for (let seed = first; seed < first + trials; seed++) {
			const trial = await steppedTrial(seed, present, arms)
			changes.asked += trial.changes.asked
			changes.refused += trial.changes.refused
			const tally = (byArm[trial.arm ?? 'none'] ??= { trials: 0, faulty: 0 })
			tally.trials++
			if (trial.faults.length) tally.faulty++
			if (trial.faults.length) dirty.push(`seed ${seed} (${trial.label}): ${trial.faults.join('; ')}`)
			for (const key of Object.keys(conflicts) as (keyof Conflicts)[]) conflicts[key] += trial.conflicts[key]
		}
		return { clean: trials - dirty.length, dirty, conflicts, changes, byArm }
	}

	test(
		'a stepped slice of the probe (seeds 300 to 499, the others present): no fault in it, and no same-cell conflict loses every value',
		async () => {
			const { dirty, conflicts } = await steppedRun(300, 200, true)
			expect(dirty).toEqual([])
			expect(conflicts['both lost']).toBe(0)
			expect(conflicts['one kept']).toBeGreaterThan(30)
		},
		120_000
	)

	/*
		The fallback, graded: with nobody present a change is made at once and races are settled after the fact
		(`own-changes.ts`). Its faults in this slice are known, and pinned, so a new one shows: a race's loser whose
		inserted column is done again without the label made in the same change (338, 368: what that change wrote
		beside its lines isn't redone, only the lines), and two own changes racing one in a batch (428, the GOTCHA there).
	*/
	test(
		'a stepped slice with nobody present (seeds 300 to 499, two people, no cell cleared): the fallback, with only its known faults',
		async () => {
			const { dirty, conflicts } = await steppedRun(300, 200, false, { three: false, clears: false })
			expect(dirty.map((fault) => Number(/^seed (\d+)/.exec(fault)![1]))).toEqual([338, 368, 428])
			expect(conflicts['both lost']).toBe(0)
		},
		120_000
	)

	test.skipIf(!Bun.env.LIVE_PROBE_STEPPED)(
		'probe, stepped: random races in an order the seed decides, graded from the records',
		async () => {
			const trials = Number(Bun.env.LIVE_PROBE_STEPPED)
			const present = Bun.env.LIVE_PROBE_BARRIER !== '0'
			const { clean, dirty, conflicts, changes, byArm } = await steppedRun(Number(Bun.env.LIVE_PROBE_SEED ?? 1), trials, present, Bun.env.LIVE_PROBE_ARMS === 'two' ? { three: false, clears: false } : undefined)
			console.log(`\nstepped probe (${present ? 'others present: changes agreed first' : 'nobody present: changes moved after the fact'}): ${clean} of ${trials} clean; ${changes.refused} of ${changes.asked} changes of rows or columns refused with a notice; same-cell conflicts: ${JSON.stringify(conflicts)}; trials (with a fault) per arm: ${Object.entries(byArm).map(([arm, { trials, faulty }]) => `${arm} ${trials} (${faulty})`).join(', ')}${dirty.length ? `\n${dirty.join('\n')}` : ''}`)
		},
		3_600_000
	)

	test.skipIf(!Bun.env.LIVE_PROBE)(
		'probe, with real delays (`LIVE_PROBE=<trials>`), nobody present: updates 30 ms apart, each step 0 to 50 ms after the one before, offline until 50 ms',
		async () => {
			const trials = Number(Bun.env.LIVE_PROBE)
			const first = Number(Bun.env.LIVE_PROBE_SEED ?? 1)
			const dirty: string[] = []
			const conflicts: Conflicts = { 'one kept': 0, 'both lost': 0, 'two lines left': 0 }
			const log = (line: string) => void (Bun.env.LIVE_PROBE_DEBUG && console.log(`  ${line}`))
			for (let seed = first; seed < first + trials; seed++) {
				const pick = seeded(seed)
				const told = notices.length
				const low = 1 + pick(1000)
				const both = await pair(probeStart(), 30, {}, pick(2) ? [low, low + 1 + pick(1000)] : [low + 1 + pick(1000), low])
				const offline = pick(10) < 4
				if (offline) both.offline()
				const firsts = [await randomChange(pick), await randomChange(pick)]
				const typed: Typed[] = []
				const cleared: string[] = []
				const same = pick(4) === 0 ? `name${1 + pick(6)}` : null
				const plans = [await stepsOf(pick, both.a, 'a', firsts[0], same, typed, cleared, log), await stepsOf(pick, both.b, 'b', firsts[1], same, typed, cleared, log)]
				// Each person's steps in order, the first at once and each next 0 to 50 ms after the one before.
				const gaps = plans.map((plan) => plan.steps.map((_, i) => (i ? pick(51) : 0)))
				if (offline) setTimeout(() => both.online(), 50)
				await Promise.all(
					plans.map(async (plan, p) => {
						for (const [i, step] of plan.steps.entries()) {
							await Bun.sleep(gaps[p][i])
							step()
						}
					})
				)
				await Bun.sleep(700)
				const trial = gradeStepped([both.a, both.b], typed, notices.slice(told), plans.flatMap((plan) => plan.changes), plans.flatMap((plan) => plan.labels), cleared)
				const label = `${plans.map((plan) => plan.changes.map((c) => c.label).join(' + ')).join(' / ')}${offline ? ', offline' : ''}${same ? `, both type ${same}` : ''}`
				if (trial.faults.length) dirty.push(`seed ${seed} (${label}): ${trial.faults.join('; ')}`)
				for (const key of Object.keys(conflicts) as (keyof Conflicts)[]) conflicts[key] += trial.conflicts[key]
				if (Bun.env.LIVE_PROBE_DEBUG) console.log(`seed ${seed}: ${label}\n${both.a.ytext.toString()}\n${notices.slice(told).join('\n')}`)
			}
			console.log(`\nprobe: ${trials - dirty.length} of ${trials} clean; same-cell conflicts: ${JSON.stringify(conflicts)}${dirty.length ? `\n${dirty.join('\n')}` : ''}`)
		},
		3_600_000
	)

	test('two typing in one cell at the same moment: when the line passed over goes, its author is told, with the cell and the text', async () => {
		const told = notices.length
		const both = await steppedPair(records(true), [10, 5])
		both.a.session.type('C2', 'arthur')
		both.b.session.type('C2', 'basia')
		await settle()
		await drain(both)
		// One line is read, the same on both; the other stays in the text, passed over, until someone next writes.
		const kept = cells(both.a).C2
		expect(cells(both.b).C2).toBe(kept)
		const [winner, lost] = kept === 'arthur' ? [both.a, 'basia'] : [both.b, 'arthur']
		expect(notices.slice(told)).toEqual([])
		winner.session.type('D1', 'later')
		await settle()
		await drain(both)
		expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
		// (The values section the two wrote at once is there twice: only the block is graded here.)
		expect(findSheetBlocks(both.a.ytext.toString())[0].source).not.toContain(lost)
		expect(notices.slice(told)).toEqual([`Oxidian: C2 was changed elsewhere at the same moment, so your text wasn't saved: ${lost}`])
	})

	test("one typed in a cell while another's value for it came in: his is kept, written over hers, and she is told", async () => {
		const told = notices.length
		const both = await steppedPair(records(true), [10, 5])
		both.b.session.type('C2', 'basia')
		await settle()
		// His isn't sent yet when hers comes in: the merge keeps his (and used to say so only in the console).
		both.a.session.type('C2', 'arthur')
		both.deliver('b', true)
		await settle()
		await drain(both)
		expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
		for (const side of [both.a, both.b]) expect(cells(side).C2).toBe('arthur')
		expect(notices.slice(told)).toEqual(["Oxidian: C2 was changed elsewhere at the same moment, so your text wasn't saved: basia"])
	})

	describe('a tab deleted elsewhere while its rows are being changed', () => {
		/** Both with a second tab, "Two", with one record in it. */
		async function withSecondTab(present: boolean) {
			const { addSheet } = await import('./tabs')
			const both = await steppedPair(records(), [10, 5], present)
			let id = ''
			both.a.session.apply((s) => {
				const added = addSheet(s)
				id = added.sheetId
				return setInput(added.spreadsheet, id, { row: 0, col: 0 }, 'on the second')
			})
			await settle()
			await drain(both)
			return { both, id }
		}

		test.each([false, true])('the others answered, and it is gone: her change isn’t made, said (but where she deleted it herself), and both go on alike (hers: %p)', async (hers) => {
			const { insertLines } = await import('./structure')
			const { deleteSheet } = await import('./tabs')
			const { both, id } = await withSecondTab(true)
			const told = notices.length
			both.b.session.apply((s) => insertLines(s, id, 'row', 0, 1))
			await settle()
			expect(both.b.view.liveAgreeing).toBe(true)
			both[hers ? 'b' : 'a'].session.apply((s) => deleteSheet(s, id))
			await settle()
			await drain(both)
			expect(notices.slice(told)).toEqual(hers ? [] : ["Oxidian: The tab “Sheet 2” was deleted elsewhere, so your change of its rows or columns wasn't made."])
			// (What comes in after it is still taken in, on both sides.)
			both.a.session.type('B2', 'after')
			both.b.session.type('B3', 'hers')
			await settle()
			await drain(both)
			expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
			for (const side of [both.a, both.b]) {
				expect(side.session.spreadsheet.sheets).toHaveLength(1)
				expect([cells(side).B2, cells(side).B3, side.view.liveAgreeing]).toEqual(['after', 'hers', false])
			}
		})

		/** Basia typed five values on "Two", Arthur, away since before that, put a row into the first tab, and so did she once the tab was gone. */
		test.each([
			['Carl deleted it', 3],
			['she deleted it herself', 2]
		])('seen gone before a race on the first tab is settled (%s): nobody is told that its cells were changed', async (_case, count) => {
			const { insertLines } = await import('./structure')
			const { deleteSheet } = await import('./tabs')
			const start = spreadsheetWith(Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`A${n}`, `name${n}`])))
			// (So many cells that deleting it isn't kept as an edit of each: `maxChanged`.)
			const text = `---\noxidian-sheet: true\n---\n${sheetBlock({ ...start, sheets: [...start.sheets, { sheet: 's2', name: 'Two', order: 1 }], cells: [...start.cells, ...Array.from({ length: 210 }, (_, i) => ({ sheet: 's2', cell: `A${i + 1}`, input: `line${i + 1}` }))] })}\n`
			for (const order of orders) {
				const told = notices.length
				await idsInOrder(order, async () => {
					const group = await steppedGroup(text, [10, 5, 20].slice(0, count), false)
					const { a, b, c } = group.people
					for (let row = 0; row < 5; row++) {
						b.session.apply((s) => setInput(s, 's2', { row, col: 3 }, `typed${row}`))
						await settle()
					}
					// All but what is Arthur's goes on its way.
					const withoutHim = async () => {
						for (let round = 0; round < 10; round++) {
							for (const hop of group.hops().filter(({ label }) => !label.endsWith('a') && !label.startsWith('a'))) {
								hop.run(true)
								await settle()
							}
						}
					}
					await withoutHim()
					;(c ?? b).session.apply((s) => deleteSheet(s, 's2'))
					await settle()
					await withoutHim()
					expect(b.session.spreadsheet.sheets).toHaveLength(1)
					a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
					await settle()
					b.session.apply((s) => insertLines(s, 's1', 'row', 4, 1))
					await settle()
					await drainGroup(group)
					for (const side of [b, c ?? b]) expect([side.ytext.toString(), side.session.spreadsheet.sheets.length]).toEqual([a.ytext.toString(), 1])
				})
				expect(notices.slice(told)).toEqual([])
			}
		})

		test('nobody present: her change there loses a race to his on the first tab, and both go on alike', async () => {
			const { insertLines } = await import('./structure')
			const { deleteSheet } = await import('./tabs')
			// (Whose change wins goes by random ids: often enough for both.)
			const pairs: Awaited<ReturnType<typeof steppedPair>>[] = []
			for (let round = 0; round < 6; round++) {
				const { both, id } = await withSecondTab(false)
				both.b.session.apply((s) => insertLines(s, id, 'row', 0, 1))
				both.a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
				await settle()
				both.a.session.apply((s) => deleteSheet(s, id))
				await settle()
				await drain(both)
				both.a.session.type('B2', 'after')
				await settle()
				await drain(both)
				expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
				expect([cells(both.a).B2, cells(both.a).A4]).toEqual(['after', 'name3'])
				// (Hers won, and she holds what came in till his answer: it doesn't come, as his text hadn't the tab any more. Then
				// she shows it as it is.)
				pairs.push(both)
			}
			await new Promise((resolve) => setTimeout(resolve, 3100))
			for (const { a, b } of pairs) expect([cells(b), b.session.spreadsheet.sheets.length]).toEqual([cells(a), 1])
		})
	})

	describe('with the others present, a structural change is agreed first', () => {
		test('it waits for their answer; what they typed before it and while holding stays beside its record', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(), [10, 5], true)
			both.b.session.type('B5', 'before')
			await settle()
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
			await settle()
			// Not made yet: it waits for Basia's answer.
			expect(cells(both.a).A3).toBe('name3')
			expect(both.a.view.liveAgreeing).toBe(true)
			both.deliver('a', true)
			await settle()
			// She answered (with what she had typed), and holds what she types now.
			expect(both.b.view.liveAgreeing).toBe(true)
			both.b.session.type('C5', 'while holding')
			await settle()
			both.deliver('b', true)
			await settle()
			// His change is made, from a text with her B5.
			expect(cells(both.a).A4).toBe('name3')
			await drain(both)
			expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
			for (const side of [both.a, both.b]) expect(byRecord(side)).toEqual({ name1: {}, name2: {}, name3: {}, name4: {}, name5: { B: 'before', C: 'while holding' }, name6: {} })
			for (const side of [both.a, both.b]) expect(side.view.liveAgreeing).toBe(false)
			expect(notices.slice(told)).toEqual([])
		})

		test('what somebody typed offline stands beside its record after ten changes the others agreed on meanwhile, attempts refused among them', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const group = await steppedGroup(records(), [10, 5, 20], false)
			const { a, b, c } = group.people
			// Arthur and Carl see each other; Basia is away, her sheet still open.
			const [arthur, , carl] = group.awareness
			joinAwareness([arthur, carl])
			for (const one of [arthur, carl]) one.setLocalState(one.getLocalState())
			/** Everything goes on its way but what Basia sends or is sent. */
			const withoutHer = async () => {
				for (let round = 0; round < 20; round++) {
					for (const hop of group.hops().filter(({ label }) => !label.endsWith('b') && !label.startsWith('b'))) {
						hop.run(true)
						await settle()
					}
				}
			}
			b.session.type('B5', 'typed offline')
			await settle()
			for (let i = 0; i < 10; i++) {
				a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
				await settle()
				expect(a.view.liveAgreeing).toBe(true)
				await withoutHer()
				expect(cells(a)[`A${i + 4}`]).toBe('name3')
			}

			await drainGroup(group)
			for (const side of [a, b, c]) expect(byRecord(side)).toEqual({ name1: {}, name2: {}, name3: {}, name4: {}, name5: { B: 'typed offline' }, name6: {} })
			expect(cells(b).A15).toBe('name5')
			expect(notices.slice(told)).toEqual([])
		})

		test('two at once: the lower client id goes first, and the other is made after it, where its record went', async () => {
			const { deleteLines, insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(), [2, 7], true)
			// Arthur (2) inserts a row at the top; Basia (7) deletes name4's row, at the same moment.
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			both.b.session.apply((s) => deleteLines(s, 's1', 'row', 3, 1))
			await settle()
			await drain(both)
			expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
			for (const side of [both.a, both.b]) {
				expect(Object.keys(byRecord(side))).toEqual(['name1', 'name2', 'name3', 'name5', 'name6'])
				expect(cells(side).A1).toBeUndefined()
				expect(side.view.liveAgreeing).toBe(false)
			}
			expect(notices.slice(told)).toEqual([])
		})

		test('one asked for while holding for another is asked once that one arrived, and made through it', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			// Arthur (2) inserts a row at the top; Basia answers, and then inserts a column, holding.
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			both.b.session.apply((s) => insertLines(s, 's1', 'col', 1, 1))
			await settle()
			// Hers waits to be asked for: no intent of hers went out (only her answer), and her text is held.
			const intents = () => both.b.ytext.doc!.getArray<{ op: { kind?: string; client?: number } }>('live-ops').toArray().filter((entry) => entry.op.kind === 'intent' && entry.op.client === 7)
			expect(both.b.view.liveAgreeing).toBe(true)
			expect(intents()).toEqual([])
			expect(both.b.ytext.toString()).toBe(both.a.ytext.toString())
			await drain(both)
			expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
			for (const side of [both.a, both.b]) {
				expect(Object.keys(byRecord(side))).toEqual(['name1', 'name2', 'name3', 'name4', 'name5', 'name6'])
				expect(cells(side).A2).toBe('name1')
				expect(cells(side).C2).toBe('v1')
				expect(side.view.liveAgreeing).toBe(false)
			}
			expect(notices.slice(told)).toEqual([])
		})

		test("typed while holding, in a cell the change's author typed in meanwhile: one is kept, and the other's author told, at the cell's new place", async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			// She holds; he isn't holding, and his C2 goes out; hers waits, and meets his on its way in (her merge keeps
			// hers, and names his as lost; his is still in the text she has sent, so he isn't told). Then his change
			// arrives with his C2 at C3, and hers, moved there, meets it again: his stays, and she is told.
			both.a.session.type('C2', 'arthur')
			both.b.session.type('C2', 'basia')
			await settle()
			await drain(both)
			expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
			for (const side of [both.a, both.b]) expect(byRecord(side).name2).toEqual({ B: 'v2', C: 'arthur' })
			expect(notices.slice(told)).toEqual(["Oxidian: C3 was changed elsewhere at the same moment, so your text wasn't saved: basia"])
		})

		test('an undo held back while another change landed is not made through it (it can only be gone as it was), said', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			// Arthur (2) inserts a row at the top; Basia (7), at the same moment, undoes a deletion (a row back at 3).
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			both.b.session.travel((s) => insertLines(s, 's1', 'row', 3, 1))
			await settle()
			await drain(both)
			expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
			for (const side of [both.a, both.b]) {
				expect(Object.keys(byRecord(side))).toEqual(['name1', 'name2', 'name3', 'name4', 'name5', 'name6'])
				expect(cells(side).A2).toBe('name1')
				expect(cells(side).A5).toBe('name4')
			}
			expect(notices.slice(told)).toEqual(["Oxidian: someone changed rows or columns of this spreadsheet at the same moment, so your change of rows or columns wasn't made. Try again."])
		})

		/*
			Edited while holding for a change to the rows: a sort, Remove duplicates, or an undo of one (`own-changes.ts`).
			Basia's edit reaches Arthur only after his change was made, so her own device puts it where its record went, a
			formula's references shifted as when copied, as the change shifts the formulas it moves. What she typed into a row
			the change takes away or fills goes, and she is told, with the text to copy.
			→ GOTCHA: three known limits, all as in 0.8.0 (each case below run on it, but for the Copy button, which it has not),
			  pinned here so that a change to one is seen:
			  a formula reading another row than its own reads another cell after the change, on both devices, and nobody is
			  told; text typed into the row an undo of Remove duplicates fills again is lost, told; an edit he had already,
			  edited again while she holds, stays as he had it, told. Better ends were built for 0.6.1 and taken out before
			  release (`fix/sheets-races-later`; coordinator, 2026-12-22).
		*/
		describe('edited while holding for a change to the rows (a sort, Remove duplicates, an undo of one): moved with its record as the change moves any cell, or gone with its row, told', () => {
			/** Prices by tag: a twice (5, then 7), c once (3); `extra` cells besides. */
			const prices = (extra: Record<string, string> = {}) => noteText({ A1: 'tag', B1: 'qty', C1: 'price', A2: 'a', B2: '5', A3: 'a', B3: '7', A4: 'c', B4: '3', ...extra })
			/** The cells' inputs as a spreadsheet holds them, by address. */
			const inputs = (s: Spreadsheet) => s.cells.filter((c) => c.sheet === 's1').map((c) => `${c.cell}=${c.input ?? ''}`)

			/** Everything both sent, delivered a frame at a time as `drain` does, each notice told to whoever received what set it off. */
			async function drainTold(both: Awaited<ReturnType<typeof steppedPair>>) {
				for (let round = 0; round < 50 && (both.queued.a.length || both.queued.b.length); round++) {
					for (const sender of ['a', 'b'] as const) {
						if (!both.queued[sender].length) continue
						acting = sender === 'a' ? 'b' : 'a'
						both.deliver(sender, true)
						await settle()
					}
				}
				acting = null
			}

			/**
			 * @description Arthur (2) asks for `step`, which waits for Basia's (7) answer; she answers and, holding, makes
			 * `edit` through her session (`edit` gets it: one change, or a command such as Ctrl+B's); then everything is
			 * delivered, each device's notices told apart.
			 * @param step - Arthur's structural change, asked for through his session: false, as it waits
			 * @returns each one's notices, and what Basia showed right after her edit
			 */
			async function racedBy(both: Awaited<ReturnType<typeof steppedPair>>, step: () => boolean, edit: (session: SessionStandIn) => void) {
				const toldBy = noticesBy.length
				expect(step()).toBe(false)
				await settle()
				both.deliver('a', true)
				await settle()
				// (She answered, and holds what she does now.)
				expect(both.b.view.liveAgreeing).toBe(true)
				edit(both.b.session)
				await settle()
				const typed = inputs(both.b.session.spreadsheet)
				await drainTold(both)
				const told = (who: 'a' | 'b') => noticesBy.slice(toldBy).filter((notice) => notice.who === who).map((notice) => notice.message)
				expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
				for (const side of [both.a, both.b]) expect(side.view.liveAgreeing).toBe(false)
				return { arthur: told('a'), basia: told('b'), typed }
			}

			/**
			 * @description Arthur makes `command` with Basia present (agreed, made, delivered), then undoes it, racing `edit`
			 * (`racedBy`).
			 * @param text - the note both have open
			 * @param command - Arthur's command, made through the session
			 * @param edit - what Basia does while holding (`racedBy`)
			 * @returns the two people, each one's notices, and what Basia showed right after her edit
			 */
			async function undoneWhileEditing(text: string, command: (s: Spreadsheet) => Spreadsheet, edit: (session: SessionStandIn) => void) {
				const { inverseOp } = await import('./line-transform')
				const both = await steppedPair(text, [2, 7], true)
				let made: { from: Spreadsheet; to: Spreadsheet } | null = null
				both.a.session.apply((s) => {
					const to = command(s)
					made = { from: s, to }
					return to
				})
				await settle()
				await drain(both)
				// (His undo, as `#travel` makes it: the step's spreadsheet, made by the command's inverse.)
				const { from, to } = made as unknown as { from: Spreadsheet; to: Spreadsheet }
				const op = lineOpBetween(from, to)!
				const undo = () => both.a.session.travel((s) => madeBy({ ...from }, s, inverseOp(op)))
				return { both, ...(await racedBy(both, undo, edit)) }
			}

			/** A change to what a session shows, made as one edit (as the grid makes one). */
			const changing = (change: (s: Spreadsheet) => Spreadsheet) => (session: SessionStandIn) => {
				session.spreadsheet = change(session.spreadsheet)
				session.onChange(session.spreadsheet)
			}

			/** Remove duplicates by tag over A2:C4 (the second a goes, and c moves up to row 3). */
			const byTag = async () => {
				const { removeDuplicateRows } = await import('./remove-duplicates')
				const range = { start: { row: 1, col: 0 }, end: { row: 3, col: 2 } }
				return (s: Spreadsheet) => removeDuplicateRows(s, 's1', range, { header: false, columns: [0] }, (row, col) => s.cells.find((c) => c.cell === formatCell({ row, col }))?.input ?? '').spreadsheet
			}
			/** `mark` turned on at `address` as Ctrl/Cmd+B or Ctrl/Cmd+I does it (`toggleStyle`), that cell selected first. */
			const marking = async (address: string, mark: 'bold' | 'italic') => {
				const { toggleStyle } = await import('./commands')
				const at = parseCell(address)!
				return (session: SessionStandIn) => {
					session.selection = { ranges: [{ start: at, end: at }], active: at, focus: at }
					toggleStyle(session as unknown as Parameters<typeof toggleStyle>[0], mark)
				}
			}
			/** `input` typed into `address`, as one edit. */
			const typing = (...cells: [string, string][]) => changing((s) => cells.reduce((next, [address, input]) => setInput(next, 's1', parseCell(address)!, input), s))
			/** The value each device shows at `address`. */
			const shown = (both: { a: { session: SessionStandIn }; b: { session: SessionStandIn } }, address: string) => {
				const at = parseCell(address)!
				return [both.a.session.workbook.value('s1', at.row, at.col), both.b.session.workbook.value('s1', at.row, at.col)]
			}

			test("=B2*10 typed in c's price, reading a's qty, goes with c shifted as when copied, reading the duplicate's: 70 on both devices, nobody told, as in 0.8.0", async () => {
				const { both, arthur, basia } = await undoneWhileEditing(prices(), await byTag(), typing(['C3', '=B2*10']))
				for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'tag', B1: 'qty', C1: 'price', A2: 'a', B2: '5', A3: 'a', B3: '7', A4: 'c', B4: '3', C4: '=B3*10' })
				expect([shown(both, 'C4'), arthur, basia]).toEqual([[70, 70], [], []])
			})

			for (const [mark, marked] of [['bold', '**=B2*10**'], ['italic', '*=B2*10*']] as const) {
				test(`a formula from before the command, only made ${mark} while holding (its Ctrl/Cmd key), moves as the command moves it: as first typed, nobody told`, async () => {
					// (c's price read the second a's qty: Remove duplicates shifted it to =B2*10 with c's row, as copied.)
					const { both, arthur, basia, typed } = await undoneWhileEditing(prices({ C4: '=B3*10' }), await byTag(), await marking('C3', mark))
					expect(typed).toContain(`C3=${marked}`)
					for (const side of [both.a, both.b]) expect(cells(side).C4).toBe(marked.replace('B2', 'B3'))
					expect([shown(both, 'C4'), arthur, basia]).toEqual([[70, 70], [], []])
				})
			}

			test('text typed into the row the undo of Remove duplicates fills goes, and she is told of each, with the text to copy, as in 0.8.0; the rest is as he undid it', async () => {
				const toldBy = noticesBy.length
				const { both } = await undoneWhileEditing(prices({ A5: 'note' }), await byTag(), typing(['A4', 'd'], ['B4', '**4**']))
				for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'tag', B1: 'qty', C1: 'price', A2: 'a', B2: '5', A3: 'a', B3: '7', A4: 'c', B4: '3', A5: 'note' })
				expect(await offered(toldBy)).toEqual([
					{ who: 'b', message: "Oxidian: The row or column of A4 was deleted elsewhere at the same moment, so your text wasn't saved: d", copy: 'd' },
					{ who: 'b', message: "Oxidian: The row or column of B4 was deleted elsewhere at the same moment, so your text wasn't saved: **4**", copy: '**4**' }
				])
			})

			test('only bold set on an empty cell of that row: gone, told, no text to copy, as in 0.8.0', async () => {
				const toldBy = noticesBy.length
				const { both } = await undoneWhileEditing(prices(), await byTag(), await marking('A4', 'bold'))
				for (const side of [both.a, both.b]) expect(side.session.spreadsheet.cells.some((c) => c.style?.bold)).toBe(false)
				expect(await offered(toldBy)).toEqual([{ who: 'b', message: "Oxidian: The row or column of A4 was deleted elsewhere at the same moment, so the formatting you set on A4 wasn't kept", copy: undefined }])
			})

			/*
				An edit of Basia's that Arthur had, edited again while she holds for his change: his change moves the one he had
				with its record, and the new one, looked for as no line at all, ends: she is told, with what she typed to copy.
			*/
			describe('an edit he had, edited again while she holds: the one he had stays, and she is told, as in 0.8.0', () => {
				/**
				 * @description Arthur removes duplicates with Basia present; she types `=B2*10` in c's price (row 3), and he has
				 * it; then he undoes Remove duplicates as his session does it (her formula, arrived since, shifted with its row:
				 * `=B3*10` in C4), racing `edit` (`racedBy`).
				 */
				async function receivedThenUndone(edit: (session: SessionStandIn) => void) {
					const { inverseOp } = await import('./line-transform')
					const both = await steppedPair(prices(), [2, 7], true)
					const from = both.a.session.spreadsheet
					both.a.session.apply(await byTag())
					await settle()
					await drain(both)
					const op = lineOpBetween(from, both.a.session.spreadsheet)!
					both.b.session.type('C3', '=B2*10')
					await settle()
					await drain(both)
					const undo = () => both.a.session.travel((s) => madeBy(setInput({ ...from }, 's1', parseCell('C4')!, '=B3*10'), s, inverseOp(op)))
					const toldBy = noticesBy.length
					await racedBy(both, undo, edit)
					return { both, told: await offered(toldBy) }
				}

				test('only made bold: not bold, and she is told, her formula to copy with its bold', async () => {
					const { both, told } = await receivedThenUndone(await marking('C3', 'bold'))
					for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'tag', B1: 'qty', C1: 'price', A2: 'a', B2: '5', A3: 'a', B3: '7', A4: 'c', B4: '3', C4: '=B3*10' })
					expect(told).toEqual([{ who: 'b', message: "Oxidian: C4 was changed elsewhere at the same moment, so your text wasn't saved: **=B3*10**", copy: '**=B3*10**' }])
				})

				test('typed again: the first formula stays, and she is told, the second to copy', async () => {
					const { both, told } = await receivedThenUndone(typing(['C3', '=B2*20']))
					for (const side of [both.a, both.b]) expect(cells(side).C4).toBe('=B3*10')
					expect(told).toEqual([{ who: 'b', message: "Oxidian: C4 was changed elsewhere at the same moment, so your text wasn't saved: =B3*20", copy: '=B3*20' }])
				})

				test('a value typed again while a row is inserted above it: the first stays in its record, and she is told, the second to copy', async () => {
					const { insertLines } = await import('./structure')
					const toldBy = noticesBy.length
					const both = await steppedPair(records(), [10, 5], true)
					both.b.session.type('B5', 'before')
					await settle()
					await drain(both)
					both.a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
					await settle()
					both.deliver('a', true)
					await settle()
					expect(both.b.view.liveAgreeing).toBe(true)
					both.b.session.type('B5', 'after')
					await settle()
					await drainTold(both)
					expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
					for (const side of [both.a, both.b]) expect([cells(side).B6, byRecord(side).name5]).toEqual(['before', { B: 'before' }])
					expect(await offered(toldBy)).toEqual([{ who: 'b', message: "Oxidian: B6 was changed elsewhere at the same moment, so your text wasn't saved: after", copy: 'after' }])
				})

				/*
					Nobody present, so his undo isn't agreed first: her edit goes out before it reaches her, and his undo didn't have
					it, so it is taken where the undo takes its record and kept there. In a race (her row inserted too), so whichever wins.
					→ GOTCHA: a known loss of this release, the same as in 0.8.0 (run on it, cell for cell): where hers wins, his undo
					  is done again from its op alone, and the duplicate it brought back is gone, unsaid. To be cured with
					  `fix/sheets-put-back-raced`.
				*/
				describe('nobody present: her edit out before his undo reaches her', () => {
					/**
					 * @description As `receivedThenUndone`, nobody present: at the same moment, neither having the other's, Arthur
					 * undoes Remove duplicates and Basia makes `edit`, first inserting a row at `at` when `winner` is given (whose
					 * change wins the race, by the ids), else making no change to the rows; then everything is delivered.
					 * @returns the two people, and the notices since
					 */
					async function receivedThenRaced(edit: (session: SessionStandIn) => void, winner: 'arthur' | 'basia' | null, at = 9) {
						const { inverseOp } = await import('./line-transform')
						const { insertLines } = await import('./structure')
						const both = await steppedPair(prices(), [2, 7])
						const from = both.a.session.spreadsheet
						both.a.session.apply(await byTag())
						await settle()
						await drain(both)
						const op = lineOpBetween(from, both.a.session.spreadsheet)!
						both.b.session.type('C3', '=B2*10')
						await settle()
						await drain(both)
						const toldBy = noticesBy.length
						const [arthurId, basiaId] = winner === 'arthur' ? [0.1, 0.9] : [0.9, 0.1]
						seeded(arthurId, () => both.a.session.travel((s) => madeBy(setInput({ ...from }, 's1', parseCell('C4')!, '=B3*10'), s, inverseOp(op))))
						if (winner) seeded(basiaId, () => both.b.session.apply((s) => insertLines(s, 's1', 'row', at, 1)))
						edit(both.b.session)
						await settle()
						await drainTold(both)
						// (Premise: raced as asked, the loser's change done again; or, with no change of hers, nothing done again.)
						const redone = both.a.ytext.doc!.getArray<{ op: { redo?: boolean; kind?: string } }>('live-ops').toArray().filter((entry) => entry.op.redo)
						expect(redone.map((entry) => entry.op.kind)).toEqual(winner ? [winner === 'arthur' ? 'lines' : 'rows'] : [])
						expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
						return { both, toldBy }
					}

					for (const winner of [null, 'arthur', 'basia'] as const) {
						const how = winner ? `her row lower down racing it, ${winner} winning` : 'no change of hers to the rows'
						// (The duplicate's qty, or the empty row it was in: the known loss above.)
						const [duplicate, reads, qty] = winner === 'basia' ? [{}, 'the empty row the duplicate was in', 0] : [{ A3: 'a', B3: '7' }, "the duplicate's qty", 7]
						test(`${how}: only made bold, kept bold where its record went, reading ${reads}; nobody told, as in 0.8.0`, async () => {
							const { both, toldBy } = await receivedThenRaced(await marking('C3', 'bold'), winner)
							for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'tag', B1: 'qty', C1: 'price', A2: 'a', B2: '5', ...duplicate, A4: 'c', B4: '3', C4: '**=B3*10**' })
							expect([shown(both, 'C4'), noticesBy.slice(toldBy)]).toEqual([[qty * 10, qty * 10], []])
						})

						test(`${how}: typed again, the second formula kept where its record went, reading ${reads}; nobody told, as in 0.8.0`, async () => {
							const { both, toldBy } = await receivedThenRaced(typing(['C3', '=B2*20']), winner)
							for (const side of [both.a, both.b]) expect(cells(side).C4).toBe('=B3*20')
							expect([shown(both, 'C4'), noticesBy.slice(toldBy)]).toEqual([[qty * 20, qty * 20], []])
						})
					}

					test('her row lower down racing it, basia winning, her formula not touched since: it reads the empty row too; nobody told, as in 0.8.0', async () => {
						const { both, toldBy } = await receivedThenRaced(() => {}, 'basia')
						for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'tag', B1: 'qty', C1: 'price', A2: 'a', B2: '5', A4: 'c', B4: '3', C4: '=B3*10' })
						expect([shown(both, 'C4'), noticesBy.slice(toldBy)]).toEqual([[0, 0], []])
					})

					test("her row at the top racing it, arthur winning: only made bold, kept bold where his undo and her row leave c's price; nobody told, as in 0.8.0", async () => {
						// (Her row at the top takes everything down one: c's price is C4 in her view as she makes it bold.)
						const { both, toldBy } = await receivedThenRaced(await marking('C4', 'bold'), 'arthur', 0)
						for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A2: 'tag', B2: 'qty', C2: 'price', A3: 'a', B3: '5', A4: 'a', B4: '7', A5: 'c', B5: '3', C5: '**=B4*10**' })
						expect([shown(both, 'C5'), noticesBy.slice(toldBy)]).toEqual([[70, 70], []])
					})

					/*
						A formula the change he undoes had rewritten: Arthur deletes b's row, so D1's =B3*2 reads #REF!, and both have
						it. Then at the same moment he undoes the delete, which writes =B3*2 back (`stepInputsBack`), and Basia makes D1
						bold, no change of hers to the rows. Both lines stay, the first is shown, and nobody is told that the other is
						lost: his line first, her bold; hers first, the formula he brought back, so D1 stays `#REF!` on both devices
						though the row is back.
						→ GOTCHA: that is 0.8.0's fault (run on it), back by ruling (coordinator, 2026-12-22) until edits like this are
						  told. Her bold isn't written onto his formula: with three people, that could put it on another record.
					*/
					for (const [clients, kept, shows, hidden, lost] of [
						[[2, 7], '=B3*2', 14, '**=#REF!*2**', 'her bold'],
						[[7, 2], '**=#REF!*2**', { error: '#REF!' }, '=B3*2', 'the formula it brings back']
					] as [[number, number], string, CellValue, string, string][]) {
						test(`D1 made #REF! by a delete, made bold by her as his undo of it reaches her (clients ${clients.join('/')}): ${kept} on both devices, ${lost} is lost as a hidden line and nobody is told, as in 0.8.0`, async () => {
							const { deleteLines } = await import('./structure')
							const { inverseOp } = await import('./line-transform')
							const both = await steppedPair(noteText({ A1: 'tag', B1: 'qty', C1: 'price', D1: '=B3*2', A2: 'a', B2: '5', C2: '2', A3: 'b', B3: '7', C3: '3', A4: 'c', B4: '3', C4: '4' }), clients)
							const from = both.a.session.spreadsheet
							both.a.session.apply((s) => deleteLines(s, 's1', 'row', 2, 1))
							await settle()
							await drain(both)
							// (The premise: the delete left D1 reading #REF!, on both devices.)
							for (const side of [both.a, both.b]) expect(cells(side).D1).toBe('=#REF!*2')
							const op = lineOpBetween(from, both.a.session.spreadsheet)!
							const toldBy = noticesBy.length
							both.a.session.travel((s) => madeBy({ ...from }, s, inverseOp(op)))
							;(await marking('D1', 'bold'))(both.b.session)
							await settle()
							await drainTold(both)
							expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
							for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'tag', B1: 'qty', C1: 'price', D1: kept, A2: 'a', B2: '5', C2: '2', A3: 'b', B3: '7', C3: '3', A4: 'c', B4: '3', C4: '4' })
							expect(linesOf(both.a, 'D1')).toEqual([kept, hidden])
							expect([shown(both, 'D1'), noticesBy.slice(toldBy)]).toEqual([[shows, shows], []])
						})
					}
				})
			})

			test('a sort (not an undo) racing her edit: =B4*C4 moves with its record and reads it there', async () => {
				const { sortRange } = await import('./sort')
				const range = { start: { row: 1, col: 0 }, end: { row: 3, col: 3 } }
				const byQty = (s: Spreadsheet) => sortRange(s, 's1', range, [{ col: 1, descending: false }], false, (row, col) => s.cells.find((c) => c.cell === formatCell({ row, col }))?.input ?? null)
				const both = await steppedPair(noteText({ A1: 'tag', B1: 'qty', C1: 'price', A2: 'a', B2: '5', C2: '2', A3: 'b', B3: '7', C3: '3', A4: 'c', B4: '3', C4: '4' }), [2, 7], true)
				// (By qty, smallest first: c to row 2, a to row 3, b to row 4.)
				const { arthur, basia } = await racedBy(both, () => both.a.session.apply(byQty), typing(['D4', '=B4*C4']))
				for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'tag', B1: 'qty', C1: 'price', A2: 'c', B2: '3', C2: '4', D2: '=B2*C2', A3: 'a', B3: '5', C3: '2', A4: 'b', B4: '7', C4: '3' })
				expect([shown(both, 'D2'), arthur, basia]).toEqual([[12, 12], [], []])
			})

			test('text typed into a row the undo of an insertion deletes goes with the row, said', async () => {
				const { insertLines } = await import('./structure')
				const { both, arthur, basia } = await undoneWhileEditing(prices(), (s) => insertLines(s, 's1', 'row', 2, 1), typing(['A3', 'x']))
				for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'tag', B1: 'qty', C1: 'price', A2: 'a', B2: '5', A3: 'a', B3: '7', A4: 'c', B4: '3' })
				expect([arthur, basia]).toEqual([[], ["Oxidian: The row or column of A3 was deleted elsewhere at the same moment, so your text wasn't saved: x"]])
			})

			test('text typed into a duplicate Remove duplicates deletes goes with it, said', async () => {
				const toldBy = noticesBy.length
				const both = await steppedPair(prices(), [2, 7], true)
				both.a.session.apply(await byTag())
				await settle()
				both.deliver('a', true)
				await settle()
				expect(both.b.view.liveAgreeing).toBe(true)
				both.b.session.type('B3', '8')
				await settle()
				await drainTold(both)
				expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
				for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'tag', B1: 'qty', C1: 'price', A2: 'a', B2: '5', A3: 'c', B3: '3' })
				expect(noticesBy.slice(toldBy)).toEqual([{ who: 'b', message: "Oxidian: The row or column of B3 was deleted elsewhere at the same moment, so your text wasn't saved: 8" }])
			})
			/** `act` run with every new id answering from `value` (`newId` reads `Math.random`): the lower wins a race. */
			function seeded<T>(value: number, act: () => T): T {
				const real = Math.random
				Math.random = () => value
				try {
					return act()
				} finally {
					Math.random = real
				}
			}

			/*
				Nobody present: a formula typed while somebody else sorts, found by the comparisons with 0.8.0 (2026-12-22).
				→ GOTCHA: a known limit, as in 0.8.0 (each case run on it): the formula stands as typed in its cell, and the sort
				  moved the row it read, so it reads another record's cell, on both devices, whichever change wins a race (seeds 4
				  and 89) and without one (seed 908), and nobody is told.
				→ KEY: where it is gone, it is told once, with the text to copy, however often the sort comes (seed 31), and where
				  another cell shows the same formula in its place (the guard).
			*/
			describe('nobody present, a formula typed while somebody else sorts: it stands as typed, or is gone, told', () => {
				/**
				 * @description The sort Basia makes: rows 2 to 4, by column A, Z to A. Their order turns round, row 3 stays.
				 * @param s - the spreadsheet sorted
				 */
				async function zToA() {
					const { sortRange } = await import('./sort')
					const range = { start: { row: 1, col: 0 }, end: { row: 3, col: 3 } }
					return (s: Spreadsheet) => sortRange(s, 's1', range, [{ col: 0, descending: true }], false, (row, col) => s.cells.find((c) => c.cell === formatCell({ row, col }))?.input ?? null)
				}

				/**
				 * @description Nobody present: Arthur types `formula` in `at` and changes rows or columns (`his`), and at the same
				 * moment Basia sorts. Then everything is delivered.
				 * @param winner - whose change wins the race, or null: he changes no rows or columns, so there is none
				 * @param clients - the two devices' client ids
				 * @returns the two people, and what each was told, offered to copy
				 */
				async function typedWhileSorted(text: string, clients: [number, number], at: string, formula: string, winner: 'arthur' | 'basia' | null, his?: (s: Spreadsheet) => Spreadsheet) {
					const both = await steppedPair(text, clients)
					const toldBy = noticesBy.length
					const sorts = await zToA()
					both.a.session.type(at, formula)
					if (his) seeded(winner === 'arthur' ? 0.1 : 0.9, () => both.a.session.apply(his))
					seeded(winner === 'arthur' ? 0.9 : 0.1, () => both.b.session.apply(sorts))
					await settle()
					await drainTold(both)
					expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
					// (The premise: a race, or none.)
					const redone = both.a.ytext.doc!.getArray<{ op: LineOp & { redo?: boolean } }>('live-ops').toArray().filter((entry) => entry.op.redo)
					expect(redone.length).toBe(his ? 1 : 0)
					return { both, told: await offered(toldBy) }
				}

				/** Records a, b and c in rows 2 to 4, b's price (D3) empty; column B holds nothing. */
				const priced = noteText({ A1: 'tag', C1: 'qty', D1: 'price', A2: 'a', C2: '7', A3: 'b', C3: '5', A4: 'c', C4: '2' })

				for (const clients of [[2, 7], [7, 2]] as [number, number][]) {
					const ids = `clients ${clients.join('/')}`

					for (const winner of ['basia', 'arthur'] as const) {
						test(`seed 4, a row: he types =C4*10 and inserts a row below, ${winner} winning the race (${ids}): it stands, reading a's qty, nobody told, as in 0.8.0`, async () => {
							const { insertLines } = await import('./structure')
							const { both, told } = await typedWhileSorted(priced, clients, 'D3', '=C4*10', winner, (s) => insertLines(s, 's1', 'row', 9, 1))
							for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'tag', C1: 'qty', D1: 'price', A2: 'c', C2: '2', A3: 'b', C3: '5', D3: '=C4*10', A4: 'a', C4: '7' })
							expect([shown(both, 'D3'), told]).toEqual([[70, 70], []])
						})
					}

					test(`seed 89, a column: he types =C4*10 and deletes an empty column, her sort winning the race (${ids}): it stands, reading a's qty, nobody told, as in 0.8.0`, async () => {
						const { deleteLines } = await import('./structure')
						const { both, told } = await typedWhileSorted(priced, clients, 'D3', '=C4*10', 'basia', (s) => deleteLines(s, 's1', 'col', 1, 1))
						for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'tag', B1: 'qty', C1: 'price', A2: 'c', B2: '2', A3: 'b', B3: '5', C3: '=B4*10', A4: 'a', B4: '7' })
						expect([shown(both, 'C3'), told]).toEqual([[70, 70], []])
					})

					test(`seed 908: he types =C4*10 over b's price while she sorts, no race (${ids}): it stands, reading a's qty, nobody told, as in 0.8.0`, async () => {
						const { both, told } = await typedWhileSorted(noteText({ A1: 'tag', C1: 'qty', D1: 'price', A2: 'a', C2: '7', A3: 'b', C3: '5', D3: '50', A4: 'c', C4: '2' }), clients, 'D3', '=C4*10', null)
						for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'tag', C1: 'qty', D1: 'price', A2: 'c', C2: '2', A3: 'b', C3: '5', D3: '=C4*10', A4: 'a', C4: '7' })
						expect([shown(both, 'D3'), told]).toEqual([[70, 70], []])
					})
				}

				// (A true loss, a neighbour's formula that says the same coming to stand where his was: he must hear of it.)
				test("guard: his =$B$1*10 typed over by her in the row she moves away, a row that looks the same moving up into its place: told his text wasn't saved", async () => {
					const { moveLines } = await import('./structure')
					const both = await steppedPair(noteText({ A1: 'tag', B1: '3', C3: '=$B$1*10' }), [2, 7])
					const toldBy = noticesBy.length
					both.a.session.type('C2', '=$B$1*10')
					both.b.session.apply((s) => moveLines(s, 's1', 'row', 1, 1, 4))
					both.b.session.type('C5', 'hers')
					await settle()
					await drainTold(both)
					for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'tag', B1: '3', C2: '=$B$1*10', C5: 'hers' })
					expect(await offered(toldBy)).toEqual([{ who: 'a', message: "Oxidian: C5 was changed elsewhere at the same moment, so your text wasn't saved: =$B$1*10", copy: '=$B$1*10' }])
				})

				/**
				 * @description Seed 31, three people, nobody present: at the same moment Basia types `formula` over n2's note (C2),
				 * Carl sorts rows 1 to 6 by column A, Z to A, and Arthur inserts a column at D, his change winning the race with
				 * Carl's. Basia gets the sort twice: as Carl first made it, and as he did it again after Arthur's column.
				 * @param clients - the three devices' client ids
				 * @returns the people, and what Basia was told, offered to copy
				 */
				async function sortedTwice(clients: [number, number, number], formula: string) {
					const { insertLines } = await import('./structure')
					const { sortRange } = await import('./sort')
					const rows = [1, 2, 3, 4, 5, 6].flatMap((n) => [[`A${n}`, `n${n}`], [`B${n}`, String(n)]])
					const group = await steppedGroup(noteText(Object.fromEntries([...rows, ['C2', 'Open'], ['C3', 'Open']])), clients, false)
					const { a, b, c } = group.people
					const toldBy = noticesBy.length
					const range = { start: { row: 0, col: 0 }, end: { row: 5, col: 3 } }
					const valueOf = (s: Spreadsheet) => (row: number, col: number) => s.cells.find((cell) => cell.cell === formatCell({ row, col }))?.input ?? null
					b.session.type('C2', formula)
					await settle()
					seeded(0.9, () => c.session.apply((s) => sortRange(s, 's1', range, [{ col: 0, descending: true }], false, valueOf(s))))
					await settle()
					seeded(0.1, () => a.session.apply((s) => insertLines(s, 's1', 'col', 3, 1)))
					await settle()
					await drainGroup(group)
					acting = null
					// (The premise: Carl's sort was done again, and all three end alike.)
					const redone = b.ytext.doc!.getArray<{ op: LineOp & { redo?: boolean } }>('live-ops').toArray().filter((entry) => entry.op.redo)
					expect(redone.map((entry) => entry.op.kind)).toEqual(['rows'])
					expect([a.ytext.toString(), c.ytext.toString()]).toEqual([b.ytext.toString(), b.ytext.toString()])
					for (const side of [a, b, c]) expect(cells(side)).toMatchObject({ A5: 'n2', B5: '2' })
					return { group, told: (await offered(toldBy)).filter(({ who }) => who === 'b') }
				}

				for (const clients of [[2, 5, 9], [9, 5, 2], [5, 2, 9]] as [number, number, number][]) {
					const ids = `clients ${clients.join('/')}`

					test(`seed 31, three people: her =SUM(B1:B4) as the sort comes a second time (${ids}): gone, and she is told once, with it to copy, as in 0.8.0`, async () => {
						const { group, told } = await sortedTwice(clients, '=SUM(B1:B4)')
						for (const side of Object.values(group.people)) expect(Object.values(cells(side)).filter((input) => input?.startsWith('='))).toEqual([])
						expect(told).toEqual([{ who: 'b', message: "Oxidian: C2 was changed elsewhere at the same moment, so your text wasn't saved: =SUM(B1:B4)", copy: '=SUM(B1:B4)' }])
					})
				}
			})
			/*
				Nobody present: at the same moment Arthur retypes D1 and inserts a row lower down, and Basia changes D1's look,
				and inserts a row lower down too or not. Where their changes to the rows race, the loser's edit ends, and its author
				is told of the text it held, to copy, whether it changed the text or its look (0.8.0's rule).
				→ GOTCHA: where only one of them changed the rows there is no race, and it is as in 0.8.0 (each run on it), a fault
				  back by ruling (coordinator, 2026-12-22) until it is told: both edits' lines stay in the text, the first is shown
				  (whose depends on the devices' client ids), the other is hidden, and nobody is told that one was lost.
				→ KEY: never written together, his text in her look (tried on the way to this release, and taken out). Where a
				  third device changes rows at the same moment, the cell an edit is taken to may be another record's: her look
				  went onto that record's text, or was carried there later on his, unsaid.
			*/
			describe('nobody present, a look and a text given one cell at the same moment: one is lost, told to its author where their changes to the rows race', () => {
				/**
				 * @description Nobody present: D1 reads `=B3*2`. At the same moment Arthur makes `his` in D1 and (unless `hisOp`
				 * is false) inserts a row lower down, and Basia makes `hers` in D1 and, given `winner`, inserts a row lower down too.
				 * @param winner - whose change to the rows wins their race, or null: Basia changes no rows, so there is none
				 * @param clients - the two devices' client ids: whose line comes first in the text depends on them
				 * @param his - what Arthur types in D1, or his change to it
				 * @param hers - Basia's change to D1
				 * @param hisOp - false: Arthur changes no rows, so Basia's row (`winner` 'basia') races nothing
				 * @param others - cells the note holds besides, by address
				 * @returns the two people, and each one's notices, offered to copy
				 */
				async function lookAndText(winner: 'arthur' | 'basia' | null, clients: [number, number], his: string | ((session: SessionStandIn) => void), hers: (session: SessionStandIn) => void, hisOp = true, others: Record<string, string> = {}) {
					const { insertLines } = await import('./structure')
					const both = await steppedPair(noteText({ A1: 'tag', B1: 'qty', D1: '=B3*2', A2: 'a', B2: '5', A3: 'b', B3: '7', ...others }), clients)
					const toldBy = noticesBy.length
					const [arthurId, basiaId] = winner === 'basia' ? [0.9, 0.1] : [0.1, 0.9]
					if (typeof his === 'string') both.a.session.type('D1', his)
					else his(both.a.session)
					if (hisOp) seeded(arthurId, () => both.a.session.apply((s) => insertLines(s, 's1', 'row', 9, 1)))
					hers(both.b.session)
					if (winner) seeded(basiaId, () => both.b.session.apply((s) => insertLines(s, 's1', 'row', 10, 1)))
					await settle()
					await drainTold(both)
					expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
					// (The premise, where there is a race: it was had, and only the loser's change was done again.)
					const redone = both.a.ytext.doc!.getArray<{ op: LineOp & { redo?: boolean } }>('live-ops').toArray().filter((entry) => entry.op.redo)
					expect(redone.length).toBe(winner && hisOp ? 1 : 0)
					return { both, told: await offered(toldBy) }
				}

				for (const winner of ['arthur', 'basia'] as const) {
					for (const clients of [[2, 7], [7, 2]] as [number, number][]) {
						const race = `${winner} winning the race`
						const [kept, value, loser] = winner === 'basia' ? ['**=B3*2**', 14, 'he is told his text'] : ['=B2*2', 10, 'she is told the text she made bold']
						test(`he retypes it, she makes it bold, ${race} (clients ${clients.join('/')}): ${kept} on both devices, ${loser} was not kept`, async () => {
							const { both, told } = await lookAndText(winner, clients, '=B2*2', await marking('D1', 'bold'))
							for (const side of [both.a, both.b]) expect(cells(side).D1).toBe(kept)
							expect(shown(both, 'D1')).toEqual([value, value])
							expect(told).toEqual([
								winner === 'basia'
									? { who: 'a', message: "Oxidian: D1 was changed elsewhere at the same moment, so your text wasn't saved: =B2*2", copy: '=B2*2' }
									: { who: 'b', message: "Oxidian: D1 was changed elsewhere at the same moment, so your text wasn't saved: **=B3*2**", copy: '**=B3*2**' }
							])
						})
					}
				}

				// (No race: 0.8.0's fault, see the GOTCHA above. The change that is lost stays as a second, hidden line.)
				for (const [clients, kept, value, hidden, lost] of [[[2, 7], '=B2*2', 10, '**=B3*2**', 'her bold'], [[7, 2], '**=B3*2**', 14, '=B2*2', 'his text']] as [[number, number], string, number, string, string][]) {
					test(`he retypes it, she makes it bold, no race (she changes no rows; clients ${clients.join('/')}): ${kept} on both devices, ${lost} is lost and nobody is told, as in 0.8.0`, async () => {
						const { both, told } = await lookAndText(null, clients, '=B2*2', await marking('D1', 'bold'))
						for (const side of [both.a, both.b]) expect(cells(side).D1).toBe(kept)
						expect(shown(both, 'D1')).toEqual([value, value])
						expect(linesOf(both.a, 'D1')).toEqual([kept, hidden])
						expect(told).toEqual([])
					})
				}

				test('he retypes it, she retypes it and makes it bold, no race: his kept, hers is lost as a hidden line and nobody is told, as in 0.8.0', async () => {
					const { both, told } = await lookAndText(null, [2, 7], '=B2*2', typing(['D1', '**=B3*3**']))
					for (const side of [both.a, both.b]) expect(cells(side).D1).toBe('=B2*2')
					expect(linesOf(both.a, 'D1')).toEqual(['=B2*2', '**=B3*3**'])
					expect(told).toEqual([])
				})

				test('he retypes it and makes it italic, she makes it bold, no race: his kept, her bold is lost as a hidden line and nobody is told, as in 0.8.0', async () => {
					const { both, told } = await lookAndText(null, [2, 7], '*=B2*2*', await marking('D1', 'bold'))
					for (const side of [both.a, both.b]) expect(cells(side).D1).toBe('*=B2*2*')
					expect(linesOf(both.a, 'D1')).toEqual(['*=B2*2*', '**=B3*2**'])
					expect(told).toEqual([])
				})

				// (His bold is on her text, so nothing of his was lost, and he is told his text wasn't saved, and offered the
				// formula she had just replaced: 0.8.0's rule (run on it), which goes by the edit having ended.)
				const boldEnded = [{ who: 'a', message: "Oxidian: D1 was changed elsewhere at the same moment, so your text wasn't saved: **=B3*2**", copy: '**=B3*2**' }]
				for (const clients of [[2, 7], [7, 2]] as [number, number][]) {
					test(`he makes it bold, she retypes it and makes it bold, her row winning the race (clients ${clients.join('/')}): **=B3*3** on both devices, his bold on it, he is told, as in 0.8.0`, async () => {
						const { both, told } = await lookAndText('basia', clients, await marking('D1', 'bold'), typing(['D1', '**=B3*3**']))
						for (const side of [both.a, both.b]) expect(cells(side).D1).toBe('**=B3*3**')
						expect(told).toEqual(boldEnded)
					})
				}

				// (Her row alone is no race: 0.8.0's fault, see the GOTCHA above. With his line first, her text is lost, unsaid.)
				for (const { others, where } of [{ others: {}, where: '' }, { others: { D2: '**=B3*3**' }, where: ' as D2 shows it' }]) {
					for (const [clients, kept, hidden, lost] of [[[2, 7], '**=B3*2**', '**=B3*3**', 'her text is lost'], [[7, 2], '**=B3*3**', '**=B3*2**', 'his bold is on it']] as [[number, number], string, string, string][]) {
						test(`he makes it bold, she retypes it and makes it bold${where}, her row alone (clients ${clients.join('/')}): ${kept} on both devices, ${lost}, nobody told, as in 0.8.0`, async () => {
							const { both, told } = await lookAndText('basia', clients, await marking('D1', 'bold'), typing(['D1', '**=B3*3**']), false, others)
							for (const side of [both.a, both.b]) expect(cells(side)).toMatchObject({ D1: kept, ...others })
							expect(linesOf(both.a, 'D1')).toEqual([kept, hidden])
							expect(told).toEqual([])
						})
					}
				}

				// (What she made says what another cell says: the same.)
				for (const clients of [[2, 7], [7, 2]] as [number, number][]) {
					test(`he makes it bold, she retypes it and makes it bold as D2 shows it, her row winning the race (clients ${clients.join('/')}): **=B3*3** on both devices, his bold on it, he is told, as in 0.8.0`, async () => {
						const { both, told } = await lookAndText('basia', clients, await marking('D1', 'bold'), typing(['D1', '**=B3*3**']), true, { D2: '**=B3*3**' })
						for (const side of [both.a, both.b]) expect([cells(side).D1, cells(side).D2]).toEqual(['**=B3*3**', '**=B3*3**'])
						expect(told).toEqual(boldEnded)
					})
				}
			})
			/*
				Nobody present, so nothing is agreed first: Arthur undoes Remove duplicates while Basia inserts a row lower down
				and edits c's row, neither having the other's. The two changes to the rows race (`own-changes.ts`), the lower id
				winning; the loser takes its own out and does it again after the winner's (`#yieldRun`, `#doAgain`). Whichever
				wins, her edit ends as when agreed: moved with its record, or gone with its row, told.
				→ GOTCHA: a known loss of this release, the same as in 0.8.0 (each case run on it): where Basia wins, Arthur's
				  undo is done again from its op alone, and the duplicate it brought back is gone, unsaid (`duplicate`). To be
				  cured with `fix/sheets-put-back-raced`.
			*/
			describe('nobody present, so the two changes race: as when agreed, whichever wins, but for the duplicate', () => {
				/** The duplicate Arthur's undo brought back, in row 3: there where his undo won, gone where it lost. */
				const duplicate = (winner: 'arthur' | 'basia') => (winner === 'arthur' ? { A3: 'a', B3: '7' } : {})

				/**
				 * @description Nobody present: Arthur removes duplicates by tag, and both have it. Then at the same moment, neither
				 * having the other's, Arthur undoes it and Basia inserts a row lower down and makes `edit`; `winner`'s change gets
				 * the lower id. Then everything is delivered.
				 * @param winner - whose change to the rows wins the race
				 * @param edit - Basia's edit, after her insertion
				 * @returns the two people, and what each was told, offered to copy
				 */
				async function racing(winner: 'arthur' | 'basia', edit: (session: SessionStandIn) => void, text = prices()) {
					const { inverseOp } = await import('./line-transform')
					const { insertLines } = await import('./structure')
					const both = await steppedPair(text, [2, 7])
					const start = both.a.session.spreadsheet
					both.a.session.apply(await byTag())
					await settle()
					await drain(both)
					const removal = lineOpBetween(start, both.a.session.spreadsheet)!
					const toldBy = noticesBy.length
					const [arthurId, basiaId] = winner === 'arthur' ? [0.1, 0.9] : [0.9, 0.1]
					seeded(arthurId, () => both.a.session.travel((s) => madeBy({ ...start }, s, inverseOp(removal))))
					seeded(basiaId, () => both.b.session.apply((s) => insertLines(s, 's1', 'row', 9, 1)))
					edit(both.b.session)
					await settle()
					await drainTold(both)
					// (Premise: the race was had and decided as asked: the loser's change done again, marked so.)
					const redone = both.a.ytext.doc!.getArray<{ op: { redo?: boolean; kind?: string } }>('live-ops').toArray().filter((entry) => entry.op.redo)
					expect(redone.map((entry) => entry.op.kind)).toEqual([winner === 'arthur' ? 'lines' : 'rows'])
					expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
					return { both, told: await offered(toldBy) }
				}

				/*
					Review 2's 🟢, three people: Arthur inserts a row at the top and Carl deletes row 3 at the same moment, their
					changes racing, while Basia makes name5's B bold; the updates go round in the order below, one of review 2's
					probe's (its order 1). Her device misjudges where her record went (three devices: the module GOTCHA in
					`own-changes.ts`): the cell her edit lands on is name6's. Her edit ends there, said, also where that was bold
					already, and it never goes onto another record's text.
				*/
				/**
				 * @description The race above, from `values` in column B (name1 to name6 in A): everything delivered, in that
				 * order, then the rest.
				 * @param values - B1 to B6, B5 plain (`v5`, the one she makes bold)
				 * @returns the three people and what each was told
				 */
				async function lookRaced(values: readonly string[]) {
					const { insertLines, deleteLines } = await import('./structure')
					const group = await steppedGroup(noteText(Object.fromEntries(values.flatMap((value, i) => [[`A${i + 1}`, `name${i + 1}`], [`B${i + 1}`, value]]))), [2, 5, 9], false)
					const { a, b, c } = group.people as Record<'a' | 'b' | 'c', Person>
					const toldBy = noticesBy.length
					seeded(0.2578987693414092, () => a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1)))
					const bold = await marking('B5', 'bold')
					bold(b.session)
					seeded(0.18510598200373352, () => c.session.apply((s) => deleteLines(s, 's1', 'row', 2, 1)))
					await settle()
					const order = ['c → server (all)', 'server → a (all)', 'a → server', 'server → c (all)', 'b → server', 'server → b (all)', 'a → server', 'server → b', 'server → a', 'b → server (all)', 'server → a (all)', 'server → c', 'server → c (all)']
					for (const step of order) {
						const label = step.replace(' (all)', '')
						group.hops().find((one) => one.label === label)!.run(step.endsWith(' (all)'))
						await settle()
					}
					await drainGroup(group)
					// (Premise: all three agree, so what each shows is what all do.)
					expect(new Set([a, b, c].map((one) => one.ytext.toString())).size).toBe(1)
					return { people: [a, b, c], told: noticesBy.slice(toldBy) }
				}

				test("three people, two changes to the rows racing as she makes a cell bold: her bold never goes silently onto another record's text", async () => {
					const { people, told } = await lookRaced(['v1', 'v2', 'v3', 'v4', 'v5', 'v6'])
					for (const one of people) expect(byRecord(one)).toEqual({ name1: { B: 'v1' }, name2: { B: 'v2' }, name4: { B: 'v4' }, name5: { B: 'v5' }, name6: { B: 'v6' } })
					// (Her bold is lost to the misjudged race, the GOTCHA's: what is pinned is that it is said, and that no other
					// record has it. As in 0.8.0 the cell named is the one her edit was taken to, name6's: her record's is B5.)
					expect(told).toEqual([{ who: 'b', message: "Oxidian: B6 was changed elsewhere at the same moment, so your text wasn't saved: **v5**" }])
				})

				test("three people, two changes to the rows racing as she makes a cell bold: another record's text already bold isn't taken for hers", async () => {
					const { people, told } = await lookRaced(['**v1**', '**v2**', '**v3**', '**v4**', 'v5', '**v6**'])
					for (const one of people) expect(byRecord(one)).toEqual({ name1: { B: '**v1**' }, name2: { B: '**v2**' }, name4: { B: '**v4**' }, name5: { B: 'v5' }, name6: { B: '**v6**' } })
					// (Her bold is lost to the misjudged race, the GOTCHA's: what is pinned is that it is said, and that no other
					// record has it. As in 0.8.0 the cell named is the one her edit was taken to, name6's: her record's is B5.)
					expect(told).toEqual([{ who: 'b', message: "Oxidian: B6 was changed elsewhere at the same moment, so your text wasn't saved: **v5**" }])
				})

				// (Every other race here has the winner insert lower down, which moves nothing ours made: these have the winner's
				// change move what ours made, and ours lose as a run of two, so what grades the move is a test.)
				test("basia wins with a row at the top: Arthur's undo, done again after it, takes c's price from before the command where it made it: =B4*10, reading the duplicate's row, now empty: 0", async () => {
					const { inverseOp } = await import('./line-transform')
					const { insertLines } = await import('./structure')
					// (c's price read the second a's qty; Remove duplicates shifted it to =B2*10 with c's row, as copied.)
					const both = await steppedPair(prices({ C4: '=B3*10' }), [2, 7])
					const start = both.a.session.spreadsheet
					both.a.session.apply(await byTag())
					await settle()
					await drain(both)
					const removal = lineOpBetween(start, both.a.session.spreadsheet)!
					const toldBy = noticesBy.length
					seeded(0.9, () => both.a.session.travel((s) => madeBy({ ...start }, s, inverseOp(removal))))
					seeded(0.1, () => both.b.session.apply((s) => insertLines(s, 's1', 'row', 0, 1)))
					await settle()
					await drainTold(both)
					// (Premise: his undo lost, and was done again after her row.)
					const redone = both.a.ytext.doc!.getArray<{ op: { redo?: boolean; kind?: string } }>('live-ops').toArray().filter((entry) => entry.op.redo)
					expect(redone.map((entry) => entry.op.kind)).toEqual(['rows'])
					expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
					for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A2: 'tag', B2: 'qty', C2: 'price', A3: 'a', B3: '5', A5: 'c', B5: '3', C5: '=B4*10' })
					expect([shown(both, 'C5'), noticesBy.slice(toldBy)]).toEqual([[0, 0], []])
				})

				test.each([
					{ what: 'a row', axis: 'row', at: 2, left: { A1: 'tag', B1: 'qty', C1: 'price', A2: 'a', B2: '5', A4: 'c', B4: '3' } },
					{ what: 'a column', axis: 'col', at: 1, left: { A1: 'tag', C1: 'price', A2: 'a', A3: 'a', A4: 'c' } }
				] as const)("basia wins over Arthur's undo of deleting $what: what it brought back is gone, unsaid, its place empty (a known loss of this release, as in 0.8.0)", async ({ axis, at, left }) => {
					const { inverseOp } = await import('./line-transform')
					const { deleteLines, insertLines } = await import('./structure')
					const both = await steppedPair(prices(), [2, 7])
					const start = both.a.session.spreadsheet
					both.a.session.apply((s) => deleteLines(s, 's1', axis, at, 1))
					await settle()
					await drain(both)
					const deletion = lineOpBetween(start, both.a.session.spreadsheet)!
					const toldBy = noticesBy.length
					seeded(0.9, () => both.a.session.travel((s) => madeBy({ ...start }, s, inverseOp(deletion))))
					seeded(0.1, () => both.b.session.apply((s) => insertLines(s, 's1', 'row', 9, 1)))
					await settle()
					await drainTold(both)
					// (Premise: his undo lost, and was done again after her row.)
					const redone = both.a.ytext.doc!.getArray<{ op: { redo?: boolean; kind?: string } }>('live-ops').toArray().filter((entry) => entry.op.redo)
					expect(redone.map((entry) => entry.op.kind)).toEqual(['lines'])
					expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
					for (const side of [both.a, both.b]) expect(cells(side)).toEqual(left)
					expect(noticesBy.slice(toldBy)).toEqual([])
				})

				test("basia wins over Arthur's undo and his sort by qty, done again as two: her =B2*10 goes with c through both, and the duplicate his undo brought back is gone; nobody told, as in 0.8.0", async () => {
					const { inverseOp } = await import('./line-transform')
					const { insertLines } = await import('./structure')
					const { sortRange } = await import('./sort')
					const range = { start: { row: 1, col: 0 }, end: { row: 3, col: 2 } }
					const byQty = (s: Spreadsheet) => sortRange(s, 's1', range, [{ col: 1, descending: false }], false, (row, col) => s.cells.find((c) => c.cell === formatCell({ row, col }))?.input ?? null)
					const both = await steppedPair(prices(), [2, 7])
					const start = both.a.session.spreadsheet
					both.a.session.apply(await byTag())
					await settle()
					await drain(both)
					const removal = lineOpBetween(start, both.a.session.spreadsheet)!
					const toldBy = noticesBy.length
					seeded(0.8, () => both.a.session.travel((s) => madeBy({ ...start }, s, inverseOp(removal))))
					seeded(0.9, () => both.a.session.apply(byQty))
					seeded(0.1, () => both.b.session.apply((s) => insertLines(s, 's1', 'row', 9, 1)))
					both.b.session.type('C3', '=B2*10')
					await settle()
					await drainTold(both)
					// (Premise: both of his lost, and were done again after hers.)
					const redone = both.a.ytext.doc!.getArray<{ op: { redo?: boolean; kind?: string } }>('live-ops').toArray().filter((entry) => entry.op.redo)
					expect(redone.map((entry) => entry.op.kind)).toEqual(['rows', 'rows'])
					expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
					// (Down a row with the undo, up two with the sort: a formula reading the row above its own reads the header.)
					for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'tag', B1: 'qty', C1: 'price', A2: 'c', B2: '3', C2: '=B1*10', A3: 'a', B3: '5' })
					expect(noticesBy.slice(toldBy)).toEqual([])
				})

				for (const winner of ['arthur', 'basia'] as const) {
					describe(`${winner} wins`, () => {
						test("=B2*10 typed in c's price, reading a's qty, goes with c shifted as when copied; nobody told, as in 0.8.0", async () => {
							const { both, told } = await racing(winner, typing(['C3', '=B2*10']))
							for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'tag', B1: 'qty', C1: 'price', A2: 'a', B2: '5', ...duplicate(winner), A4: 'c', B4: '3', C4: '=B3*10' })
							// (Ten times the duplicate's qty, or the empty row it was in.)
							const price = winner === 'arthur' ? 70 : 0
							expect([shown(both, 'C4'), told]).toEqual([[price, price], []])
						})

						test('text typed into the row the undo fills goes, and Basia alone is told, with the text to copy, as in 0.8.0', async () => {
							const { both, told } = await racing(winner, typing(['A4', 'd'], ['B4', '**4**']))
							for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'tag', B1: 'qty', C1: 'price', A2: 'a', B2: '5', ...duplicate(winner), A4: 'c', B4: '3' })
							expect(told).toEqual([
								{ who: 'b', message: "Oxidian: The row or column of A4 was deleted elsewhere at the same moment, so your text wasn't saved: d", copy: 'd' },
								{ who: 'b', message: "Oxidian: The row or column of B4 was deleted elsewhere at the same moment, so your text wasn't saved: **4**", copy: '**4**' }
							])
						})

						for (const [mark, marked] of [['bold', '**=B2*10**'], ['italic', '*=B2*10*']] as const) {
							test(`a formula from before Remove duplicates, only made ${mark} (its Ctrl/Cmd key), moves as the undo moves it: as first typed, nobody told`, async () => {
								// (c's price read the second a's qty: Remove duplicates shifted it to =B2*10 with c's row, as copied.)
								const { both, told } = await racing(winner, await marking('C3', mark), prices({ C4: '=B3*10' }))
								for (const side of [both.a, both.b]) expect(cells(side).C4).toBe(marked.replace('B2', 'B3'))
								// (Ten times the duplicate's qty.)
								const price = winner === 'arthur' ? 70 : 0
								expect([shown(both, 'C4'), told]).toEqual([[price, price], []])
							})
						}
					})
				}
			})

			/*
				A notice of the view's saying text typed here wasn't saved offers that text on its Copy button, whole and as
				typed (`OwnNotice.copy`, `sheetNotice`), through both ways the view tells of an own edit (`place`, `lostOwn`);
				one that loses no text offers nothing.
			*/
			describe('what a notice says wasn’t saved, offered to copy whole', () => {
				/** About 500 characters over two lines, as a long note typed into a cell. */
				const long = `${'a long first line, '.repeat(13)}\n${'and a second one after the break, '.repeat(8)}`

				test('text typed into a duplicate Remove duplicates deletes: offered whole (about 500 characters, a line break in it)', async () => {
					const toldBy = noticesBy.length
					const both = await steppedPair(prices(), [2, 7], true)
					both.a.session.apply(await byTag())
					await settle()
					both.deliver('a', true)
					await settle()
					both.b.session.type('B3', long)
					await settle()
					await drainTold(both)
					// (The premise: long, and over a line break.)
					expect([long.length > 490, long.includes('\n')]).toEqual([true, true])
					expect(await offered(toldBy)).toEqual([{ who: 'b', message: `Oxidian: The row or column of B3 was deleted elsewhere at the same moment, so your text wasn't saved: ${long}`, copy: long }])
				})

				test("one typed while another's value for the cell came in, written over hers: offered whole (`lostOwn`)", async () => {
					const toldBy = noticesBy.length
					const both = await steppedPair(records(true), [10, 5])
					both.b.session.type('C2', long)
					await settle()
					both.a.session.type('C2', 'arthur')
					both.deliver('b', true)
					await settle()
					await drainTold(both)
					expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
					expect(await offered(toldBy)).toEqual([{ who: 'b', message: `Oxidian: C2 was changed elsewhere at the same moment, so your text wasn't saved: ${long}`, copy: long }])
				})
			})
		})

		// (The session refuses an undo or redo once agreed when it would take away a value that arrived meanwhile, and says so
		// itself (`SheetSession.#travel`, `takenAwayNotice`): the view adds nothing, least of all a race that wasn't.)
		test('an undo held back and agreed, as asked, but not made by the session: only the session says why', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			const why = "your undo wasn't made: it would take away a value that is in this cell now: d at Sheet 1!A4."
			both.b.session.refuseAgreedTravel = why
			both.b.session.travel((s) => insertLines(s, 's1', 'row', 3, 1))
			await settle()
			await drain(both)
			expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
			expect(Object.keys(byRecord(both.b))).toEqual(['name1', 'name2', 'name3', 'name4', 'name5', 'name6'])
			expect(notices.slice(told)).toEqual([`Oxidian: ${why}`])
		})

		test("answered while its own waited, and its author gone: it still holds for that change rather than going first", async () => {
			const { insertLines } = await import('./structure')
			const both = await steppedPair(records(true), [2, 7], true)
			// Basia (7) asks to insert a column, Arthur (2) a row: his goes first, and she answers it and holds.
			both.b.session.apply((s) => insertLines(s, 's1', 'col', 1, 1))
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			// He goes away: she waits for his answer no more, but his change may still come, and goes first.
			both.awareness[0].setLocalState(null)
			await settle()
			both.a.session.type('D1', 'sent before he went')
			await settle()
			both.deliver('a', true)
			await settle()
			expect(cells(both.b).B1).toBe('v1')
			expect(both.b.view.liveAgreeing).toBe(true)
			// (Let go: no timer of theirs runs into the next test.)
			for (const side of [both.a, both.b]) side.view.liveAttach(null)
		})

		/**
		 * `who` drops out once let go: its link, and its awareness. Called after its last updates were delivered, the
		 * order `ViewBindings.unbind` keeps: the note's close sends them before the device's awareness changes, on one
		 * socket. (This harness hands awareness over at once, so the caller waits for the delivery.)
		 */
		const gone = (who: Awaited<ReturnType<typeof steppedPair>>['a'], awareness: InstanceType<typeof Awareness>) => {
			who.view.liveAttach(null)
			awareness.setLocalState(null)
		}

		test('closed while holding: it takes in the change first, carrying what was typed meanwhile to where its record went, then lets go', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			// He has her answer, and makes his change; it is on its way to her as she types in name2's row (C2, for her)
			// and closes the spreadsheet.
			both.deliver('b', true)
			await settle()
			both.b.session.type('C2', 'typed while holding')
			await settle()
			const closed = closePane(both.b)
			await settle()
			expect(both.b.view.liveSettling()).not.toBeNull()
			// (On disk already: Obsidian quitting right after a pane closed saves it no more.)
			expect(both.b.vault.disk('Budget')).toContain('typed while holding')
			both.deliver('a', true)
			await closed
			both.deliver('b', true)
			await settle()
			gone(both.b, both.awareness[1])
			await settle()
			expect(byRecord(both.a).name2).toEqual({ B: 'v2', C: 'typed while holding' })
			expect(byRecord(both.a).name1).toEqual({ B: 'v1' })
			expect(both.a.view.liveAgreeing).toBe(false)
			expect(notices.slice(told)).toEqual([])
			both.a.view.liveAttach(null)
		})

		test('holding for a change of rows, the note’s properties and what was typed wait for it', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			both.b.session.type('C2', 'typed while holding')
			await settle()
			expect(both.b.view.liveWithholds()).toBe(true)
			for (const property of ['tag: one\n', 'tag: other\n']) {
				both.b.vault.outside('Budget', both.b.vault.disk('Budget').replace(/---\n[^]*?oxidian-sheet: true/, `---\n${property}oxidian-sheet: true`))
				await Bun.sleep(5)
				await settle()
				expect(both.b.ytext.toString()).toStartWith('---\noxidian-sheet: true\n---\n')
				expect(both.b.ytext.toString()).not.toContain('typed while holding')
				expect(both.b.view.liveWithholds()).toBe(true)
			}
			await drain(both)
			for (const one of [both.a, both.b]) {
				expect(one.ytext.toString()).toStartWith('---\noxidian-sheet: true\ntag: other\n---\n')
				expect(byRecord(one).name2).toEqual({ B: 'v2', C: 'typed while holding' })
				expect(byRecord(one).name1).toEqual({ B: 'v1' })
			}
			expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
			expect(notices.slice(told)).toEqual([])
			both.a.view.liveAttach(null)
			both.b.view.liveAttach(null)
		})

		test('it says that the file changed until it has read it', async () => {
			const both = await steppedPair(records(true), [2, 7], true)
			const { view, vault } = both.a
			expect(view.liveUnread()).toBe(false)
			vault.holdReads()
			vault.outside('Budget', vault.disk('Budget').replace('oxidian-sheet: true', 'tag: one\noxidian-sheet: true'))
			expect(view.liveUnread()).toBe(true)
			await vault.releaseReads()
			await settle()
			expect(view.liveUnread()).toBe(false)

			// (Where reading it fails, until it was read after all.)
			const said = spyOn(console, 'error').mockImplementation(() => {})
			const files = (view as unknown as { app: { vault: { read: unknown } } }).app.vault
			const read = files.read
			files.read = async () => Promise.reject(new Error('put in by a test'))
			vault.outside('Budget', vault.disk('Budget').replace('tag: one', 'tag: two'))
			await settle()
			expect(view.liveUnread()).toBe(true)
			files.read = read
			vault.outside('Budget', vault.disk('Budget').replace('tag: two', 'tag: three'))
			await settle()
			expect(view.liveUnread()).toBe(false)
			said.mockRestore()
			both.a.view.liveAttach(null)
			both.b.view.liveAttach(null)
		})

		/** Whether `closing` settled within a second (a pane that waits on never does). */
		const letGoSoon = (closing: Promise<void>) => Promise.race([closing.then(() => 'let go'), Bun.sleep(1000).then(() => 'still waiting')])

		test(
			'closed while holding, the change never coming: once its wait ran out it sends what was typed, as before, and lets go',
			async () => {
				const { insertLines } = await import('./structure')
				const both = await steppedPair(records(true), [2, 7], true)
				both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
				await settle()
				both.deliver('a', true)
				await settle()
				both.b.session.type('C2', 'typed while holding')
				await settle()
				const closed = closePane(both.b)
				// (Its wait runs from the send that carried her answer, a moment before.)
				await Bun.sleep(holdWait - 2500)
				expect(both.b.view.liveSettling()).not.toBeNull()
				expect(await letGoSoon(closed)).toBe('still waiting')
				await Bun.sleep(1000)
				expect(await letGoSoon(closed)).toBe('let go')
				expect(both.b.ytext.toString()).toContain('typed while holding')
				gone(both.b, both.awareness[1])
				both.a.view.liveAttach(null)
			},
			holdWait + 5000
		)

		test('a cell begun while it waited (a pane switching still shows the sheet) is kept: committed once the wait is over', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			// (A row added below the last record: the cell she types in stays where it is.)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 6, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			both.deliver('b', true)
			await settle()
			const closed = closePane(both.b)
			await settle()
			both.b.session.typing = { cell: 'C2', text: 'begun while it waited' }
			both.deliver('a', true)
			await closed
			both.deliver('b', true)
			await settle()
			gone(both.b, both.awareness[1])
			await settle()
			expect(byRecord(both.a).name2).toEqual({ B: 'v2', C: 'begun while it waited' })
			expect(notices.slice(told)).toEqual([])
			both.a.view.liveAttach(null)
		})

		test('let go twice while holding (closed while it switched): both wait for the same change, and both go on once it came', async () => {
			const { insertLines } = await import('./structure')
			const both = await steppedPair(records(true), [2, 7], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			both.deliver('b', true)
			await settle()
			const first = both.b.view.onClose()
			// (The second once the first's save is done, and it waits: both must wait for the same.)
			await settle()
			const second = closePane(both.b)
			await settle()
			both.deliver('a', true)
			expect(await letGoSoon(first)).toBe('let go')
			expect(await letGoSoon(second)).toBe('let go')
			gone(both.b, both.awareness[1])
			both.a.view.liveAttach(null)
		})

		test(
			"closed while holding, a third one's change asked meanwhile is not answered, so nothing starts the wait again: let go once its hold gave up",
			async () => {
				const { insertLines } = await import('./structure')
				const told = notices.length
				const group = await steppedGroup(records(true), [2, 5, 9], true)
				const hop = (label: string) => group.hops().find((one) => one.label === label)!.run(true)
				const { a, b, c } = group.people as Record<'a' | 'b' | 'c', (typeof group.people)['a']>
				// Arthur asks; Basia answers, and closes. Carl, who hasn't his intent yet, asks too, and it reaches her later.
				a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
				await settle()
				hop('a → server')
				hop('server → b')
				await settle()
				const closed = closePane(b)
				c.session.apply((s) => insertLines(s, 's1', 'col', 1, 1))
				await settle()
				hop('c → server')
				await Bun.sleep(holdWait / 2)
				hop('server → b')
				await settle()
				expect(b.view.liveSettling()).not.toBeNull()
				await Bun.sleep(holdWait / 2 + 300)
				expect(await letGoSoon(closed)).toBe('let go')
				gone(b, group.awareness[1])
				// His change and Carl's: each made, or refused with a notice; the two who stayed agree.
				for (let i = 0; i < 20 && group.hops().length; i++) for (const one of group.hops()) one.run(true)
				await Bun.sleep(intentWait + 200)
				for (let i = 0; i < 20 && group.hops().length; i++) for (const one of group.hops()) one.run(true)
				await settle()
				expect(a.ytext.toString()).toBe(c.ytext.toString())
				for (const one of [a, c]) expect(one.view.liveAgreeing).toBe(false)
				// Each record whole, beside its values, and each change made or refused with a notice.
				expect(byRecord(a)).toEqual(byRecord(c))
				expect(Object.keys(byRecord(a)).sort()).toEqual(['name1', 'name2', 'name3', 'name4', 'name5', 'name6'])
				for (const n of [1, 2, 3, 4, 5, 6]) expect(byRecord(a)[`name${n}`].B).toBe(`v${n}`)
				const refused = notices.slice(told).filter((notice) => /wasn't made/.test(notice)).length
				expect(a.session.structural + c.session.structural + refused).toBe(2)
				for (const one of [a, c]) one.view.liveAttach(null)
			},
			holdWait + 5000
		)

		test("closed while holding what arrived for a race's answer (nobody else present): it waits for that answer too, and what it typed meanwhile is sent", async () => {
			const { insertLines } = await import('./structure')
			const both = await idsInOrder('first wins', () => steppedPair(records(true), [2, 7]))
			// Both insert a row at the same moment; his change wins, and he holds hers until her answer.
			// (Change ids drawn in order: his is the lower, and wins.)
			await idsInOrder('first wins', async () => {
				both.a.session.apply((s) => insertLines(s, 's1', 'row', 4, 1))
				both.b.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			})
			await settle()
			both.deliver('b', true)
			await settle()
			expect(both.a.view.liveHeld()).toBe(true)
			both.a.session.type('C2', 'typed while held')
			await settle()
			const closed = closePane(both.a)
			await settle()
			expect(both.a.view.liveSettling()).not.toBeNull()
			both.deliver('a', true)
			await settle()
			both.deliver('b', true)
			await closed
			await drain(both)
			expect(byRecord(both.b).name2).toEqual({ B: 'v2', C: 'typed while held' })
			both.b.view.liveAttach(null)
		})

		test("closed while holding for a race's answer that never comes: let go once that hold gave up (3 s), not only at the wait's end", async () => {
			const { insertLines } = await import('./structure')
			const both = await idsInOrder('first wins', () => steppedPair(records(true), [2, 7]))
			// (Change ids drawn in order: his is the lower, and wins.)
			await idsInOrder('first wins', async () => {
				both.a.session.apply((s) => insertLines(s, 's1', 'row', 4, 1))
				both.b.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			})
			await settle()
			both.deliver('b', true)
			await settle()
			const closed = closePane(both.a)
			await settle()
			expect(both.a.view.liveSettling()).not.toBeNull()
			// (The view holds a race's answer for 3 s: `maxAnswerWait`.)
			await Bun.sleep(3200)
			expect(await letGoSoon(closed)).toBe('let go')
			both.b.view.liveAttach(null)
		}, 10_000)

		test('renamed while its pane closes, waiting (sync applying a rename from elsewhere): it still takes in the change, and lets go', async () => {
			const { insertLines } = await import('./structure')
			const both = await steppedPair(records(true), [2, 7], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			both.deliver('b', true)
			await settle()
			both.b.session.type('C2', 'typed while holding')
			await settle()
			const closed = closePane(both.b)
			await settle()
			renamed(both.b, 'Costs')
			both.deliver('a', true)
			expect(await letGoSoon(closed)).toBe('let go')
			both.deliver('b', true)
			await settle()
			gone(both.b, both.awareness[1])
			await settle()
			expect(byRecord(both.a).name2).toEqual({ B: 'v2', C: 'typed while holding' })
			both.a.view.liveAttach(null)
		})

		test("saved while holding (Obsidian quitting saves the view and unbinds nothing): the cells typed are remembered, and a later run's opening names them", async () => {
			const { insertLines } = await import('./structure')
			const both = await steppedPair(records(true), [2, 7], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			both.b.session.type('C2', 'typed while holding')
			await both.b.view.save()
			const saves = () => (both.b.vault.app.loadLocalStorage('oxidian-sheet-held') as Record<string, { run: string; name: string; cells: string[] }> | null) ?? {}
			const held = saves().f1
			expect([held.name, held.cells]).toEqual(['Budget', ['Sheet 1!C2']])
			// The hold ends here (his change came): forgotten, the note saved as agreed from now.
			both.deliver('b', true)
			await settle()
			both.deliver('a', true)
			await settle()
			expect(both.b.view.liveAgreeing).toBe(false)
			expect(saves()).toEqual({})
			// The plugin's start: one saved in this run isn't told (another pane may be holding still); one of an earlier
			// run is, named, and forgotten.
			const told = notices.length
			const app = both.b.vault.app
			app.saveLocalStorage('oxidian-sheet-held', { f1: held })
			tellHeldSaves(app)
			expect(notices.slice(told)).toEqual([])
			app.saveLocalStorage('oxidian-sheet-held', { f1: { ...held, run: 'an earlier run' } })
			tellHeldSaves(app)
			expect(notices.slice(told)).toEqual(["Oxidian: Budget was last saved while it waited for another device's change of rows or columns, and Obsidian closed before that change came. What you typed in Sheet 1!C2 was saved where those cells were before the change, which may have moved their records: check them."])
			expect(saves()).toEqual({})
			for (const side of [both.a, both.b]) side.view.liveAttach(null)
		})

		test("sync stopping while holding what arrived for a race's answer: it shows it as merged, and what it typed goes with the last send", async () => {
			const { insertLines } = await import('./structure')
			const both = await steppedPair(records(true), [2, 7])
			// (Change ids drawn in order: his is the lower, and wins.)
			await idsInOrder('first wins', async () => {
				both.a.session.apply((s) => insertLines(s, 's1', 'row', 4, 1))
				both.b.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			})
			await settle()
			both.deliver('b', true)
			await settle()
			expect(both.a.view.liveHeld()).toBe(true)
			both.a.session.type('C2', 'typed while held')
			await settle()
			// (Exact while she hasn't his change yet: see `liveLeaving`. Said all the same, as it can't be told here.)
			const told = notices.length
			unload(both.a)
			both.a.view.liveAttach(null)
			await drain(both)
			expect(byRecord(both.b).name2).toEqual({ B: 'v2', C: 'typed while held' })
			expect(notices.slice(told)).toEqual(["Oxidian: sync stopped while Budget waited for another device's answer to a change of rows or columns made at the same moment. What you typed in Sheet 1!C2 was sent where those cells were before that answer, which may move their records: check them."])
			both.b.view.liveAttach(null)
		})

		test('sync stopping while a closed pane waits lets it go at once, and the close goes on', async () => {
			const { insertLines } = await import('./structure')
			const both = await steppedPair(records(true), [2, 7], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			const closed = closePane(both.b)
			await settle()
			expect(both.b.view.liveSettling()).not.toBeNull()
			unload(both.b)
			gone(both.b, both.awareness[1])
			expect(await letGoSoon(closed)).toBe('let go')
			both.a.view.liveAttach(null)
		})

		test("sync stopping while holding can't wait: what was typed meanwhile goes with the last send, not written over by the document", async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			both.b.session.type('C2', 'typed while holding')
			await settle()
			unload(both.b)
			// (Her answer and her last send in one frame: he makes his change from a text that has it.)
			both.deliver('b', true)
			await settle()
			gone(both.b, both.awareness[1])
			await settle()
			expect(byRecord(both.a).name2).toEqual({ B: 'v2', C: 'typed while holding' })
			expect(both.a.view.liveAgreeing).toBe(false)
			expect(notices.slice(told)).toEqual([])
			both.a.view.liveAttach(null)
		})

		test('closed with its own change still waiting: given up, said, and the others stop holding for it', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			both.b.session.apply((s) => insertLines(s, 's1', 'col', 1, 1))
			await settle()
			both.deliver('b', true)
			await settle()
			expect(both.a.view.liveAgreeing).toBe(true)
			const closed = closePane(both.b)
			both.deliver('b', true)
			await closed
			gone(both.b, both.awareness[1])
			await settle()
			expect(both.a.view.liveAgreeing).toBe(false)
			expect(cells(both.a).B1).toBe('v1')
			expect(notices.slice(told)).toEqual(["Oxidian: your change of rows or columns wasn't made: the others with Budget open hadn't answered when this pane let it go."])
			both.a.view.liveAttach(null)
		})

		test('a second change asked while one waits waits its turn, and is made after it, where it was meant', async () => {
			const { insertLines, deleteLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			// He inserts a row at the top, then deletes name3's row (row 2 as he sees it), before any answer.
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			both.a.session.apply((s) => deleteLines(s, 's1', 'row', 2, 1))
			await settle()
			await drain(both)
			expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
			for (const side of [both.a, both.b]) {
				expect(Object.keys(byRecord(side))).toEqual(['name1', 'name2', 'name4', 'name5', 'name6'])
				expect(cells(side).A2).toBe('name1')
				expect(side.view.liveAgreeing).toBe(false)
			}
			expect(notices.slice(told)).toEqual([])
		})

		test('bound again to the same note while holding (its level came): it goes on holding, and never drops out for the others', async () => {
			const { insertLines } = await import('./structure')
			const both = await steppedPair(records(true), [2, 7], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			const seen: unknown[] = []
			both.awareness[0].on('change', () => seen.push(both.awareness[0].getStates().get(7)?.sheetLive))
			both.b.view.liveAttach({ changed: () => both.b.live.changed(), awareness: both.awareness[1], readOnly: false })
			expect(both.b.view.liveAgreeing).toBe(true)
			expect(seen.every((state) => state != null)).toBe(true)
			both.b.session.type('C2', 'after')
			await drain(both)
			expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
			expect(byRecord(both.a).name2).toEqual({ B: 'v2', C: 'after' })
			for (const side of [both.a, both.b]) expect(side.view.liveAgreeing).toBe(false)
		})

		/*
			Two panes of the note on one device: both bound to its document, sharing its awareness (and so its client id,
			by which the others count answers), as `ViewBindings` binds a second view of a note (`secondPane`).
		*/

		/** `side`'s device opens the note in another pane (a split): bound to the same document and awareness. */
		const secondPane = (side: Person, awareness: InstanceType<typeof Awareness>) => person(side.ytext.toString(), side.doc, { awareness, vault: side.vault })

		/**
		 * `leaver` closes as Obsidian closes a pane; once it let the note go, `stays` advertises again, in the same
		 * awareness frame (`ViewBindings.unbind`'s relink).
		 * @returns what settles once that is done
		 */
		const closeOne = (leaver: Person, stays: Person, awareness: InstanceType<typeof Awareness>) =>
			closePane(leaver).then(() =>
				oneFrame(() => {
					leaver.view.liveAttach(null)
					stays.view.liveAttach({ changed: () => stays.live.changed(), awareness, readOnly: false })
				})
			)

		/** Every frame waiting, passed on one at a time, hers before his each round, until neither has anything left. */
		async function oneByOne(both: Awaited<ReturnType<typeof steppedPair>>, check = () => {}) {
			for (let round = 0; round < 30 && (both.queued.a.length || both.queued.b.length); round++) {
				for (const from of ['b', 'a'] as const) {
					both.deliver(from, false)
					await settle()
					check()
				}
			}
		}

		/** The ACKs of `client` in `side`'s document (`live-ops`): its device's answers. */
		const acksOf = (side: Person, client: number) => side.doc.getArray<{ op: { kind?: string; client?: number } }>('live-ops').toArray().filter((entry) => entry.op.kind === 'ack' && entry.op.client === client).length

		test('a second pane opened while the first holds holds too: what it types reaches the others with the change, beside its record', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			// Basia answered his change and holds; she opens the spreadsheet in a split, and types in name5's row there.
			const split = await secondPane(both.b, both.awareness[1])
			expect(split.view.liveAgreeing).toBe(true)
			split.session.type('C5', 'typed in the split')
			await settle()
			// Her frames reach him one at a time: her answer first, so his change is made from what he had then. Her split's
			// cell never shows beside another record of his.
			const besideAnother = () => Object.entries(byRecord(both.a)).filter(([name, row]) => row.C === 'typed in the split' && name !== 'name5')
			await oneByOne(both, () => expect(besideAnother()).toEqual([]))
			expect(cells(both.a).A2).toBe('name1')
			for (const side of [both.a, both.b, split]) {
				expect(side.ytext.toString()).toBe(both.a.ytext.toString())
				expect(byRecord(side).name5).toEqual({ B: 'v5', C: 'typed in the split' })
				expect(side.view.liveAgreeing).toBe(false)
			}
			// The change came: a pane opened now holds for nothing.
			const third = await secondPane(both.b, both.awareness[1])
			expect(third.view.liveAgreeing).toBe(false)
			expect(notices.slice(told)).toEqual([])
			for (const side of [both.a, both.b, split, third]) side.view.liveAttach(null)
		})

		test("closed at once, the split waits for the change too: what it typed isn't left beside another record", async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			const split = await secondPane(both.b, both.awareness[1])
			split.session.type('C5', 'typed in the split')
			const closed = closeOne(split, both.b, both.awareness[1])
			await settle()
			expect(split.view.liveSettling()).not.toBeNull()
			await oneByOne(both)
			await closed
			await oneByOne(both)
			expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
			for (const side of [both.a, both.b]) {
				expect(byRecord(side).name5).toEqual({ B: 'v5', C: 'typed in the split' })
				expect(side.view.liveAgreeing).toBe(false)
			}
			expect(notices.slice(told)).toEqual([])
			for (const side of [both.a, both.b]) side.view.liveAttach(null)
		})

		for (const when of ['opened after her answer', 'open before his intent', 'opened after her answer, her first pane closing'] as const) {
			test(`a pane's save while it holds is no outside edit to the other pane of the note on that vault (${when}): what it typed stays beside its record`, async () => {
				const { insertLines } = await import('./structure')
				const told = notices.length
				const both = await steppedPair(records(true), [2, 7], true)
				const early = when === 'open before his intent' ? await secondPane(both.b, both.awareness[1]) : null
				both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
				await settle()
				both.deliver('a', true)
				await settle()
				const split = early ?? (await secondPane(both.b, both.awareness[1]))
				// Basia types in name5's row in her first pane, holding; Obsidian saves it (or closes it: its save before the
				// wait), and tells every view of the file, the split's too.
				both.b.session.type('C5', 'typed while holding')
				await settle()
				const closing = when.endsWith('closing')
				const closed = closing ? closeOne(both.b, split, both.awareness[1]) : both.b.view.save()
				await settle()
				expect(both.b.vault.disk('Budget')).toContain('typed while holding')
				await oneByOne(both)
				await closed
				await oneByOne(both)
				for (const side of closing ? [both.a, split] : [both.a, both.b, split]) {
					expect(side.ytext.toString()).toBe(both.a.ytext.toString())
					expect(byRecord(side).name4).toEqual({ B: 'v4' })
					expect(byRecord(side).name5).toEqual({ B: 'v5', C: 'typed while holding' })
					expect(side.view.liveAgreeing).toBe(false)
				}
				expect(notices.slice(told)).toEqual([])
				for (const side of [both.a, both.b, split]) side.view.liveAttach(null)
			})
		}

		test("after the other pane's save, an edit of the file from elsewhere is merged against that save: its held cells aren't taken for that edit", async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			const split = await secondPane(both.b, both.awareness[1])
			both.b.session.type('C5', 'typed while holding')
			await settle()
			await both.b.view.save()
			await settle()
			// The properties sidebar adds a property to the file, saved as it was.
			both.b.vault.outside('Budget', both.b.vault.disk('Budget').replace('oxidian-sheet: true\n', 'oxidian-sheet: true\ntags: x\n'))
			await settle()
			await oneByOne(both)
			for (const side of [both.a, both.b, split]) {
				expect(side.ytext.toString()).toBe(both.a.ytext.toString())
				expect(byRecord(side).name4).toEqual({ B: 'v4' })
				expect(byRecord(side).name5).toEqual({ B: 'v5', C: 'typed while holding' })
			}
			expect(notices.slice(told)).toEqual([])
			for (const side of [both.a, both.b, split]) side.view.liveAttach(null)
		})

		test(
			"a closing pane whose hold ran out takes on what the split answered meanwhile before it sends anything",
			async () => {
				const { insertLines } = await import('./structure')
				const group = await steppedGroup(records(true), [2, 5, 9], true)
				const hop = (label: string) => group.hops().find((one) => one.label === label)!.run(true)
				const { a, b, c } = group.people as Record<'a' | 'b' | 'c', Person>
				// Arthur asks; Basia answers, opens a split, types, and closes her first pane. His change never comes (her
				// answer never reaches him); Carl asks too, and only her split answers him (his wait goes on).
				a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
				await settle()
				hop('a → server')
				hop('server → b')
				await settle()
				const split = await secondPane(b, group.awareness[1])
				b.session.type('C5', 'typed while holding')
				await settle()
				void closeOne(b, split, group.awareness[1])
				await settle()
				c.session.apply((s) => insertLines(s, 's1', 'col', 1, 1))
				await settle()
				hop('c → server')
				hop('server → b')
				await settle()
				await Bun.sleep(holdWait + 300)
				// Her first pane's wait for his change ran out: it holds for Carl's now, and has sent nothing it typed.
				expect(b.ytext.toString()).not.toContain('typed while holding')
				expect(b.view.liveSettling()).not.toBeNull()
				for (const one of [a, b, c, split]) one.view.liveAttach(null)
			},
			holdWait + 5000
		)

		/** The note's text with a property added to its frontmatter, as the properties sidebar writes it. */
		const withTag = (text: string) => text.replace('oxidian-sheet: true\n', 'oxidian-sheet: true\ntags: x\n')
		/** The note's text with a line of prose after the sheet, as another app writes it. */
		const withProse = (text: string) => `${text}\nA line written below the sheet.\n`

		for (const [what, edit, mark] of [
			['a property', withTag, 'tags: x'],
			['prose below the sheet', withProse, 'A line written below the sheet.']
		] as const) {
			for (const typed of [false, true]) {
				test(`${what} edited on disk while it holds (${typed ? 'a cell typed too' : 'nothing typed'}) survives the change's arrival, on every device and on disk`, async () => {
					const { insertLines } = await import('./structure')
					const both = await steppedPair(records(true), [2, 7], true)
					both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
					await settle()
					both.deliver('a', true)
					await settle()
					if (typed) both.b.session.type('C5', 'typed while holding')
					await settle()
					both.b.vault.outside('Budget', edit(both.b.vault.disk('Budget')))
					await settle()
					await oneByOne(both)
					for (const side of [both.a, both.b]) await side.view.save()
					await settle()
					for (const side of [both.a, both.b]) {
						expect(side.ytext.toString()).toBe(both.b.ytext.toString())
						expect(side.ytext.toString()).toContain(mark)
						expect(side.vault.disk('Budget')).toContain(mark)
						expect(cells(side).A2).toBe('name1')
						if (typed) expect(byRecord(side).name5).toEqual({ B: 'v5', C: 'typed while holding' })
						expect(side.view.liveAgreeing).toBe(false)
					}
					for (const side of [both.a, both.b]) side.view.liveAttach(null)
				})
			}
		}

		test('the same property edited on both sides while one holds: the other one is kept, and she is told hers was not; her other changes stay', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			const tagged = (tag: string) => (text: string) => text.replace('oxidian-sheet: true\n', `oxidian-sheet: true\ntags: ${tag}\n`)
			both.a.vault.outside('Budget', tagged('his')(both.a.vault.disk('Budget')))
			// Hers changes the same property, adds another, and writes a line below the sheet.
			both.b.vault.outside('Budget', withProse(tagged('hers\nstatus: draft')(both.b.vault.disk('Budget'))))
			await settle()
			await oneByOne(both)
			for (const side of [both.a, both.b]) {
				expect(side.ytext.toString()).toBe(both.a.ytext.toString())
				expect(side.ytext.toString()).toContain('tags: his\nstatus: draft\n')
				expect(side.ytext.toString()).not.toContain('tags: hers')
				expect(side.ytext.toString()).toContain('A line written below the sheet.')
				expect(cells(side).A2).toBe('name1')
			}
			expect(notices.slice(told)).toEqual(["Oxidian: in Budget, property tags was changed here and elsewhere at the same moment: the other change was kept, and yours wasn't."])
			for (const side of [both.a, both.b]) side.view.liveAttach(null)
		})

		test('a line she removed on disk while holding, that he changed: his change is kept, and she is told', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const prose = (line: string) => (text: string) => `${text}\n${line}\n`
			const both = await steppedPair(prose('A note to review.')(records(true)), [2, 7], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			both.a.vault.outside('Budget', both.a.vault.disk('Budget').replace('A note to review.', 'A note, reviewed.'))
			both.b.vault.outside('Budget', both.b.vault.disk('Budget').replace('\nA note to review.\n', '\n'))
			await settle()
			await oneByOne(both)
			for (const side of [both.a, both.b]) {
				expect(side.ytext.toString()).toBe(both.a.ytext.toString())
				expect(side.ytext.toString()).toContain('A note, reviewed.')
			}
			expect(notices.slice(told)).toEqual(['Oxidian: in Budget, you removed “A note to review.”, but it was changed elsewhere at the same moment, so the change was kept.'])
			for (const side of [both.a, both.b]) side.view.liveAttach(null)
		})

		test('one change on disk told of twice is taken in once: a reader is told once its edit is not kept', async () => {
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			both.b.view.liveAttach({ changed: () => both.b.live.changed(), awareness: both.awareness[1], readOnly: true })
			const edited = withTag(both.b.vault.disk('Budget'))
			both.b.vault.outside('Budget', edited)
			await settle()
			// (Obsidian telling of the same change again: the file as it was.)
			both.b.vault.outside('Budget', edited)
			await settle()
			expect(notices.slice(told)).toEqual(["Oxidian: you can only read Budget, so this change to it isn't kept."])
			for (const side of [both.a, both.b]) side.view.liveAttach(null)
		})

		test('an outside edit that puts the file back as the view saved it, with no save between, is taken in too', async () => {
			const both = await steppedPair(records(true), [2, 7], true)
			both.b.session.type('C2', 'typed')
			await settle()
			await both.b.view.save()
			const saved = both.b.vault.disk('Budget')
			// The properties sidebar adds a property (taken in, not saved), then takes it out again.
			both.b.vault.outside('Budget', withTag(saved))
			await settle()
			expect(both.b.ytext.toString()).toContain('tags: x')
			both.b.vault.outside('Budget', saved)
			await settle()
			await drain(both)
			for (const side of [both.a, both.b]) {
				expect(side.ytext.toString()).not.toContain('tags: x')
				expect(byRecord(side).name2).toEqual({ B: 'v2', C: 'typed' })
			}
			for (const side of [both.a, both.b]) side.view.liveAttach(null)
		})

		test("an outside edit landing while one pane's save is under way: the other pane takes in that edit only, not the cells the first holds", async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			const split = await secondPane(both.b, both.awareness[1])
			both.b.session.type('C5', 'typed while holding')
			await settle()
			// The properties sidebar writes while her first pane's save is under way: both panes read the file after both.
			both.b.vault.state.duringWrite = async () => both.b.vault.outside('Budget', withTag(both.b.vault.disk('Budget')))
			await both.b.view.save()
			await settle()
			await oneByOne(both)
			for (const side of [both.a, both.b, split]) {
				expect(side.ytext.toString()).toBe(both.a.ytext.toString())
				expect(side.ytext.toString()).toContain('tags: x')
				expect(byRecord(side).name4).toEqual({ B: 'v4' })
				expect(byRecord(side).name5).toEqual({ B: 'v5', C: 'typed while holding' })
			}
			expect(notices.slice(told)).toEqual([])
			for (const side of [both.a, both.b, split]) side.view.liveAttach(null)
		})

		test('an outside edit that puts the file back as an earlier save of the view is taken in, not passed over as that save', async () => {
			const both = await steppedPair(records(true), [2, 7], true)
			both.b.session.type('C2', 'typed')
			await settle()
			await both.b.view.save()
			const first = both.b.vault.disk('Budget')
			// The properties sidebar adds a property; the view takes it in and saves; then the sidebar takes it out again.
			both.b.vault.outside('Budget', withTag(first))
			await settle()
			await both.b.view.save()
			expect(both.b.vault.disk('Budget')).toContain('tags: x')
			both.b.vault.outside('Budget', first)
			await settle()
			await drain(both)
			for (const side of [both.a, both.b]) {
				expect(side.ytext.toString()).not.toContain('tags: x')
				expect(byRecord(side).name2).toEqual({ B: 'v2', C: 'typed' })
			}
			for (const side of [both.a, both.b]) side.view.liveAttach(null)
		})

		test('a CRLF note: a property edited on disk while it holds survives the change, with no stray line', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const crlf = `${records(true)}\n<!-- oxidian-sheet-values -->\nvalues as written\n<!-- /oxidian-sheet-values -->\n`.replaceAll('\n', '\r\n')
			const both = await steppedPair(crlf, [2, 7], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			both.b.vault.outside('Budget', both.b.vault.disk('Budget').replace('oxidian-sheet: true\r\n', 'oxidian-sheet: true\r\ntags: x\r\n'))
			await settle()
			await oneByOne(both)
			for (const side of [both.a, both.b]) {
				expect(side.ytext.toString()).toBe(both.a.ytext.toString())
				expect(side.ytext.toString()).toContain('tags: x')
				expect(side.ytext.toString()).not.toMatch(/\r\r|\r\n\r\n\r\n/)
				expect(cells(side).A2).toBe('name1')
			}
			expect(notices.slice(told)).toEqual([])
			for (const side of [both.a, both.b]) side.view.liveAttach(null)
		})

		test("a property edited on a third device while one holds survives the change's arrival, on every device and on disk", async () => {
			const { insertLines } = await import('./structure')
			const group = await steppedGroup(records(true), [2, 5, 9], true)
			const hop = (label: string) => group.hops().find((one) => one.label === label)!.run(true)
			const { a, b, c } = group.people as Record<'a' | 'b' | 'c', Person>
			a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			hop('a → server')
			hop('server → b')
			await settle()
			// Basia holds; Carl, who hasn't Arthur's intent yet, edits the properties, and it reaches her first.
			c.vault.outside('Budget', withTag(c.vault.disk('Budget')))
			await settle()
			hop('c → server')
			hop('server → b')
			await settle()
			await drainGroup(group)
			for (const one of [a, b, c]) await one.view.save()
			await settle()
			for (const one of [a, b, c]) {
				expect(one.ytext.toString()).toBe(a.ytext.toString())
				expect(one.ytext.toString()).toContain('tags: x')
				expect(one.vault.disk('Budget')).toContain('tags: x')
				expect(cells(one).A2).toBe('name1')
				expect(one.view.liveAgreeing).toBe(false)
			}
			for (const one of [a, b, c]) one.view.liveAttach(null)
		})

		test('two panes open when another device asks: the device answers once, and both hold', async () => {
			const { insertLines } = await import('./structure')
			const both = await steppedPair(records(true), [2, 7], true)
			const split = await secondPane(both.b, both.awareness[1])
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			expect(acksOf(both.b, 7)).toBe(1)
			for (const side of [both.b, split]) expect(side.view.liveAgreeing).toBe(true)
			both.b.session.type('C2', 'first pane')
			split.session.type('D2', 'split')
			await settle()
			// (Nothing but the answer went out: both hold what they type.)
			expect(both.queued.b).toHaveLength(1)
			await oneByOne(both)
			for (const side of [both.a, both.b, split]) {
				expect(byRecord(side).name2).toEqual({ B: 'v2', C: 'first pane', D: 'split' })
				expect(side.view.liveAgreeing).toBe(false)
			}
			for (const side of [both.a, both.b, split]) side.view.liveAttach(null)
		})

		test('the first pane closing while both hold: the split keeps holding, and goes on with the change once it came', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			const split = await secondPane(both.b, both.awareness[1])
			const seen: unknown[] = []
			both.awareness[0].on('change', () => seen.push(both.awareness[0].getStates().get(7)?.sheetLive))
			const closed = closeOne(both.b, split, both.awareness[1])
			await settle()
			split.session.type('C5', 'typed in the split')
			await settle()
			expect(split.view.liveAgreeing).toBe(true)
			await oneByOne(both)
			await closed
			await oneByOne(both)
			// Let go: the split goes on alone, holding nothing, and the others never saw the device drop out.
			expect(split.view.liveAgreeing).toBe(false)
			expect(seen.every((state) => state != null)).toBe(true)
			split.session.type('D6', 'after')
			await settle()
			await oneByOne(both)
			expect(split.ytext.toString()).toBe(both.a.ytext.toString())
			expect(byRecord(both.a).name5).toEqual({ B: 'v5', C: 'typed in the split', D: 'after' })
			expect(both.a.view.liveAgreeing).toBe(false)
			expect(notices.slice(told)).toEqual([])
			for (const side of [both.a, split]) side.view.liveAttach(null)
		})

		test('a pane letting go holds for what the split answered meanwhile too: its last send never races that change', async () => {
			const { deleteLines, insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [2, 7], true)
			// Arthur inserts a row at the top, and then deletes name1's row: the second goes out with the first's DONE.
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			both.a.session.apply((s) => deleteLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			const split = await secondPane(both.b, both.awareness[1])
			// Basia types in name2's row in her first pane (held), and closes it: it waits for his first change.
			both.b.session.type('C2', 'typed while holding')
			const closed = closeOne(both.b, split, both.awareness[1])
			let letGo = false
			void closed.then(() => (letGo = true))
			await settle()
			both.deliver('b', true)
			await settle()
			// His first change and his second's intent arrive together: the split answers the second, and the closing pane
			// waits for that one too.
			both.deliver('a', true)
			await settle()
			expect(acksOf(both.b, 7)).toBe(2)
			expect(letGo).toBe(false)
			await oneByOne(both)
			await closed
			await oneByOne(both)
			expect(split.ytext.toString()).toBe(both.a.ytext.toString())
			expect(Object.keys(byRecord(both.a))).toEqual(['name2', 'name3', 'name4', 'name5', 'name6'])
			expect(byRecord(both.a).name2).toEqual({ B: 'v2', C: 'typed while holding' })
			for (const side of [both.a, split]) expect(side.view.liveAgreeing).toBe(false)
			expect(notices.slice(told)).toEqual([])
			for (const side of [both.a, split]) side.view.liveAttach(null)
		})

		test(
			'a pane letting go that took on what the split answered gives up at that wait’s end, when the change never comes',
			async () => {
				const { deleteLines, insertLines } = await import('./structure')
				const both = await steppedPair(records(true), [2, 7], true)
				both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
				both.a.session.apply((s) => deleteLines(s, 's1', 'row', 0, 1))
				await settle()
				both.deliver('a', true)
				await settle()
				const split = await secondPane(both.b, both.awareness[1])
				const closed = closeOne(both.b, split, both.awareness[1])
				let letGo = false
				void closed.then(() => (letGo = true))
				await settle()
				both.deliver('b', true)
				await settle()
				// His first change and his second's intent reach her; then he goes away, his second never made.
				both.a.view.liveAttach(null)
				both.awareness[0].setLocalState(null)
				both.deliver('a', true)
				await settle()
				expect(letGo).toBe(false)
				await Bun.sleep(holdWait + 300)
				expect(letGo).toBe(true)
				expect(split.view.liveAgreeing).toBe(false)
				split.view.liveAttach(null)
			},
			holdWait + 5000
		)

		test("a pane letting go asks for no change of its own: it would wait on the others while it holds for one they're waiting on", async () => {
			const { deleteLines, insertLines } = await import('./structure')
			const told = notices.length
			// (Basia's client id is the lower: a change of hers goes before his second.)
			const both = await steppedPair(records(true), [7, 2], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			both.a.session.apply((s) => deleteLines(s, 's1', 'row', 0, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			// She answered his first, and asks for a column of her own (it waits); then opens a split, and closes the first.
			both.b.session.apply((s) => insertLines(s, 's1', 'col', 1, 1))
			const split = await secondPane(both.b, both.awareness[1])
			const closed = closeOne(both.b, split, both.awareness[1])
			await settle()
			await drain(both)
			await closed
			await drain(both)
			expect(split.ytext.toString()).toBe(both.a.ytext.toString())
			expect(Object.keys(byRecord(both.a))).toEqual(['name2', 'name3', 'name4', 'name5', 'name6'])
			for (const side of [both.a, split]) expect(side.view.liveAgreeing).toBe(false)
			// (Hers given up as the pane let go, said.)
			expect(notices.slice(told)).toEqual(["Oxidian: your change of rows or columns wasn't made: the others with Budget open hadn't answered when this pane let it go."])
			for (const side of [both.a, split]) side.view.liveAttach(null)
		})

		test("answered by one pane while another asked for its own, which goes first: the asker waits for that one, not making its own at once", async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			// (Basia's client id is the lower: her change goes first.)
			const both = await steppedPair(records(true), [7, 2], true)
			const split = await secondPane(both.b, both.awareness[1])
			both.b.session.apply((s) => insertLines(s, 's1', 'col', 1, 1))
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			// His intent reaches her: her first pane leaves it for after her own, the split answers it for the device.
			both.deliver('a', true)
			await settle()
			// Her intent and the split's answer reach him together: he answers hers, and makes his only once hers came.
			both.deliver('b', true)
			await settle()
			expect(cells(both.a).A1).toBe('name1')
			await drain(both)
			for (const side of [both.a, both.b, split]) {
				expect(side.ytext.toString()).toBe(both.a.ytext.toString())
				expect(cells(side).A2).toBe('name1')
				expect(cells(side).C2).toBe('v1')
				expect(side.view.liveAgreeing).toBe(false)
			}
			expect(notices.slice(told)).toEqual([])
			for (const side of [both.a, both.b, split]) side.view.liveAttach(null)
		})

		test(
			"the change never coming: every pane gives up holding at its wait's end, and one opened then holds for nothing",
			async () => {
				const { insertLines } = await import('./structure')
				const both = await steppedPair(records(true), [2, 7], true)
				// One split open as his intent arrives, one opened once the first pane answered.
				const before = await secondPane(both.b, both.awareness[1])
				both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
				await settle()
				both.deliver('a', true)
				await settle()
				const after = await secondPane(both.b, both.awareness[1])
				// He goes away before making it.
				both.a.view.liveAttach(null)
				both.awareness[0].setLocalState(null)
				for (const side of [both.b, before, after]) expect(side.view.liveAgreeing).toBe(true)
				await Bun.sleep(holdWait + 300)
				for (const side of [both.b, before, after]) expect(side.view.liveAgreeing).toBe(false)
				const later = await secondPane(both.b, both.awareness[1])
				expect(later.view.liveAgreeing).toBe(false)
				for (const side of [both.b, before, after, later]) side.view.liveAttach(null)
			},
			holdWait + 5000
		)

		test('refused, with a notice, while someone that may write has it open without taking part (an earlier version)', async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(), [10, 5], true)
			both.awareness[1].setLocalStateField('sheetLive', null)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
			await settle()
			await drain(both)
			expect(cells(both.a).A3).toBe('name3')
			expect(notices.slice(told)).toEqual(["Oxidian: Budget is open somewhere its rows and columns can't be agreed (as text, or in an earlier version of Oxidian), so they can't be changed while it is."])
		})

		test("one that doesn't answer in time but was heard from lately is there, only slow: the change is refused, said, and her typing kept", async () => {
			const { insertLines } = await import('./structure')
			const told = notices.length
			const both = await steppedPair(records(true), [10, 5], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
			await settle()
			both.deliver('a', true)
			await settle()
			// Her answer is slow to reach him; she types meanwhile.
			const slow = both.queued.b.splice(0)
			both.b.session.type('C5', 'typed while slow')
			await Bun.sleep(intentWait + 100)
			expect(cells(both.a).A3).toBe('name3')
			expect(notices.slice(told)).toEqual(["Oxidian: your change of rows or columns wasn't made: someone with Budget open didn't answer in time. Try again in about 20 seconds."])
			both.queued.b.unshift(...slow)
			await drain(both)
			expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
			expect(byRecord(both.a).name5).toEqual({ B: 'v5', C: 'typed while slow' })
			for (const side of [both.a, both.b]) expect(side.view.liveAgreeing).toBe(false)
		})

		test("one that doesn't answer in time is taken as away: the change is made without it, and isn't waited for next time", async () => {
			const { insertLines } = await import('./structure')
			const { intentWait } = await import('./barrier')
			const told = notices.length
			const both = await steppedPair(records(), [10, 5], true)
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
			await settle()
			// Her answer never reaches him.
			both.deliver('a', true)
			await settle()
			both.queued.b.splice(0)
			expect(cells(both.a).A3).toBe('name3')
			// (Nothing from her for a while: her awareness, renewed every 15 s while connected, went quiet.)
			for (const [client, meta] of both.awareness[0].meta) if (client !== both.awareness[0].clientID) meta.lastUpdated = Date.now() - awayAfter - 1000
			await Bun.sleep(intentWait + 100)
			// Made without her: she stops holding when it reaches her.
			expect(cells(both.a).A4).toBe('name3')
			both.deliver('a', true)
			await settle()
			expect(both.b.view.liveAgreeing).toBe(false)
			expect(cells(both.b).A4).toBe('name3')
			// His next one isn't held for her (until she answers or asks again): made at once.
			both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			await settle()
			expect(cells(both.a).A5).toBe('name3')
			await drain(both)
			expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
			expect(notices.slice(told)).toEqual([])
		})
	})

	/*
		The B3 race, stepped. Arthur inserts column B and types name3's new B3; Basia, without the column, types B3 too:
		one line address for two cells, name3's new B and its old one (C once she has the column). Whichever line comes
		first is read at Arthur's until Basia moves hers. Meanwhile Arthur writes: anything elsewhere, or a structural
		change of his own that moves both lines. Then his updates reach her one by one, or all in one frame.
	*/
	const b3Cases = [10, 5].flatMap((arthur) =>
		(['types elsewhere', 'inserts a row at the top', 'deletes row 1'] as const).flatMap((meanwhile) =>
			(['one by one', 'in one frame'] as const).map((delivery) => [arthur, meanwhile, delivery] as const)
		)
	)

	test.each(b3Cases)("the B3 race, Arthur's client id %i: he %s before her move arrives, his updates reaching her %s", async (arthur, meanwhile, delivery) => {
		const { deleteLines, insertLines } = await import('./structure')
		const told = notices.length
		const both = await steppedPair(records(), [arthur, 15 - arthur])
		both.a.session.apply((s) => insertLines(s, 's1', 'col', 1, 1))
		both.a.session.type('B3', 'a-new')
		both.b.session.type('B3', 'b-old')
		await settle()
		both.deliver('b', true)
		await settle()
		// (Premise: both lines are in his text, one of them read.)
		expect(both.a.ytext.toString().split('\n').filter((line) => line.includes('"cell":"B3"'))).toHaveLength(2)
		if (meanwhile === 'types elsewhere') both.a.session.type('D1', 'elsewhere')
		else if (meanwhile === 'inserts a row at the top') both.a.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
		else both.a.session.apply((s) => deleteLines(s, 's1', 'row', 0, 1))
		await settle()
		// His own value is what he sees in name3's new B once his change moved both lines (hers was read until then).
		if (meanwhile !== 'types elsewhere') expect(byRecord(both.a).name3?.B).toBe('a-new')
		while (both.queued.a.length) {
			both.deliver('a', delivery === 'in one frame')
			await settle()
		}
		await drain(both)
		expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
		const rest: Record<string, Record<string, string>> = meanwhile === 'deletes row 1' ? {} : { name1: meanwhile === 'types elsewhere' ? { D: 'elsewhere' } : {} }
		for (const side of [both.a, both.b]) expect(byRecord(side)).toEqual({ ...rest, name2: {}, name3: { B: 'a-new', C: 'b-old' }, name4: {}, name5: {}, name6: {} })
		expect(both.a.ytext.toString().split('\n').filter((line) => /"input":"(a-new|b-old)"/.test(line))).toHaveLength(2)
		expect(notices.slice(told)).toEqual([])
	})

	test.each(['one by one', 'in one frame'] as const)(
		"a value typed before a column was deleted, copied by the deleter's next column change before its move came: shown once (his updates reaching her %s)",
		async (delivery) => {
			const { deleteLines } = await import('./structure')
			const told = notices.length
			// Arthur deletes column B; Basia, without that, types name3's J3, which his text then has under his old K. He
			// deletes column C too, which moves her line (a copy, his) along. Then she gets his changes and moves hers.
			const both = await steppedPair(records(), [10, 5])
			both.a.session.apply((s) => deleteLines(s, 's1', 'col', 1, 1))
			both.b.session.type('J3', 'b-old')
			await settle()
			both.deliver('b', true)
			await settle()
			both.a.session.apply((s) => deleteLines(s, 's1', 'col', 1, 1))
			await settle()
			while (both.queued.a.length) {
				both.deliver('a', delivery === 'in one frame')
				await settle()
			}
			await drain(both)
			expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
			for (const side of [both.a, both.b]) expect(byRecord(side).name3).toEqual({ H: 'b-old' })
			expect(both.a.ytext.toString().split('\n').filter((line) => line.includes('"input":"b-old"'))).toHaveLength(1)
			expect(notices.slice(told)).toEqual([])
		}
	)

	test("a value typed before a column came, cleared by someone who had it (beside the wrong record): it ends, and its author is told", async () => {
		const { insertLines } = await import('./structure')
		const told = notices.length
		const both = await steppedPair(records(), [10, 5])
		both.a.session.apply((s) => insertLines(s, 's1', 'col', 1, 1))
		both.b.session.type('B3', 'b-old')
		await settle()
		both.deliver('b', true)
		await settle()
		// Arthur sees b-old in his new column and clears it; then Basia gets his column, and moves hers.
		both.a.session.type('B3', '')
		await settle()
		await drain(both)
		expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
		for (const side of [both.a, both.b]) expect(byRecord(side).name3).toEqual({})
		expect(notices.slice(told)).toEqual(["Oxidian: B3 was cleared elsewhere at the same moment, so your text wasn't saved: b-old"])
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
		await atRest(people)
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
		await atRest({ a, b })
		expect(cells(a)).toMatchObject({ A1: '1', A2: 'Arthur', A3: 'Arthur again', B5: 'Basia' })
		expect(cells(b)).toEqual(cells(a))
		expect(a.ytext.toString()).toBe(b.ytext.toString())
		// Each one's save writes the same sheet to their disk.
		await a.view.save()
		await b.view.save()
		expect(readSheetNote(a.vault.disk('Budget')).spreadsheet.cells).toEqual(readSheetNote(b.vault.disk('Budget')).spreadsheet.cells)
	})

	test.each([[1, 2], [2, 1]] as const)(
		'two people changing the same cell at the same moment end up with one value, whole, and one line for it once both write again (clients %i, %i)',
		async (first, second) => {
			const { a, b } = await pair(noteText({ A1: '40' }), 20, {}, [first, second])
			a.session.type('A1', '25')
			b.session.type('A1', '70')
			await atRest({ a, b })
			expect(['25', '70']).toContain(cells(a).A1!)
			expect(cells(b).A1).toBe(cells(a).A1)
			// The one whose line is read takes the other out when it next writes (the other keeps it: see the view).
			a.session.type('C1', 'later')
			b.session.type('D1', 'later too')
			await atRest({ a, b })
			for (const side of [a, b]) expect(side.ytext.toString().split('\n').filter((l) => l.includes('"cell":"A1"')).length).toBe(1)
		}
	)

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

	/*
		Open item O-cut-live, pinned as it is: a formula typed at the same moment as an undo or redo of a cut, reading the
		cells the cut moved, stays as typed and reads the place they left, on both devices, unsaid. A cut goes to the
		others as cells, with no op beside the text and no gate, so nothing here judges it (`own-changes.ts` takes an
		own edit through arriving structural changes alone); the merge is the text's. Past an undo or redo made after the formula arrived it
		stays as typed too (`arrived-cut-refs.test.ts`). Its fix needs a cut and its undo or redo to carry an op: when it
		lands, these turn into the cases it must pass.
	*/
	describe('O-cut-live (open): a formula typed while a cut is undone or redone', () => {
		/** Labels tag and qty; a (qty 7), b (qty 5), c (qty 2). Column F is empty. */
		const start = noteText({ A1: 'tag', B1: 'qty', A2: 'a', B2: '7', A3: 'b', B3: '5', A4: 'c', B4: '2' })
		/** The value a device calculates at `address`. */
		const value = (side: { session: SessionStandIn }, address: string) => {
			const at = parseCell(address)!
			return new Workbook(side.session.spreadsheet).value('s1', at.row, at.col)
		}

		/**
		 * @description Arthur cuts a's, b's and c's qtys to F2:F4, and both have it. Then at the same moment: Arthur's undo
		 * of it (with `redo`: undone first, both having that, then redone), handed to the view as the session's step over
		 * cells only hands it, and Basia's `formula` typed at `at`.
		 * @returns both people once their updates met, and the notices shown meanwhile
		 */
		async function travelWhileTyping(at: string, formula: string, redo = false) {
			const { moveCells } = await import('./move')
			const { a, b } = await pair(start, 20)
			const before = a.session.spreadsheet
			a.session.apply((s) => moveCells(s, 's1', parseRange('B2:B4')!, 's1', parseCell('F2')!))
			await Bun.sleep(100)
			const after = a.session.spreadsheet
			if (redo) {
				a.session.apply(() => before)
				await Bun.sleep(100)
			}
			const told = notices.length
			a.session.apply(() => (redo ? after : before))
			b.session.type(at, formula)
			await atRest({ a, b })
			return { a, b, told: notices.slice(told) }
		}

		const cases = [
			{ label: 'an undo, a formula reading a cell where the cut put it', at: 'D2', formula: '=F2*10', redo: false, qtyAt: 'B2' },
			{ label: 'an undo, a range over the cells where the cut put them', at: 'D3', formula: '=SUM(F2:F4)', redo: false, qtyAt: 'B2' },
			{ label: 'a redo, a formula reading a cell the redo cuts', at: 'D2', formula: '=B2*10', redo: true, qtyAt: 'F2' },
			{ label: 'a redo, a range over the cells the redo cuts', at: 'D3', formula: '=SUM(B2:B4)', redo: true, qtyAt: 'F2' }
		]
		for (const { label, at, formula, redo, qtyAt } of cases) {
			test(`${label}: kept as typed, reading the emptied place (0), on both devices, unsaid`, async () => {
				const { a, b, told } = await travelWhileTyping(at, formula, redo)
				expect(a.ytext.toString()).toBe(b.ytext.toString())
				for (const side of [a, b]) {
					expect(cells(side)[at]).toBe(formula)
					expect(value(side, at)).toBe(0)
					expect(cells(side)[qtyAt]).toBe('7')
				}
				expect(told).toEqual([])
			})
		}
	})

	/*
		The same views over the product's own sessions (`SheetSession`, compiled for bun), so an undo is a real one: what a
		change of rows or columns by one person does to the other's undo (`undo-past-moves.ts`), from the change to the notice.
	*/
	describe("another person's change of rows or columns, and this one's undo", () => {
		let compiled: Awaited<ReturnType<typeof compileRunes>>
		let RealSession: typeof SheetSession
		beforeAll(async () => {
			compiled = await compileRunes(import.meta.dir, ['session', 'markdown-cells'])
			RealSession = (await compiled.load<{ SheetSession: typeof SheetSession }>('session')).SheetSession
		})
		afterAll(() => compiled.remove())

		/** Runs `open`, the views it opens having real sessions. */
		async function realSessions<T>(open: () => Promise<T>): Promise<T> {
			sessionClass = RealSession as never
			try {
				return await open()
			} finally {
				sessionClass = SessionStandIn
			}
		}
		/** A person's real session. */
		const real = (side: { session: SessionStandIn }) => side.session as unknown as SheetSession
		/** What each cell of a person's sheet holds. */
		const grid = (side: { session: SessionStandIn }) => cells(side)
		/** What `act` had someone told, whoever it was. */
		async function toldBy(act: () => unknown) {
			const from = notices.length
			await act()
			return notices.slice(from)
		}

		const inserted = "Oxidian: your undo wasn't made: rows were inserted elsewhere since that change, so its values could end up in the wrong rows."
		const inAnother = "Oxidian: your undo wasn't made: what one row of this spreadsheet held was in another row after a change made elsewhere, so its values could end up in the wrong rows."

		/** Sorts the six names Z to A, their values with them. */
		const sortNames = async () => {
			const { sortRange } = await import('./sort')
			return (s: Spreadsheet) => sortRange(s, 's1', parseRange('A1:B6')!, [{ col: 0, descending: true }], false, (row, col) => s.cells.find((c) => c.cell === formatCell({ row, col }))?.input ?? '')
		}
		/** Inserts a row above row `row`. */
		const insertAbove = async (row: number) => {
			const { insertLines } = await import('./structure')
			return (s: Spreadsheet) => insertLines(s, 's1', 'row', row - 1, 1)
		}
		/** Types `text` in `cell`. */
		const typed = (cell: string, text: string) => (s: Spreadsheet) => setInput(s, 's1', parseCell(cell)!, text)

		test('a formula that can\'t be calculated stops neither person, and the note opens as ever', async () => {
			// (What the console is told of it isn't asked here: `one-cell.test.ts`.)
			const said = console.error
			console.error = () => {}
			try {
				const deep = `=${'('.repeat(50_000)}A1${')'.repeat(50_000)}`
				const people = await realSessions(() => pair(records(), 3, {}, [10, 20]))
				const { a, b } = people
				real(a).apply(typed('B1', deep))
				await atRest(people)
				real(b).apply(typed('B2', 'his'))
				await atRest(people)
				real(a).apply(typed('B3', 'hers'))
				await atRest(people)
				expect(a.ytext.toString()).toBe(b.ytext.toString())
				const all = { name1: { B: deep }, name2: { B: 'his' }, name3: { B: 'hers' }, name4: {}, name5: {}, name6: {} }
				for (const side of [a, b]) expect(byRecord(side)).toEqual(all)
				await a.view.save()
				expect(a.vault.disk('Budget')).toContain('| 1 | name1 | #ERROR! |')
				const again = await realSessions(() => openView({ Budget: a.vault.disk('Budget') }, 'Budget'))
				expect(byRecord(again as never)).toEqual(all)
			} finally {
				console.error = said
			}
		})

		/** Two people live, each step of either reaching the other before the next. */
		async function livePair(clients: [number, number] = [10, 5], present = false) {
			const both = await realSessions(() => steppedPair(records(true), clients, present))
			const does = async (who: 'a' | 'b', act: (session: SheetSession) => unknown) => {
				act(real(both[who]))
				await settle()
				await drain(both)
			}
			return { both, does }
		}

		/** Two devices of one note nobody has open live: what each saves reaches the other as the file's text. */
		async function restPair() {
			const text = records(true)
			const [a, b] = await realSessions(async () => [await openView({ Budget: text }, 'Budget'), await openView({ Budget: text }, 'Budget')])
			const does = async (who: 'a' | 'b', act: (session: SheetSession) => unknown) => {
				const [by, to] = who === 'a' ? [a, b] : [b, a]
				act(real(by))
				await by.view.save()
				await Bun.sleep(5)
				if (by.vault.disk('Budget') !== to.vault.disk('Budget')) to.vault.outside('Budget', by.vault.disk('Budget'))
				await Bun.sleep(20)
			}
			return { both: { a, b }, does }
		}

		for (const [how, open, sentence] of [
			['live', livePair, inserted],
			['at rest', restPair, inAnother]
		] as const) {
			test(`${how}: he sorts, she inserts a row above: his undo writes nothing over anyone's rows, and he is told why`, async () => {
				const { both, does } = await open()
				const [sort, insert] = [await sortNames(), await insertAbove(1)]
				await does('a', (session) => session.apply(sort))
				expect(grid(both.a).A1).toBe('name6')
				expect(await toldBy(() => does('b', (session) => session.apply(insert)))).toEqual([])
				const after = grid(both.a)
				expect([after.A1, after.A2, after.B2]).toEqual([undefined, 'name6', 'v6'])
				expect(await toldBy(() => does('a', (session) => session.undo()))).toEqual([sentence])
				for (const side of [both.a, both.b]) expect(grid(side)).toEqual(after)
			})

			test(`${how}: he types, she inserts a row above: his undo does nothing, and he is told why`, async () => {
				const { both, does } = await open()
				const insert = await insertAbove(1)
				await does('a', (session) => session.apply(typed('D3', 'mine')))
				expect(await toldBy(() => does('b', (session) => session.apply(insert)))).toEqual([])
				expect(await toldBy(() => does('a', (session) => session.undo()))).toEqual([sentence])
				for (const side of [both.a, both.b]) expect(grid(side).D4).toBe('mine')
			})

			test(`${how}: guard: she inserts a row below everything, and types there: his undo still takes back his typing`, async () => {
				const { both, does } = await open()
				const insert = await insertAbove(8)
				const told = await toldBy(async () => {
					await does('a', (session) => session.apply(typed('B3', 'mine')))
					await does('b', (session) => session.apply(insert))
					await does('b', (session) => session.apply(typed('A8', 'name8')))
					await does('a', (session) => session.undo())
				})
				expect(told).toEqual([])
				for (const side of [both.a, both.b]) expect([grid(side).B3, grid(side).A8]).toEqual(['v3', 'name8'])
			})
		}

		test("live: an empty row inserted elsewhere above what only his redo holds changes no text, and his redo is still not made, told", async () => {
			const { both, does } = await livePair()
			const insert = await insertAbove(8)
			await does('a', (session) => session.apply(typed('B9', 'mine')))
			await does('a', (session) => session.undo())
			const text = both.a.ytext.toString()
			expect(await toldBy(() => does('b', (session) => session.apply(insert)))).toEqual([])
			expect(both.a.ytext.toString()).toBe(text)
			expect(await toldBy(() => does('a', (session) => session.redo()))).toEqual([inserted.replace('undo', 'redo')])
			expect(grid(both.a).B9).toBeUndefined()
		})

		test('an undo waiting for the others to agree, their insertion going first: told it was not made; asked for again, told why it is not', async () => {
			// (Basia's client id is the lower: of two asked for at once, hers is made first.)
			const { both, does } = await livePair([7, 2], true)
			const [sort, insert] = [await sortNames(), await insertAbove(1)]
			await does('a', (session) => session.apply(sort))
			const told = await toldBy(async () => {
				real(both.a).undo()
				real(both.b).apply(insert)
				await settle()
				await drain(both)
			})
			expect(told).toEqual(["Oxidian: someone changed rows or columns of this spreadsheet at the same moment, so your change of rows or columns wasn't made. Try again."])
			expect(await toldBy(() => does('a', (session) => session.undo()))).toEqual([inserted])
			expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
			for (const side of [both.a, both.b]) expect([grid(side).A1, grid(side).A2, side.view.liveAgreeing]).toEqual([undefined, 'name6', false])
		})

		test('she deletes the last row and undoes that while they are apart: it comes as one change, and his undo of a frozen row, that left a range and its sum a row short, is not made, told (review, R1)', async () => {
			const { setFrozen } = await import('./edit')
			const { deleteLines } = await import('./structure')
			const table = spreadsheetWith({ ...Object.fromEntries([1, 2, 3, 4, 5].flatMap((n) => [[`A${n + 1}`, `r${n}`], [`B${n + 1}`, String(n)]])), D1: '=SUM(Area)' })
			const start = { ...table, sheets: [{ ...table.sheets[0], rows: { '3': 60 }, filter: { range: 'A1:B6', columns: { '1': { hidden: ['none'] } } } }], names: [{ name: 'Area', range: "'Sheet 1'!B2:B6" }] }
			const people = await realSessions(() => pair(`---\noxidian-sheet: true\n---\n${sheetBlock(start)}\n`, 3, {}, [10, 20]))
			const { a, b } = people
			real(a).apply((s) => setFrozen(s, 's1', { rows: 1 }))
			await atRest(people)
			const stood = serializeSheet(real(a).spreadsheet)
			people.offline()
			real(b).apply((s) => deleteLines(s, 's1', 'row', 5, 1))
			real(b).undo()
			people.online()
			await atRest(people)
			expect(serializeSheet(real(a).spreadsheet)).toBe(stood)
			expect(await toldBy(async () => (real(a).undo(), await atRest(people)))).toEqual(["Oxidian: your undo wasn't made: rows were deleted elsewhere since that change, so its changes could end up in the wrong rows."])
			for (const side of [a, b]) expect([serializeSheet(real(side).spreadsheet), real(side).workbook.value('s1', 0, 3)]).toEqual([stood, 15])
		})

		test('he makes a filter while she types a value: nothing besides the cells was changed elsewhere, and his undo of what he did before is made', async () => {
			const { createFilter } = await import('./filter')
			const people = await realSessions(() => pair(records(true), 3, {}, [10, 20]))
			const { a, b } = people
			real(a).apply(typed('D2', 'his'))
			await atRest(people)
			people.offline()
			real(b).apply(typed('D4', 'hers'))
			real(a).apply((s) => createFilter(s, 's1', parseRange('A1:B6')!))
			people.online()
			await atRest(people)
			expect(await toldBy(async () => (real(a).undo(), real(a).undo(), await atRest(people)))).toEqual([])
			for (const side of [a, b]) expect([real(side).spreadsheet.sheets[0].filter, grid(side).D2, grid(side).D4]).toEqual([undefined, undefined, 'hers'])
			expect(a.ytext.toString()).toBe(b.ytext.toString())
		})

		test('at the same moment both widen a column: the text has two lines for the tab, nothing unreadable; nobody is told as it arrives, and what each did before is not undone, told; what they do after is', async () => {
			const { setSizes } = await import('./edit')
			const people = await realSessions(() => pair(records(true), 3, {}, [10, 20]))
			const { a, b } = people
			const besides = (what: string) => `Oxidian: your undo wasn't made: something besides the cells of this spreadsheet was changed elsewhere since, such as a column's width, so Oxidian can't be sure where its ${what} belong.`
			real(a).apply(typed('D1', 'his'))
			await atRest(people)
			expect(await toldBy(async () => {
				real(a).apply((s) => setSizes(s, 's1', 'col', [0], 200))
				real(b).apply((s) => setSizes(s, 's1', 'col', [1], 90))
				await atRest(people)
			})).toEqual([])
			// (The one kept is the same on both; the other is kept apart, of a kind this version knows.)
			expect(a.ytext.toString()).toBe(b.ytext.toString())
			const { broken } = real(a).spreadsheet
			expect(broken.map((line) => [(JSON.parse(line) as { sheet: string }).sheet, typeof (JSON.parse(line) as { cols?: unknown }).cols])).toEqual([['s1', 'object']])
			for (const side of [a, b]) expect(await toldBy(async () => (real(side).undo(), await atRest(people)))).toEqual([besides('changes')])
			// (What he does since undoes as ever, and the step from before still doesn't.)
			real(a).apply(typed('D2', 'later'))
			await atRest(people)
			expect(await toldBy(async () => (real(a).undo(), await atRest(people)))).toEqual([])
			for (const side of [a, b]) expect([grid(side).D1, grid(side).D2]).toEqual(['his', undefined])
			expect(await toldBy(async () => (real(a).undo(), await atRest(people)))).toEqual([besides('changes')])
			expect(a.ytext.toString()).toBe(b.ytext.toString())
		})

		test.each([
			[140, 'a table', true],
			[110, 'a table', false],
			[140, 'a list', true]
		] as const)('apart, he sorts %i rows and she types one value, the sheet’s values written under it as %s: where their texts are combined as one piece, lines of those end up among the sheet’s own, and both are told that; else he can undo his sort', async (count, as, combined) => {
			const { isValuesLine } = await import('./format')
			const { sortRange } = await import('./sort')
			const { writeSheetWithValues } = await import('./note-values')
			const rows = Array.from({ length: count }, (_, i) => i + 1)
			// (A list, not a table, past 5,000 cells used: `defaultMaxCells`.)
			const far = as === 'a list' ? [['J600', 'far']] : []
			const table = spreadsheetWith(Object.fromEntries([['A1', 'name'], ['B1', 'key'], ['C1', 'price'], ['D1', 'note'], ...far, ...rows.flatMap((n) => [[`A${n + 1}`, `r${n}`], [`B${n + 1}`, String((n * 7919) % 10007)], [`C${n + 1}`, `c${n}`]])]))
			// (As Oxidian writes it, its table of values under the sheet: without one, the first save would rewrite all of it.)
			const text = writeSheetWithValues(`---\noxidian-sheet: true\n---\n${sheetBlock(table)}\n`, table, new Workbook(table))
			const people = await realSessions(() => pair(text, 3, {}, [10, 20]))
			const { a, b } = people
			const told = await toldBy(async () => {
				people.offline()
				real(a).apply((s) => {
					const inputs = new Map(s.cells.map((cell) => [cell.cell, cell.input]))
					return sortRange(s, 's1', parseRange(`A1:D${count + 1}`)!, [{ col: 1, descending: false }], true, (row, col) => Number(inputs.get(formatCell({ row, col }))) || (inputs.get(formatCell({ row, col })) ?? ''))
				})
				real(b).apply(typed(`D${count / 2 + 1}`, 'hers'))
				await settle()
				people.online()
				await atRest(people)
			})
			const combinedNotice = "Oxidian: your earlier changes can't be undone any more: a change that touched many cells of this spreadsheet was combined with another one."
			expect(told).toEqual(combined ? [combinedNotice, combinedNotice] : [])
			expect(a.ytext.toString()).toBe(b.ytext.toString())
			for (const side of [a, b]) {
				const { broken } = real(side).spreadsheet
				expect([broken.length > 0, broken.every((line) => isValuesLine(line, as === 'a list' ? 'cell' : 'row'))]).toEqual([combined, true])
				expect(real(side).history.canUndo).toBe(!combined)
				// (Her value beside the record she typed it for, wherever the sort put that.)
				const shown = grid(side)
				expect(shown[`D${Object.entries(shown).find(([, input]) => input === `r${count / 2}`)![0].slice(1)}`]).toBe('hers')
			}
			if (combined) return
			expect(await toldBy(async () => (real(a).undo(), await atRest(people)))).toEqual([])
			for (const side of [a, b]) expect([grid(side).A2, grid(side)[`D${count / 2 + 1}`]]).toEqual(['r1', 'hers'])
		})

		test("his own values taking the place of others' lines for their cells, read back, hold back no undo: they came from him", async () => {
			// He inserts a row and types two cells of it; she, without it, types the same two addresses: his text has two lines
			// for each, hers read first. His next change of rows moves both, and his take their place (`writtenLive`).
			const { both } = await livePair([10, 5])
			const [insert, top] = [await insertAbove(3), await insertAbove(1)]
			real(both.a).apply(insert)
			real(both.a).apply((s) => typed('B3', 'a2')(typed('A3', 'a1')(s)))
			real(both.b).apply((s) => typed('B3', 'b2')(typed('A3', 'b1')(s)))
			await settle()
			both.deliver('b', true)
			await settle()
			expect([grid(both.a).A3, grid(both.a).B3]).toEqual(['b1', 'b2'])
			const told = await toldBy(async () => {
				real(both.a).apply(top)
				await settle()
			})
			expect([grid(both.a).A4, grid(both.a).B4]).toEqual(['a1', 'a2'])
			expect(told).toEqual([])
			expect(await toldBy(async () => (real(both.a).undo(), await settle()))).toEqual([])
			expect(grid(both.a).A3).toBe('a1')
		})
	})

	test("the changes of rows and columns that came with a text are handed to the session with it, and only those; none at rest", async () => {
		const { insertLines } = await import('./structure')
		const both = await steppedPair(records(true), [10, 5])
		both.b.session.type('B5', 'typed')
		await settle()
		await drain(both)
		both.b.session.apply((s) => insertLines(s, 's1', 'row', 2, 1))
		await settle()
		await drain(both)
		expect(both.a.session.arrivals.map((arrival) => arrival?.ops?.map(({ kind, sheet }) => `${kind} ${sheet}`))).toEqual([undefined, [], ['lines s1']])

		const { session, vault } = await openView({ Budget: records() }, 'Budget')
		vault.outside('Budget', records(true))
		await Bun.sleep(20)
		expect(session.arrivals.map((arrival) => arrival?.ops ?? 'none')).toEqual(['none', []])
	})

	/*
		Seed 140 of the comparisons with 0.8.0 (2026-12-22): nobody present, Basia clears or types over a formula that reads
		another row and then sorts, while Arthur inserts a row or a column. The two changes race.
		→ KEY: the loser's change is done again (`#doAgain`) with every cell as copied, as in 0.8.0: her edit, made before it,
		  looks for what it replaced so. Rewritten to follow what it reads (kept: `fix/sheets-races-later`), the old formula wasn't found: it came
		  back on every device, unsaid, or stood where she had typed, her text lost and said "changed elsewhere", which it wasn't.
		Every end below is 0.8.0's, each run on it (the bold one in the comparison only).
		→ GOTCHA: a fault of 0.8.0's own, pinned as it is (`sheWins`): where her change wins and his insertion had rewritten the
		  formula she cleared, the formula is back on every device, unsaid.
	*/
	describe('nobody present, an edit made just before the sort, which races a change of rows or columns: the edit stays (seed 140)', () => {
		/** `act` run with every new id answering from `value` (`newId` reads `Math.random`): the lower wins a race. */
		function withIds<T>(value: number, act: () => T): T {
			const real = Math.random
			Math.random = () => value
			try {
				return act()
			} finally {
				Math.random = real
			}
		}
		/** What one person does: each step made at once, on what they show by then. */
		type Step = (session: SessionStandIn) => void
		const edit = (change: (s: Spreadsheet) => Spreadsheet): Step => (session) => {
			session.spreadsheet = change(session.spreadsheet)
			session.onChange(session.spreadsheet)
		}
		const typed = (address: string, input: string) => edit((s) => setInput(s, 's1', parseCell(address)!, input))
		const cleared = (address: string) => typed(address, '')
		const inserted = async (axis: 'row' | 'col', at: number): Promise<Step> => {
			const { insertLines } = await import('./structure')
			return (session) => void session.apply((s) => insertLines(s, 's1', axis, at, 1))
		}
		/** Rows 2 and 3 by column A, Z to A: r5 comes above r2. */
		const sorted = async (): Promise<Step> => {
			const { sortRange } = await import('./sort')
			const range = { start: { row: 1, col: 0 }, end: { row: 2, col: 2 } }
			return (session) => void session.apply((s) => sortRange(s, 's1', range, [{ col: 0, descending: true }], false, (row, col) => s.cells.find((c) => c.cell === formatCell({ row, col }))?.input ?? null))
		}
		/** Row 3 (r5) moved above row 2 (r2), as Move row up does it. */
		const movedUp = async (): Promise<Step> => {
			const { moveLines } = await import('./structure')
			return (session) => void session.apply((s) => moveLines(s, 's1', 'row', 2, 1, 1))
		}
		const bold = async (address: string): Promise<Step> => {
			const { toggleStyle } = await import('./commands')
			const at = parseCell(address)!
			return (session) => {
				session.selection = { ranges: [{ start: at, end: at }], active: at, focus: at }
				toggleStyle(session as unknown as Parameters<typeof toggleStyle>[0], 'bold')
			}
		}

		/** Records r2 and r5 under cA, cB and cC, with `extra` besides: C2, r2's cC, is the cell Basia edits. */
		const records = (extra: Record<string, string>) => noteText({ A1: 'cA', B1: 'cB', C1: 'cC', A2: 'r2', A3: 'r5', ...extra })
		/** r2's cC, reading r5's cB. */
		const otherRow = { C2: '=B3*1200' }

		/**
		 * @description Nobody present: Arthur makes `his` and Basia `hers` at the same moment, neither having the other's;
		 * then everything is delivered.
		 * @param winner - whose change of rows or columns gets the lower id, and so wins the race
		 * @param pause - each of hers goes out on its own, instead of all together
		 * @returns what both show, how many changes were done again, and every notice
		 */
		async function atOnce(start: Record<string, string>, his: Step[], hers: Step[], winner: 'arthur' | 'basia', clients: [number, number], pause = false) {
			const both = await steppedPair(records(start), clients)
			const toldBy = noticesBy.length
			for (const step of his) withIds(winner === 'arthur' ? 0.1 : 0.9, () => step(both.a.session))
			for (const step of hers) {
				withIds(winner === 'arthur' ? 0.9 : 0.1, () => step(both.b.session))
				if (pause) await settle()
			}
			await settle()
			for (let round = 0; round < 50 && (both.queued.a.length || both.queued.b.length); round++) {
				for (const sender of ['a', 'b'] as const) {
					if (!both.queued[sender].length) continue
					acting = sender === 'a' ? 'b' : 'a'
					both.deliver(sender, true)
					await settle()
				}
			}
			acting = null
			expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
			expect(cells(both.b)).toEqual(cells(both.a))
			const redone = both.a.ytext.doc!.getArray<{ op: LineOp & { redo?: boolean } }>('live-ops').toArray().filter((entry) => entry.op.redo).length
			return { shown: cells(both.a), redone, told: noticesBy.slice(toldBy) }
		}

		/** The headers and names once a column was inserted before cB, and once a row was inserted above r2; r5 above r2 in both. */
		const column = { A1: 'cA', C1: 'cB', D1: 'cC', A2: 'r5', A3: 'r2' }
		const row = { A1: 'cA', B1: 'cB', C1: 'cC', A3: 'r5', A4: 'r2' }

		interface Variant {
			name: string
			start: Record<string, string>
			his: () => Promise<Step[]>
			hers: () => Promise<Step[]>
			/** What both show at the end, as 0.8.0 leaves it, whoever wins. */
			end: Record<string, string>
			/** The formula that is back besides, where her change wins: 0.8.0's own fault (the GOTCHA above). */
			sheWins?: Record<string, string>
			/** No race: only one of the two changes rows or columns. */
			alone?: true
			/** Each of hers goes out on its own. */
			pause?: true
		}
		const hisColumn = async () => [await inserted('col', 1)]
		const hisRow = async () => [await inserted('row', 1)]
		const variants: Variant[] = [
			// The two faces: red with the race repairs in (`fix/sheets-races-later`) where her sort loses.
			{ name: 'FIRST FACE: she clears a formula that reads another row, then sorts: it stays cleared, and nobody is told anything', start: otherRow, his: hisColumn, hers: async () => [cleared('C2'), await sorted()], end: column },
			{ name: 'SECOND FACE: she types over a formula that reads another row, then sorts: her text stays, and she isn’t told it was changed elsewhere', start: otherRow, his: hisColumn, hers: async () => [typed('C2', 'new'), await sorted()], end: { ...column, D3: 'new' } },
			{ name: 'first face, he inserts a row', start: otherRow, his: hisRow, hers: async () => [cleared('C2'), await sorted()], end: row, sheWins: { C4: '=B5*1200' } },
			{ name: 'second face, he inserts a row', start: otherRow, his: hisRow, hers: async () => [typed('C2', 'new'), await sorted()], end: { ...row, C4: 'new' } },
			{ name: 'first face, the cells it reads filled', start: { B2: '2', B3: '5', ...otherRow }, his: hisColumn, hers: async () => [cleared('C2'), await sorted()], end: { ...column, C2: '5', C3: '2' }, sheWins: { D3: '=C4*1200' } },
			{ name: 'first face, he inserts a column before the first', start: otherRow, his: async () => [await inserted('col', 0)], hers: async () => [cleared('C2'), await sorted()], end: { B1: 'cA', C1: 'cB', D1: 'cC', B2: 'r5', B3: 'r2' } },
			{ name: 'first face, her clearing sent before she sorts', start: otherRow, his: hisColumn, hers: async () => [cleared('C2'), await sorted()], end: column, pause: true },
			{ name: 'second face, a formula reading its own row typed over it', start: otherRow, his: hisColumn, hers: async () => [typed('C2', '=B2*7'), await sorted()], end: { ...column, D3: '=C3*7' } },
			// Beside them, right before too.
			{ name: 'a plain value cleared', start: { C2: 'old' }, his: hisColumn, hers: async () => [cleared('C2'), await sorted()], end: column },
			{ name: 'a formula reading its own row cleared, he inserts a column', start: { C2: '=B2*1200' }, his: hisColumn, hers: async () => [cleared('C2'), await sorted()], end: column },
			{ name: 'a formula reading its own row cleared, he inserts a row', start: { C2: '=B2*1200' }, his: hisRow, hers: async () => [cleared('C2'), await sorted()], end: row, sheWins: { C4: '=B4*1200' } },
			{ name: 'cleared, and no sort', start: otherRow, his: hisColumn, hers: async () => [cleared('C2')], end: { ...column, A2: 'r2', A3: 'r5' }, alone: true },
			{ name: 'cleared, and the other row moved up instead of a sort', start: otherRow, his: hisColumn, hers: async () => [cleared('C2'), await movedUp()], end: column },
			{ name: 'cleared, and a row inserted instead of a sort', start: otherRow, his: hisColumn, hers: async () => [cleared('C2'), await inserted('row', 1)], end: { A1: 'cA', C1: 'cB', D1: 'cC', A3: 'r2', A4: 'r5' } },
			{ name: 'made bold, then sorted: shifted as copied, in bold', start: otherRow, his: hisColumn, hers: async () => [await bold('C2'), await sorted()], end: { ...column, D3: '**=C4*1200**' } },
			{ name: 'sorted first, then cleared', start: otherRow, his: hisColumn, hers: async () => [await sorted(), cleared('C3')], end: column },
			{ name: 'he sorts, she clears and inserts a row', start: otherRow, his: async () => [await sorted()], hers: async () => [cleared('C2'), await inserted('row', 1)], end: row, sheWins: { C4: '=B5*1200' } }
		]
		for (const variant of variants) {
			for (const winner of ['arthur', 'basia'] as const) {
				for (const clients of [[2, 7], [7, 2]] as [number, number][]) {
					const back = winner === 'basia' ? variant.sheWins : undefined
					test(`${variant.name} (${variant.alone ? 'no race' : `${winner}'s change wins`}, clients ${clients.join('/')})${back ? ': but the formula is back, unsaid, as in 0.8.0' : ''}`, async () => {
						const { shown, redone, told } = await atOnce(variant.start, await variant.his(), await variant.hers(), winner, clients, variant.pause)
						expect({ shown, told }).toEqual({ shown: { ...variant.end, ...back }, told: [] })
						// (Premise: the two changes raced, and the loser's was done again.)
						expect(redone).toBe(variant.alone ? 0 : 1)
					})
				}
			}
		}
	})

	/*
		The other cases in which the comparisons with 0.8.0 found the race repairs taken out for 0.6.1 worse than it
		(2026-12-22), each by its seed, its steps shortened: each ends as 0.8.0 ends it, run on it.
	*/
	describe('cases the comparisons with 0.8.0 found, by their seeds: each ends as it does there', () => {
		/** A change to what a session shows, made as one edit (as the grid makes one). */
		const edits = (session: SessionStandIn, change: (s: Spreadsheet) => Spreadsheet) => {
			session.spreadsheet = change(session.spreadsheet)
			session.onChange(session.spreadsheet)
		}
		/** `address` filled with one colour, as the fill button does it. */
		const coloured = (address: string) => (s: Spreadsheet) => setStyle(s, 's1', [parseRange(address)!], { fill: '#0000cb' })
		/** The fill of the cell at `address`, on what a person shows. */
		const fillAt = (person: { session: SessionStandIn }, address: string) => person.session.spreadsheet.cells.find((c) => c.cell === address)?.style?.fill
		/** Rows 2 to 5 by cB, smallest first, a formula there as 0: r2, the one record with one, comes first, r4 stays last. */
		const byB = async () => {
			const { sortRange } = await import('./sort')
			const valueOf = (s: Spreadsheet) => (row: number, col: number): CellValue => (s.cells.some((c) => c.cell === formatCell({ row, col }) && c.input) ? 0 : '')
			return (s: Spreadsheet) => sortRange(s, 's1', parseRange('A2:C5')!, [{ col: 1, descending: false }], false, valueOf(s))
		}

		/** Everything two people sent, delivered to the other, each notice told to whoever received what set it off; then what each shows is the same. */
		async function settled(both: Awaited<ReturnType<typeof steppedPair>>) {
			await settle()
			for (let round = 0; round < 50 && (both.queued.a.length || both.queued.b.length); round++) {
				for (const sender of ['a', 'b'] as const) {
					if (!both.queued[sender].length) continue
					acting = sender === 'a' ? 'b' : 'a'
					both.deliver(sender, true)
					await settle()
				}
			}
			acting = null
			expect(both.a.ytext.toString()).toBe(both.b.ytext.toString())
			expect(cells(both.b)).toEqual(cells(both.a))
		}

		for (const [seed, look] of [['816', ''], ['207', ', in a coloured cell']] as const) {
			test(`seed ${seed}: Basia types a formula over another${look}, in a row Arthur's sort leaves in place at the same moment, nobody present: hers stays${look ? ', with the colour' : ''}, nobody told`, async () => {
				const both = await steppedPair(noteText({ A1: 'cA', B1: 'cB', C1: 'cC', A2: 'r1', A3: 'r2', B3: '=B5*1200', A4: 'r3', A5: 'r4', C5: '=B4*1202' }), [10, 20])
				if (look) {
					edits(both.a.session, coloured('C5'))
					await settled(both)
				}
				const toldBy = noticesBy.length
				both.a.session.apply(await byB())
				both.b.session.type('C5', '=C3*1009')
				await settled(both)
				// (The premise: his sort put r2 first and left r4 where it was.)
				for (const side of [both.a, both.b]) expect(cells(side)).toEqual({ A1: 'cA', B1: 'cB', C1: 'cC', A2: 'r2', B2: '=B4*1200', A3: 'r1', A4: 'r3', A5: 'r4', C5: '=C3*1009' })
				for (const side of [both.a, both.b]) expect(fillAt(side, 'C5')).toBe(look ? '#0000cb' : undefined)
				expect(noticesBy.slice(toldBy)).toEqual([])
			})
		}

		test('seed 1050: Basia colours a cell and takes that back while holding for a move of rows, Arthur gives it the same colour meanwhile: it stays coloured, nobody told', async () => {
			const { moveLines } = await import('./structure')
			const both = await steppedPair(noteText({ A1: 'cA', B1: 'cD', A2: 'r1', A3: 'r2', A4: 'r3' }), [20, 10], true)
			const toldBy = noticesBy.length
			const uncoloured = both.b.session.spreadsheet
			edits(both.b.session, coloured('B3'))
			both.a.session.apply((s) => moveLines(s, 's1', 'row', 1, 1, 2))
			await settle()
			acting = 'b'
			both.deliver('a', true)
			await settle()
			expect(both.b.view.liveAgreeing).toBe(true)
			edits(both.b.session, () => uncoloured)
			edits(both.a.session, coloured('B3'))
			await settled(both)
			for (const side of [both.a, both.b]) {
				expect(cells(side)).toMatchObject({ A2: 'r2', A3: 'r1', A4: 'r3' })
				expect(fillAt(side, 'B2')).toBe('#0000cb')
			}
			expect(noticesBy.slice(toldBy)).toEqual([])
		})

		test("seed 608: Basia retypes a text Arthur had, holding for his deletion of the row above, and he colours it: his colour and her first text stay, and she is told of the second, to copy", async () => {
			const { deleteLines } = await import('./structure')
			const both = await steppedPair(noteText({ A1: 'cA', B1: 'cD', A2: 'r2' }), [10, 20], true)
			const toldBy = noticesBy.length
			both.a.session.apply((s) => deleteLines(s, 's1', 'row', 1, 1))
			both.b.session.type('A3', 'n26')
			both.b.session.type('B3', 'no')
			await settle()
			acting = 'b'
			both.deliver('a', true)
			await settle()
			expect(both.b.view.liveAgreeing).toBe(true)
			// (Her answer brings him her record, and his deletion is made; it isn't with her yet.)
			acting = 'a'
			both.deliver('b', true)
			await settle()
			expect(cells(both.a)).toEqual({ A1: 'cA', B1: 'cD', A2: 'n26', B2: 'no' })
			both.b.session.type('B3', 't50')
			await settle()
			// (His deletion reaches her, who writes her second text where the row went, as he colours the first.)
			acting = 'b'
			both.deliver('a', true)
			await settle()
			edits(both.a.session, coloured('B2'))
			await settled(both)
			for (const side of [both.a, both.b]) {
				expect(cells(side)).toEqual({ A1: 'cA', B1: 'cD', A2: 'n26', B2: 'no' })
				expect(fillAt(side, 'B2')).toBe('#0000cb')
				expect(linesOf(side, 'B2')).toEqual(['no'])
			}
			expect(await offered(toldBy)).toEqual([{ who: 'b', message: "Oxidian: B2 was changed elsewhere at the same moment, so your text wasn't saved: t50", copy: 't50' }])
		})

		test('seed 435, three people: Arthur retypes his text while holding for the row Carl inserts at the top, and Basia, who had the first, types a formula over it: hers stays, and he is told, his text to copy', async () => {
			const { insertLines } = await import('./structure')
			const group = await steppedGroup(noteText({ A1: 'cA', B1: 'cB', C1: 'cE', A2: 'r2' }), [20, 30, 10], true)
			const { a, b, c } = group.people
			const toldBy = noticesBy.length
			const hop = async (label: string) => {
				group.hops().find((one) => one.label === label)!.run(true)
				await settle()
			}
			c.session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
			a.session.type('C2', 'first')
			await settle()
			await hop('c → server')
			await hop('server → a')
			await hop('a → server')
			await hop('server → b')
			// (Both answered, and hold.)
			expect([a.view.liveAgreeing, b.view.liveAgreeing, cells(b).C2]).toEqual([true, true, 'first'])
			a.session.type('C2', 't30')
			b.session.type('C2', '=B2*1100')
			await settle()
			await drainGroup(group)
			acting = null
			expect(new Set([a, b, c].map((one) => one.ytext.toString())).size).toBe(1)
			for (const side of [a, b, c]) {
				expect(cells(side)).toEqual({ A2: 'cA', B2: 'cB', C2: 'cE', A3: 'r2', C3: '=B3*1100' })
				expect(linesOf(side, 'C3')).toEqual(['=B3*1100'])
			}
			expect(await offered(toldBy)).toEqual([{ who: 'a', message: "Oxidian: C3 was changed elsewhere at the same moment, so your text wasn't saved: t30", copy: 't30' }])
		})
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
