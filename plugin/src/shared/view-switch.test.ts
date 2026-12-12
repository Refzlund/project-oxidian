import { expect, mock, test } from 'bun:test'
import type { TFile, ViewState } from 'obsidian'

/*
	The switch wraps `WorkspaceLeaf.prototype.setViewState`. Here the "original" is a fake leaf's own method,
	which records what reached it (after the wrapper) and swaps in a view of that type, as Obsidian does.
*/

/** One file in the fake vault. */
const file = (path: string) => ({ path, extension: path.slice(path.lastIndexOf('.') + 1), basename: path }) as unknown as TFile

/** What reached Obsidian's own `setViewState`, and whether the old view already reported Obsidian's type then. */
interface Reached {
	leaf: FakeLeaf
	type: string
	path: unknown
	releasedAtCall: unknown
}
let reached: Reached[] = []

/** A view as the switch sees it: its type, file and header actions. */
class FakeView {
	releasedTo: string | null = null
	actions: { title: string; removed: boolean; run: () => void }[] = []
	constructor(
		public leaf: FakeLeaf,
		private type: string,
		public file: TFile | null
	) {}
	getViewType() {
		return this.releasedTo ?? this.type
	}
	addAction(_icon: string, title: string, run: () => void) {
		const action = { title, removed: false, run }
		this.actions.push(action)
		return { remove: () => (action.removed = true) } as unknown as HTMLElement
	}
}

class FakeLeaf {
	view: FakeView
	constructor(type: string, shown: TFile | null) {
		this.view = new FakeView(this, type, shown)
	}
	getViewState(): ViewState {
		return { type: this.view.getViewType(), state: { file: this.view.file?.path }, pinned: true }
	}
	async setViewState(state: ViewState) {
		const path = (state.state as { file?: string }).file
		reached.push({ leaf: this, type: state.type, path, releasedAtCall: this.view.releasedTo })
		// Obsidian swaps the view only after the old one has closed, a tick later.
		await Promise.resolve()
		this.view = new FakeView(this, state.type, files.get(path ?? '') ?? null)
	}
}

const files = new Map<string, TFile>()
for (const path of ['Drawing.md', 'Plain.md', 'Paper.pdf', 'Other.pdf']) files.set(path, file(path))

const real = await import('obsidian')
mock.module('obsidian', () => ({ ...real, WorkspaceLeaf: FakeLeaf }))
const { registerNoteKind } = await import('./view-switch')

const originalSetViewState = FakeLeaf.prototype.setViewState

/** A plugin over a fake workspace; `unload` runs its registrations last-first, as Obsidian does. */
function fakePlugin(leaves: FakeLeaf[]) {
	const cleanups: (() => void)[] = []
	const settingsListeners = new Set<() => void>()
	const layoutReady: (() => void)[] = []
	const events = new Map<string, (() => void)[]>()
	const on = (name: string, run: () => void) => {
		events.set(name, [...(events.get(name) ?? []), run])
		return {}
	}
	const plugin = {
		app: {
			vault: { getFileByPath: (path: string) => files.get(path) ?? null },
			metadataCache: { on },
			workspace: {
				getLeavesOfType: (type: string) => leaves.filter((l) => l.view.getViewType() === type),
				onLayoutReady: (run: () => void) => layoutReady.push(run),
				on
			}
		},
		settings: {
			onChange: (run: () => void) => {
				settingsListeners.add(run)
				return () => settingsListeners.delete(run)
			}
		},
		register: (cleanup: () => void) => cleanups.push(cleanup),
		registerEvent: () => {}
	}
	return {
		plugin: plugin as never,
		ready: () => layoutReady.splice(0).forEach((run) => run()),
		settingsChanged: () => [...settingsListeners].forEach((run) => run()),
		fire: (name: string) => (events.get(name) ?? []).forEach((run) => run()),
		unload: () => {
			while (cleanups.length) cleanups.pop()!()
		}
	}
}

const drawingKind = (enabled = () => true) => ({ viewType: 'oxidian-drawing', label: 'drawing', icon: 'pencil', matches: (f: TFile) => f.path === 'Drawing.md', enabled })
const pdfKind = (enabled = () => true) => ({
	viewType: 'oxidian-pdf',
	label: 'PDF',
	icon: 'file',
	from: 'pdf',
	extension: 'pdf',
	openLabel: 'Open in Oxidian',
	fallBack: true,
	matches: () => true,
	enabled
})

