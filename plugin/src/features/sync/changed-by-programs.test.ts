import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { MarkdownView, type App, type TFile } from 'obsidian'
import { changeBetween } from '@oxidian/notes'
import type { Ports, SavedHere } from '@oxidian/sync-client'
import { readSince, until, type TestDevice } from '../../../../server/tests/harness'
import { ben, cut, fromHere, held, hide, move, pc, phone, put, start, stop, texts, toldBen, world } from '../../../../server/tests/renaming'
import type { LiveHost, LiveLink } from '../../shared/live-view'

// A real editor needs a DOM, as globals, before CodeMirror's view is loaded (the bindings load it).
const window = new Window()
Object.assign(globalThis, {
	window,
	document: window.document,
	navigator: window.navigator,
	MutationObserver: window.MutationObserver,
	getComputedStyle: window.getComputedStyle.bind(window),
	requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
	cancelAnimationFrame: clearTimeout
})
const { EditorView } = await import('@codemirror/view')
const { EditorState } = await import('@codemirror/state')
const { EditorBindings } = await import('./editor-binding')
const { ViewBindings } = await import('./view-binding')
const { OwnSaves } = await import('./own-saves')

/*
	What another program puts into the file of a note that is open in a tab, through the real bindings, a real editor and the real server.
	Obsidian's view is a stand-in whose loading and saving are Obsidian 1.16.2's own (`TextFileView`, `MarkdownView`), read from the app.
*/

/**
 * What was typed since `before`, put into another text at its place, as Obsidian does it: it doesn't look whether the text has it already, and
 * leaves it out where the words before it are others.
 */
function patched(before: string, mine: string, text: string): string {
	const [typed, other] = [changeBetween(before, mine), changeBetween(before, text)]
	if (!typed) return text
	const at = typed.at + (other && other.at <= typed.at ? other.insert.length - other.remove : 0)
	if (at < 0 || before.slice(Math.max(0, typed.at - 8), typed.at) !== text.slice(Math.max(0, at - 8), at)) return text
	return text.slice(0, at) + typed.insert + text.slice(at + typed.remove)
}

/** What a file holds as it's on the disk, with the mark that it may start with (the test device's own reading leaves that out). */
const onDisk = ({ fs }: TestDevice, path: string) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(fs.files.get(path)?.bytes)

/** Obsidian's vault over a test device's files, telling its views and sync of changes as Obsidian and `SyncFeature` do. */
class Vault {
	private readonly files = new Map<string, TFile & { saving?: boolean }>()
	readonly views: NoteView[] = []
	constructor(readonly device: TestDevice) {
		// Sync's own renames move the file that the views show.
		const { fs } = device
		const rename = fs.rename.bind(fs)
		fs.rename = async (from: string, to: string) => {
			await rename(from, to)
			const file = this.files.get(from)
			if (!file) return
			this.files.delete(from)
			this.files.set(to, file)
			file.path = to
			bindings.fileRenamed(from, to)
			views.fileRenamed(from, to)
		}
	}
	readonly adapter = { read: async (path: string) => onDisk(this.device, path), exists: async (path: string) => this.device.fs.files.has(path) }
	file(path: string): TFile {
		const file = this.files.get(path) ?? ({ path } as TFile)
		this.files.set(path, file)
		return file
	}
	/** How long the disk takes, in ms. */
	readMs = 0
	writeMs = 1
	read = async (file: TFile) => {
		if (this.readMs) await Bun.sleep(this.readMs)
		return this.device.fs.readText(file.path)
	}
	cachedRead = this.read
	async modify(file: TFile, text: string) {
		await Bun.sleep(this.writeMs)
		put({ [file.path]: text }, this.device)
		this.changed(file.path)
	}
	/** Something was written into a file: every view of it is told, and sync. */
	changed(path: string) {
		this.device.engine.fileChanged(path)
		bindings.fileSaved(path)
		views.fileSaved(path)
		for (const view of this.views) view.onModify(this.file(path))
	}
}

/** A Markdown tab in editing view. */
class NoteView extends (MarkdownView as unknown as new () => object) {
	file: TFile | null = null
	data: string | null = null
	/** What it last read from the disk or wrote there. */
	private onDisk: string | null = null
	savePromise: Promise<void> | null = null
	dirty = false
	readonly app: { vault: Vault }
	readonly editor: { cm: InstanceType<typeof EditorView> }
	/** @param lacks - what another version of Obsidian may call something else */
	constructor(
		vault: Vault,
		private readonly lacks?: 'loadFileInternal' | 'lastSavedData'
	) {
		super()
		this.app = { vault }
		if (lacks === 'loadFileInternal') (this as { loadFileInternal?: unknown }).loadFileInternal = undefined
		const changed = EditorView.updateListener.of((update) => update.docChanged && (this.dirty = true))
		this.editor = {
			cm: new EditorView({ state: EditorState.create({ extensions: [changed, bindings.extension()] }), parent: window.document.body as unknown as HTMLElement })
		}
		vault.views.push(this)
	}
	get lastSavedData() {
		return this.lacks === 'lastSavedData' ? (undefined as never) : this.onDisk
	}
	set lastSavedData(text: string | null) {
		if (this.lacks !== 'lastSavedData') this.onDisk = text
	}
	getMode = () => 'source'
	getViewData = () => this.editor.cm.state.doc.toString()
	async open(path: string) {
		this.file = this.app.vault.file(path)
		await this.load(this.file, true)
		this.dirty = false
	}
	async save() {
		this.dirty = false
		while (this.savePromise !== null) await this.savePromise.catch(() => {})
		const text = this.getViewData()
		if (!this.file || this.onDisk === text || this.onDisk === null) return
		const before = this.onDisk
		this.data = this.onDisk = text
		this.savePromise = this.writeData(this.file, text, before)
		try {
			await this.savePromise
		} finally {
			this.savePromise = null
		}
	}
	async writeData(file: TFile, text: string, _before: string) {
		await this.app.vault.modify(file, text)
	}
	/** (In truth two seconds after what was typed first since the last one.) */
	requestSave = () => void (this.dirty = true)
	onModify(file: TFile) {
		if (this.savePromise === null && file === this.file) void (this.loadFileInternal ?? this.load).call(this, file, false)
	}
	async loadFileInternal(file: TFile, clear: boolean) {
		await this.load(file, clear)
	}
	private async load(file: TFile, clear: boolean) {
		let text = await this.app.vault.read(file)
		if (file !== this.file) return
		const before = this.onDisk
		this.onDisk = text
		if (!clear && before) {
			if (before === text) return
			if (this.dirty) {
				const mine = this.getViewData()
				if (mine === text) return
				if (mine !== before) text = patched(before, mine, text)
			}
		}
		if (this.data !== text || clear) this.set(text)
	}
	/** Obsidian writes a text into the editor: what it loads, an edited property, and each letter typed in a card, an embed or a popover. */
	set(text: string) {
		this.data = text
		const change = changeBetween(this.getViewData(), text)
		if (change) this.editor.cm.dispatch({ changes: { from: change.at, to: change.at + change.remove, insert: change.insert }, userEvent: 'set' })
	}
	/** Typed at the end, as a person does. */
	type(text: string) {
		this.editor.cm.dispatch({ changes: { from: this.editor.cm.state.doc.length, insert: text }, userEvent: 'input.type' })
	}
	close() {
		const { views } = this.app.vault
		views.splice(views.indexOf(this), 1)
		this.file = null
		void bindings.refresh()
	}
}

