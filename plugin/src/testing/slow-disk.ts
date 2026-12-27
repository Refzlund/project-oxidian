import type { TFile } from 'obsidian'
import { online, until, World, type TestDevice } from '../../../server/tests/harness'
import { ViewBindings } from '../features/sync/view-binding'
import { ViewFiles } from '../features/sync/view-files'
import type { NoteKind, Pane, RigApp } from './closing-panes'
import { saveWaits, type TextVault } from './text-file-view'

/*
	──────────────────────────────
	   A note open while its saves take time
	──────────────────────────────
	One note on three people's devices, through its real view, sync's own `ViewBindings` and the real engine and server, where a
	device's disk can be held: what the view and sync read and write then waits, in the order it was asked for, as Obsidian's
	adapter has it (one thing at a time). So a test says what happens between a save's text being taken and its landing, which on
	a phone or a slow drive takes long enough for somebody to draw something.

	→ KEY: sync writes a note's file through the same adapter, and Obsidian tells the views of it, as of any change.
*/

// (Sync looks again after a second at a note it can't bind yet.)
;(globalThis as { window?: unknown }).window ??= globalThis

/** A pane, its person taking things out of the note too, and the save Obsidian makes of it. */
export interface SlowPane extends Pane {
	view: Pane['view'] & { save(): Promise<void> }
	/** Takes what is named `id` out of the note. */
	remove(id: string): void
	/** Has `id` being typed, no change of the note yet. */
	types(id: string): void
}

/** A kind of note, for these tests. */
export type SlowKind = Omit<NoteKind, 'open'> & {
	open(app: RigApp, file: TFile): Promise<SlowPane>
	/** The note's text with what is named `id` in it, as another program writes it. */
	put(text: string, id: string): string
}

/** What another program adds to a note, as a line below it. */
export const byProgram = 'By a program'
const withLine = (text: string) => `${text}\n${byProgram}\n`

/** A note that isn't synced yet. */
const elsewhere = 'New.md'

/** One device's disk as Obsidian uses it. */
interface Disk {
	/** The next write waits, and all asked for after it. */
	hold(): void
	/** What waits is done, in order. */
	letGo(): void
	/** Another program writes the file now, past Obsidian's queue: `byProgram` as a line below it unless said. */
	program(edit?: (text: string) => string): void
	/** The same as soon as the next write of anybody here is in it, before anybody here hears of that. */
	programNext(edit?: (text: string) => string): void
	/** So many of the next reads by views fail. */
	failReads: number
	/** Another program holds the file: a view's write of it fails. */
	busy: boolean
	/** How long after a view's write is in the file it hears so (ms). */
	saysSo: number
	/** The file's text now. */
	text(): string
	/** What waits now, by who asked: 'view reads', 'view writes', 'sync writes'. */
	readonly waiting: readonly string[]
}

/** One device's Obsidian, with the note's panes. */
export interface SlowObsidian {
	disk: Disk
	/** Sync has something else to do until what this returns is called. */
	syncBusy(): () => void
	/**
	 * Opens the note in a pane.
	 * @param live - sync binds it at once; else the first moments last until `bind`
	 */
	open(live?: boolean): Promise<SlowPane>
	/** Sync looks at what is open, and binds it live. */
	bind(): Promise<void>
	/** Closes the pane's tab. Sync hears of that at once, its last save still under way. */
	close(pane: SlowPane): Promise<void>
	/** The pane goes on to another note, which holds `id` and isn't synced yet. */
	goesOn(pane: SlowPane, id: string): Promise<void>
	/** Opens the note as Markdown, in a real editor bound by sync's own `EditorBindings` (the test file has the page: `obsidian-dom.ts`). */
	markdown(): Promise<{ save(): Promise<void>; getViewData(): string }>
}