/** Asks a leaf for a view state the way Obsidian's `openFile` does, and returns what reached Obsidian. */
async function open(leaf: FakeLeaf, type: string, path: string) {
	reached = []
	await leaf.setViewState({ type, state: { file: path } })
	return reached.map((r) => r.type)
}

test("a note kind gets Obsidian's Markdown view of its notes, and other notes stay Markdown", async () => {
	const leaf = new FakeLeaf('empty', null)
	const { plugin, unload } = fakePlugin([leaf])
	registerNoteKind(plugin, drawingKind())
	expect(await open(leaf, 'markdown', 'Drawing.md')).toEqual(['oxidian-drawing'])
	expect(await open(leaf, 'markdown', 'Plain.md')).toEqual(['markdown'])
	// A PDF state is none of a note kind's business.
	expect(await open(leaf, 'pdf', 'Paper.pdf')).toEqual(['pdf'])
	unload()
})

test('"Open as Markdown" sticks to the pane until it shows another note', async () => {
	const leaf = new FakeLeaf('markdown', files.get('Drawing.md')!)
	const { plugin, unload } = fakePlugin([leaf])
	const modes = registerNoteKind(plugin, drawingKind())
	reached = []
	modes.openAsMarkdown(leaf as never)
	expect(reached.map((r) => r.type)).toEqual(['markdown'])
	// The same note again (a link, back and forward) stays Markdown in this pane…
	expect(await open(leaf, 'markdown', 'Drawing.md')).toEqual(['markdown'])
	// …until the pane shows another note, which ends it.
	expect(await open(leaf, 'markdown', 'Plain.md')).toEqual(['markdown'])
	expect(await open(leaf, 'markdown', 'Drawing.md')).toEqual(['oxidian-drawing'])
	unload()
})

test("a PDF kind gets Obsidian's pdf view, and \"Open in Obsidian's viewer\" sticks per pane and file", async () => {
	const leaf = new FakeLeaf('empty', null)
	const other = new FakeLeaf('empty', null)
	const { plugin, unload } = fakePlugin([leaf, other])
	const modes = registerNoteKind(plugin, pdfKind())
	expect(await open(leaf, 'pdf', 'Paper.pdf')).toEqual(['oxidian-pdf'])
	// A Markdown note is not the PDF kind's.
	expect(await open(other, 'markdown', 'Plain.md')).toEqual(['markdown'])

	reached = []
	modes.openOriginal(leaf as never)
	expect(reached.map((r) => [r.type, r.path])).toEqual([['pdf', 'Paper.pdf']])
	expect(await open(leaf, 'pdf', 'Paper.pdf')).toEqual(['pdf'])
	// Another pane, or another PDF in this pane, is Oxidian's again.
	expect(await open(other, 'pdf', 'Paper.pdf')).toEqual(['oxidian-pdf'])
	expect(await open(leaf, 'pdf', 'Other.pdf')).toEqual(['oxidian-pdf'])
	unload()
})

test('a turned-off kind leaves its files to Obsidian', async () => {
	let on = false
	const leaf = new FakeLeaf('empty', null)
	const { plugin, unload } = fakePlugin([leaf])
	registerNoteKind(plugin, drawingKind(() => on))
	registerNoteKind(plugin, pdfKind(() => on))
	expect(await open(leaf, 'markdown', 'Drawing.md')).toEqual(['markdown'])
	expect(await open(leaf, 'pdf', 'Paper.pdf')).toEqual(['pdf'])
	on = true
	expect(await open(leaf, 'pdf', 'Paper.pdf')).toEqual(['oxidian-pdf'])
	unload()
})

test("several kinds share one wrapper, and unloading gives Obsidian back its own setViewState", async () => {
	const leaf = new FakeLeaf('empty', null)
	const { plugin, unload } = fakePlugin([leaf])
	registerNoteKind(plugin, drawingKind())
	const wrapped = FakeLeaf.prototype.setViewState
	registerNoteKind(plugin, pdfKind())
	expect(FakeLeaf.prototype.setViewState).toBe(wrapped)
	expect(wrapped).not.toBe(originalSetViewState)
	expect(await open(leaf, 'markdown', 'Drawing.md')).toEqual(['oxidian-drawing'])
	expect(await open(leaf, 'pdf', 'Paper.pdf')).toEqual(['oxidian-pdf'])
	unload()
	expect(FakeLeaf.prototype.setViewState).toBe(originalSetViewState)
	expect(await open(leaf, 'pdf', 'Paper.pdf')).toEqual(['pdf'])
})