let vault: Vault
let bindings: InstanceType<typeof EditorBindings>
let views: InstanceType<typeof ViewBindings>
/** Views that show a note as something other than text. */
let hosts: LiveHost[]
/** What was saved in this Obsidian, and how (`Ports.savedHere`). */
const savedHere = new Map<string, SavedHere>()
/** What the disk does as a tab is about to save: a program may be at the file just then. */
let onSave = () => {}
/** Writes a tab's text into a file that still holds what is expected, as on a computer. */
async function onComputer(path: string, expected: string, text: string): Promise<boolean> {
	if (vault.writeMs) await Bun.sleep(vault.writeMs)
	onSave()
	const wrote = onDisk(pc, path) === expected
	if (wrote) await pc.fs.writeText(path, text)
	if (wrote) vault.changed(path)
	return wrote
}
let replaces = onComputer

const SECRET = 'plum, what is in the diary and nowhere else\nand more of that\n'
const PLAN = 'the plan for all\nits second line\n'
const FILES = { 'Diary/a.md': SECRET, 'Diary/c.md': 'plum c\n', 'Open/plan.md': PLAN, 'Open/b.md': 'another one\n' }

/** A vault with a Private folder, its texts on every device, and Obsidian over her laptop's files. */
async function begin(files: Record<string, string> = FILES) {
	await start({})
	await hide('Diary')
	put(files)
	await world.settle()
	hosts = []
	savedHere.clear()
	onSave = () => {}
	replaces = onComputer
	;(pc.engine as unknown as { ports: Ports }).ports.savedHere = async (_path, text) => savedHere.get(text) ?? null
	const app = {
		workspace: {
			getLeavesOfType: () => vault.views.map((view) => ({ view })),
			iterateAllLeaves: (fn: (leaf: unknown) => void) => [...vault.views, ...hosts].forEach((view) => fn({ view }))
		}
	} as unknown as App
	bindings = new EditorBindings(app, () => pc.engine, { soonMs: 5, soonTries: 40, openMs: 20, openTries: 100 }, (path, expected, text) => replaces(path, expected, text))
	views = new ViewBindings(app, () => pc.engine)
	vault = new Vault(pc)
	;(app as { vault: unknown }).vault = vault
	pc.engine.on('note-created', () => (void bindings.refresh(), void views.refresh()))
}
beforeEach(() => begin())
afterEach(async () => {
	bindings.unbindAll()
	views.unbindAll()
	await stop()
})

/** Opens a note in a tab, bound live. */
async function tab(path = 'Open/plan.md', lacks?: 'loadFileInternal' | 'lastSavedData') {
	const view = new NoteView(vault, lacks)
	await view.open(path)
	await bindings.refresh()
	return view
}
/** Whether sync has a note open live for a view of it. */
const isLive = (path: string) => (pc.engine as unknown as { ctx: { held: Set<string> } }).ctx.held.has(pc.engine.fileIdOf(path) ?? '')

/** Whether a note stays live all through something, and for a while after. */
async function staysLive(path: string, during: () => Promise<unknown>) {
	let stays = isLive(path)
	const look = setInterval(() => (stays &&= isLive(path)), 1)
	await during()
	await Bun.sleep(60)
	clearInterval(look)
	return stays
}
/** How often each of some words is in a text. */
const times = (text: string | undefined, words: readonly string[]) => words.map((word) => (text ?? '').split(word).length - 1)

/** Another program moves a file over another one; Obsidian tells of the one that changed first, and later of the one that is gone. */
async function moveOver(from: string, to: string) {
	fromHere()
	move(from, to)
	vault.changed(to)
	await Bun.sleep(20)
	pc.engine.fileDeleted(from)
}
const quiet = async () => {
	await Bun.sleep(60)
	await pc.engine.idle().catch(() => {})
	await world.settle(3)
}

