import { describe, expect, mock, test } from 'bun:test'
import type { TFile } from 'obsidian'
import { defaultSettings } from '../../settings/settings'
import { drawingBlock, readDrawingNote, type ParsedDrawing } from './format'
import type { DrawingElement } from './model'

/*
	`DrawingView` against a stand-in for Obsidian's `TextFileView`, whose `save`, `loadFile`,
	`onUnloadFile` and `setData` copy Obsidian 1.15.1's own (as `sheets/view.test.ts`'s do), over a vault
	held in memory. The editor (`mount.ts`) and the session's runes can't run here, so `DrawingSession`
	is a stand-in holding a drawing.
*/

/** What Obsidian's `TextFileView` does that the drawing view relies on (Obsidian 1.15.1). */
class TextFileViewStandIn {
	app: FakeApp
	file: TFile | null = null
	data: string | null = ''
	lastSavedData: string | null = null
	savePromise: Promise<void> | null = null
	dirty = false
	contentEl = { addClass() {}, empty() {} }
	scope: unknown = null
	constructor(public leaf: { app: FakeApp }) {
		this.app = leaf.app
	}
	get saving() {
		return this.savePromise !== null
	}
	registerEvent(ref: unknown) {
		void ref
	}
	register(cleanup: () => void) {
		void cleanup
	}
	requestSave() {
		this.dirty = true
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

/** The session, without runes: the drawing shown, and a change made in the editor. */
class SessionStandIn {
	drawing: ParsedDrawing = { version: 1, elements: [] }
	file: string | null = null
	path: string | null = null
	values: unknown = null
	chartContext: unknown = null
	valuesVersion = 0
	options: unknown = null
	syncNotice: unknown = null
	/** The session the last view made (its own field is private). */
	static last: SessionStandIn | null = null
	constructor(
		public host: unknown,
		public onChange: (drawing: ParsedDrawing) => void
	) {
		SessionStandIn.last = this
	}
	/** A change made in the editor. */
	edit(change: (elements: DrawingElement[]) => DrawingElement[]) {
		this.drawing = { ...this.drawing, elements: change(this.drawing.elements) }
		this.onChange(this.drawing)
	}
}

// (On top of the preload's stand-in, whose names the view's other imports reach for: `testing/obsidian-module.ts`.)
const preloaded = await import('obsidian')
mock.module('obsidian', () => ({
	...preloaded,
	TextFileView: TextFileViewStandIn,
	Component: class {},
	Scope: class {},
	Notice: class {},
	MarkdownRenderer: {},
	Menu: class {},
	Modal: class {},
	Setting: class {},
	setIcon: () => {},
	// Runs at once: the waits don't matter here.
	debounce: (fn: () => void) => Object.assign(() => fn(), { cancel() {}, run() {} })
}))
mock.module('./mount', () => ({ mountDrawing: () => () => {} }))
// (Every other export as it is: other test files read `drawingOptions` from it.)
const realSession = await import('./session.svelte')
mock.module('./session.svelte', () => ({ ...realSession, DrawingSession: SessionStandIn, registerShortcuts: () => {} }))

const { DrawingView } = await import('./view')

const rect: DrawingElement = { id: 'r1', type: 'rectangle', x: 0, y: 0, w: 100, h: 50 }
const pin: DrawingElement = { id: 'pz81q0ad', type: 'comment', x: 92, y: 7.5, w: 0, h: 0, thread: 'k3a9x2m1', on: { id: 'r1', fx: 0.92, fy: 0.15 } }

/** A drawing note's text holding `elements`, with `after` following the block (a comments section, say). */
const noteText = (elements: DrawingElement[], after = '') => `---\noxidian-drawing: true\n---\n${drawingBlock({ version: 1, elements })}\n${after}`

/** The elements a note's text holds. */
const elementsIn = (text: string) => readDrawingNote(text).drawing.elements

type FakeApp = ReturnType<typeof fakeApp>['app']

/**
 * A vault in memory: `outside()` writes a note as sync or another pane would. `duringWrite` runs while a
 * save's write is under way (after the text landed, before the save finishes).
 */
function fakeApp(notes: Record<string, string>) {
	const disk = new Map(Object.entries(notes).map(([name, text]) => [`${name}.md`, text]))
	const files = new Map([...disk.keys()].map((path) => [path, { path, basename: path.replace(/\.md$/, ''), extension: 'md' } as unknown as TFile]))
	let views: { onModify(file: TFile): void }[] = []
	const state = { duringWrite: null as (() => Promise<void>) | null }
	const modified = (file: TFile) => {
		for (const view of views) view.onModify(file)
	}
	const noEvents = { on: () => ({ off() {} }) }
	const app = {
		vault: {
			read: async (file: TFile) => disk.get(file.path)!,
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
		metadataCache: noEvents,
		workspace: { ...noEvents, trigger: () => {} },
		scope: {},
		loadLocalStorage: () => null,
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
		watch: (view: { onModify(file: TFile): void }) => void (views = [view])
	}
}

/** What `TextFileView` has at run time beyond Obsidian's typings (`loadFile` opens a note in the view). */
type LoadsFiles = { loadFile(file: TFile | null): Promise<boolean> }

/** A drawing view in the stand-in vault, with the note `name` open. */
async function openView(notes: Record<string, string>, name: string) {
	const vault = fakeApp(notes)
	const settings = { ...defaultSettings, variables: { ...defaultSettings.variables, enabled: false } }
	const plugin = { settings: { data: settings, onChange: () => () => {} } }
	const view = new DrawingView({ app: vault.app } as never, plugin as never, {} as never, { openAsMarkdown() {} })
	await view.onOpen()
	vault.watch(view)
	const opened = view as typeof view & LoadsFiles
	await opened.loadFile(vault.file(name))
	return { vault, view: opened, session: SessionStandIn.last! }
}

/** Lets queued saves and outside changes run. */
const settle = () => Bun.sleep(5)

describe('saving while a change arrives from elsewhere', () => {
	test('a change landing while our save is under way is taken in once the save is done', async () => {
		const { vault, view, session } = await openView({ Sketch: noteText([rect]) }, 'Sketch')
		session.edit((elements) => elements.map((el) => ({ ...el, x: 40 })))
		// Another device saw our save and added a pin (with its thread's line) before ours had finished.
		const section = '\n<!-- oxidian-comments\n{"id":"k3a9x2m1","type":"thread"}\n-->\n'
		vault.state.duringWrite = async () => vault.outside('Sketch', noteText([{ ...rect, x: 40 }, pin], section))
		await view.save()
		await settle()
		expect(session.drawing.elements).toEqual([{ ...rect, x: 40 }, pin])
		// What's on disk still holds both, and the thread's line.
		expect(elementsIn(vault.disk('Sketch'))).toEqual([{ ...rect, x: 40 }, pin])
		expect(vault.disk('Sketch')).toContain('{"id":"k3a9x2m1","type":"thread"}')
	})

	test('our own save’s write isn’t taken for an outside change', async () => {
		const { vault, view, session } = await openView({ Sketch: noteText([rect]) }, 'Sketch')
		session.edit((elements) => elements.map((el) => ({ ...el, x: 40 })))
		const edited = session.drawing
		await view.save()
		await settle()
		// (Taken in, it would be a new drawing object, which clears the editor's undo history.)
		expect(session.drawing).toBe(edited)
		expect(elementsIn(vault.disk('Sketch'))).toEqual([{ ...rect, x: 40 }])
	})

	test('a change from elsewhere with no unsaved change here is shown as it is', async () => {
		const { vault, session } = await openView({ Sketch: noteText([rect]) }, 'Sketch')
		vault.outside('Sketch', noteText([rect, pin]))
		await settle()
		expect(session.drawing.elements).toEqual([rect, pin])
	})
})