test("files already open switch once the layout is ready, except panes told to show Obsidian's view", async () => {
	const drawing = new FakeLeaf('markdown', files.get('Drawing.md')!)
	const plain = new FakeLeaf('markdown', files.get('Plain.md')!)
	const paper = new FakeLeaf('pdf', files.get('Paper.pdf')!)
	// A background tab Obsidian hasn't loaded has no file yet: it goes through the switch when shown.
	const deferred = new FakeLeaf('pdf', null)
	const { plugin, ready, unload } = fakePlugin([drawing, plain, paper, deferred])
	registerNoteKind(plugin, drawingKind())
	registerNoteKind(plugin, pdfKind())
	reached = []
	ready()
	expect(reached.map((r) => [r.type, r.path])).toEqual([
		['oxidian-drawing', 'Drawing.md'],
		['oxidian-pdf', 'Paper.pdf']
	])
	unload()
})

test("Obsidian's view of a kind's file gets the kind's header button, which goes when the file stops being one", async () => {
	let on = true
	const paper = new FakeLeaf('pdf', files.get('Paper.pdf')!)
	const drawing = new FakeLeaf('markdown', files.get('Drawing.md')!)
	const plain = new FakeLeaf('markdown', files.get('Plain.md')!)
	const { plugin, ready, fire, unload } = fakePlugin([paper, drawing, plain])
	// Registered in a pane told to show Obsidian's view, so the layout sweep leaves them as they are.
	const drawings = registerNoteKind(plugin, drawingKind(() => on))
	const pdfs = registerNoteKind(plugin, pdfKind(() => on))
	drawings.openAsMarkdown(drawing as never)
	pdfs.openOriginal(paper as never)
	ready()
	expect(paper.view.actions.map((a) => a.title)).toEqual(['Open in Oxidian'])
	expect(drawing.view.actions.map((a) => a.title)).toEqual(['Open as drawing'])
	expect(plain.view.actions).toEqual([])

	reached = []
	paper.view.actions[0].run()
	expect(reached.map((r) => r.type)).toEqual(['oxidian-pdf'])

	on = false
	fire('layout-change')
	expect(drawing.view.actions[0].removed).toBe(true)
	unload()
})

test("a fall-back kind's panes return to Obsidian's view on unload, and stop counting as its own only after", async () => {
	const paper = new FakeLeaf('empty', null)
	const drawing = new FakeLeaf('empty', null)
	const { plugin, unload } = fakePlugin([paper, drawing])
	registerNoteKind(plugin, drawingKind())
	registerNoteKind(plugin, pdfKind())
	await open(paper, 'pdf', 'Paper.pdf')
	await open(drawing, 'markdown', 'Drawing.md')
	const pdfView = paper.view

	reached = []
	unload()
	// Only the PDF pane moves; note kinds stay for Obsidian to restore (or close).
	expect(reached.map((r) => [r.type, r.path, r.releasedAtCall])).toEqual([['pdf', 'Paper.pdf', null]])
	// The switch saw Oxidian's type (so it replaced the view), and the old view reports Obsidian's now, so the
	// unload of the view type neither closes the pane nor marks it inactive.
	expect(pdfView.getViewType()).toBe('pdf')
	await Promise.resolve()
	expect(paper.view).not.toBe(pdfView)
	expect(paper.view.getViewType()).toBe('pdf')
	expect(drawing.view.getViewType()).toBe('oxidian-drawing')
})

test("a fall-back kind's panes go to Obsidian's view when it's turned off, and come back when it's on", async () => {
	let on = true
	const paper = new FakeLeaf('empty', null)
	const { plugin, settingsChanged, unload } = fakePlugin([paper])
	registerNoteKind(plugin, pdfKind(() => on))
	await open(paper, 'pdf', 'Paper.pdf')

	reached = []
	settingsChanged()
	expect(reached).toEqual([])
	on = false
	settingsChanged()
	expect(reached.map((r) => r.type)).toEqual(['pdf'])
	await Promise.resolve()
	// Not remembered: the pane is Obsidian's because the kind is off, not because it was asked for.
	on = true
	reached = []
	settingsChanged()
	expect(reached.map((r) => r.type)).toEqual(['oxidian-pdf'])
	unload()
})

test("panes restored into a fall-back kind's view while it's off go to Obsidian's view once the layout is ready", async () => {
	const paper = new FakeLeaf('oxidian-pdf', files.get('Paper.pdf')!)
	const { plugin, ready, unload } = fakePlugin([paper])
	registerNoteKind(plugin, pdfKind(() => false))
	reached = []
	ready()
	expect(reached.map((r) => [r.type, r.path])).toEqual([['pdf', 'Paper.pdf']])
	unload()
})