describe('a Private note is put over one that is open in a tab', () => {
	for (const typed of [false, true])
		test(`her own${typed ? ', which she had written in,' : ''} is replaced: the other one waits in its place, and what she types then is in that alone`, async () => {
			const view = await tab()
			if (typed) {
				view.type('typed before\n')
				await view.save()
				await quiet()
				expect(ben.fs.text('Open/plan.md')).toBe(PLAN + 'typed before\n')
			}
			await moveOver('Diary/a.md', 'Open/plan.md')
			await quiet()
			expect(view.getViewData()).toBe(SECRET)
			expect(await held()).toEqual({ 'Open/plan.md': 'was-closed' })
			expect((await pc.engine.api.deletedFiles()).map((f) => f.path)).toContain('Open/plan.md')
			expect(Object.keys(texts(ben))).not.toContain('Open/plan.md')

			// Live again, with the file that is there now.
			await until(() => isLive('Open/plan.md'))
			view.type('typed after, plum\n')
			await view.save()
			await quiet()
			expect(phone.fs.text('Open/plan.md')).toBe(SECRET + 'typed after, plum\n')
			expect(toldBen()).not.toContain('plum')
			expect(world.server.sentTo(ben.info.personId).length).toBeGreaterThan(0)
		})

	test('while she is typing in it: every word is in one of her files', async () => {
		const view = await tab()
		vault.readMs = 30
		const words: string[] = []
		const typing = setInterval(() => {
			words.push(`<${words.length}>`)
			view.type(words.at(-1)!)
		}, 2)
		await Bun.sleep(30)
		await moveOver('Diary/a.md', 'Open/plan.md')
		await Bun.sleep(40)
		clearInterval(typing)
		await view.save()
		await quiet()
		await view.save()
		await quiet()
		const hers = Object.values(texts(pc)).join('\n')
		expect(words.filter((word) => !hers.includes(word))).toEqual([])
		expect(words.length).toBeGreaterThan(5)
		expect(hers).toContain(SECRET.split('\n')[0]!)
		expect(toldBen()).not.toContain('plum')
	})

	test('in two tabs of it', async () => {
		const [one, two] = [await tab(), await tab()]
		await moveOver('Diary/a.md', 'Open/plan.md')
		await quiet()
		expect([one.getViewData(), two.getViewData()]).toEqual([SECRET, SECRET])
		expect(await held()).toEqual({ 'Open/plan.md': 'was-closed' })
		expect(toldBen()).not.toContain('plum')
	})

	test('she types on at once, before anything is known of it: it’s kept, and nobody else gets any of it', async () => {
		const view = await tab()
		const back = await cut()
		await moveOver('Diary/a.md', 'Open/plan.md')
		await until(() => view.getViewData() === SECRET)
		// More than there was: nothing of what the file holds by now tells what it is.
		const more = Array.from({ length: 40 }, (_, i) => `plum number ${i}, written in the tab\n`).join('')
		view.type(more)
		await view.save()
		await quiet()
		await back()
		await quiet()
		expect(await held()).toEqual({ 'Open/plan.md': 'was-closed' })
		expect(phone.fs.text('Open/plan.md')).toBe(SECRET + more)
		expect(view.getViewData()).toBe(SECRET + more)
		expect(toldBen()).not.toContain('plum')
	})

	test('she typed in the open one a moment before: that one stays, with what she typed, and the other is beside it', async () => {
		const view = await tab()
		view.type('typed just now\n')
		await moveOver('Diary/a.md', 'Open/plan.md')
		await quiet()
		expect(ben.fs.text('Open/plan.md')).toBe(PLAN + 'typed just now\n')
		expect(pc.fs.text('Open/plan.md')).toBe(PLAN + 'typed just now\n')
		expect(await held()).toEqual({ 'Open/plan 2.md': 'was-closed' })
		expect(phone.fs.text('Open/plan 2.md')).toContain(SECRET.split('\n')[0])
		expect(view.file!.path).toBe('Open/plan 2.md')
		expect(toldBen()).not.toContain('plum')
	})

	test('somebody else’s stays as it is, and hers is beside it', async () => {
		put({ 'Open/his.md': 'his own words\n' }, ben)
		await world.settle(3)
		const view = await tab('Open/his.md')
		await moveOver('Diary/a.md', 'Open/his.md')
		await quiet()
		expect(texts(ben)['Open/his.md']).toBe('his own words\n')
		expect(pc.fs.text('Open/his.md')).toBe('his own words\n')
		expect(pc.fs.text('Open/his 2.md')).toBe(SECRET)
		expect(view.getViewData()).toBe(SECRET)
		expect(await held()).toEqual({ 'Open/his 2.md': 'was-closed' })
		expect(toldBen()).not.toContain('plum')
	})

	for (const closes of ['after', 'before'])
		test(`the Private one is open in a tab too, and she wrote in it today; that tab closes ${closes} Obsidian tells of the open one`, async () => {
			const [view, hers] = [await tab(), await tab('Diary/a.md')]
			hers.type('plum of today\n')
			await hers.save()
			await quiet()
			fromHere()
			move('Diary/a.md', 'Open/plan.md')
			if (closes === 'before') {
				hers.close()
				await Bun.sleep(30)
				pc.engine.fileDeleted('Diary/a.md')
				await Bun.sleep(30)
			}
			vault.changed('Open/plan.md')
			await until(() => view.getViewData().includes('plum of today'))
			if (closes === 'after') {
				pc.engine.fileDeleted('Diary/a.md')
				hers.close()
			}
			await quiet()
			expect(view.getViewData()).toBe(SECRET + 'plum of today\n')
			expect(toldBen()).not.toContain('plum')
			expect(await held()).toEqual({ 'Open/plan.md': 'was-closed' })
		})

	test('somebody else deletes the open one before anything is known of it', async () => {
		const view = await tab()
		const back = await cut()
		await moveOver('Diary/a.md', 'Open/plan.md')
		await until(() => view.getViewData() === SECRET)
		view.type('plum, written in the tab\n'.repeat(40))
		await view.save()
		phone.fs.files.delete('Open/plan.md')
		phone.engine.fileDeleted('Open/plan.md')
		await phone.engine.idle()
		await back()
		await quiet()
		expect(phone.fs.text('Open/plan.md')).toBe(SECRET + 'plum, written in the tab\n'.repeat(40))
		expect(await held()).toEqual({ 'Open/plan.md': 'was-closed' })
		expect(toldBen()).not.toContain('plum')
	})

	test('the file was changed once more between asking and loading', async () => {
		const view = await tab()
		put({ 'Open/plan.md': `${PLAN}from outside\n` })
		const ask = pc.engine.mayTakeIn.bind(pc.engine)
		pc.engine.mayTakeIn = async (...args) => {
			const may = await ask(...args)
			pc.engine.mayTakeIn = ask
			fromHere()
			move('Diary/a.md', 'Open/plan.md')
			return may
		}
		vault.changed('Open/plan.md')
		await Bun.sleep(20)
		vault.changed('Open/plan.md')
		pc.engine.fileDeleted('Diary/a.md')
		await quiet()
		expect(view.getViewData()).toBe(SECRET)
		expect(await held()).toEqual({ 'Open/plan.md': 'was-closed' })
		expect(toldBen()).not.toContain('plum')
	})

	test('the tab is closed at once', async () => {
		const view = await tab()
		move('Diary/a.md', 'Open/plan.md')
		fromHere()
		view.close()
		await quiet()
		pc.engine.fileChanged('Open/plan.md')
		pc.engine.fileDeleted('Diary/a.md')
		await quiet()
		expect(await held()).toEqual({ 'Open/plan.md': 'was-closed' })
		expect(toldBen()).not.toContain('plum')
	})

	test('it’s put there while the tab is being opened', async () => {
		const view = new NoteView(vault)
		await view.open('Open/plan.md')
		const notes = (pc.engine as unknown as { notes: { open(id: string): Promise<unknown> } }).notes
		const open = notes.open.bind(notes)
		notes.open = async (id) => {
			const live = await open(id)
			notes.open = open
			move('Diary/a.md', 'Open/plan.md')
			return live
		}
		fromHere()
		await bindings.refresh()
		vault.changed('Open/plan.md')
		pc.engine.fileDeleted('Diary/a.md')
		await quiet()
		expect(await held()).toEqual({ 'Open/plan.md': 'was-closed' })
		expect(toldBen()).not.toContain('plum')
	})
})

describe('what is typed in another view of a note that is open in a tab', () => {
	/** The tab saves itself; while that is written, something is typed in the tab, and then `also` comes from elsewhere in Obsidian. */
	async function whileSaving(view: NoteView, also: () => void) {
		vault.writeMs = 15
		view.type('before. ')
		const saved = view.save()
		view.type('meanwhile. ')
		also()
		await saved
		view.type('after. ')
		await view.save()
	}
	const WORDS = ['before. ', 'meanwhile. ', 'after. ']
	/** Everything once, everywhere, and no other file. */
	async function allOnce(view: NoteView, words: string[]) {
		await quiet()
		const once = words.map(() => 1)
		for (const text of [view.getViewData(), pc.fs.text('Open/plan.md'), ben.fs.text('Open/plan.md')]) expect(times(text, words)).toEqual(once)
		expect(
			Object.keys(texts(pc))
				.filter((path) => path.startsWith('Open/'))
				.sort()
		).toEqual(['Open/b.md', 'Open/plan.md'])
	}

	test('in another pane, saved by hand while she types on: every word is there once', async () => {
		const [one, two] = [await tab(), await tab()]
		const words = Array.from({ length: 12 }, (_, i) => `<${i}>`)
		vault.writeMs = 5
		expect(
			await staysLive('Open/plan.md', async () => {
				for (const [i, word] of words.entries()) {
					one.type(word)
					if (i % 3 === 1) void one.save()
					await Bun.sleep(4)
				}
				await one.save()
			})
		).toBe(true)
		await allOnce(one, words)
		expect(times(two.getViewData(), words)).toEqual(words.map(() => 1))
	})

	test('as another pane saves by itself, and this one just after it with a word more: every word is there once', async () => {
		const [one, two] = [await tab(), await tab()]
		const words = ['one. ', 'two. ', 'three. ']
		// Reading takes a moment, in which this pane begins a save of its own.
		const { read } = vault
		vault.read = async (file) => {
			const text = await read.call(vault, file)
			await Bun.sleep(20)
			return text
		}
		vault.writeMs = 40
		one.type(words[0])
		await two.save()
		one.type(words[1])
		const saved = one.save()
		one.type(words[2])
		await saved
		await Bun.sleep(60)
		await one.save()
		await allOnce(one, words)
		expect(times(two.getViewData(), words)).toEqual([1, 1, 1])
	})

	test('in another pane, not saved yet, as another program edits the note: both are there once', async () => {
		const [one, two] = [await tab(), await tab()]
		one.type('typed. ')
		put({ 'Open/plan.md': `from outside\n${PLAN}` })
		vault.changed('Open/plan.md')
		await until(() => two.getViewData().startsWith('from outside'))
		await Bun.sleep(30)
		await one.save()
		await allOnce(one, ['from outside\n', 'typed. '])
	})

	test('in a card, an embed or a popover, while the tab saves itself: it goes on at once', async () => {
		const view = await tab()
		expect(await staysLive('Open/plan.md', () => whileSaving(view, () => [...'card. '].forEach((letter) => view.set(view.getViewData() + letter))))).toBe(true)
		await allOnce(view, [...WORDS, 'card. '])
	})

	test('a property, while the tab saves itself: it goes on at once', async () => {
		const view = await tab()
		expect(await staysLive('Open/plan.md', () => whileSaving(view, () => view.set('due: today\n' + view.getViewData())))).toBe(true)
		await allOnce(view, [...WORDS, 'due: today\n'])
	})

	for (const lacks of ['loadFileInternal', 'lastSavedData'] as const)
		test(`an Obsidian that has no ${lacks}: typing and an edit by another program go on at once, too`, async () => {
			const view = await tab('Open/plan.md', lacks)
			const live = await staysLive('Open/plan.md', async () => {
				await whileSaving(view, () => [...'card. '].forEach((letter) => view.set(view.getViewData() + letter)))
				view.type('not saved. ')
				put({ 'Open/plan.md': `from outside\n${pc.fs.text('Open/plan.md')}` })
				vault.changed('Open/plan.md')
				await until(() => view.getViewData().startsWith('from outside'))
				view.set('due: today\n' + view.getViewData())
				await view.save()
			})
			expect(live).toBe(true)
			await allOnce(view, [...WORDS, 'card. ', 'not saved. ', 'from outside\n', 'due: today\n'])
		})
})