/** A device's Obsidian over the engine's own files, for the note of `kind`. */
function obsidianOver(device: TestDevice, kind: SlowKind): SlowObsidian {
	const { fs, engine } = device
	const heard = new Set<{ name: string; tell: (file: TFile) => void }>()
	const files = new Map<string, TFile>()
	const fileAt = (path: string) => {
		const name = path.split('/').pop()!
		if (!files.has(path)) files.set(path, { path, name, basename: name.replace(/\.[^.]+$/, ''), extension: name.split('.').pop()!, stat: { size: 100, mtime: 1, ctime: 1 } } as TFile)
		return files.get(path)!
	}
	const panes: SlowPane[] = []
	const bindings = new ViewBindings({ workspace: { iterateAllLeaves: (each: (leaf: unknown) => void) => panes.forEach(each) } } as never, () => engine)

	const waiting: string[] = []
	let held: { done: Promise<void>; letGo: () => void } | null = null
	let queue: Promise<unknown> = Promise.resolve()
	/** Does `work` after everything asked for before it, once the disk isn't held. */
	const turn = <T>(who: string, work: () => T): Promise<T> => {
		waiting.push(who)
		const run = queue.then(async () => {
			if (who.endsWith('writes')) await held?.done
			waiting.splice(waiting.indexOf(who), 1)
			return work()
		})
		queue = run.catch(() => {})
		return run
	}
	let next: ((text: string) => string) | null = null
	const trouble = { failReads: 0, busy: false, saysSo: 0 }
	/** Writes `text`, and tells everybody here, sync too. */
	const put = (path: string, text: string) => {
		fs.put(path, next ? next(text) : text)
		next = null
		bindings.fileSaved(path)
		for (const one of [...heard]) if (one.name === 'modify') one.tell(fileAt(path))
		engine.fileChanged(path)
	}

	// (Sync's own reading and writing of the note's text.)
	const read = fs.readText.bind(fs)
	fs.readText = async (path) => (await turn('sync reads', () => read(path)))
	fs.writeText = (path, text) => turn('sync writes', () => put(path, text))
	fs.replaceText = (path, expected, text) =>
		turn('sync writes', () => {
			if ((fs.text(path) ?? null) !== expected) return false
			put(path, text)
			return true
		})

	const viewRead = async (path: string) => {
		if (trouble.failReads > 0) {
			trouble.failReads--
			throw new Error('EBUSY: held by another program')
		}
		return turn('view reads', () => fs.text(path)!)
	}
	const mayWrite = () => {
		if (trouble.busy) throw new Error('EBUSY: held by another program')
	}
	const vault = {
		read: (file: TFile) => viewRead(file.path),
		modify: (file: TFile, text: string) => turn('view writes', () => (mayWrite(), put(file.path, text))),
		process: (file: TFile, edit: (text: string) => string) =>
			turn('view writes', () => {
				const text = edit(fs.text(file.path)!)
				if (text !== fs.text(file.path)) put(file.path, text)
				return text
			}),
		create: (path: string, text: string) => turn('view writes', () => (put(path, text), fileAt(path))),
		getFileByPath: (path: string) => (fs.text(path) == null ? null : fileAt(path)),
		getFiles: () => [fileAt(kind.path)],
		adapter: { read: viewRead, exists: async (path: string) => fs.text(path) != null },
		on: (name: string, tell: (file: TFile) => void) => {
			const one = { name, tell }
			heard.add(one)
			return one
		},
		offref: (ref: unknown) => void heard.delete(ref as never)
	} satisfies TextVault & Record<string, unknown>
	/** Writes a file that still holds `expected` (`ObsidianVaultFs.replaceText`), in turn with everything else. */
	const replaces = async (path: string, expected: string, text: string) => {
		const done = await turn('view writes', () => {
			mayWrite()
			if (fs.text(path) !== expected) return false
			put(path, text)
			return true
		})
		if (trouble.saysSo) await Bun.sleep(trouble.saysSo)
		return done
	}
	const noEvents = { on: () => ({}) }
	const app = {
		vault,
		metadataCache: { ...noEvents, fileToLinktext: (file: TFile) => file.name },
		workspace: { ...noEvents, trigger: () => {} },
		scope: {},
		loadLocalStorage: () => null,
		saveLocalStorage: () => {},
		files: new ViewFiles(() => engine, replaces),
		pdf: fileAt(kind.path.replace(/\.annotations\.md$/, ''))
	} as unknown as RigApp

	const editors: unknown[] = []
	let inEditors: { refresh(): Promise<void>; extension(): unknown } | null = null
	return {
		async markdown() {
			const { MarkdownPane } = await import('./markdown-pane')
			const { EditorBindings } = await import('../features/sync/editor-binding')
			const workspace = { ...noEvents, offref() {}, trigger() {}, getLeavesOfType: (type: string) => (type === 'markdown' ? editors.map((view) => ({ view })) : []), iterateAllLeaves: (each: (leaf: unknown) => void) => editors.forEach((view) => each({ view })) }
			const here = { ...app, workspace }
			if (!inEditors) {
				const made = new EditorBindings(here as never, () => engine, undefined, replaces)
				heard.add({ name: 'modify', tell: (file) => void made.fileSaved(file.path) })
				inEditors = made
			}
			const pane = new MarkdownPane({ app: here } as never, {}, inEditors.extension() as never)
			editors.push(pane)
			await pane.loadFile(fileAt(kind.path))
			await inEditors.refresh()
			return pane
		},
		async close(pane) {
			panes.splice(panes.indexOf(pane), 1)
			const closed = pane.view.close().catch(() => {})
			await bindings.refresh()
			await closed
		},
		async goesOn(pane, id) {
			fs.put(elsewhere, kind.put(kind.start, id))
			await (pane.view as unknown as { loadFile(file: TFile): Promise<void> }).loadFile(fileAt(elsewhere))
			await bindings.refresh()
		},
		disk: Object.assign(trouble, {
			waiting,
			text: () => fs.text(kind.path)!,
			program(edit = withLine) {
				put(kind.path, edit(fs.text(kind.path)!))
			},
			hold() {
				let letGo = () => {}
				held = { done: new Promise((resolve) => (letGo = resolve)), letGo: () => letGo() }
			},
			letGo() {
				held?.letGo()
				held = null
			},
			programNext: (edit = withLine) => void (next = edit)
		}),
		async open(live = true) {
			const pane = await kind.open(app, fileAt(kind.path))
			panes.push(pane)
			if (live) await bindings.refresh()
			return pane
		},
		bind: () => bindings.refresh(),
		syncBusy() {
			let done = () => {}
			const other = new Promise<void>((resolve) => (done = resolve))
			void (engine as unknown as { enqueue(work: () => Promise<void>): Promise<void> }).enqueue(() => other)
			return () => done()
		}
	}
}

