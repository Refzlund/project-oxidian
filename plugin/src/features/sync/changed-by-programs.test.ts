import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { MarkdownView, type App, type TFile } from 'obsidian'
import { changeBetween } from '@oxidian/notes'
import { until, type TestDevice } from '../../../../server/tests/harness'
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
	readonly adapter = { read: (path: string) => this.device.fs.readText(path) }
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
		this.data = this.onDisk = text
		this.savePromise = this.app.vault.modify(this.file, text)
		await this.savePromise
		this.savePromise = null
	}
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
	const app = {
		workspace: {
			getLeavesOfType: () => vault.views.map((view) => ({ view })),
			iterateAllLeaves: (fn: (leaf: unknown) => void) => [...vault.views, ...hosts].forEach((view) => fn({ view }))
		}
	} as unknown as App
	bindings = new EditorBindings(app, () => pc.engine, { soonMs: 5, soonTries: 40, openMs: 20, openTries: 100 })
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

	test('an older text of it put back', async () => {
		const view = await tab()
		view.type('typed\n')
		await view.save()
		await quiet()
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

test('sync stopped: the tab loads its file as Obsidian does', async () => {
	const view = await tab()
	expect(Object.hasOwn(view, 'loadFileInternal')).toBe(true)
	bindings.unbindAll()
	expect(Object.hasOwn(view, 'loadFileInternal')).toBe(false)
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
