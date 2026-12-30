import { afterAll, describe, expect, mock, spyOn, test } from 'bun:test'
import { join } from 'node:path'
import type { TFile } from 'obsidian'
import { compileRunes } from '../../testing/rune-modules'
import { heldTimers, throwingPlaces, throwingView, until } from '../../testing/throwing-view'
import { lastHere } from '../../shared/disk-seen'
import { toldAfter } from '../../shared/not-saved'
import type { CommentsStore as Store } from '../comments/store.svelte'
import { defaultSettings } from '../../settings/settings'
import { drawingBlock, readDrawingNote, writeDrawingNote, type ParsedDrawing } from './format'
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
	async onClose() {
		await this.loadFile(null)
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
	/** Ends text being typed; the editor's own, gone with it (`Drawing.svelte`). */
	finishTyping: (() => void) | null = null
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
/** Every notice shown, by its text. */
const notices: string[] = []
/** Those taken off the screen again (`NotSaved`). */
const hidden: string[] = []
mock.module('obsidian', () => ({
	...preloaded,
	TextFileView: TextFileViewStandIn,
	Component: class {},
	// (Keys register nowhere, so the real `registerShortcuts` runs: a module mock stays for every later test file,
	// and `pdf/view/keys.test.ts` reads the editor's keys from the real one.)
	Scope: class {
		register() {}
	},
	Notice: class {
		containerEl = { classList: { add() {} }, ownerDocument: { createElement: () => ({ addEventListener() {} }) }, insertBefore() {} }
		messageEl = { addEventListener() {} }
		constructor(private message: string) {
			notices.push(message)
		}
		hide() {
			hidden.push(this.message)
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
mock.module('./mount', () => ({ mountDrawing: (_el: unknown, session: SessionStandIn) => () => void (session.finishTyping = null) }))
// (Every other export as it is: other test files read `drawingOptions` from it.)
const realSession = await import('./session.svelte')
mock.module('./session.svelte', () => ({ ...realSession, DrawingSession: SessionStandIn }))

const { DrawingView } = await import('./view')

const rect: DrawingElement = { id: 'r1', type: 'rectangle', x: 0, y: 0, w: 100, h: 50 }
const pin: DrawingElement = { id: 'pz81q0ad', type: 'comment', x: 92, y: 7.5, w: 0, h: 0, thread: 'k3a9x2m1', on: { id: 'r1', fx: 0.92, fy: 0.15 } }

/** A drawing note's text holding `elements`, with `after` following the block (a comments section, say). */
const noteText = (elements: DrawingElement[], after = '') => `---\noxidian-drawing: true\n---\n${drawingBlock({ version: 1, elements })}\n${after}`

/** The same as a view saves it. */
const written = (elements: DrawingElement[]) => writeDrawingNote(noteText(elements), { version: 1, elements })

/** An element no note's text can be made with: JSON has no big integers. */
const unwritable = { ...rect, id: 'odd', x: 1n } as unknown as DrawingElement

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
type LoadsFiles = { loadFile(file: TFile | null): Promise<boolean>; dirty: boolean }

/** A drawing view in the stand-in vault, with the note `name` open. */
async function openView(notes: Record<string, string>, name: string, extra: Record<string, unknown> = {}) {
	const vault = fakeApp(notes)
	const settings = { ...defaultSettings, variables: { ...defaultSettings.variables, enabled: false } }
	const plugin = { settings: { data: settings, onChange: () => () => {} }, ...extra }
	const view = new DrawingView({ app: vault.app } as never, plugin as never, {} as never, { openAsMarkdown() {} })
	await view.onOpen()
	vault.watch(view)
	const opened = view as typeof view & LoadsFiles
	await opened.loadFile(vault.file(name))
	return { vault, view: opened, session: SessionStandIn.last! }
}

/** Lets queued saves and outside changes run. */
const settle = () => Bun.sleep(5)

/** `session` can't show a drawing with `pin` in it while `now`. */
function pinThrows(session: SessionStandIn): { now: boolean } {
	let shown = session.drawing
	const throws = { now: true }
	Object.defineProperty(session, 'drawing', {
		configurable: true,
		get: () => shown,
		set: (next: ParsedDrawing) => {
			if (throws.now && next.elements.some((el) => el.id === pin.id)) throw new TypeError('put in by a test')
			shown = next
		}
	})
	return throws
}

/**
 * A view on `Sketch` whose drawing can't take in `pin` until `throws.now` is false, after another device put it in the
 * file (`theirs`). `Other` is a second drawing.
 */
async function withPinThatThrows() {
	const opened = await openView({ Sketch: noteText([rect]), Other: noteText([]) }, 'Sketch')
	const throws = pinThrows(opened.session)
	const theirs = noteText([rect, pin])
	opened.vault.outside('Sketch', theirs)
	await settle()
	return { ...opened, throws, theirs }
}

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

	test('opened with two lines for one shape, the words that aren’t shown are told before they go; a place alone isn’t', async () => {
		const from = notices.length
		const lines = [{ ...rect, text: 'One' }, { ...rect, text: 'Two' }, pin, { ...pin, x: 5 }]
		const { vault, view, session } = await openView({ Sketch: noteText(lines) }, 'Sketch')
		expect(notices.slice(from)).toEqual(['Oxidian: Two people changed one shape in “Sketch” at the same moment. The other is shown: One\nThis one isn’t: Two'])
		session.edit((elements) => elements.map((el) => (el.id === 'r1' ? { ...el, x: 40 } : el)))
		await view.save()
		expect(elementsIn(vault.disk('Sketch'))).toEqual([{ ...rect, text: 'One', x: 40 }, pin])
		expect(vault.disk('Sketch')).not.toContain('Two')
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

	test('a change from elsewhere that can\'t be taken in isn\'t written over by a save: it is taken in first, or nothing is written', async () => {
		const said = spyOn(console, 'error').mockImplementation(() => {})
		try {
			const { vault, view, session, throws, theirs } = await withPinThatThrows()
			session.edit((elements) => elements.map((el) => ({ ...el, x: 40 })))
			await expect(view.save()).rejects.toThrow('put in by a test')
			expect(vault.disk('Sketch')).toBe(theirs)
			throws.now = false
			await view.save()
			expect(elementsIn(vault.disk('Sketch'))).toEqual([{ ...rect, x: 40 }, pin])
			expect(session.drawing.elements).toEqual([{ ...rect, x: 40 }, pin])
		} finally {
			said.mockRestore()
		}
	})

	test('going to another note with such a change: the drawing stays, can be drawn in and copied from, and is left once it is saved', async () => {
		const said = spyOn(console, 'error').mockImplementation(() => {})
		const from = notices.length
		try {
			const { vault, view, session, throws, theirs } = await withPinThatThrows()
			session.edit((elements) => elements.map((el) => ({ ...el, x: 40 })))
			await expect(view.loadFile(vault.file('Other'))).rejects.toThrow('put in by a test')
			expect([view.file?.path, vault.disk('Sketch'), notices.slice(from)]).toEqual(['Sketch.md', theirs, ['Oxidian: this drawing couldn’t be saved, so it stays open here with your changes.']])
			session.edit((elements) => elements.map((el) => ({ ...el, y: 30 })))
			expect(elementsIn(view.getViewData())).toEqual([{ ...rect, x: 40, y: 30 }])
			throws.now = false
			await view.loadFile(vault.file('Other'))
			expect(view.file?.path).toBe('Other.md')
			expect(elementsIn(vault.disk('Sketch'))).toEqual([{ ...rect, x: 40, y: 30 }, pin])
			expect(notices.slice(from)).toHaveLength(1)
		} finally {
			said.mockRestore()
		}
	})

	test('with everything of hers saved, such a change doesn’t keep her on the drawing: she goes to another note, told nothing', async () => {
		const said = spyOn(console, 'error').mockImplementation(() => {})
		const from = notices.length
		try {
			const { vault, view, session, throws, theirs } = await withPinThatThrows()
			await view.loadFile(vault.file('Other'))
			expect([view.file?.path, vault.disk('Sketch')]).toEqual(['Other.md', theirs])
			expect(notices.slice(from)).toEqual([])
			expect([throws.now, session.drawing.elements]).toEqual([true, []])
		} finally {
			said.mockRestore()
		}
	})

	test('closed with such a change: tried once more, then told her changes aren’t in the note, and that the text to copy may lack what others changed', async () => {
		const said = spyOn(console, 'error').mockImplementation(() => {})
		const from = notices.length
		try {
			const { vault, view, session, theirs } = await withPinThatThrows()
			session.edit((elements) => elements.map((el) => ({ ...el, x: 40 })))
			await expect(view.onClose()).rejects.toThrow('put in by a test')
			expect(notices.slice(from)).toEqual([])
			expect(view.dirty).toBe(true)
			await expect(view.save()).rejects.toThrow('put in by a test')
			await view.save()
			expect(notices.slice(from)).toEqual(['Oxidian: “Sketch” couldn’t be saved as it closed, so your latest changes aren’t in the note. Copy gives the note’s text with them in, but it may lack what others changed since.'])
			expect(vault.disk('Sketch')).toBe(theirs)
		} finally {
			said.mockRestore()
		}
	})

	// Mutants killed: the notice left on the screen; started again by the save after the close.
	test('told that it can’t be saved, then closed: that notice goes, and doesn’t come back for a view that is gone', async () => {
		const said = spyOn(console, 'error').mockImplementation(() => {})
		const timers = heldTimers(toldAfter)
		try {
			const { view, session } = await withPinThatThrows()
			session.edit((elements) => elements.map((el) => ({ ...el, x: 40 })))
			const [from, gone] = [notices.length, hidden.length]
			timers.run()
			await settle()
			const cantBeSaved = "Oxidian: Sketch can't be saved right now. Copy what you've drawn since, then close it and open it again."
			expect(notices.slice(from)).toEqual([cantBeSaved])
			await expect(view.onClose()).rejects.toThrow('put in by a test')
			expect(hidden.slice(gone)).toEqual([cantBeSaved])
			await expect(view.save()).rejects.toThrow('put in by a test')
			expect(timers.run()).toBe(0)
		} finally {
			timers.stop()
			said.mockRestore()
		}
	})

	// Mutant killed: the typing ended after the editor, which holds it, is gone.
	test('closed while a text is being typed: it is in the note', async () => {
		const { vault, view, session } = await openView({ Sketch: noteText([rect]) }, 'Sketch')
		session.finishTyping = () => session.edit((elements) => [...elements, { ...rect, id: 't1', type: 'text', text: 'typed' }])
		await view.onClose()
		expect(elementsIn(vault.disk('Sketch')).map((el) => el.text)).toEqual([undefined, 'typed'])
	})

	test('closed once what couldn’t be written is gone again: it is saved, and nobody is told', async () => {
		const said = spyOn(console, 'error').mockImplementation(() => {})
		const from = notices.length
		try {
			const { vault, view, session } = await openView({ Sketch: noteText([rect]) }, 'Sketch')
			expect(() => session.edit((elements) => [...elements, unwritable])).toThrow('BigInt')
			await expect(view.save()).rejects.toThrow('BigInt')
			session.edit((elements) => elements.filter((el) => el.id !== unwritable.id).map((el) => ({ ...el, x: 40 })))
			await view.onClose()
			expect(elementsIn(vault.disk('Sketch'))).toEqual([{ ...rect, x: 40 }])
			expect(notices.slice(from)).toEqual([])
		} finally {
			said.mockRestore()
		}
	})

	// Mutant killed: the save after the close writes what the view had as it closed.
	test('closed while another program holds the file for a moment: the save after it writes hers beside what came since', async () => {
		const { vault, view, session } = await openView({ Sketch: noteText([rect]) }, 'Sketch')
		session.edit((elements) => elements.map((el) => ({ ...el, x: 40 })))
		const { modify } = vault.app.vault
		vault.app.vault.modify = () => Promise.reject(new Error('EBUSY'))
		await expect(view.onClose()).rejects.toThrow('EBUSY')
		vault.app.vault.modify = modify
		// (Closed, it hears of no change any more.)
		vault.watch({ onModify() {} })
		vault.outside('Sketch', noteText([rect, pin]))
		expect(view.dirty).toBe(true)
		await view.save()
		expect(elementsIn(vault.disk('Sketch'))).toEqual([{ ...rect, x: 40 }, pin])
		// (Later still, what the file holds is somebody else's.)
		vault.outside('Sketch', noteText([pin]))
		await view.save()
		expect(elementsIn(vault.disk('Sketch'))).toEqual([pin])
	})

	// Mutants killed: an open drawing always counts as unsaved, or never.
	test('it counts as unsaved from a change until that is saved, and not for being open', async () => {
		const { anythingUnsaved } = await import('../../shared/quit-saves')
		// (What the tests before left unsaved is saved.)
		await (await import('../../testing/quit')).quitObsidian()
		const { view, session } = await openView({ Sketch: noteText([rect]) }, 'Sketch')
		// (Its own say alone: Obsidian's `dirty` is asked of the panes.)
		const isUnsaved = () => anythingUnsaved({ app: { workspace: { iterateAllLeaves() {} } } } as never)
		expect(isUnsaved()).toBe(false)
		session.edit((elements) => elements.map((el) => ({ ...el, x: 40 })))
		expect(isUnsaved()).toBe(true)
		await view.save()
		expect(isUnsaved()).toBe(false)
	})

	// Mutant killed: left to the save two seconds later, which never comes.
	test('the same, and Obsidian quits before that save: both are in the note by then', async () => {
		const { quitObsidian } = await import('../../testing/quit')
		const { vault, view, session } = await openView({ Sketch: noteText([rect]) }, 'Sketch')
		session.edit((elements) => elements.map((el) => ({ ...el, x: 40 })))
		const { modify } = vault.app.vault
		vault.app.vault.modify = () => Promise.reject(new Error('EBUSY'))
		await expect(view.onClose()).rejects.toThrow('EBUSY')
		vault.app.vault.modify = modify
		vault.watch({ onModify() {} })
		vault.outside('Sketch', noteText([rect, pin]))
		await quitObsidian()
		expect(elementsIn(vault.disk('Sketch'))).toEqual([{ ...rect, x: 40 }, pin])
	})

	// Mutant killed: nothing said where the file can't be written at all.
	test('closed while another program holds the file for longer: told, with the note’s text to copy, once', async () => {
		const from = notices.length
		const { vault, view, session } = await openView({ Sketch: noteText([rect]) }, 'Sketch')
		session.edit((elements) => elements.map((el) => ({ ...el, x: 40 })))
		vault.app.vault.modify = () => Promise.reject(new Error('EBUSY'))
		await expect(view.onClose()).rejects.toThrow('EBUSY')
		expect(notices.slice(from)).toEqual([])
		await expect(view.save()).rejects.toThrow('EBUSY')
		await view.save()
		expect(notices.slice(from)).toEqual(['Oxidian: “Sketch” couldn’t be saved as it closed, so your latest changes aren’t in the note. Copy gives the note’s text with them in, but it may lack what others changed since.'])
	})

	test('a change from elsewhere with no unsaved change here is shown as it is', async () => {
		const { vault, session } = await openView({ Sketch: noteText([rect]) }, 'Sketch')
		vault.outside('Sketch', noteText([rect, pin]))
		await settle()
		expect(session.drawing.elements).toEqual([rect, pin])
	})
})

/*
	Comments through the view's own save path (U6, impl-plan §1 "Drawing view"): `writeComments` runs in
	turn with saves and outside changes, saves a pending drawing change on its own first, and refuses an
	unclosed block.
*/

const thread = (id: string, by = 'a') => `{"id":"${id}","type":"thread","by":"${by}","name":"${by}","at":"2026-01-01T00:00:00.000Z"}`
const reply = (id: string, of: string, by: string) => `{"id":"${id}","type":"message","thread":"${of}","by":"${by}","name":"${by}","at":"2026-01-01T00:01:00.000Z","text":"hi"}`
const comments = (...lines: string[]) => `\n<!-- oxidian-comments\n${lines.join('\n')}\n-->\n`
/** A section edit appending `line` before the first comments section's closing line. */
const appending = (line: string) => (text: string) => {
	const at = text.lastIndexOf('-->\n')
	return [{ from: at, to: at, insert: `${line}\n` }]
}

/** A drawing view over the stand-in vault, with every write it makes recorded. */
async function openRecording(notes: Record<string, string>, name: string) {
	const opened = await openView(notes, name)
	const writes: string[] = []
	const modify = opened.vault.app.vault.modify
	opened.vault.app.vault.modify = async (file: TFile, text: string) => {
		writes.push(text)
		await modify(file, text)
	}
	return { ...opened, writes }
}

describe('writing comments through the drawing view', () => {
	test('a reply with a drawing change pending: the drawing is saved on its own first, then the reply', async () => {
		const { vault, view, session, writes } = await openRecording({ Sketch: noteText([rect, pin], comments(thread('k3a9x2m1'))) }, 'Sketch')
		session.edit((elements) => elements.map((el) => (el.id === 'r1' ? { ...el, x: 40 } : el)))
		await view.writeComments(appending(reply('m1aaaaaa', 'k3a9x2m1', 'a')))
		expect(writes).toHaveLength(2)
		expect(elementsIn(writes[0])[0]).toMatchObject({ x: 40 })
		expect(writes[0]).not.toContain('m1aaaaaa')
		expect(writes[1]).toContain('m1aaaaaa')
		expect(vault.disk('Sketch')).toBe(writes[1])
	})

	test('a new pin and its thread’s first lines go out in one save', async () => {
		const { view, session, writes } = await openRecording({ Sketch: noteText([rect]) }, 'Sketch')
		await view.writeComments(
			(text) => [{ from: text.length, to: text.length, insert: comments(thread('k3a9x2m1')) }],
			() => session.edit((elements) => [...elements, pin])
		)
		expect(writes).toHaveLength(1)
		expect(elementsIn(writes[0])).toEqual([rect, pin])
		expect(writes[0]).toContain(thread('k3a9x2m1'))
	})

	test('an unclosed block refuses, and nothing is written', async () => {
		const unclosed = `---\noxidian-drawing: true\n---\n\`\`\`oxidian-drawing\n{"version":1}\n${JSON.stringify(rect)}\n`
		const { view, session, writes } = await openRecording({ Sketch: unclosed }, 'Sketch')
		expect(view.cannotWriteComments()).toContain("isn't closed")
		let blockRan = false
		await expect(view.writeComments(appending(thread('k3a9x2m1')), () => (blockRan = true))).rejects.toThrow("isn't closed")
		expect(blockRan).toBe(false)
		expect(writes).toEqual([])
		expect(session.drawing.elements).toEqual([rect])
	})

	test('two devices replying, each through its own view: both replies end up on both', async () => {
		const start = noteText([rect, pin], comments(thread('k3a9x2m1')))
		const a = await openRecording({ Sketch: start }, 'Sketch')
		const b = await openRecording({ Sketch: start }, 'Sketch')
		// Each replies on its own device; B also moves a shape, not yet saved.
		b.session.edit((elements) => elements.map((el) => (el.id === 'r1' ? { ...el, y: 90 } : el)))
		await a.view.writeComments(appending(reply('maaaaaaa', 'k3a9x2m1', 'a')))
		await b.view.writeComments(appending(reply('mbbbbbbb', 'k3a9x2m1', 'b')))
		// Sync brings each device the other's file, merged as sync merges comment lines (both kept, in order).
		const merged = b.vault.disk('Sketch').replace('-->\n', `${reply('maaaaaaa', 'k3a9x2m1', 'a')}\n-->\n`)
		a.vault.outside('Sketch', merged)
		b.vault.outside('Sketch', merged)
		await settle()
		for (const device of [a, b]) {
			const text = device.view.getViewData()
			expect(text).toContain('maaaaaaa')
			expect(text).toContain('mbbbbbbb')
			expect(elementsIn(text)[0]).toMatchObject({ y: 90 })
		}
		// And a third reply on A builds on what it now has.
		await a.view.writeComments(appending(reply('mccccccc', 'k3a9x2m1', 'a')))
		for (const id of ['maaaaaaa', 'mbbbbbbb', 'mccccccc']) expect(a.vault.disk('Sketch')).toContain(id)
	})

	test('a reply landing from elsewhere during our comment save is taken in once the save is done', async () => {
		const { vault, view } = await openRecording({ Sketch: noteText([rect, pin], comments(thread('k3a9x2m1'))) }, 'Sketch')
		vault.state.duringWrite = async () => vault.outside('Sketch', noteText([rect, pin], comments(thread('k3a9x2m1'), reply('mours000', 'k3a9x2m1', 'a'), reply('mtheirs0', 'k3a9x2m1', 'b'))))
		await view.writeComments(appending(reply('mours000', 'k3a9x2m1', 'a')))
		await settle()
		expect(view.getViewData()).toContain('mtheirs0')
	})
})

// Mutant killed: the view's editor given no colour host (its colour menus would lose their tabs and My Palette).
test("the view's colour menus keep their tab on the device and My Palette in the plugin's settings", async () => {
	const { session } = await openView({ Sketch: noteText([rect]) }, 'Sketch', { app: fakeApp({}).app })
	const colors = (session.host as { colors?: { tab(): string; palette(): readonly string[] } }).colors
	expect(colors?.palette()).toBe(defaultSettings.colors.palette)
	expect(colors?.tab()).toBe('faded')
})

describe("the view's drawing and comments", () => {
	test('without the comments UI the drawing gets no overlay and no comments (the editor as it was)', async () => {
		const { session } = await openView({ Sketch: noteText([rect]) }, 'Sketch')
		const host = session.host as { overlay?: unknown; comments?: unknown }
		expect(host.overlay).toBeUndefined()
		expect(host.comments).toBeUndefined()
	})

	test('with it, one comments host is both, reading the note’s text and hearing it change', async () => {
		const attached: unknown[] = []
		const ui = { attach: (host: unknown) => (attached.push(host), () => {}), gate: () => null }
		const { vault, view, session } = await openView({ Sketch: noteText([rect]) }, 'Sketch', { comments: ui })
		const host = session.host as { overlay?: { mount(el: unknown): void }; comments?: { text(): string; subscribe(f: (what: string) => void): () => void } }
		expect(host.overlay).toBe(host.comments as never)
		host.overlay!.mount({ clientWidth: 100, clientHeight: 100 })
		expect(attached).toEqual([host.comments])
		const heard: string[] = []
		host.comments!.subscribe((what) => heard.push(what))
		const changed = noteText([rect], comments(thread('k3a9x2m1')))
		vault.outside('Sketch', changed)
		await settle()
		expect(host.comments!.text()).toBe(view.getViewData())
		expect(host.comments!.text()).toContain('k3a9x2m1')
		expect(heard).toContain('text')
	})
})

describe('a note ending inside an unclosed code block', () => {
	test('refuses comments even though the drawing block is closed', async () => {
		const { view, writes } = await openRecording({ Sketch: noteText([rect], '\n```js\nlet a = 1\n') }, 'Sketch')
		expect(view.cannotWriteComments()).toContain('code block')
		await expect(view.writeComments(appending(thread('k3a9x2m1')))).rejects.toThrow('code block')
		expect(writes).toEqual([])
	})
})

/*
	The comments store keys a host by its path when it attaches (`CommentsStore.attach`), and Obsidian opens a
	view (and the editor mounts its overlay) before it reads the note into it: these use the REAL store, so a
	host attached under '' (or under the old name after a rename) shows and saves nothing.
*/

const runes = await compileRunes(join(import.meta.dir, '../comments'), ['store'])
const { CommentsStore } = await runes.load<{ CommentsStore: typeof Store }>('store')
afterAll(() => runes.remove())

/** A drawing view whose overlay is mounted when Obsidian opens it (before its note is read), over the real store. */
async function openWithStore(notes: Record<string, string>, name: string) {
	const store = new CommentsStore({ author: () => ({ by: 'a', name: 'a' }), gate: () => null })
	const attached: string[] = []
	const ui = {
		attach: (host: { path: string }) => {
			attached.push(host.path)
			return store.attach(host as never)
		},
		gate: () => null
	}
	const vault = fakeApp(notes)
	const settings = { ...defaultSettings, variables: { ...defaultSettings.variables, enabled: false } }
	const plugin = { settings: { data: settings, onChange: () => () => {} }, comments: ui }
	const view = new DrawingView({ app: vault.app } as never, plugin as never, {} as never, { openAsMarkdown() {} }) as InstanceType<typeof DrawingView> & LoadsFiles
	await view.onOpen()
	vault.watch(view)
	const host = SessionStandIn.last!.host as { overlay: { mount(el: unknown): void; unmount(): void } }
	// (What `mountDrawing` does in `onOpen`: the editor mounts, and gives the host its layer.)
	host.overlay.mount({ clientWidth: 100, clientHeight: 100 })
	await view.loadFile(vault.file(name))
	/** The ids of the threads the store holds for `path`, or null when it holds nothing there. */
	const threadsAt = (path: string) => store.fileFor(path)?.threads.map((t) => t.id) ?? null
	return { vault, view, host, store, attached, threadsAt }
}

describe('the comments of the note shown (mutant: the host attached under the path it had when the overlay mounted)', () => {
	test('a pin’s thread is found under the note’s path once it is read, and nothing is kept under no path', async () => {
		const { threadsAt, attached } = await openWithStore({ Sketch: noteText([rect, pin], comments(thread('k3a9x2m1'))) }, 'Sketch')
		expect(threadsAt('Sketch.md')).toEqual(['k3a9x2m1'])
		expect(threadsAt('')).toBeNull()
		expect(attached).toEqual(['Sketch.md'])
	})

	test('renamed, its threads follow it to the new path', async () => {
		const { vault, view, threadsAt } = await openWithStore({ Sketch: noteText([rect, pin], comments(thread('k3a9x2m1'))) }, 'Sketch')
		const file = vault.file('Sketch') as unknown as { path: string; basename: string }
		file.path = 'Plans/Sketch 2.md'
		file.basename = 'Sketch 2'
		await view.onRename(file as never)
		expect(threadsAt('Plans/Sketch 2.md')).toEqual(['k3a9x2m1'])
		expect(threadsAt('Sketch.md')).toBeNull()
	})

	test('another note opened in the same tab shows its own threads, and the first note’s are let go untouched', async () => {
		const notes = { Sketch: noteText([rect, pin], comments(thread('k3a9x2m1'))), Other: noteText([rect], comments(thread('q7w8e9r0'))) }
		const { vault, view, store, threadsAt } = await openWithStore(notes, 'Sketch')
		const first = store.fileFor('Sketch.md')!
		await view.loadFile(vault.file('Other'))
		expect(threadsAt('Other.md')).toEqual(['q7w8e9r0'])
		expect(threadsAt('Sketch.md')).toBeNull()
		// (Never fed the other note's text while it was still attached under the first one's path.)
		expect(first.threads.map((t) => t.id)).toEqual(['k3a9x2m1'])
	})
})

/*
	Two people with one drawing open, each in a real `DrawingView` bound live (`LiveText`, as sync's
	`ViewBindings` binds it) to their own copy of the note's Yjs document, the copies reaching each other after
	a few milliseconds as the server passes updates on.
*/
const { Awareness } = await import('y-protocols/awareness')
const Y = await import('yjs')
const { LiveText } = await import('@oxidian/sync-client')

describe('two people in one drawing, live', () => {
	/** One person: their view and vault, bound live to `doc` (their copy of the note's document). */
	async function person(text: string, doc: InstanceType<typeof Y.Doc>) {
		const opened = await openView({ Sketch: text }, 'Sketch')
		const ytext = doc.getText('content')
		const note = { fileId: 'f1', doc, text: ytext, segments: () => [ytext], keys: () => ['f1'], onLayout() {}, awareness: new Awareness(new Y.Doc()), level: 'edit' as const, onClosed() {}, close() {} }
		const { view } = opened
		view.liveAttach({ changed: () => live.changed(), awareness: note.awareness, readOnly: false })
		const bound = throwingView({ text: () => view.liveText(), incoming: (t) => view.liveIncoming(t), sent: (t) => view.liveSent(t), failing: (now) => view.liveFailing(now), valid: () => view.liveFile() === 'Sketch.md', recordOf: (line) => view.liveRecordOf(line) })
		const live = new LiveText(note as never, bound.view)
		return { ...opened, doc, ytext, live, throws: bound.throws }
	}

	/**
	 * Two people with the same starting document, whose updates reach each other after `ms`. While `offline()`, each one's
	 * updates wait, in order, until `online()`.
	 */
	async function pair(text: string, ms = 3) {
		const held: (() => void)[] = []
		let away = false
		const first = new Y.Doc()
		first.getText('content').insert(0, text)
		const second = new Y.Doc()
		Y.applyUpdate(second, Y.encodeStateAsUpdate(first))
		const relay = (from: InstanceType<typeof Y.Doc>, to: InstanceType<typeof Y.Doc>) =>
			from.on('update', (update: Uint8Array, origin: unknown) => {
				if (origin === 'net') return
				const deliver = () => void setTimeout(() => Y.applyUpdate(to, update, 'net'), ms)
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
		return { a: await person(text, first), b: await person(text, second), offline, online }
	}

	const shapes = (p: { session: SessionStandIn }) => Object.fromEntries(p.session.drawing.elements.map((e) => [e.id, e]))

	test("one person's new shape shows in the other's drawing at once, before any save", async () => {
		const { a, b } = await pair(noteText([rect]))
		a.session.edit((els) => [...els, { id: 'e1', type: 'ellipse', x: 10, y: 10, w: 5, h: 5 }])
		await Bun.sleep(30)
		expect(shapes(b).e1).toBeTruthy()
		expect(elementsIn(b.vault.disk('Sketch')).map((e) => e.id)).toEqual(['r1'])
	})

	test('it says that the file changed until it has read it, also where reading it fails', async () => {
		const said = spyOn(console, 'error').mockImplementation(() => {})
		const { a } = await pair(noteText([rect]))
		const { view, vault } = a
		const files = (view as unknown as { app: { vault: { read: (file: TFile) => Promise<string> } } }).app.vault
		const read = files.read.bind(files)
		expect(view.liveUnread()).toBe(false)
		let release = () => {}
		files.read = async (file) => (await new Promise<void>((done) => (release = done)), read(file))
		vault.outside('Sketch', noteText([{ ...rect, x: 40 }]))
		expect(view.liveUnread()).toBe(true)
		await Bun.sleep(5)
		expect(view.liveUnread()).toBe(true)
		release()
		await Bun.sleep(5)
		expect([view.liveUnread(), shapes(a).r1.x]).toEqual([false, 40])

		files.read = async () => Promise.reject(new Error('put in by a test'))
		vault.outside('Sketch', noteText([{ ...rect, x: 50 }]))
		await Bun.sleep(5)
		expect(view.liveUnread()).toBe(true)
		files.read = read
		vault.outside('Sketch', noteText([{ ...rect, x: 60 }]))
		await Bun.sleep(5)
		expect([view.liveUnread(), shapes(a).r1.x]).toEqual([false, 60])
		said.mockRestore()
	})

	test.each(['which change nothing else', 'with a shape of its own'])('a program saves the note with Windows line endings, %s: what the other changes at that moment stays, and nobody gets them', async (how) => {
		const two: DrawingElement = { id: 'r2', type: 'rectangle', x: 200, y: 0, w: 10, h: 10 }
		const text = noteText([rect, two])
		const its = how.startsWith('with') ? noteText([rect, two, pin]) : text
		const { a, b, offline, online } = await pair(text)
		offline()
		a.vault.outside('Sketch', its.replaceAll('\n', '\r\n'))
		b.session.edit((els) => els.map((e) => (e.id === 'r1' ? { ...e, x: 40 } : e)))
		await Bun.sleep(10)
		online()
		await Bun.sleep(30)
		for (const { session, ytext } of [a, b]) {
			expect(elementsIn(ytext.toString())).toEqual(session.drawing.elements)
			expect(session.drawing.elements).toEqual([{ ...rect, x: 40 }, two, ...(its === text ? [] : [pin])])
			expect(ytext.toString()).not.toContain('\r')
		}
	})

	test('two people moving different shapes at the same moment keep both moves', async () => {
		const two: DrawingElement = { id: 'r2', type: 'rectangle', x: 200, y: 0, w: 10, h: 10 }
		const { a, b } = await pair(noteText([rect, two]), 20)
		a.session.edit((els) => els.map((e) => (e.id === 'r1' ? { ...e, x: 40 } : e)))
		b.session.edit((els) => els.map((e) => (e.id === 'r2' ? { ...e, y: 77 } : e)))
		await Bun.sleep(150)
		expect(shapes(a).r1.x).toBe(40)
		expect(shapes(a).r2.y).toBe(77)
		expect(shapes(b)).toEqual(shapes(a))
		expect(a.ytext.toString()).toBe(b.ytext.toString())
	})

	test('two people moving the same shape at the same moment end up with one position, never digits of both', async () => {
		const { a, b } = await pair(noteText([{ ...rect, x: 40 }]), 20)
		a.session.edit((els) => els.map((e) => ({ ...e, x: 25 })))
		b.session.edit((els) => els.map((e) => ({ ...e, x: 70 })))
		await Bun.sleep(150)
		expect([25, 70]).toContain(shapes(a).r1.x)
		expect(shapes(b).r1.x).toBe(shapes(a).r1.x)
	})

	test('two people moving a shape again and again at the same moments never lose it', async () => {
		const { a, b, offline, online } = await pair(noteText([rect, pin]), 1)
		for (let x = 1; x <= 12; x++) {
			offline()
			// (Every other time one of them moves something else.)
			a.session.edit((els) => els.map((e) => (e.id === 'r1' ? { ...e, x: x % 3 } : e)))
			b.session.edit((els) => els.map((e) => (e.id === (x % 2 ? 'r1' : 'pz81q0ad') ? { ...e, x: 2 - (x % 3) } : e)))
			await Bun.sleep(0)
			online()
			await Bun.sleep(5)
			expect(Object.keys(shapes(a)).sort()).toEqual(['pz81q0ad', 'r1'])
			expect(shapes(b)).toEqual(shapes(a))
		}
	})

	test('two people writing in the same shape at the same moment: whose words aren’t shown is told, with them to copy', async () => {
		const { a, b } = await pair(noteText([{ ...rect, text: 'Start' }]), 20)
		const from = notices.length
		a.session.edit((els) => els.map((e) => ({ ...e, text: 'Mine' })))
		b.session.edit((els) => els.map((e) => ({ ...e, text: 'Hers' })))
		await Bun.sleep(150)
		const shown = shapes(a).r1.text
		expect(shapes(b).r1.text).toBe(shown)
		const lost = shown === 'Mine' ? 'Hers' : 'Mine'
		expect(notices.slice(from)).toEqual([`Oxidian: Two people changed one shape in “Sketch” at the same moment. The other is shown: ${shown}\nThis one isn’t: ${lost}`])
		// Changing another shape leaves it, and says nothing. (A new one, that is.)
		a.session.edit((els) => [...els, pin])
		await Bun.sleep(80)
		expect(b.ytext.toString()).toContain(lost)
		// The next change of this one takes the other line out. Theirs says no more; the other one's, that they did.
		for (const { person, told } of shown === 'Mine' ? [{ person: b, told: 1 }, { person: a, told: 1 }] : [{ person: a, told: 1 }, { person: b, told: 1 }]) {
			person.session.edit((els) => els.map((e) => (e.id === 'r1' ? { ...e, x: e.x + 5 } : e)))
			await Bun.sleep(80)
			expect(a.ytext.toString()).not.toContain(lost)
			expect(b.ytext.toString()).toBe(a.ytext.toString())
			expect(notices.slice(from)).toHaveLength(told)
		}
	})

	test('words written just before the drawing is bound are written over what somebody else wrote: told here', async () => {
		const { view, session } = await openView({ Before: noteText([{ ...rect, text: 'Start' }, { ...rect, id: 'r2', text: 'Start' }]) }, 'Before')
		const from = notices.length
		session.edit((els) => els.map((e) => (e.id === 'r2' ? { ...e, x: 5 } : { ...e, text: 'Mine' })))
		view.liveAttach({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false })
		// (Of the shape that was only moved here, their words are taken: nothing is lost.)
		expect(view.liveIncoming(noteText([{ ...rect, text: 'Hers' }, { ...rect, id: 'r2', text: 'Hers too' }]))).toBe(true)
		expect(session.drawing.elements).toMatchObject([{ text: 'Mine' }, { x: 5, text: 'Hers too' }])
		expect(notices.slice(from)).toEqual(['Oxidian: Two people changed one shape in “Before” at the same moment. The other is shown: Mine\nThis one isn’t: Hers'])
		view.liveSent(view.liveText())
		view.liveIncoming(noteText([{ ...rect, text: 'Hers' }, { ...rect, id: 'r2', text: 'Hers too' }]))
		expect(notices.slice(from)).toHaveLength(1)
	})

	test('a change that changes nothing leaves the order somebody else gives the shapes', async () => {
		const shapes = [rect, { ...rect, id: 'r2' }]
		const { view, session } = await openView({ Order: noteText(shapes) }, 'Order')
		view.liveAttach({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false })
		// (The first change also writes the words that search finds.)
		session.edit((els) => els.map((e) => ({ ...e })))
		const text = view.liveText()
		view.liveSent(text)
		session.edit((els) => els.map((e) => ({ ...e })))
		expect(view.liveText()).toBe(text)
		const theirs = noteText([...shapes].reverse())
		expect(view.liveIncoming(theirs)).toBe(false)
		expect(view.liveText()).toBe(theirs)
		// (With a change here that wasn't sent yet, one that changes nothing doesn't count it as sent.)
		session.edit((els) => els.map((e) => (e.id === 'r2' ? { ...e, x: 5 } : e)))
		session.edit((els) => els.map((e) => ({ ...e })))
		expect(view.liveIncoming(noteText(shapes))).toBe(true)
		expect(session.drawing.elements.find(({ id }) => id === 'r2')).toMatchObject({ x: 5 })
	})

	test('nor do two changes that undo each other, or one that the note has already as it is bound anew', async () => {
		const shapes = [rect, { ...rect, id: 'r2' }]
		const { view, session } = await openView({ Order: noteText(shapes) }, 'Order')
		const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false })
		const order = () => session.drawing.elements.map(({ id }) => id).join()
		const move = (x: number) => session.edit((els) => els.map((e) => (e.id === 'r1' ? { ...e, x } : e)))
		view.liveAttach(link())
		move(5)
		view.liveSent(view.liveText())
		move(7)
		move(5)
		expect(view.liveIncoming(noteText([shapes[1], { ...rect, x: 5 }]))).toBe(false)
		expect(order()).toBe('r2,r1')

		move(9)
		const text = view.liveText()
		view.liveSent(text)
		view.liveAttach(null)
		view.liveAttach(link())
		expect(view.liveIncoming(text)).toBe(false)
		view.liveIncoming(noteText([{ ...rect, x: 9 }, shapes[1]]))
		expect(order()).toBe('r1,r2')
	})

	test('nor does a program’s save that has nothing the note hasn’t', async () => {
		const [two, three] = [{ ...rect, id: 'r2' }, { ...rect, id: 'r3' }]
		const { vault, view, session } = await openView({ Order: noteText([rect, two, three]) }, 'Order')
		view.liveAttach({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false })
		// (Somebody else moved one and deleted another; the file, which doesn't have it yet, is saved without the deleted one too.)
		const moved = { ...rect, x: 5 }
		view.liveIncoming(noteText([moved, two]))
		vault.outside('Order', noteText([rect, two]))
		await settle()
		expect(view.liveText()).toBe(noteText([moved, two]))
		expect(view.liveIncoming(noteText([two, moved]))).toBe(false)
		expect(session.drawing.elements.map(({ id }) => id)).toEqual(['r2', 'r1'])

		// (One that has something of its own is still to be sent.)
		vault.outside('Order', noteText([rect, two, three]))
		await settle()
		expect(view.liveIncoming(noteText([moved, two]))).toBe(true)
		expect(session.drawing.elements.map(({ id }) => id).sort()).toEqual(['r1', 'r2', 'r3'])
	})

	test('bound anew before the file was saved, what others wrote over one’s own words meanwhile stands, and nobody is told', async () => {
		const start = [{ ...rect, text: 'Start' }, { ...rect, id: 'r2' }]
		const { view, session } = await openView({ Anew: noteText(start) }, 'Anew')
		const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		view.liveAttach(link())
		const from = notices.length
		session.edit((els) => els.map((e) => (e.id === 'r1' ? { ...e, text: 'Mine' } : e)))
		view.liveSent(view.liveText())
		view.liveAttach(null)
		// (Changed while it wasn't bound: only that is still to be sent.)
		session.edit((els) => els.map((e) => (e.id === 'r2' ? { ...e, x: 5 } : e)))
		view.liveAttach(link())
		expect(view.liveIncoming(noteText([{ ...rect, text: 'Hers' }, start[1]]))).toBe(true)
		expect(session.drawing.elements).toMatchObject([{ text: 'Hers' }, { x: 5 }])
		// (From then on it's what the note said last that counts.)
		view.liveIncoming(noteText([{ ...rect, text: 'Hers, later' }, start[1]]))
		expect(session.drawing.elements).toMatchObject([{ text: 'Hers, later' }, { x: 5 }])
		expect(notices.slice(from)).toEqual([])
	})

	test('the same with a change of the file while it wasn’t bound: what others did after that stands too', async () => {
		const start = [{ ...rect, text: 'Start' }, { ...rect, id: 'r2' }]
		const { vault, view, session } = await openView({ Anew: noteText(start) }, 'Anew')
		const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		const at = (text: string, x: number) => noteText([{ ...rect, text }, { ...rect, id: 'r2', x }])
		view.liveAttach(link())
		session.edit((els) => els.map((e) => (e.id === 'r1' ? { ...e, text: 'Mine' } : e)))
		view.liveSent(view.liveText())
		view.liveAttach(null)
		vault.outside('Anew', at('Start', 9))
		await settle()
		expect(session.drawing.elements).toMatchObject([{ text: 'Mine' }, { x: 9 }])
		view.liveAttach(link())
		view.liveIncoming(at('Mine', 12))
		expect(session.drawing.elements).toMatchObject([{ text: 'Mine' }, { x: 12 }])
	})

	test('the same, and the note has none of it: whoever took it out had it, so it stays gone', async () => {
		const start = noteText([{ ...rect, text: 'Start' }])
		const { vault, view, session } = await openView({ Anew: start }, 'Anew')
		const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		view.liveAttach(link())
		const from = notices.length
		session.edit((els) => [...els.map((e) => ({ ...e, text: 'Mine' })), { ...rect, id: 'r3' }])
		view.liveSent(view.liveText())
		view.liveAttach(null)
		view.liveAttach(link())
		// (Never only not arrived: what was sent is in this device's document first, and what the server refuses of it is kept beside the vault.)
		expect(view.liveIncoming(start)).toBe(false)
		expect(view.liveText()).toBe(start)
		await view.save()
		expect(vault.disk('Anew')).toBe(start)
		expect(notices.slice(from)).toEqual([])
	})

	test('let go before the file was saved, what one takes back oneself stays gone as it is bound anew', async () => {
		const start = written([rect])
		const { view, session } = await openView({ Anew: start }, 'Anew')
		const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		view.liveAttach(link())
		const before = session.drawing.elements
		session.edit((els) => [...els.map((e) => ({ ...e, x: 5 })), { ...rect, id: 'r3' }])
		const sent = view.liveText()
		view.liveSent(sent)
		view.liveAttach(null)
		session.edit(() => before)
		await view.save()
		view.liveAttach(link())
		expect(view.liveIncoming(sent)).toBe(true)
		expect(view.liveText()).toBe(start)
	})

	test('let go once more before the note said what it holds: what others wrote meanwhile stands, and nobody is told', async () => {
		const start = [{ ...rect, text: 'Start' }, { ...rect, id: 'r2' }]
		const { view, session } = await openView({ Anew: noteText(start) }, 'Anew')
		const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		view.liveAttach(link())
		const from = notices.length
		session.edit((els) => els.map((e) => (e.id === 'r1' ? { ...e, text: 'Mine' } : e)))
		view.liveSent(view.liveText())
		for (const next of [null, link(), null, link()]) view.liveAttach(next)
		expect(view.liveIncoming(noteText([{ ...rect, text: 'Hers' }, start[1]]))).toBe(false)
		expect(session.drawing.elements).toMatchObject([{ text: 'Hers' }, {}])
		expect(notices.slice(from)).toEqual([])
	})

	test('let go, and the file changes in another shape before it is bound anew: what others wrote over one’s own words stands, and nobody is told', async () => {
		const start = [{ ...rect, text: 'Start' }, { ...rect, id: 'r2' }]
		const { vault, view, session } = await openView({ Anew: noteText(start) }, 'Anew')
		const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		view.liveAttach(link())
		const from = notices.length
		session.edit((els) => [...els.map((e) => (e.id === 'r1' ? { ...e, text: 'Mine' } : e)), { ...rect, id: 'r3' }])
		view.liveSent(view.liveText())
		view.liveAttach(null)
		vault.outside('Anew', noteText([start[0], { ...rect, id: 'r2', x: 9 }]))
		await settle()
		expect(session.drawing.elements).toMatchObject([{ text: 'Mine' }, { x: 9 }, { id: 'r3' }])
		// (Changed since: that is still to be sent.)
		session.edit((els) => els.map((e) => (e.id === 'r2' ? { ...e, y: 7 } : e)))
		view.liveAttach(link())
		expect(view.liveIncoming(noteText([{ ...rect, text: 'Hers' }, { ...rect, id: 'r2', x: 12 }]))).toBe(true)
		expect(session.drawing.elements).toEqual([{ ...rect, text: 'Hers' }, { ...rect, id: 'r2', x: 12, y: 7 }])
		expect(notices.slice(from)).toEqual([])
	})

	test('let go, and saved with a change made since: what one took back oneself stays gone as it is bound anew', async () => {
		const start = written([rect, { ...rect, id: 'r2' }])
		const { vault, view, session } = await openView({ Anew: start }, 'Anew')
		const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		view.liveAttach(link())
		session.edit((els) => [...els.map((e) => (e.id === 'r2' ? { ...e, x: 3 } : e)), { ...rect, id: 'r3' }, { ...rect, id: 'r4' }])
		const sent = session.drawing.elements
		view.liveSent(view.liveText())
		view.liveAttach(null)
		session.edit((els) => els.flatMap((e) => (e.id === 'r3' ? [] : e.id === 'r2' ? [{ ...e, x: 5 }] : [e])))
		await view.save()
		const now = view.liveText()
		expect(vault.disk('Anew')).toBe(now)
		view.liveAttach(link())
		// (Sync has read the file in: the note had the change, which somebody has made another of since, and has the shape still.)
		expect(view.liveIncoming(noteText(sent.map((e) => (e.id === 'r2' ? { ...e, x: 12 } : e))))).toBe(true)
		expect(elementsIn(view.liveText())).toEqual([rect, { ...rect, id: 'r2', x: 12 }, { ...rect, id: 'r4' }])
	})

	test.each(['others', 'others, sent only then', 'oneself, and others over that'])('let go while it is being saved, with something newer in the note by then, by %s: what is written there later stands, and nobody is told', async (by) => {
		const { vault, view, session } = await openView({ Anew: noteText([{ ...rect, text: 'Start' }]) }, 'Anew')
		const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		view.liveAttach(link())
		const from = notices.length
		const writes = (text: string) => {
			session.edit((els) => els.map((e) => ({ ...e, text })))
			view.liveSent(view.liveText())
		}
		if (by === 'others, sent only then') session.edit((els) => els.map((e) => ({ ...e, text: 'Mine' })))
		else writes('Mine')
		vault.state.duringWrite = async () => {
			if (by === 'others, sent only then') view.liveSent(view.liveText())
			if (by.startsWith('others')) view.liveIncoming(noteText([{ ...rect, text: 'Hers' }]))
			else writes('Mine, later')
			view.liveAttach(null)
		}
		await view.save()
		expect(elementsIn(vault.disk('Anew'))).toMatchObject([{ text: 'Mine' }])
		view.liveAttach(link())
		expect(view.liveIncoming(noteText([{ ...rect, text: 'Hers, later' }]))).toBe(false)
		expect(session.drawing.elements).toMatchObject([{ text: 'Hers, later' }])
		expect(notices.slice(from)).toEqual([])
	})

	test('let go while it is being saved, before it was sent: what others make of it once the file is read in stands, and nobody is told', async () => {
		const { vault, view, session } = await openView({ Anew: noteText([{ ...rect, text: 'Start' }]) }, 'Anew')
		const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		view.liveAttach(link())
		const from = notices.length
		session.edit((els) => els.map((e) => ({ ...e, text: 'Mine' })))
		vault.state.duringWrite = async () => view.liveAttach(null)
		await view.save()
		view.liveAttach(link())
		expect(view.liveIncoming(noteText([{ ...rect, text: 'Hers' }]))).toBe(false)
		expect(session.drawing.elements).toMatchObject([{ text: 'Hers' }])
		expect(notices.slice(from)).toEqual([])
	})

	test.each(['oneself wrote', 'another program wrote'])('let go, and saved again as the note had it, over what %s in between: what others wrote stands as it is bound anew, and nobody is told of that', async (who) => {
		const { vault, view, session } = await openView({ Anew: noteText([{ ...rect, text: 'Start' }]) }, 'Anew')
		const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		view.liveAttach(link())
		const writes = (text: string) => session.edit((els) => els.map((e) => ({ ...e, text })))
		writes('Mine')
		view.liveSent(view.liveText())
		const sent = view.liveText()
		view.liveAttach(null)
		if (who === 'oneself wrote') {
			writes('Mine!')
			await view.save()
			writes('Mine')
		} else {
			vault.outside('Anew', noteText([{ ...rect, text: 'Its' }]))
			await settle()
		}
		// (The premise: just what the note had is saved.)
		expect(view.liveText()).toBe(sent)
		await view.save()
		expect(vault.disk('Anew')).toBe(sent)
		const from = notices.length
		view.liveAttach(link())
		expect(view.liveIncoming(noteText([{ ...rect, text: 'Hers' }]))).toBe(false)
		expect(session.drawing.elements).toMatchObject([{ text: 'Hers' }])
		expect(notices.slice(from)).toEqual([])
	})

	test('let go, and saved twice: what others wrote over the last of it stands as it is bound anew', async () => {
		const { view, session } = await openView({ Anew: written([rect]) }, 'Anew')
		const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		view.liveAttach(link())
		session.edit((els) => [...els, { ...rect, id: 'r3' }])
		view.liveSent(view.liveText())
		view.liveAttach(null)
		for (const x of [3, 5]) {
			session.edit((els) => els.map((e) => (e.id === 'r1' ? { ...e, x } : e)))
			await view.save()
		}
		view.liveAttach(link())
		expect(view.liveIncoming(noteText([{ ...rect, x: 12 }, { ...rect, id: 'r3' }]))).toBe(false)
		expect(session.drawing.elements).toEqual([{ ...rect, x: 12 }, { ...rect, id: 'r3' }])
	})

	test('let go, and all taken back that was sent: it stays gone though the note, which has it still, is written to the file', async () => {
		const start = written([rect])
		const { vault, view, session } = await openView({ Anew: start }, 'Anew')
		view.liveAttach({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		const before = session.drawing.elements
		session.edit((els) => [...els, { ...rect, id: 'r3' }])
		const sent = view.liveText()
		view.liveSent(sent)
		view.liveAttach(null)
		session.edit(() => before)
		await view.save()
		vault.outside('Anew', sent)
		await settle()
		expect(session.drawing.elements).toEqual([rect])
		await view.save()
		expect(vault.disk('Anew')).toBe(start)
	})

	test('let go, and the file is written with what the note holds: what others wrote over one’s own words there stands, and what one took back oneself stays gone', async () => {
		const start = [{ ...rect, text: 'Start' }, { ...rect, id: 'r2' }]
		const { vault, view, session } = await openView({ Anew: noteText(start) }, 'Anew')
		const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		view.liveAttach(link())
		const from = notices.length
		session.edit((els) => [...els.map((e) => (e.id === 'r1' ? { ...e, text: 'Mine' } : e)), ...['r3', 'r4', 'r5'].map((id) => ({ ...rect, id }))])
		view.liveSent(view.liveText())
		view.liveAttach(null)
		session.edit((els) => els.filter(({ id }) => id !== 'r4'))
		// (Only the note ever had the third and the fourth: the file has it all from there. Somebody deleted the fifth.)
		vault.outside('Anew', noteText([{ ...rect, text: 'Hers' }, start[1], { ...rect, id: 'r3' }, { ...rect, id: 'r4' }]))
		await settle()
		expect(session.drawing.elements).toMatchObject([{ text: 'Hers' }, { id: 'r2' }, { id: 'r3' }])
		expect(session.drawing.elements).toHaveLength(3)
		view.liveAttach(link())
		expect(view.liveIncoming(noteText([{ ...rect, text: 'Hers, later' }, start[1], { ...rect, id: 'r4' }, { ...rect, id: 'r5' }]))).toBe(true)
		// (The third is deleted, and the fifth is back.)
		expect(session.drawing.elements).toMatchObject([{ text: 'Hers, later' }, { id: 'r2' }, { id: 'r5' }])
		expect(session.drawing.elements).toHaveLength(3)
		expect(notices.slice(from)).toEqual([])
	})

	test('let go, and another program changes the same words from what the file held: one’s own stand, and it is told', async () => {
		const { vault, view, session } = await openView({ Anew: noteText([{ ...rect, text: 'Start' }, { ...rect, id: 'r2' }]) }, 'Anew')
		view.liveAttach({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		const from = notices.length
		session.edit((els) => [...els.map((e) => (e.id === 'r1' ? { ...e, text: 'Mine' } : e)), { ...rect, id: 'r3' }])
		view.liveSent(view.liveText())
		view.liveAttach(null)
		vault.outside('Anew', noteText([{ ...rect, text: 'Its' }, { ...rect, id: 'r2' }]))
		await settle()
		expect(session.drawing.elements).toMatchObject([{ text: 'Mine' }, { id: 'r2' }, { id: 'r3' }])
		expect(notices.slice(from).join()).toContain('This one isn’t: Its')
	})

	test('let go, and another program makes one of the same changes, from what the file held: one’s own words and shapes stand, and it is told', async () => {
		const { vault, view, session } = await openView({ Anew: noteText([{ ...rect, text: 'Start' }, { ...rect, id: 'r2' }]) }, 'Anew')
		view.liveAttach({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		const from = notices.length
		session.edit((els) => [...els.map((e) => (e.id === 'r1' ? { ...e, text: 'Mine' } : { ...e, x: 9 })), { ...rect, id: 'r3' }])
		view.liveSent(view.liveText())
		view.liveAttach(null)
		vault.outside('Anew', noteText([{ ...rect, text: 'Its' }, { ...rect, id: 'r2', x: 9 }]))
		await settle()
		expect(session.drawing.elements).toMatchObject([{ text: 'Mine' }, { id: 'r2', x: 9 }, { id: 'r3' }])
		expect(notices.slice(from).join()).toContain('This one isn’t: Its')
	})

	test('let go, and another program makes a shape of its own, from what the file held: one’s own words and shapes stand, and it is told', async () => {
		const start = { ...rect, text: 'Start' }
		const { vault, view, session } = await openView({ Anew: noteText([start]) }, 'Anew')
		view.liveAttach({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		const from = notices.length
		session.edit((els) => [...els.map((e) => ({ ...e, text: 'Mine' })), { ...rect, id: 'mine' }])
		view.liveSent(view.liveText())
		view.liveAttach(null)
		vault.outside('Anew', noteText([{ ...start, text: 'Its' }, { ...rect, id: 'its' }]))
		await settle()
		expect(session.drawing.elements.map(({ id, text }) => text ?? id).sort()).toEqual(['Mine', 'its', 'mine'])
		expect(notices.slice(from).join()).toContain('This one isn’t: Its')
	})

	test.each(['bound anew at once', 'the note written to the file first'])('let go as another file may have been put there: what only the note has stays in it (%s)', async (how) => {
		const start = [{ ...rect, text: 'Start' }]
		const { vault, view, session } = await openView({ Anew: noteText(start) }, 'Anew')
		const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		view.liveAttach({ ...link(), mayTakeIn: async () => (view.liveAttach(null), false) })
		session.edit((els) => [...els.map((e) => ({ ...e, text: 'Mine' })), { ...rect, id: 'mine' }])
		view.liveSent(view.liveText())
		const theirs = [{ ...rect, text: 'Mine' }, { ...rect, id: 'mine' }, { ...rect, id: 'his' }]
		expect(view.liveIncoming(noteText(theirs))).toBe(false)
		const other = [...start, { ...rect, id: 'other' }]
		vault.outside('Anew', noteText(other))
		await settle()
		// (The premise: the view shows that file, without what the note alone has.)
		expect(session.drawing.elements).toEqual(other)
		const all = [...theirs, { ...rect, id: 'other' }]
		if (how === 'the note written to the file first') {
			vault.outside('Anew', noteText(all))
			await settle()
			expect(session.drawing.elements).toEqual(all)
		}
		view.liveAttach(link())
		view.liveIncoming(noteText(all))
		expect(session.drawing.elements).toEqual(all)
		expect(elementsIn(view.liveText())).toEqual(all)
	})

	test('let go, and the file is written again as it was: others’ order of the shapes stands over one’s own that they had', async () => {
		const [one, two] = [rect, { ...rect, id: 'r2' }]
		const { vault, view, session } = await openView({ Anew: written([one, two]) }, 'Anew')
		const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		view.liveAttach(link())
		session.edit((els) => [...els].reverse())
		view.liveSent(view.liveText())
		view.liveAttach(null)
		vault.outside('Anew', written([one, two]))
		await settle()
		view.liveAttach(link())
		expect(view.liveIncoming(written([one, two]))).toBe(false)
		expect(session.drawing.elements.map(({ id }) => id)).toEqual(['r1', 'r2'])
	})

	test('let go, and a change made since that can’t be written yet: bound anew and closed, the save after it still writes that', async () => {
		const said = spyOn(console, 'error').mockImplementation(() => {})
		try {
			const { vault, view, session } = await openView({ Anew: noteText([rect]) }, 'Anew')
			const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
			view.liveAttach(link())
			session.edit((els) => els.map((e) => ({ ...e, x: 5 })))
			view.liveSent(view.liveText())
			view.liveAttach(null)
			const late = { ...unwritable }
			expect(() => session.edit((els) => [...els, late])).toThrow('BigInt')
			view.liveAttach(link())
			await expect(view.onClose()).rejects.toThrow('BigInt')
			late.x = 1
			await view.save()
			expect(elementsIn(vault.disk('Anew'))).toEqual([{ ...rect, x: 5 }, late])
		} finally {
			said.mockRestore()
		}
	})

	test('let go, and shown again after another drawing: what the note said before counts no more', async () => {
		const start = noteText([{ ...rect, text: 'Start' }])
		const { vault, view, session } = await openView({ Anew: start, Other: noteText([pin]) }, 'Anew')
		const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId: 'one' })
		view.liveAttach(link())
		session.edit((els) => els.map((e) => ({ ...e, text: 'Mine' })))
		const mine = view.liveText()
		view.liveSent(mine)
		view.liveAttach(null)
		await view.loadFile(vault.file('Other'))
		expect(vault.disk('Other')).toBe(noteText([pin]))
		vault.outside('Anew', start)
		await view.loadFile(vault.file('Anew'))
		view.liveAttach(link())
		// (Shown as the file has it, nothing was changed here: compared with what the note said then, this would take the words out for everybody.)
		expect(view.liveIncoming(mine)).toBe(false)
		expect(view.liveText()).toBe(mine)
	})

	test.each(['two', undefined])('bound to another note than before, or one that isn’t known (%s), which may never have had them: one’s own words are sent there', async (other) => {
		const start = [{ ...rect, text: 'Start' }, { ...rect, id: 'r2' }]
		const { view, session } = await openView({ Anew: noteText(start) }, 'Anew')
		const link = (fileId?: string) => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, fileId })
		view.liveAttach(link(other && 'one'))
		session.edit((els) => els.map((e) => (e.id === 'r1' ? { ...e, text: 'Mine' } : e)))
		view.liveSent(view.liveText())
		view.liveAttach(null)
		view.liveAttach(link(other))
		expect(view.liveIncoming(noteText([start[0], { ...start[1], x: 5 }]))).toBe(true)
		expect(session.drawing.elements).toMatchObject([{ text: 'Mine' }, { x: 5 }])
	})

	test('a program’s save with other line endings alone is known to be in the note', async () => {
		const text = noteText([rect])
		const { vault, view } = await openView({ Breaks: text }, 'Breaks')
		const awareness = new Awareness(new Y.Doc())
		view.liveAttach({ changed() {}, awareness, readOnly: false })
		expect(lastHere(awareness)).toBe(text)
		const its = text.replaceAll('\n', '\r\n')
		vault.outside('Breaks', its)
		await settle()
		expect(lastHere(awareness)).toBe(its)
		expect(view.liveText()).toBe(text)
	})

	test('words of one’s own over the ones that both had are nobody’s loss', async () => {
		const start = { ...rect, text: 'Start' }
		const { view, session } = await openView({ Own: noteText([start, { ...rect, id: 'r2' }]) }, 'Own')
		const from = notices.length
		session.edit((els) => els.map((e) => (e.id === 'r1' ? { ...e, text: 'Mine' } : e)))
		view.liveAttach({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false })
		expect(view.liveIncoming(noteText([start, { ...rect, id: 'r2', x: 8 }]))).toBe(true)
		expect(session.drawing.elements).toMatchObject([{ text: 'Mine' }, { x: 8 }])
		expect(notices.slice(from)).toEqual([])
	})

	test('words told of as they lost are told no second time when the drawing is opened again', async () => {
		const { vault, view, session } = await openView({ Again: noteText([{ ...rect, text: 'Start' }]), Other: noteText([rect]) }, 'Again')
		view.liveAttach({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false })
		const from = notices.length
		session.edit((els) => els.map((e) => ({ ...e, text: 'Mine' })))
		view.liveSent(view.liveText())
		const both = noteText([{ ...rect, text: 'Hers' }, { ...rect, text: 'Mine' }])
		view.liveIncoming(both)
		expect(notices.slice(from).join()).toContain('This one isn’t: Mine')
		await view.loadFile(vault.file('Other'))
		vault.outside('Again', both)
		await view.loadFile(vault.file('Again'))
		expect(view.liveText()).toBe(both)
		expect(notices.slice(from)).toHaveLength(1)

		// Written again, they are shown. Lost once more while the drawing is closed, that is told.
		view.liveAttach({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false })
		session.edit((els) => els.map((e) => ({ ...e, text: 'Mine' })))
		view.liveSent(view.liveText())
		await view.loadFile(vault.file('Other'))
		vault.outside('Again', both)
		await view.loadFile(vault.file('Again'))
		expect(notices.slice(from)).toHaveLength(2)
	})

	test('two panes of one drawing tell of lost words once; so does one that was closed as they lost', async () => {
		const note = noteText([{ ...rect, text: 'Start' }])
		const { vault, view, session } = await openView({ Panes: note, Other: noteText([rect]) }, 'Panes')
		const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false })
		const second = new DrawingView({ app: vault.app } as never, { settings: { data: { ...defaultSettings, variables: { ...defaultSettings.variables, enabled: false } }, onChange: () => () => {} } } as never, {} as never, { openAsMarkdown() {} }) as typeof view
		await second.onOpen()
		await second.loadFile(vault.file('Panes'))
		for (const pane of [view, second]) pane.liveAttach(link())
		const from = notices.length
		session.edit((els) => els.map((e) => ({ ...e, text: 'Mine' })))
		const mine = view.liveText()
		view.liveSent(mine)
		second.liveIncoming(mine)
		const both = noteText([{ ...rect, text: 'Hers' }, { ...rect, text: 'Mine' }])
		for (const pane of [view, second]) pane.liveIncoming(both)
		expect(notices.slice(from)).toHaveLength(1)
		// (Taken out by the pane that didn't tell, they are told of all the same.)
		SessionStandIn.last!.edit((els) => els.map((e) => ({ ...e, x: 5 })))
		expect(second.liveText()).not.toContain('Mine')
		expect(notices.slice(from)).toHaveLength(1)

		// Written, closed and opened again before the others' words come.
		const alone = second.liveText()
		view.liveIncoming(alone)
		session.edit((els) => els.map((e) => ({ ...e, text: 'Mine once more' })))
		const again = view.liveText()
		view.liveSent(again)
		await second.loadFile(vault.file('Other'))
		await view.loadFile(vault.file('Other'))
		vault.outside('Panes', again)
		await view.loadFile(vault.file('Panes'))
		view.liveAttach(link())
		view.liveIncoming(noteText([{ ...rect, text: 'Hers' }, { ...rect, text: 'Mine once more' }]))
		expect(notices.slice(from)).toHaveLength(2)
		expect(notices.at(-1)).toContain('This one isn’t: Mine once more')
	})

	test('words that go with a change made here before they arrived are told too, and none of another drawing’s', async () => {
		const { vault, view, session } = await openView({ Sketch: noteText([{ ...rect, text: 'Start' }, pin]), Other: noteText([rect]) }, 'Sketch')
		view.liveAttach({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false })
		const both = noteText([{ ...rect, text: 'Hers' }, { ...rect, text: 'His' }, pin])
		let from = notices.length
		session.edit((els) => els.map((e) => (e.id === 'r1' ? { ...e, x: 77 } : e)))
		view.liveIncoming(both)
		expect(view.liveText()).not.toContain('His')
		expect(notices.slice(from).join()).toContain('This one isn’t: His')

		view.liveSent(view.liveText())
		view.liveIncoming(both)
		from = notices.length
		await view.loadFile(vault.file('Other'))
		session.edit((els) => els.map((e) => ({ ...e, x: 5 })))
		expect(notices.slice(from)).toEqual([])
	})

	test('a second drawing further down in the note, with the same shape in it, stays as it is', async () => {
		const copy = drawingBlock({ version: 1, elements: [{ ...rect, x: 2 }] })
		const { a, b, offline, online } = await pair(noteText([rect], `\nBefore\n\n${copy}\n`), 1)
		for (let x = 1; x <= 5; x++) {
			offline()
			for (const [p, to] of [[a, x], [b, -x]] as const) p.session.edit((els) => els.map((e) => ({ ...e, x: to })))
			await Bun.sleep(0)
			online()
			await Bun.sleep(5)
			expect(a.ytext.toString().split('Before')[1].trim()).toBe(copy)
		}
	})

	test("this person's own save coming back from the disk doesn't undo a change that arrived live meanwhile", async () => {
		const { a, b } = await pair(noteText([rect]))
		a.session.edit((els) => [...els, { id: 'mine', type: 'ellipse', x: 0, y: 0, w: 1, h: 1 }])
		await Bun.sleep(20)
		a.vault.state.duringWrite = async () => {
			b.session.edit((els) => [...els, { id: 'hers', type: 'ellipse', x: 5, y: 5, w: 1, h: 1 }])
			await Bun.sleep(20)
		}
		await a.view.save()
		await Bun.sleep(30)
		expect(Object.keys(shapes(a)).sort()).toEqual(['hers', 'mine', 'r1'])
		expect(Object.keys(shapes(b)).sort()).toEqual(['hers', 'mine', 'r1'])
	})

	// Mutant killed: merged against what the file held before the second change, where what the first put in looks taken out here.
	test('another program changes the file twice, and the first time it can’t be taken in: both changes are in the note', async () => {
		const said = spyOn(console, 'error').mockImplementation(() => {})
		try {
			const { a, b } = await pair(noteText([rect]))
			const throws = pinThrows(a.session)
			a.vault.outside('Sketch', noteText([rect, pin]))
			await settle()
			throws.now = false
			a.vault.outside('Sketch', noteText([{ ...rect, x: 40 }, pin]))
			await until(() => shapes(b).r1.x === 40)
			expect([a, b].map((p) => p.session.drawing.elements)).toEqual([[{ ...rect, x: 40 }, pin], [{ ...rect, x: 40 }, pin]])
		} finally {
			said.mockRestore()
		}
	})

	// (mutant: the line taken for a shape, so that nothing of the drawing could be written)
	test('a line nested too deep to be written again stays in the note as it is, while two people go on drawing and each saves', async () => {
		const deep = `{"id":"deep","type":"rectangle","x":0,"y":0,"w":9.999,"h":9, "more":${'['.repeat(50_000)}${']'.repeat(50_000)}}`
		const lines = (text: string) => text.split('\n').filter((line) => line === deep).length
		const { a, b } = await pair(noteText([rect]).replace('{"id":"r1"', `${deep}\n{"id":"r1"`))
		const draw = (p: { session: SessionStandIn }, id: string) => p.session.edit((els) => [...els, { id, type: 'ellipse', x: 5, y: 5, w: 1, h: 1 }])
		draw(a, 'hers')
		await Bun.sleep(30)
		draw(b, 'his')
		await Bun.sleep(30)
		await a.view.save()
		await b.view.save()
		await settle()
		for (const text of [a.ytext.toString(), b.ytext.toString(), a.vault.disk('Sketch'), b.vault.disk('Sketch')]) {
			expect(elementsIn(text).map((e) => e.id)).toEqual(['r1', 'hers', 'his'])
			expect(lines(text)).toBe(1)
		}
		// Changed by another program while a change here isn't saved yet.
		const { vault, view, session } = await openView({ Sketch: noteText([rect]).replace('{"id":"r1"', `${deep}\n{"id":"r1"`) }, 'Sketch')
		draw({ session }, 'mine')
		vault.outside('Sketch', vault.disk('Sketch').replace('"w":100', '"w":70'))
		await settle()
		await view.save()
		expect(elementsIn(vault.disk('Sketch')).map((e) => [e.id, e.w])).toEqual([['r1', 70], ['mine', 1]])
		expect(lines(vault.disk('Sketch'))).toBe(1)
	})

	// (Such lines are written after the shapes. One that isn't there yet, and that both move there at once, each writes anew.)
	test('a line that can’t be read stays as two people away from each other change, delete and draw, and only once where it stands after the shapes', async () => {
		const deep = `{"id":"deep","type":"rectangle","x":0,"y":0,"w":9,"h":9,"more":${'['.repeat(50_000)}${']'.repeat(50_000)}}`
		const half = '{"id":"half","type":"rectangle","x":0,'
		for (const [kept, isLast] of [[deep, true], [deep, false], [half, true], [half, false]] as const) {
			const [r1, r2] = [rect, { ...rect, id: 'r2' }].map((el) => JSON.stringify(el))
			const { a, b, offline, online } = await pair(noteText([rect, { ...rect, id: 'r2' }]).replace(`${r1}\n${r2}`, (isLast ? [r1, r2, kept] : [kept, r1, r2]).join('\n')))
			const everywhere = () => [a.ytext.toString(), b.ytext.toString(), a.vault.disk('Sketch'), b.vault.disk('Sketch')]
			const count = (text: string) => text.split('\n').filter((line) => line === kept).length
			const apart = async (hers: string, his: string, change: (p: typeof a, id: string) => void) => {
				offline()
				change(a, hers)
				change(b, his)
				await settle()
				online()
				await until(() => a.ytext.toString() === b.ytext.toString() && [hers, his].every((id) => shapes(a)[id] && shapes(b)[id]))
				for (const p of [a, b, a, b]) await p.view.save()
				await settle()
				if (isLast) expect(everywhere().map(count)).toEqual([1, 1, 1, 1])
				expect(Math.min(...everywhere().map(count))).toBeGreaterThan(0)
			}
			await apart('hers1', 'his1', (p, id) => p.session.edit((els) => [...(p === a ? els.map((el) => (el.id === 'r1' ? { ...el, x: 5 } : el)) : els.filter((el) => el.id !== 'r2')), { ...rect, id }]))
			await apart('hers2', 'his2', (p, id) => p.session.edit((els) => [...els, { ...rect, id }]))
			for (const text of everywhere()) expect(elementsIn(text).map((el) => `${el.id} ${el.x}`).sort()).toEqual(['hers1 0', 'hers2 0', 'his1 0', 'his2 0', 'r1 5'])
		}
	})

	/*
		A view that throws. Up to 0.9.6 an error as another person's text arrived took it as read: the next change here wrote
		the old drawing over theirs, for everybody. And nothing of the note was stored or sent any more (`LiveText`).
	*/
	describe('an error in one of the two views', () => {
		const add = (p: { session: SessionStandIn }, id: string) => p.session.edit((els) => [...els, { id, type: 'ellipse', x: 5, y: 5, w: 1, h: 1 }])
		type Side = { session: SessionStandIn; ytext: { toString(): string } }
		const sent = (side: Side) => elementsIn(side.ytext.toString()).map((e) => e.id).sort()
		/** Every one of `sides` shows `ids`, and its note holds them, once each. */
		const allHave = async (sides: Side[], ids: string[]) => {
			const have = () => sides.map((side) => [Object.keys(shapes(side)).sort(), sent(side)])
			await until(() => JSON.stringify(have()) === JSON.stringify(sides.map(() => [ids, ids])))
			expect(have()).toEqual(sides.map(() => [ids, ids]))
		}
		/** The notes of `sides` hold `ids` at least. */
		const reached = async (sides: Side[], ids: string[]) => {
			await until(() => sides.every((side) => ids.every((id) => sent(side).includes(id))))
			for (const side of sides) expect(sent(side)).toEqual(expect.arrayContaining(ids))
		}
		/** The console's errors are read by the tests, not shown. */
		const quietly = async (act: () => Promise<void>) => {
			const said = spyOn(console, 'error').mockImplementation(() => {})
			try {
				await act()
				return said.mock.calls.map((call) => String(call[0]))
			} finally {
				said.mockRestore()
			}
		}

		test.each(throwingPlaces)('%s: nobody loses a shape, and the note goes on being sent', async (place) => {
			await quietly(async () => {
				const { a, b, offline, online } = await pair(noteText([rect]))
				offline()
				add(a, 'hers1')
				add(b, 'his1')
				await settle()
				a.throws.add(place)
				online()
				// (Her note has his shape whatever her view does, and she goes on drawing.)
				await reached([a, b], ['r1', 'his1'])
				add(a, 'hers2')
				add(b, 'his2')
				await reached([a, b], ['r1', 'his1', 'his2'])
				a.throws.clear()
				add(a, 'hers3')
				await allHave([a, b], ['hers1', 'hers2', 'hers3', 'his1', 'his2', 'r1'])
			})
		})

		test('a comment written while the view throws is kept, beside what the other changed meanwhile', async () => {
			await quietly(async () => {
				const { a, b } = await pair(noteText([rect]))
				a.throws.add('before a text is taken in')
				add(b, 'his1')
				await reached([a], ['his1'])
				await a.view.writeComments((text) => [{ from: text.length, to: text.length, insert: comments(thread('hers0001')) }])
				await b.view.writeComments((text) => [{ from: text.length, to: text.length, insert: comments(thread('his00001')) }])
				await until(() => a.ytext.toString().includes('his00001'))
				a.throws.clear()
				add(a, 'hers1')
				await allHave([a, b], ['hers1', 'his1', 'r1'])
				for (const side of [a, b]) for (const id of ['hers0001', 'his00001']) expect(side.ytext.toString().split(id)).toHaveLength(2)
			})
		})

		test('an error as the drawing is shown leaves the text as it was, so the next change writes nothing old over the others', async () => {
			const said = await quietly(async () => {
				const { a, b } = await pair(noteText([rect]))
				const { session } = a
				let shown = session.drawing
				let throws = true
				Object.defineProperty(session, 'drawing', {
					configurable: true,
					get: () => shown,
					set: (next: ParsedDrawing) => {
						if (throws) throw new TypeError('put in by a test')
						shown = next
					}
				})
				add(b, 'his1')
				await reached([a], ['his1'])
				throws = false
				add(a, 'hers1')
				await allHave([a, b], ['hers1', 'his1', 'r1'])
			})
			expect(said).toHaveLength(1)
		})

		test('a drawing that can\'t be written is kept, sends nothing, and is sent once it can be', async () => {
			await quietly(async () => {
				const { a, b } = await pair(noteText([rect]))
				let throws = true
				const odd = { id: 'odd', type: 'ellipse', y: 5, w: 1, h: 1, get x() { if (throws) throw new TypeError('put in by a test'); return 5 } } as unknown as DrawingElement
				expect(() => a.session.edit((els) => [...els, odd])).toThrow('put in by a test')
				add(b, 'his1')
				await reached([a], ['his1'])
				expect(sent(a)).toEqual(['his1', 'r1'])
				await expect(a.view.save()).rejects.toThrow('put in by a test')
				throws = false
				add(b, 'his2')
				await allHave([a, b], ['his1', 'his2', 'odd', 'r1'])
			})
		})

		test('after five seconds of it she is told, once; and the notice goes as soon as it works again', async () => {
			const timers = heldTimers(toldAfter)
			const cantBeSaved = "Oxidian: Sketch can't be saved right now. Copy what you've drawn since, then close it and open it again."
			const from = notices.length
			const gone = hidden.length
			try {
				await quietly(async () => {
					const { a, b } = await pair(noteText([rect]))
					a.throws.add('before a text is taken in')
					add(b, 'his1')
					await reached([a], ['his1'])
					expect(timers.run()).toBe(1)
					await settle()
					add(a, 'hers1')
					await settle()
					timers.run()
					await settle()
					expect(notices.slice(from)).toEqual([cantBeSaved])
					expect(hidden.slice(gone)).toEqual([])
					a.throws.clear()
					add(a, 'hers2')
					await allHave([a, b], ['hers1', 'hers2', 'his1', 'r1'])
				})
			} finally {
				timers.stop()
			}
			expect(notices.slice(from)).toEqual([cantBeSaved])
			expect(hidden.slice(gone)).toEqual([cantBeSaved])
		})

		// Mutant killed: told that changes aren't in the note which everybody has.
		test('closed while only the file can’t be taken in: what she drew has been sent, so she is told nothing', async () => {
			await quietly(async () => {
				const { a, b } = await pair(noteText([rect]))
				add(a, 'hers1')
				await reached([b], ['hers1'])
				pinThrows(a.session)
				a.vault.outside('Sketch', noteText([rect, pin]))
				await settle()
				const from = notices.length
				await expect(a.view.onClose()).rejects.toThrow('put in by a test')
				// (Sync lets the note go once the pane is gone, before that save or after it.)
				await a.view.save()
				a.view.liveAttach(null)
				await a.view.save()
				expect(notices.slice(from)).toEqual([])
				expect(sent(b)).toEqual(['hers1', 'r1'])
			})
		})

		// Mutant killed: what the live note had taken for the file's: the save after the close then takes his shape for one deleted in the file.
		test('closed while neither the note nor the file takes what she drew: the save after it keeps his shape, never in the file yet, and hers', async () => {
			await quietly(async () => {
				const { a, b } = await pair(noteText([rect]))
				add(b, 'his1')
				await until(() => 'his1' in shapes(a))
				a.throws.add('as its text is read')
				add(a, 'hers1')
				await settle()
				const { modify } = a.vault.app.vault
				a.vault.app.vault.modify = () => Promise.reject(new Error('EBUSY'))
				await expect(a.view.onClose()).rejects.toThrow('EBUSY')
				a.view.liveAttach(null)
				a.vault.app.vault.modify = modify
				await a.view.save()
				expect(elementsIn(a.vault.disk('Sketch')).map((el) => el.id).sort()).toEqual(['hers1', 'his1', 'r1'])
			})
		})

		test('closed while what she drew reaches nobody: told at once; with nothing drawn, not', async () => {
			for (const drawn of [true, false]) {
				await quietly(async () => {
					const { a, b } = await pair(noteText([rect]))
					a.throws.add('before a text is taken in')
					add(b, 'his1')
					await reached([a], ['his1'])
					if (drawn) add(a, 'hers1')
					await settle()
					const from = notices.length
					await a.view.onClose()
					expect(notices.slice(from)).toEqual(drawn ? ['Oxidian: “Sketch” couldn’t be saved as it closed, so your latest changes aren’t in the note. Copy gives the note’s text with them in, but it may lack what others changed since.'] : [])
				})
			}
		})

		test('two panes of one device, one throwing: the other shows and sends on', async () => {
			await quietly(async () => {
				const { a, b } = await pair(noteText([rect]))
				const second = await person(noteText([rect]), a.doc)
				a.throws.add('before a text is taken in')
				add(b, 'his1')
				await reached([a], ['his1'])
				add(second, 'hers1')
				await allHave([second, b], ['hers1', 'his1', 'r1'])
				a.throws.clear()
				add(b, 'his2')
				await allHave([a, second, b], ['hers1', 'his1', 'his2', 'r1'])
			})
		})
	})
})

test('a drawing renamed while open still names its note to sync, so it stays bound live', async () => {
	const { vault, view } = await openView({ Sketch: noteText([rect]) }, 'Sketch')
	const file = vault.file('Sketch') as unknown as { path: string; basename: string }
	file.path = 'Sketch 2.md'
	file.basename = 'Sketch 2'
	await view.onRename(file as unknown as TFile)
	expect(view.liveFile()).toBe('Sketch 2.md')
})

test('words written in a drawing, renamed, closed and opened again before the others’ come, are told of too', async () => {
	const { vault, view, session } = await openView({ Named: noteText([{ ...rect, text: 'Start' }]), Other: noteText([rect]) }, 'Named')
	const link = () => ({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false })
	view.liveAttach(link())
	session.edit((els) => els.map((e) => ({ ...e, text: 'Mine' })))
	const mine = view.liveText()
	view.liveSent(mine)
	const file = vault.file('Named') as unknown as { path: string }
	file.path = 'Renamed.md'
	await view.onRename(file as unknown as TFile)
	await view.loadFile(vault.file('Other'))
	const from = notices.length
	const { app } = vault as unknown as { app: { vault: { read(file: TFile): Promise<string> } } }
	app.vault.read = async () => mine
	await view.loadFile(file as unknown as TFile)
	view.liveAttach(link())
	view.liveIncoming(noteText([{ ...rect, text: 'Hers' }, { ...rect, text: 'Mine' }]))
	expect(notices.slice(from).join()).toContain('This one isn’t: Mine')
})

test("someone who may only read a live drawing can't write comments into it (they would vanish)", async () => {
	const { view } = await openView({ Sketch: noteText([rect]) }, 'Sketch')
	const { Awareness } = await import('y-protocols/awareness')
	const Y = await import('yjs')
	view.liveAttach({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: true })
	expect(view.cannotWriteComments()).toContain('only read')
	view.liveAttach(null)
	expect(view.cannotWriteComments()).toBeNull()
})

for (const mayTakeIn of [false, true])
	test(`what another program puts over a live drawing is shown, and ${mayTakeIn ? 'goes to the others' : 'none of it goes to the others where sync says so'}`, async () => {
		const { view, vault, session } = await openView({ Sketch: noteText([rect]) }, 'Sketch')
		const { Awareness } = await import('y-protocols/awareness')
		const Y = await import('yjs')
		const asked: string[] = []
		let sent = 0
		view.liveAttach({
			changed: () => void sent++,
			awareness: new Awareness(new Y.Doc()),
			readOnly: false,
			mayTakeIn: async (now) => {
				asked.push(now)
				if (!mayTakeIn) view.liveAttach(null)
				return mayTakeIn
			}
		})
		const other = noteText([{ ...rect, id: 'another' }])
		vault.outside('Sketch', other)
		await Bun.sleep(20)
		expect(asked).toEqual([other])
		expect(session.drawing.elements.map((e) => e.id)).toEqual(['another'])
		expect(vault.disk('Sketch')).toBe(other)
		expect(sent).toBe(mayTakeIn ? 1 : 0)
	})

test("a reader's edit of a live drawing's file (the properties sidebar) isn't taken in, where it would be lost unsaid", async () => {
	const { view, vault } = await openView({ Sketch: noteText([rect]) }, 'Sketch')
	const { Awareness } = await import('y-protocols/awareness')
	const Y = await import('yjs')
	view.liveAttach({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: true })
	const before = view.liveText()
	vault.outside('Sketch', before.replace('oxidian-drawing: true\n', 'oxidian-drawing: true\nstatus: done\n'))
	await Bun.sleep(20)
	expect(view.liveText()).toBe(before)
	// And it's said, not lost without a word.
	expect(notices.some((n) => n.includes("isn't kept"))).toBe(true)
})

test("the same live link handed over again while the view shows another note already doesn't tie that note to it", async () => {
	const { view, vault, session } = await openView({ Sketch: noteText([rect]), Plan: noteText([pin]) }, 'Sketch')
	const { Awareness } = await import('y-protocols/awareness')
	const Y = await import('yjs')
	const asked: string[] = []
	const link = {
		changed() {},
		awareness: new Awareness(new Y.Doc()),
		readOnly: false,
		mayTakeIn: async (now: string) => {
			asked.push(now)
			return true
		}
	}
	view.liveAttach(link)
	await view.loadFile(vault.file('Plan'))
	view.liveAttach({ ...link })
	vault.outside('Plan', noteText([pin, rect]))
	await Bun.sleep(20)
	// Taken in as a note that isn't live: the other note's others are never asked about it.
	expect(asked).toEqual([])
	expect(session.drawing.elements).toHaveLength(2)
})

for (const asks of ['this pane asks', 'another pane asked as this one still reads'])
	test(`another file is put in the place of a live drawing, and ${asks}: what only the note has doesn't go into it`, async () => {
		const { view, vault } = await openView({ Sketch: noteText([rect]) }, 'Sketch')
		const { Awareness } = await import('y-protocols/awareness')
		const Y = await import('yjs')
		const letGo = () => view.liveAttach(null)
		view.liveAttach({ changed() {}, awareness: new Awareness(new Y.Doc()), readOnly: false, mayTakeIn: async () => (letGo(), false) })
		// (Drawn by somebody: in the note, and not in the file yet.)
		view.liveIncoming(noteText([rect, pin]))
		const other = noteText([{ ...rect, id: 'another' }])
		vault.outside('Sketch', other)
		if (asks !== 'this pane asks') queueMicrotask(letGo)
		await Bun.sleep(30)
		await view.save()
		expect(vault.disk('Sketch')).toBe(other)
	})