/** The three devices, as `slowly` hands them to a test. */
export interface Three {
	his: SlowObsidian
	hers: SlowObsidian
	/** Everything sent and written, on every device. */
	settle(): Promise<void>
	/** What each device's file has of `kind.names`, the third's included, whose person has the note open nowhere. */
	have(): Record<string, string[]>
	/** The conflict copies on any device. */
	copies(): string[]
}

/** One thing done while a save takes its time. */
export interface SlowSave {
	when: string
	act(three: Three, kind: SlowKind): Promise<void>
	/** What is in the note then, beside 'first'. */
	kept: string[]
}

/** The note open in his pane and two of hers, all live. */
export async function twoPanes({ his, hers }: Three) {
	const panes = { his: await his.open(), one: await hers.open(), two: await hers.open() }
	return {
		...panes,
		/** Until both of hers show `id`, or neither does. */
		shown: (id: string, there = true) => until(() => [panes.one, panes.two].every((pane) => pane.has(id) === there))
	}
}

/** A slow save of a note live in two panes: what lands is this device's own, and older than what the panes show. */
export const savesOfTwoPanes: readonly SlowSave[] = [
	{
		when: 'open in two panes of hers, one saving, he takes out what that save still has',
		async act(three) {
			const { his, one, shown } = await twoPanes(three)
			const { disk } = three.hers
			disk.hold()
			his.add('his1')
			await shown('his1')
			const saving = one.view.save()
			await until(() => disk.waiting.includes('view writes'))
			his.remove('his1')
			await shown('his1', false)
			disk.letGo()
			await saving
		},
		kept: []
	},
	{
		when: 'open in two panes of hers, one saving, he puts back what that save hasn’t',
		async act(three) {
			const { his, one, two, shown } = await twoPanes(three)
			const { disk } = three.hers
			his.add('his1')
			await shown('his1')
			await Promise.all([one.view.save(), two.view.save()])
			disk.hold()
			his.remove('his1')
			await shown('his1', false)
			const saving = one.view.save()
			await until(() => disk.waiting.includes('view writes'))
			his.add('his1')
			await shown('his1')
			disk.letGo()
			await saving
		},
		kept: ['his1']
	},
	{
		when: 'open in two panes of hers, one saving, he takes out what that save still has, and another program writes right after it',
		async act(three) {
			const { his, one, shown } = await twoPanes(three)
			const { disk } = three.hers
			disk.hold()
			his.add('his1')
			await shown('his1')
			const saving = one.view.save()
			await until(() => disk.waiting.includes('view writes'))
			his.remove('his1')
			await shown('his1', false)
			disk.programNext()
			disk.letGo()
			await saving
		},
		kept: [byProgram]
	}
]