describe('an edit by another program in a note that is open in a tab goes on as ever', () => {
	test('at once and without letting go of the note, with what she is typing, once', async () => {
		const view = await tab()
		view.type('hers, not saved yet\n')
		put({ 'Open/plan.md': `from outside\n${PLAN}` })
		vault.changed('Open/plan.md')
		view.type('and typed on\n')
		const all = `from outside\n${PLAN}hers, not saved yet\nand typed on\n`
		await until(() => view.getViewData() === all)
		// (Live: nothing was saved, and the note was never let go of.)
		await until(() => ben.fs.text('Open/plan.md') === all)
		expect(isLive('Open/plan.md')).toBe(true)
		await view.save()
		view.close()
		await quiet()
		expect(ben.fs.text('Open/plan.md')).toBe(all)
		expect(pc.fs.text('Open/plan.md')).toBe(all)
	})

	test('it can’t be looked at what changed: the note is let go of first, and the edit goes on by way of the file', async () => {
		const view = await tab()
		const { mayBe } = (pc.engine as unknown as { ctx: { mayBe: { elsewhere: (...of: unknown[]) => Promise<string[]> } } }).ctx
		const elsewhere = mayBe.elsewhere.bind(mayBe)
		mayBe.elsewhere = async () => {
			mayBe.elsewhere = elsewhere
			throw new Error('the disk is busy')
		}
		put({ 'Open/plan.md': `from outside\n${PLAN}` })
		vault.changed('Open/plan.md')
		await until(() => view.getViewData().startsWith('from outside'))
		expect(isLive('Open/plan.md')).toBe(false)
		await until(() => ben.fs.text('Open/plan.md') === `from outside\n${PLAN}`)
		await until(() => isLive('Open/plan.md'))
	})

	for (const ms of [0, 15, 40, 100])
		test(`the note is let go of as it can't be looked at, after much was typed and saved, and its file is away for ${ms} ms just then: every word is there once`, async () => {
			const view = await tab()
			const live = (await ben.engine.openNote('Open/plan.md'))!
			const words: string[] = []
			const types = () => live.text.insert(live.text.length, `${words[words.push(`<${words.length}>`) - 1]} `)
			for (let i = 0; i < 5; i++) {
				types()
				await until(() => view.getViewData().includes(words.at(-1)!))
				await view.save()
			}
			readSince(pc)
			const { mayBe } = (pc.engine as unknown as { ctx: { mayBe: { elsewhere(...of: unknown[]): Promise<string[]> } } }).ctx
			const { elsewhere } = mayBe
			let asked = 0
			mayBe.elsewhere = async (...of) => {
				if (asked++) return elsewhere.apply(mayBe, of)
				const text = pc.fs.text('Open/plan.md')!
				if (ms) pc.fs.files.delete('Open/plan.md')
				if (ms) setTimeout(() => (put({ 'Open/plan.md': text }), vault.changed('Open/plan.md')), ms)
				throw new Error('the disk is busy')
			}
			// (And one that is in the note already, and not in its file.)
			types()
			await until(() => view.getViewData().includes(words.at(-1)!))
			put({ 'Open/plan.md': 'its line\n' + pc.fs.text('Open/plan.md')! })
			vault.changed('Open/plan.md')
			for (let i = 0; i < 4; i++) {
				await Bun.sleep(ms / 2)
				types()
			}
			await quiet()
			await until(async () => {
				// (Let go of, it shows what sync writes into the file as well.)
				if (!isLive('Open/plan.md')) vault.changed('Open/plan.md')
				await Bun.sleep(10)
				await view.save()
				return isLive('Open/plan.md')
			})
			await view.save()
			live.release()
			await quiet()
			expect(asked).toBeGreaterThan(0)
			for (const text of [pc.fs.text('Open/plan.md'), ben.fs.text('Open/plan.md')]) expect(times(text, ['its line', ...words])).toEqual(Array(11).fill(1))
			expect(pc.events.filter(({ type }) => type === 'conflict')).toEqual([])
		})

	test('an older text of it put back, a while after what was typed was saved', async () => {
		const view = await tab()
		view.type('typed\n')
		await view.save()
		await quiet()
		readSince(pc)
		put({ 'Open/plan.md': PLAN })
		vault.changed('Open/plan.md')
		await until(() => view.getViewData() === PLAN)
		expect(isLive('Open/plan.md')).toBe(true)
		await quiet()
		expect(phone.fs.text('Open/plan.md')).toBe(PLAN)
		expect(ben.fs.text('Open/plan.md')).toBe(PLAN)
	})

	test('one open note put over another, both for everybody', async () => {
		const view = await tab()
		await moveOver('Open/b.md', 'Open/plan.md')
		await until(() => ben.fs.text('Open/plan.md') === 'another one\n')
		expect(view.getViewData()).toBe('another one\n')
		await until(() => isLive('Open/plan.md'))
		expect(await held()).toEqual({})
	})

	test('what is edited in the note’s properties, or in another view of it, is typing', async () => {
		const view = await tab()
		view.editor.cm.dispatch({ changes: { from: 0, insert: 'a property\n' }, userEvent: 'set' })
		// (Nothing was saved: only typing gets there.)
		await until(() => ben.fs.text('Open/plan.md')!.includes('a property'))
		expect(isLive('Open/plan.md')).toBe(true)
	})
})

