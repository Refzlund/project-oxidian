import { describe, expect, mock, spyOn, test } from 'bun:test'
import { join } from 'node:path'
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
	/** What a press of each button does, in the order they were made: an embed's first is "Edit". */
	static presses: ((event: unknown) => void)[] = []
	style: Record<string, string> = {}
	isConnected = true
	addClass() {}
	toggleClass() {}
	toggle() {}
	empty() {}
	addEventListener(type: string, heard: (event: unknown) => void) {
		if (type === 'click') ElementStandIn.presses.push(heard)
	}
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
	showSheet() {}
	constructor(
		public host: { sheetRenamed?(from: string, to: string): void },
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
	commitEdit() {}
	usedSize() {
		return { rows: 1, cols: 1 }
	}
	/** The tab shown, as the session finds it. */
	get sheet() {
		return this.spreadsheet.sheets.find((s) => s.sheet === this.sheetId) ?? this.spreadsheet.sheets[0]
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

const queued = new Set<() => void>()
const flush = () => { for (const run of [...queued]) run() }
mock.module('obsidian', () => ({
	Component: ComponentStandIn,
	MarkdownRenderChild: class extends ComponentStandIn {
		constructor(public containerEl: unknown) {
			super()
		}
	},
	MarkdownRenderer: { render: async () => {} },
	MarkdownView: class {},
	TextFileView: class {},
	Platform: {},
	Menu: class {},
	Modal: class {},
	Setting: class {},
	Notice: class {},
	Scope: class {},
	setIcon: () => {},
	// Runs at once: the waits don't matter here.
	debounce: (fn: () => void) => { const d: { pending: boolean } = { pending: false }; const call = Object.assign(() => { d.pending = true; queued.add(run) }, { cancel() { d.pending = false; queued.delete(run) }, run() { run() } }); const run = () => { if (!d.pending) return; d.pending = false; queued.delete(run); fn() }; return call }
}))
/**
 * @description An absolute path to a file beside this test. The mocks name modules by absolute path, built from
 *   this file's own folder so the test runs in any checkout (it once hard-coded the main checkout's path).
 * @param relative - the module's path relative to this test's folder
 */
function here(relative: string): string {
	return join(import.meta.dir, relative)
}
mock.module(here('mount.ts'), () => ({ mountSheet: () => () => {}, mountSheetTable: () => () => {} }))
mock.module(here('session.svelte.ts'), () => ({ SheetSession: SessionStandIn, registerShortcuts: () => {} }))
mock.module(here('SheetChartView.svelte'), () => ({ default: {} }))
// A chart embed mounts its component through Svelte; nothing is drawn here.
mock.module('svelte', () => ({ mount: () => ({}), unmount: () => {}, flushSync: () => {}, untrack: <T>(fn: () => T) => fn() }))
/** What the rename notices said (Obsidian's `Notice`, with an undo button, needs the page). */
const notices: string[] = []
mock.module(here('../drawings/rename-notice.ts'), () => ({ renameNotice: (text: string) => void notices.push(text) }))

const { SheetEmbed } = await import('./inline-sheet')
const { quitObsidian } = await import('../../testing/quit')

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
	const plugin = { app, settings: { data: { wysiwyg: { formatBarHover: true, formatBarActive: true }, spreadsheets: { embedRows: 15 } }, onChange: () => () => {} } }
	const cells = { resolver: () => ({ variable: () => undefined, reference: () => null }), resolverAt: () => ({ variable: () => undefined, reference: () => null }) }
	return {
		app,
		plugin,
		cells,
		file: (name: string) => files.get(`${name}.md`)!,
		text: (name: string) => text.get(`${name}.md`)!,
		write: (name: string, next: string) => void text.set(`${name}.md`, next),
		/** Fires a workspace or metadata event (`changed` for any note). */
		fire: (name: string, ...args: unknown[]) => handlers.get(name)?.forEach((callback) => callback(...args))
	}
}

const settle = () => Bun.sleep(5)
const { Workbook } = await import('./engine/workbook')
Object.defineProperty(SessionStandIn.prototype, 'workbook', { get() { return new Workbook(this.spreadsheet) } })
const { setInput } = await import('./edit')
const { readSheetNote } = format
const plainSheet = (cells: Record<string, string>) => `---\noxidian-sheet: true\n---\n${format.sheetBlock(spreadsheetWith(cells))}\n`
const b1 = (s: Spreadsheet) => s.cells.find((c) => c.cell === 'B1')?.input

describe('saving an embed while things change elsewhere', () => {
	test('typing during a save that brought in another device’s change keeps that change on the next save', async () => {
		const vault = fakeVault({ Budget: { text: plainSheet({ A1: '1', B1: 'b', C1: 'c' }), frontmatter: { 'oxidian-sheet': true } }, Other: { text: '' } })
		let release: () => void = () => {}
		let hold = false
		const realProcess = vault.app.vault.process
		vault.app.vault.process = async (file: TFile, fn: (text: string) => string) => {
			const next = await realProcess(file, fn)
			if (hold) await new Promise<void>((resolve) => (release = resolve))
			return next
		}
		const shown = new SheetEmbed(vault.plugin as never, vault.cells as never, { containerEl: new ElementStandIn() as never }, vault.file('Budget'), '')
		await shown.loadFile()
		const session = sessions.at(-1)! as SessionStandIn & { onChange: () => void }
		// Another device changes B1 on disk (not yet read here).
		vault.write('Budget', plainSheet({ A1: '1', B1: 'theirs', C1: 'c' }))
		// We type A1; the 1.5 s save fires and is under way (held).
		session.spreadsheet = setInput(session.spreadsheet, 's1', { row: 0, col: 0 }, 'ours')
		session.onChange()
		hold = true
		flush()
		await settle()
		expect(b1(readSheetNote(vault.text('Budget')).spreadsheet)).toBe('theirs')
		// We type C1 while that save finishes.
		session.spreadsheet = setInput(session.spreadsheet, 's1', { row: 0, col: 2 }, 'mine')
		session.onChange()
		hold = false
		release()
		await settle()
		// The next save (1.5 s later).
		flush()
		await settle()
		const disk = readSheetNote(vault.text('Budget')).spreadsheet
		expect(disk.cells.find((c) => c.cell === 'C1')?.input).toBe('mine')
		expect(b1(disk)).toBe('theirs')
	})

	test('Obsidian quits before the embed’s next save: it saves now, beside another device’s change', async () => {
		const vault = fakeVault({ Budget: { text: plainSheet({ A1: '1', B1: 'b' }), frontmatter: { 'oxidian-sheet': true } }, Other: { text: '' } })
		ElementStandIn.presses.length = 0
		await new SheetEmbed(vault.plugin as never, vault.cells as never, { containerEl: new ElementStandIn() as never }, vault.file('Budget'), '').loadFile()
		const session = sessions.at(-1)! as SessionStandIn & { onChange: () => void }
		ElementStandIn.presses[0]({ preventDefault() {}, stopPropagation() {} })
		await settle()
		vault.write('Budget', plainSheet({ A1: '1', B1: 'theirs' }))
		session.spreadsheet = setInput(session.spreadsheet, 's1', { row: 0, col: 0 }, 'ours')
		session.onChange()
		await quitObsidian()
		const disk = readSheetNote(vault.text('Budget')).spreadsheet
		expect(disk.cells.map((c) => c.input)).toEqual(['ours', 'theirs'])
	})

	test('a cell typed over in the embed and made bold in the note meanwhile: the save keeps both', async () => {
		const vault = fakeVault({ Budget: { text: plainSheet({ A1: '1', B1: 'b' }), frontmatter: { 'oxidian-sheet': true } }, Other: { text: '' } })
		const shown = new SheetEmbed(vault.plugin as never, vault.cells as never, { containerEl: new ElementStandIn() as never }, vault.file('Budget'), '')
		await shown.loadFile()
		const session = sessions.at(-1)! as SessionStandIn & { onChange: () => void }
		vault.write('Budget', plainSheet({ A1: '1', B1: '**b**' }))
		session.spreadsheet = setInput(session.spreadsheet, 's1', { row: 0, col: 1 }, 'new')
		session.onChange()
		flush()
		await settle()
		expect(b1(readSheetNote(vault.text('Budget')).spreadsheet)).toBe('**new**')
	})

	test('a save that throws keeps the change unsaved: the save as the embed goes away writes it', async () => {
		const vault = fakeVault({ Budget: { text: plainSheet({ A1: '1' }), frontmatter: { 'oxidian-sheet': true } }, Other: { text: '' } })
		// The first write fails (a full disk, a file locked by sync); later ones work.
		let failures = 1
		const realProcess = vault.app.vault.process
		vault.app.vault.process = async (file: TFile, fn: (text: string) => string) => {
			if (failures-- > 0) throw new Error('EBUSY: resource busy or locked')
			return realProcess(file, fn)
		}
		const shown = new SheetEmbed(vault.plugin as never, vault.cells as never, { containerEl: new ElementStandIn() as never }, vault.file('Budget'), '')
		await shown.loadFile()
		const session = sessions.at(-1)! as SessionStandIn & { onChange: () => void }
		const a1 = (s: Spreadsheet) => s.cells.find((c) => c.cell === 'A1')?.input
		const errors = spyOn(console, 'error').mockImplementation(() => {})
		try {
			// We type A1; its save fails.
			session.spreadsheet = setInput(session.spreadsheet, 's1', { row: 0, col: 0 }, 'ours')
			session.onChange()
			flush()
			await settle()
			expect(a1(readSheetNote(vault.text('Budget')).spreadsheet)).toBe('1')
			expect(errors).toHaveBeenCalledTimes(1)
		} finally {
			errors.mockRestore()
		}
		// Nothing else is typed; the note closes.
		shown.onunload()
		await settle()
		expect(a1(readSheetNote(vault.text('Budget')).spreadsheet)).toBe('ours')
	})

	test('a reload overlapping a save still shows another device’s change later', async () => {
		const vault = fakeVault({ Budget: { text: plainSheet({ A1: '1', B1: 'b' }), frontmatter: { 'oxidian-sheet': true } }, Other: { text: '' } })
		// A save's write lands, then the save is still finishing (disk flush, Obsidian bookkeeping).
		let release: () => void = () => {}
		const realProcess = vault.app.vault.process
		vault.app.vault.process = async (file: TFile, fn: (text: string) => string) => {
			const next = await realProcess(file, fn)
			await new Promise<void>((resolve) => (release = resolve))
			return next
		}
		const containerEl = new ElementStandIn()
		const shown = new SheetEmbed(vault.plugin as never, vault.cells as never, { containerEl: containerEl as never }, vault.file('Budget'), '')
		await shown.loadFile()
		const session = sessions.at(-1)! as SessionStandIn & { onChange: () => void }
		// Typing in the embed; its save runs and is held in `process`.
		session.spreadsheet = setInput(session.spreadsheet, 's1', { row: 0, col: 0 }, 'ours')
		session.onChange()
		flush()
		await settle()
		// Another device writes B1 after our write landed; some other note's metadata change triggers a reload meanwhile.
		vault.write('Budget', plainSheet({ A1: 'ours', B1: 'theirs' }))
		const parses = spyOn(format, 'readSheetNote')
		try {
			vault.fire('changed', vault.file('Other'))
			flush()
			await settle()
			// Mid-save, the text isn't shown, so it isn't parsed either.
			expect(parses).not.toHaveBeenCalled()
		} finally {
			parses.mockRestore()
		}
		release()
		await settle()
		// Later, any other note changes: the embed reloads.
		vault.fire('changed', vault.file('Other'))
		flush()
		await settle()
		expect(b1(readSheetNote(vault.text('Budget')).spreadsheet)).toBe('theirs')
		expect(b1(session.spreadsheet)).toBe('theirs')
	})
})