/** A slow save in the first moments a note is open, before sync has made it live. */
export const savesBeforeLive: readonly SlowSave[] = [
	{
		when: 'just opened and not live yet, what he did lands in the file just before her save',
		async act({ his, hers }) {
			const hisPane = await his.open()
			const pane = await hers.open(false)
			hers.disk.hold()
			hisPane.add('his1')
			await until(() => hers.disk.waiting.includes('sync writes'), 10_000)
			pane.add('hers1')
			const saving = pane.view.save()
			await until(() => hers.disk.waiting.includes('view writes'))
			hers.disk.letGo()
			await saving
			await hers.bind()
		},
		kept: ['hers1', 'his1']
	}
]

/** The same with two panes, for a note each pane saves by itself (a PDF's have one store). */
export const savesOfNewPanes: readonly SlowSave[] = [
	{
		when: 'just opened in two panes and not live yet, both saving at once',
		async act({ hers }) {
			const [one, two] = [await hers.open(false), await hers.open(false)]
			hers.disk.hold()
			one.add('hers1')
			two.add('hers2')
			const saving = [one.view.save(), two.view.save()]
			await until(() => hers.disk.waiting.filter((who) => who === 'view writes').length === 2)
			hers.disk.letGo()
			await Promise.all(saving)
			await hers.bind()
		},
		kept: ['hers1', 'hers2']
	},
	{
		when: 'just opened in a second pane, and made live while its save is on its way, he goes on',
		async act({ his, hers }) {
			const hisPane = await his.open()
			// (Live there already, a note is bound without a read of its file, which would wait behind that save.)
			await hers.open()
			const pane = await hers.open(false)
			hers.disk.hold()
			pane.add('hers1')
			const saving = pane.view.save()
			await until(() => hers.disk.waiting.includes('view writes'))
			await hers.bind()
			hisPane.add('his1')
			await until(() => pane.has('his1') && hisPane.has('hers1'))
			hers.disk.letGo()
			await saving
		},
		kept: ['hers1', 'his1']
	}
]

/**
 * Plays one slow save with a note of `kind`.
 * @returns what each device's file has once every waiting save's time is over and all is synced, beside what it should
 */
export async function playedSlowly(kind: SlowKind, { act, kept }: SlowSave): Promise<{ have: Record<string, string[]>; want: Record<string, string[]> }> {
	const played = { have: {}, want: {} }
	await slowly(kind, async (three) => {
		await act(three, kind)
		// (Sync tries a note it couldn't bind again after a second; then the saves that wait.)
		await Bun.sleep(1000 + saveWaits * 3)
		await three.settle()
		played.have = three.have()
		played.want = Object.fromEntries(Object.keys(played.have).map((name) => [name, ['first', ...kept].sort()]))
	})
	return played
}

/** Runs `act` with a note of `kind` on his device, hers and a third one's. */
export async function slowly(kind: SlowKind, act: (three: Three) => Promise<void>): Promise<void> {
	const world = new World()
	try {
		const arthur = await world.setup('Arthur')
		await online(arthur)
		const devices = [arthur]
		for (const name of ['Basia', 'Carl']) {
			const device = await world.join(await arthur.engine.api.invite('person'), name, `${name}'s laptop`, name)
			await online(device)
			devices.push(device)
		}
		arthur.fs.put(kind.path, kind.start)
		await world.settle()
		const [his, hers] = devices.map((device) => obsidianOver(device, kind))
		try {
			await act({
				his,
				hers,
				settle: () => world.settle(),
				have: () => Object.fromEntries(devices.map(({ name, fs }) => [name, [...kind.names(fs.text(kind.path)!), ...(fs.text(kind.path)!.includes(byProgram) ? [byProgram] : [])].sort()])),
				copies: () => devices.flatMap(({ name, fs }) => [...fs.files.keys()].filter((path) => path.includes('(conflict ')).map((path) => `${name}: ${path}`))
			})
		} finally {
			// (Sync stops only once what it waits for is done.)
			for (const { disk } of [his, hers]) disk.letGo()
		}
	} finally {
		await world.stop()
	}
}