describe('another program saves a note that is open in a tab, while somebody types in it', () => {
	const PATH = 'Open/plan.md'
	/** What the program makes of the text it read. */
	const withLine = (text: string) => `its line\n${text}`
	const ALL = `its line\n${PLAN}his words, hers\n`
	/** All of it is everywhere, once, with no copy beside it. */
	async function allThere(view: NoteView, all = ALL) {
		await view.save()
		await quiet()
		await view.save()
		view.close()
		await quiet()
		for (const d of [pc, phone, ben]) expect([d.name, d.fs.text(PATH)]).toEqual([d.name, all])
		expect(pc.events.filter(({ type }) => type === 'conflict')).toEqual([])
	}
	/** Ben types on his device, and the tab shows it. */
	async function typesThere(view: NoteView, text: string) {
		const live = (await ben.engine.openNote(PATH))!
		const end = live.segments().at(-1)!
		end.insert(end.length, text)
		await until(() => view.getViewData().endsWith(text))
		live.release()
	}

	test('the tab saves before Obsidian has told it of that', async () => {
		const view = await tab()
		await typesThere(view, 'his words, ')
		view.type('hers\n')
		put({ [PATH]: withLine(PLAN) })
		await view.save()
		vault.changed(PATH)
		await allThere(view)
	})

	test('on a phone, where a tab saves by Obsidian’s own `process`: the program had read the note before what was saved last, and all of it stays', async () => {
		const adapter = {
			async process(path: string, change: (text: string) => string) {
				await Bun.sleep(1)
				const [now, next] = [onDisk(pc, path), change(onDisk(pc, path))]
				if (next !== now) await pc.fs.writeText(path, next)
				if (next !== now) vault.changed(path)
				return next
			},
			write: async () => {}
		}
		const own = OwnSaves.watch({ vault: { adapter, modify: async () => {} }, workspace: { iterateAllLeaves() {} } } as unknown as App)!
		;(pc.engine as unknown as { ports: Ports }).ports.savedHere = (path, text) => own.saved(path, text)
		replaces = async (path, expected, text) => {
			let same = false
			await adapter.process(path, (now) => ((same = now === expected) ? text : now))
			return same
		}
		const view = await tab()
		view.type('typed first\n')
		await view.save()
		view.type('and then\n')
		// (It writes its text before the tab was told of that.)
		put({ [PATH]: withLine(PLAN) })
		await view.save()
		vault.changed(PATH)
		await allThere(view, `its line\n${PLAN}typed first\nand then\n`)
		own.stop()
	})

	test('somebody else writes on in the line that she has just saved, and her tab is closed: there is no copy of the note', async () => {
		const view = await tab()
		view.type('hers')
		await view.save()
		await typesThere(view, ' and his')
		view.close()
		await quiet()
		for (const d of [pc, phone, ben]) expect([d.name, d.fs.text(PATH)]).toEqual([d.name, `${PLAN}hers and his`])
		expect(pc.events.filter(({ type }) => type === 'conflict')).toEqual([])
	})

	test('the disk refuses the tab for a moment, as the program is just putting its file there', async () => {
		const view = await tab()
		await typesThere(view, 'his words, ')
		view.type('hers\n')
		let refused = 0
		onSave = () => {
			if (refused++ < 2) throw new Error('EPERM: operation not permitted')
			if (refused === 3) put({ [PATH]: withLine(PLAN) })
		}
		await view.save()
		vault.changed(PATH)
		await allThere(view)
	})

	for (const isClosed of [true, false])
		test(`the disk refuses the tab, and ${isClosed ? 'it is closed' : 'it lets go of the note'} before it can save: what was typed is there`, async () => {
			const view = await tab()
			await typesThere(view, 'his words, ')
			view.type('hers\n')
			onSave = () => {
				onSave = () => {}
				if (isClosed) view.close()
				else bindings.unbindAll()
				throw new Error('EPERM: operation not permitted')
			}
			await view.save()
			await quiet()
			if (!isClosed) await view.save()
			await quiet()
			for (const d of [pc, phone, ben]) expect([d.name, d.fs.text(PATH)]).toEqual([d.name, `${PLAN}his words, hers\n`])
		})

	test('and is slow with it: the file is away for longer than a moment', async () => {
		const view = await tab()
		await typesThere(view, 'his words, ')
		view.type('hers\n')
		pc.fs.files.delete(PATH)
		setTimeout(() => put({ [PATH]: withLine(PLAN) }), 350)
		await view.save()
		vault.changed(PATH)
		await allThere(view)
	})

	test('it comes while the tab is saving: Obsidian tells the tab nothing of it', async () => {
		const view = await tab()
		await typesThere(view, 'his words, ')
		view.type('hers\n')
		vault.writeMs = 30
		const saved = view.save()
		await Bun.sleep(5)
		put({ [PATH]: withLine(PLAN) })
		vault.changed(PATH)
		await saved
		vault.writeMs = 1
		// (She types no more: nothing else makes the tab save.)
		await until(() => ben.fs.text(PATH) === ALL)
		await allThere(view)
	})

	test('right after the tab has saved, before that save is over', async () => {
		const view = await tab()
		await typesThere(view, 'his words, ')
		view.type('hers\n')
		const { changed } = vault
		vault.changed = (path) => {
			vault.changed = changed
			put({ [PATH]: withLine(pc.fs.text(PATH)!) })
			vault.changed(path)
		}
		await view.save()
		await until(() => view.getViewData() === ALL)
		await allThere(view)
	})

	for (const how of ['is closed', 'goes to Reading view'])
		test(`the file is away for a moment as the tab saves, and the tab ${how}: what was typed and what the program wrote are there`, async () => {
			const view = await tab()
			view.type('hers\n')
			pc.fs.files.delete(PATH)
			setTimeout(() => (put({ [PATH]: withLine(PLAN) }), vault.changed(PATH)), 120)
			const saved = view.save()
			await Bun.sleep(2)
			if (how === 'is closed') view.close()
			else {
				view.getMode = () => 'preview'
				void bindings.refresh()
			}
			await saved
			await quiet()
			if (view.dirty && view.file) await view.save()
			await quiet()
			await quiet()
			for (const d of [pc, phone, ben]) expect([d.name, d.fs.text(PATH)]).toEqual([d.name, `its line\n${PLAN}hers\n`])
		})

	for (const how of ['is closed', 'goes to Reading view'])
		for (const ms of [30, 160])
			for (const adds of [false, true])
				test(`it empties the file as the tab saves, and fills it ${ms} ms later with ${adds ? 'a line of its own as well' : 'the same text'}, and the tab ${how}: what was typed is there`, async () => {
					const view = await tab()
					view.type('hers\n')
					put({ [PATH]: '' })
					// (Emptied just now, by the time that the disk gives it: sync goes by that.)
					pc.fs.files.get(PATH)!.mtime = Date.now()
					vault.changed(PATH)
					const filled = Bun.sleep(ms).then(() => {
						put({ [PATH]: adds ? withLine(PLAN) : PLAN })
						vault.changed(PATH)
					})
					const saved = view.save()
					await Bun.sleep(2)
					if (how === 'is closed') view.close()
					else {
						view.getMode = () => 'preview'
						void bindings.refresh()
					}
					await Promise.all([saved, filled])
					await quiet()
					if (view.dirty && view.file) await view.save()
					await quiet()
					await quiet()
					for (const d of [pc, phone, ben]) expect([d.name, d.fs.text(PATH)]).toEqual([d.name, `${adds ? 'its line\n' : ''}${PLAN}hers\n`])
				})

	test('it is a plugin that tidies the note as it hears of the save: it reads what was typed', async () => {
		const view = await tab()
		view.type('hers\n')
		vault.writeMs = 0
		const saved = view.save()
		// (It hears of Ctrl+S right after Obsidian has.)
		const read = pc.fs.text(PATH)!
		expect(read).toBe(`${PLAN}hers\n`)
		put({ [PATH]: withLine(read) })
		vault.changed(PATH)
		await saved
		await allThere(view, `its line\n${PLAN}hers\n`)
	})

	test('it had read the text before the tab last saved', async () => {
		const view = await tab()
		const read = pc.fs.text(PATH)!
		await typesThere(view, 'his words, ')
		view.type('hers\n')
		await view.save()
		put({ [PATH]: withLine(read) })
		vault.changed(PATH)
		await until(() => view.getViewData() === ALL)
		expect(isLive(PATH)).toBe(true)
		await allThere(view)
	})

	test('it had read the text before the tab last saved, and so it had as she saves the next words: all of them stay', async () => {
		const view = await tab()
		const first = pc.fs.text(PATH)!
		view.type('typed first\n')
		await view.save()
		put({ [PATH]: withLine(first) })
		vault.changed(PATH)
		await until(() => view.getViewData() === `its line\n${PLAN}typed first\n`)
		await Bun.sleep(20)
		// (They are back in the note, and not in its file yet: the program reads that once more, right before the tab saves.)
		const second = pc.fs.text(PATH)!
		expect(second).toBe(`its line\n${PLAN}`)
		view.type('and then\n')
		await view.save()
		put({ [PATH]: `another\n${second}` })
		vault.changed(PATH)
		await until(() => view.getViewData().startsWith('another\n'))
		await allThere(view, `another\nits line\n${PLAN}typed first\nand then\n`)
	})

	for (const [how, as] of [
		['with the mark at its start that some programs write', (text: string) => `\uFEFF${text}`],
		['with line breaks of the other kind', (text: string) => text.replaceAll('\n', '\r\n')]
	] as const)
		test(`it writes the text ${how}: the tab goes on saving, and it's the note's text as ever`, async () => {
			const view = await tab()
			await typesThere(view, 'his words, ')
			view.type('hers')
			put({ [PATH]: as(withLine(PLAN)) })
			vault.changed(PATH)
			await until(() => view.getViewData().startsWith('its line\n'))
			view.type('\n')
			await view.save()
			expect(pc.fs.text(PATH)).toBe(ALL)
			// (And once more, as it had read the text before that.)
			put({ [PATH]: as(`another\n${withLine(PLAN)}`) })
			await view.save()
			vault.changed(PATH)
			await until(() => view.getViewData().startsWith('another\n'))
			await allThere(view, `another\n${ALL}`)
		})

	test('it had read the text before the tab last saved, and before it saves once more, and she types no more: her last words stay', async () => {
		const view = await tab()
		const first = pc.fs.text(PATH)!
		view.type('her last words\n')
		await view.save()
		put({ [PATH]: withLine(first) })
		vault.changed(PATH)
		await until(() => view.getViewData() === `its line\n${PLAN}her last words\n`)
		await Bun.sleep(20)
		const second = pc.fs.text(PATH)!
		await view.save()
		expect(pc.fs.text(PATH)).toBe(`its line\n${PLAN}her last words\n`)
		put({ [PATH]: `another\n${second}` })
		vault.changed(PATH)
		await until(() => view.getViewData().startsWith('another\n'))
		await allThere(view, `another\nits line\n${PLAN}her last words\n`)
	})

	test('it takes a line of hers out at every change, and writes down when: after three times the line stays away, everywhere', async () => {
		const view = await tab()
		view.type('not to be here\n')
		let back = 0
		for (let i = 0; i < 6; i++) {
			await view.save()
			put({ [PATH]: `changed ${i} times\n${PLAN}` })
			vault.changed(PATH)
			await until(() => view.getViewData().startsWith(`changed ${i} times\n`))
			await Bun.sleep(20)
			if (view.getViewData().includes('not to be here')) back++
		}
		expect(back).toBe(3)
		await allThere(view, `changed 5 times\n${PLAN}`)
	})

	/** She types something at the end, and each time that the tab has saved it, a program that has read that makes something else of it at once. */
	async function makesOfIt(typed: string, makes: (text: string) => string, by: 'a program' | 'a plugin') {
		const view = await tab()
		view.type(typed)
		for (let i = 0; i < 4; i++) {
			await view.save()
			await Bun.sleep(by === 'a plugin' ? 10 : 60)
			const [read, text] = [pc.fs.text(PATH)!, makes(pc.fs.text(PATH)!)]
			if (text === read) break
			if (by === 'a plugin') savedHere.set(text, 'by a plugin')
			put({ [PATH]: text })
			vault.changed(PATH)
			await Bun.sleep(30)
		}
		await view.save()
		view.close()
		await quiet()
		for (const d of [pc, phone]) expect([d.name, d.fs.text(PATH)]).toEqual([d.name, ben.fs.text(PATH)])
		expect(pc.events.filter(({ type }) => type === 'conflict')).toEqual([])
		return ben.fs.text(PATH)!
	}
	for (const by of ['a program', 'a plugin'] as const) {
		for (const [what, typed, its] of [
			['a date for a command', '{{date}}\n', '2026-12-27\n'],
			['a link with its title for an address', 'https://a.org/some/page\n', '[A page of it](a.org)\n']
		] as const)
			test(`${by} puts something in the place of what she has just typed, each time: ${what} is there twice at most`, async () => {
				expect(await makesOfIt(typed, (text) => text.replace(typed, its), by)).toBe(PLAN + its + its)
			})

		for (const [typed, its] of [
			['@ai what is the capital of France\n', '- [ ] Paris\n'],
			['we have to call Bo about the kitchen tap and the old bath upstairs\n', '- [ ] call Bo\n']
		] as const)
			test(`${by} takes out what she has just typed, and writes its own into another list of the note, each time: ${its.trim()} is there twice at most`, async () => {
				put({ [PATH]: '## Tasks\n- [ ] eggs\n\n## Inbox\n- old\n' })
				await world.settle()
				readSince(pc)
				const text = await makesOfIt(typed, (text) => (text.includes(typed) ? text.replace(typed, '').replace('## Tasks\n', `## Tasks\n${its}`) : text), by)
				expect(text).toBe(`## Tasks\n${its}${its}- [ ] eggs\n\n## Inbox\n- old\n`)
			})

		for (const [what, typed, its] of [
			['only what is done of it', 'we buy milk and eggs, and bread for the tea at six\n', 'Done: buy milk\n'],
			['two short words of its middle', 'we go to the shop in the car\n', 'to the\n']
		] as const)
			test(`${by} makes a line shorter that she has just typed: ${what} is there, once`, async () => {
				expect(await makesOfIt(typed, (text) => text.replace(typed, its), by)).toBe(PLAN + its)
			})
	}

	test('the tab is closed just then', async () => {
		const view = await tab()
		await typesThere(view, 'his words, ')
		view.type('hers\n')
		put({ [PATH]: withLine(PLAN) })
		await view.save()
		view.close()
		vault.changed(PATH)
		await quiet()
		for (const d of [pc, phone, ben]) expect([d.name, d.fs.text(PATH)]).toEqual([d.name, ALL])
	})

	test('the tab is closed just as that is taken in', async () => {
		const view = await tab()
		await typesThere(view, 'his words, ')
		view.type('hers\n')
		const { engine } = pc
		const takeIn = engine.takeIn.bind(engine)
		engine.takeIn = async (...of) => {
			view.close()
			await Bun.sleep(5)
			return takeIn(...of)
		}
		put({ [PATH]: withLine(PLAN) })
		vault.changed(PATH)
		await quiet()
		for (const d of [pc, phone, ben]) expect([d.name, d.fs.text(PATH)]).toEqual([d.name, ALL])
	})

	test('it had read the text before the tab last saved, and has two words in a row in its line that she has typed: all of hers stay', async () => {
		const view = await tab()
		const read = pc.fs.text(PATH)!
		view.type('a walk by the sea\nand home again\n')
		await view.save()
		put({ [PATH]: `done by the program\n${read}` })
		vault.changed(PATH)
		await until(() => view.getViewData().startsWith('done by the program\n'))
		await allThere(view, `done by the program\n${PLAN}a walk by the sea\nand home again\n`)
	})

	for (const [what, before, typed, its, all] of [
		['adds a line at the end, where she is typing', PLAN, `${PLAN}hers `, `${PLAN}captured\n`, [`${PLAN}hers \ncaptured\n`, `${PLAN}captured\nhers `]],
		['adds a line below the one she is in', `${PLAN}hers`, `${PLAN}hers and more\n`, `${PLAN}hers\ncaptured\n`, [`${PLAN}hers and more\ncaptured\n`]],
		['ticks the task that she is writing on', '- [ ] milk\n- [ ] eggs\n', '- [ ] milk and bread\n- [ ] eggs\n', '- [x] milk\n- [ ] eggs\n', ['- [x] milk and bread\n- [ ] eggs\n']],
		['changes another word of her line', PLAN, PLAN.replace('for all', 'for all and hers'), PLAN.replace('the plan', 'its plan'), [PLAN.replace('the plan for all', 'its plan for all and hers')]]
	] as const)
		test(`it ${what}: both stay`, async () => {
			put({ [PATH]: before })
			await world.settle()
			readSince(pc)
			const view = await tab()
			view.set(typed)
			put({ [PATH]: its })
			vault.changed(PATH)
			await quiet()
			await view.save()
			await quiet()
			view.close()
			await quiet()
			for (const d of [pc, ben]) expect(all as readonly string[]).toContain(d.fs.text(PATH)!)
			expect(pc.events.filter(({ type }) => type === 'conflict')).toEqual([])
		})

	for (const [what, typed, change] of [
		['a link gets the name of its note', '[[Untitled]]\n', (text: string) => text.replace('Untitled', 'Garden')],
		['a command is replaced by what it says', '<% tp.date.now() %>\n', (text: string) => text.replace('<% tp.date.now() %>', '2026-12-26')],
		['a box is unticked again', '- [x] milk\n', (text: string) => text.replace('[x]', '[ ]')],
		['a line is moved to the top', '- paint the shed\n', (text: string) => `- paint the shed\n${text.replace('- paint the shed\n', '')}`],
		['it is taken out again', 'hers\n', (text: string) => text.replace('hers\n', '')]
	] as const)
		for (const [isLeft, isPlugin] of [[false, true], [true, true], [false, false], [true, false]])
			test(`she saves something, and ${isPlugin ? 'right after it a plugin' : 'some seconds later another program'} changes just that${isLeft ? ', with the tab left by then' : ''}: ${what}`, async () => {
				const view = await tab()
				view.type(typed)
				await view.save()
				if (isLeft) view.close()
				if (isLeft) await quiet()
				// (Obsidian's own `process`: the text is read and written in one step.)
				const text = change(pc.fs.text(PATH)!)
				if (isPlugin) savedHere.set(text, 'in step')
				else readSince(pc, 3_000)
				put({ [PATH]: text })
				vault.changed(PATH)
				await quiet()
				if (!isLeft) await view.save()
				if (!isLeft) view.close()
				await quiet()
				for (const d of [pc, ben]) expect(d.fs.text(PATH)).toBe(text)
				expect(pc.events.filter(({ type }) => type === 'conflict')).toEqual([])
			})

	for (const [what, typed, change] of [
		['its command is replaced by what it says', '<% tp.date.now() %>\n', (text: string) => text.replace('<% tp.date.now() %>', '2026-12-26')],
		['a line is taken out', 'hers\n', (text: string) => text.replace('hers\n', '')]
	] as const)
		for (const ms of [150, 300, 800])
			for (const isLeft of [false, true])
				test(`she saves something, and ${ms} ms later a plugin has read the note and saves it${isLeft ? ', with the tab left by then' : ''}: ${what}`, async () => {
					const view = await tab()
					view.type(typed)
					await view.save()
					if (isLeft) view.close()
					if (isLeft) await quiet()
					readSince(pc, ms)
					const text = change(pc.fs.text(PATH)!)
					savedHere.set(text, 'by a plugin')
					put({ [PATH]: text })
					vault.changed(PATH)
					await quiet()
					if (!isLeft) await view.save()
					if (!isLeft) view.close()
					await quiet()
					for (const d of [pc, ben]) expect(d.fs.text(PATH)).toBe(text)
					expect(pc.events.filter(({ type }) => type === 'conflict')).toEqual([])
				})

	test('it had read the text before the tab last saved, and she typed two words in a row that are in all of its lines: all of hers stay', async () => {
		const before = `first by the program\n${PLAN}`
		put({ [PATH]: before })
		await world.settle()
		readSince(pc)
		const view = await tab()
		view.type('a walk by the sea\nand home again\n')
		await view.save()
		put({ [PATH]: `second by the program\n${before}` })
		vault.changed(PATH)
		await until(() => view.getViewData().startsWith('second'))
		await allThere(view, `second by the program\n${before}a walk by the sea\nand home again\n`)
	})

	test('the same word: the note has what was typed, and what the program wrote lies beside it', async () => {
		const view = await tab()
		view.set(PLAN.replace('for all', 'for hers'))
		put({ [PATH]: PLAN.replace('for all', 'for its own') })
		vault.changed(PATH)
		await until(() => pc.events.some(({ type }) => type === 'conflict'))
		await view.save()
		view.close()
		await quiet()
		const { copy } = pc.events.find(({ type }) => type === 'conflict')!.value as { copy: string }
		for (const d of [pc, ben]) expect([d.fs.text(PATH), d.fs.text(copy)]).toEqual([PLAN.replace('for all', 'for hers'), PLAN.replace('for all', 'for its own')])
	})

	/** What the program makes of the text it read, each time: lines that are alike. */
	const line = (which: string, text: string) => `${which} by the program\n${text}`

	/** The tab begins to save just as the program's first line is taken in, and by the time it gets to the file the second one is there. */
	async function savesAsTakenIn(view: NoteView) {
		const { engine } = pc
		const takeIn = engine.takeIn.bind(engine)
		let saved: Promise<void> | undefined
		engine.takeIn = (...of) => {
			engine.takeIn = takeIn
			saved = view.save()
			return takeIn(...of)
		}
		vault.writeMs = 20
		put({ [PATH]: line('first', PLAN) })
		vault.changed(PATH)
		await until(() => view.getViewData().startsWith('first'))
		put({ [PATH]: line('second', pc.fs.text(PATH)!) })
		await saved
	}

	test('the tab begins to save just as a line of the program’s is taken in, and the next one is there by then: each is there once', async () => {
		const view = await tab()
		view.type('hers\n')
		await savesAsTakenIn(view)
		vault.changed(PATH)
		await allThere(view, line('second', line('first', `${PLAN}hers\n`)))
	})

	test('and the disk refuses the tab for a moment, with no other line by then: the file has both as soon as it is saved', async () => {
		const view = await tab()
		view.type('hers\n')
		const { engine } = pc
		const takeIn = engine.takeIn.bind(engine)
		let saved: Promise<void> | undefined
		engine.takeIn = (...of) => {
			engine.takeIn = takeIn
			saved = view.save()
			return takeIn(...of)
		}
		let tries = 0
		onSave = () => {
			if (tries++ < 2) throw new Error('EPERM: operation not permitted')
		}
		put({ [PATH]: line('first', PLAN) })
		vault.changed(PATH)
		await until(() => saved !== undefined)
		await saved
		expect(pc.fs.text(PATH)).toBe(line('first', `${PLAN}hers\n`))
		await allThere(view, line('first', `${PLAN}hers\n`))
	})

	test('and the program had read the file before that save: what was typed stays, too', async () => {
		const view = await tab()
		view.type('hers, with some more words after that\n')
		await savesAsTakenIn(view)
		put({ [PATH]: line('third', line('second', line('first', PLAN))) })
		vault.changed(PATH)
		await until(() => view.getViewData().startsWith('third'))
		await allThere(view, line('third', line('second', line('first', `${PLAN}hers, with some more words after that\n`))))
	})

	test('the next line is there while the one before is still being taken in: each is there once', async () => {
		const view = await tab()
		view.type('hers\n')
		const { engine } = pc
		const takeIn = engine.takeIn.bind(engine)
		engine.takeIn = async (...of) => {
			engine.takeIn = takeIn
			await Bun.sleep(40)
			return takeIn(...of)
		}
		for (const which of ['first', 'second']) {
			put({ [PATH]: line(which, pc.fs.text(PATH)!) })
			vault.changed(PATH)
			await Bun.sleep(15)
		}
		await until(() => view.getViewData().includes('second'))
		await allThere(view, line('second', line('first', `${PLAN}hers\n`)))
	})

	test('of two panes of the note one is told of a line and the other of the next one, as while they save: each is there once', async () => {
		const [one, two] = [await tab(), await tab()]
		one.type('hers\n')
		const { onModify } = two
		two.onModify = () => {}
		put({ [PATH]: line('first', PLAN) })
		vault.changed(PATH)
		await until(() => one.getViewData().startsWith('first'))
		await Bun.sleep(20)
		;[one.onModify, two.onModify] = [two.onModify, onModify]
		put({ [PATH]: line('second', pc.fs.text(PATH)!) })
		vault.changed(PATH)
		await until(() => one.getViewData().includes('second'))
		await Bun.sleep(20)
		one.onModify = onModify
		two.close()
		await allThere(one, line('second', line('first', `${PLAN}hers\n`)))
	})

	test('again and again, with every save of the tab and every word somewhere in between', async () => {
		const view = await tab()
		const live = (await ben.engine.openNote(PATH))!
		const words: string[] = []
		let on = true
		const says = async (who: string, ms: number, each: (word: string) => unknown) => {
			for (let n = 0; on; n++) {
				words.push(`${who}-${n}`)
				await each(`${who}-${n}`)
				await Bun.sleep(ms + ((n * 7) % 11))
			}
		}
		const goes = [
			says('his', 13, (word) => {
				const end = live.segments().at(-1)!
				end.insert(end.length, `${word}${Number(word.slice(4)) % 6 ? ' ' : '\n'}`)
			}),
			says('its', 31, async (word) => {
				const read = pc.fs.text(PATH)!
				await Bun.sleep(Number(word.slice(4)) % 9)
				const there = pc.fs.text(PATH)!.match(/(his|hers)-\S+/g)?.at(-1) ?? ''
				put({ [PATH]: `${word}\n${read}` })
				// (Obsidian hears of it a little later.)
				setTimeout(() => vault.changed(PATH), 4)
				// (What it hadn't read is put back once. It reads the file again when that is in it.)
				await until(() => !on || [word, there].every((one) => pc.fs.text(PATH)!.includes(one)))
			}),
			(async () => {
				for (let n = 0; on; n++) {
					await Bun.sleep(17 + ((n * 5) % 13))
					await view.save()
				}
			})()
		]
		await Bun.sleep(2_500)
		on = false
		await Promise.all(goes)
		await view.save()
		live.release()
		await quiet()
		view.close()
		await quiet()
		const lost = (d: TestDevice) => [...d.fs.files.keys()].filter((path) => path.startsWith('Open/plan')).map((path) => d.fs.text(path)!.split(/\s+/)).reduce((left, there) => left.filter((word) => !there.includes(word)), words)
		expect(words.length).toBeGreaterThan(100)
		for (const d of [pc, ben]) expect([d.name, lost(d)]).toEqual([d.name, []])
	}, 20_000)
})

test('sync stopped: the tab loads its file and saves it as Obsidian does', async () => {
	const view = await tab()
	expect(['loadFileInternal', 'writeData'].map((name) => Object.hasOwn(view, name))).toEqual([true, true])
	bindings.unbindAll()
	expect(['loadFileInternal', 'writeData'].map((name) => Object.hasOwn(view, name))).toEqual([false, false])
})

describe('in a view that shows a note as something else', () => {
	/** A table's or a drawing's view, as far as sync has to do with it: what it takes in goes on at once. */
	function table(path: string) {
		let text = pc.fs.text(path)!
		let link: LiveLink | null = null
		const host: LiveHost & { changedOnDisk(): Promise<void>; text(): string } = {
			liveFile: () => path,
			liveText: () => text,
			liveIncoming: (incoming) => ((text = incoming), false),
			liveSent: () => {},
			liveAttach: (now) => void (link = now),
			text: () => text,
			async changedOnDisk() {
				const now = pc.fs.text(path)!
				await link?.mayTakeIn?.(now, text)
				text = now
				link?.changed()
			}
		}
		hosts.push(host)
		return host
	}

	test('a Private one put over it: every view of the note lets go of it first', async () => {
		const [host, view] = [table('Open/plan.md'), await tab()]
		await views.refresh()
		expect(isLive('Open/plan.md')).toBe(true)
		fromHere()
		move('Diary/a.md', 'Open/plan.md')
		await host.changedOnDisk()
		vault.changed('Open/plan.md')
		pc.engine.fileDeleted('Diary/a.md')
		await quiet()
		expect([host.text(), view.getViewData()]).toEqual([SECRET, SECRET])
		expect(await held()).toEqual({ 'Open/plan.md': 'was-closed' })
		expect(toldBen()).not.toContain('plum')
	})

	test('an edit goes on at once', async () => {
		const host = table('Open/plan.md')
		await views.refresh()
		fromHere()
		put({ 'Open/plan.md': `${PLAN}from outside\n` })
		await host.changedOnDisk()
		await until(() => ben.fs.text('Open/plan.md')!.includes('from outside'))
		expect(isLive('Open/plan.md')).toBe(true)
	})
})
