import { afterAll, afterEach, beforeEach, mock, spyOn } from 'bun:test'
import type { TFile } from 'obsidian'
import { doc as page } from './obsidian-dom'
import './note-page'
import { online, until, World, type TestDevice } from '../../../server/tests/harness'
import { pluginStandIn } from './closing-panes'
import { ViewFiles } from '../features/sync/view-files'
import { deviceVault } from './device-vault'
import { obsidianStandIns } from './obsidian-stand-ins'
import { TextFileViewStandIn } from './text-file-view'
import { drawingBlock, findDrawingBlocks, parseDrawing, type ParsedDrawing } from '../features/drawings/format'
import type { DrawingElement } from '../features/drawings/model'
import { parseCell } from '../features/sheets/address'
import { setInput } from '../features/sheets/edit'
import { spreadsheetWith } from '../features/sheets/engine/workbook-fixture'
import { Workbook } from '../features/sheets/engine/workbook'
import { findSheetBlocks, parseSheet, sheetBlock } from '../features/sheets/format'
import type { Spreadsheet } from '../features/sheets/model'

/*
	──────────────────────────────
	  Two people and a block in a note
	──────────────────────────────
	A drawing or spreadsheet in the middle of a note, edited in place while the note changes: through a real editor with Live
	Preview's way of drawing blocks (`markdown-pane.ts`), the real blocks (`BlockDrawing`, `BlockSheet`), sync's own
	`EditorBindings`, the real client and server. A test file says `inAWorld()` first.
*/

const window = page.defaultView!
const { MarkdownPane } = await import('./markdown-pane')
type MarkdownPane = InstanceType<typeof MarkdownPane>

/** Every notice shown, and the text each offers to copy. */
export const notices: { message: string; copy?: string }[] = []

/** What a session stands in for: the thing shown, and a change made in its editor. */
abstract class SessionStandIn<T> {
	file: string | null = null
	path: string | null = null
	values: unknown = null
	valuesVersion = 0
	/** Something still being typed, no change of the block yet: ended by `finishTyping` (a drawing) or `commitEdit` (a sheet). */
	typing: string | null = null
	finishTyping = () => {
		const typed = this.typing
		this.typing = null
		if (typed) this.add(typed)
	}
	markdown = { clear() {}, clearValues() {} }
	sheetId = 's1'
	constructor(
		public host: { done(): void },
		public changed: (value: T) => void
	) {}
	abstract add(id: string): void
	abstract names(): string[]
	abstract set(id: string, to: string): void
	/** Its block, as it is here. */
	abstract block(): string
	commitEdit() {
		this.finishTyping()
	}
	refreshExternal() {}
	showSheet() {}
	usedSize() {
		return { rows: 1, cols: 1 }
	}
}
export class DrawingSessionStandIn extends SessionStandIn<ParsedDrawing> {
	drawing: ParsedDrawing = { version: 1, elements: [] }
	add(id: string) {
		this.drawing = { ...this.drawing, elements: [...this.drawing.elements, stroke(id)] }
		this.changed(this.drawing)
	}
	names() {
		return this.drawing.elements.map(({ id }) => id)
	}
	block() {
		return drawingBlock(this.drawing)
	}
	/** Moves a shape. */
	set(id: string, to: string) {
		this.drawing = { ...this.drawing, elements: this.drawing.elements.map((el) => (el.id === id ? { ...el, x: to === 'HERS' ? 111 : 222 } : el)) }
		this.changed(this.drawing)
	}
}
/** The cell each name is typed in, as its value. */
export const cells: Record<string, string> = { first: 'A1', n1: 'A2', n2: 'A3', n3: 'A4', n4: 'A5', n5: 'A6', his1: 'B1', his2: 'B2', hers1: 'C1', hers2: 'C2' }
export class SheetSessionStandIn extends SessionStandIn<Spreadsheet> {
	spreadsheet: Spreadsheet = spreadsheetWith({})
	get sheet() {
		return this.spreadsheet.sheets[0]
	}
	get workbook() {
		return new Workbook(this.spreadsheet)
	}
	load(spreadsheet: Spreadsheet) {
		this.spreadsheet = spreadsheet
	}
	add(id: string) {
		this.spreadsheet = setInput(this.spreadsheet, 's1', parseCell(cells[id])!, id)
		this.changed(this.spreadsheet)
	}
	names() {
		return this.spreadsheet.cells.map(({ input }) => String(input))
	}
	block() {
		return sheetBlock(this.spreadsheet)
	}
	/** Types over a cell. */
	set(id: string, to: string) {
		this.spreadsheet = setInput(this.spreadsheet, 's1', parseCell(cells[id])!, to)
		this.changed(this.spreadsheet)
	}
}

/** The editors on the page: what each block's body shows, and whether it is edited. */
const shown = new Map<Element, { session: DrawingSessionStandIn | SheetSessionStandIn; editing: boolean }>()
const mounts = (editing: (mode: unknown) => boolean) => (body: Element, session: never, mode: unknown) => {
	shown.set(body, { session, editing: editing(mode) })
	return () => void shown.delete(body)
}

mock.module('obsidian', () => ({
	...obsidianStandIns,
	Component: class {
		load() {}
		unload() {}
		register() {}
		registerEvent() {}
	},
	MarkdownRenderChild: class {
		constructor(public containerEl: HTMLElement) {}
		registerEvent() {}
		register() {}
	},
	MarkdownView: MarkdownPane,
	TextFileView: TextFileViewStandIn,
	// (Ten times as fast as Obsidian's.)
	debounce: (fn: () => void, wait: number) => {
		let timer: ReturnType<typeof setTimeout> | undefined
		const cancel = () => clearTimeout(timer)
		return Object.assign(() => (cancel(), (timer = setTimeout(fn, wait / 10))), { cancel })
	},
	Notice: class {
		containerEl = createDiv()
		messageEl = this.containerEl.createDiv()
		constructor(message: string) {
			const told = { message } as (typeof notices)[number]
			notices.push(told)
			// (Its Copy button is given at once: pressed, it gives the text away.)
			void Bun.sleep(0).then(() => {
				Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void (told.copy = text) } })
				this.containerEl.querySelector('button')?.click()
			})
		}
		hide() {}
	}
}))
mock.module('../features/drawings/mount', () => ({ mountDrawing: mounts((mode) => mode === 'edit') }))
mock.module('../features/sheets/mount', () => ({ mountSheet: mounts(() => true), mountSheetTable: mounts(() => false) }))
const drawingSession = await import('../features/drawings/session.svelte')
mock.module('../features/drawings/session.svelte', () => ({ ...drawingSession, DrawingSession: DrawingSessionStandIn, registerShortcuts: () => {} }))
mock.module('../features/sheets/session.svelte', () => ({ SheetSession: SheetSessionStandIn, registerShortcuts: () => {} }))
mock.module('../features/sheets/formula-bar.svelte', () => ({ formulaBarOf: () => ({ shown: true, toggle() {} }) }))
mock.module('../features/sheets/SheetChartView.svelte', () => ({ default: {} }))
const { BlockDrawing, DrawingEmbed } = await import('../features/drawings/inline')
const { BlockSheet, SheetEmbed } = await import('../features/sheets/inline-sheet')
export const { againAfter } = await import('../shared/block-note')
const { EditorBindings } = await import('../features/sync/editor-binding')
const { quitObsidian } = await import('./quit')

export const stroke = (id: string): DrawingElement => ({ id, type: 'rectangle', x: 0, y: 0, w: 10, h: 10 }) as DrawingElement
const resolver = () => ({ variable: () => undefined, reference: () => null })

/** The two kinds of block, as the tests need them. */
export const kinds = [
	{
		what: 'drawing',
		language: 'oxidian-drawing',
		/** Every block of the kind in a text. */
		find: findDrawingBlocks,
		/** As `names` has what `set` changed. */
		changed: (id: string, to: string) => `${id}@${to === 'HERS' ? 111 : 222}`,
		embed: (plugin: never, containerEl: HTMLElement, file: TFile) => new DrawingEmbed(plugin, {} as never, { containerEl }, file, ''),
		block: (...ids: string[]) => drawingBlock({ version: 1, elements: ids.map(stroke) }),
		/** What each block of the text holds, in order. */
		names: (text: string) => findDrawingBlocks(text).map(({ source }) => parseDrawing(source).elements.map(({ id, x }) => id + (x ? '@' + x : '')).sort())
	},
	{
		what: 'spreadsheet',
		language: 'oxidian-sheet',
		find: findSheetBlocks,
		changed: (id: string, to: string) => `${cells[id]}=${to}`,
		embed: (plugin: never, containerEl: HTMLElement, file: TFile) => new SheetEmbed(plugin, { resolver, resolverAt: resolver } as never, { containerEl }, file, ''),
		block: (...ids: string[]) => sheetBlock(spreadsheetWith(Object.fromEntries(ids.map((id) => [cells[id], id])))),
		names: (text: string) => findSheetBlocks(text).map(({ source }) => parseSheet(source).cells.map(({ cell, input }) => (Object.entries(cells).some(([id, at]) => id === input && at === cell) ? '' : cell + '=') + input).sort())
	}
] as const
export type Kind = (typeof kinds)[number]

export const path = 'Plan.md'
/** What holds the editor or picture of each. */
const bodies = '.oxidian-drawing-inline-body, .oxidian-sheet-inline-body'

/** One person's Obsidian, with `Plan` open in Live Preview, bound live. */
async function person(device: TestDevice) {
	const panes: MarkdownPane[] = []
	const { vault, file, held, replaces, changed, rename, remove } = deviceVault(device, (saved) => bindings.fileSaved(saved))
	/** What looks at the note anew once Obsidian has read it. */
	const looking = new Set<() => void>()
	const noEvents = { on: () => ({}), offref() {} }
	const workspace = {
		...noEvents,
		trigger() {},
		getLeavesOfType: (type: string) => (type === 'markdown' ? panes.map((view) => ({ view })) : []),
		iterateAllLeaves: (each: (leaf: unknown) => void) => panes.forEach((view) => each({ view }))
	}
	const app = { vault, workspace, metadataCache: { offref() {}, on: (_: string, looks: () => void) => (looking.add(looks), {}), getFileCache: (one: TFile) => (one.path === path ? null : { frontmatter: {} }), fileToLinktext: () => 'Plan' }, keymap: { pushScope() {}, popScope() {} }, scope: {}, fileManager: { getNewFileParent: () => ({ path: '/' }), generateMarkdownLink: ({ basename }: TFile) => `[[${basename}]]` }, loadLocalStorage: () => null, saveLocalStorage() {} }
	const bindings = new EditorBindings(app as never, () => device.engine, undefined, replaces)
	const plugin = { ...pluginStandIn({ files: new ViewFiles(() => device.engine, replaces) } as never), app }
	const processors = {
		'oxidian-drawing': (source: string, el: HTMLElement, ctx: never) => (ctx as { addChild(part: unknown): void }).addChild(new BlockDrawing(plugin as never, {} as never, el, source, ctx)),
		'oxidian-sheet': (source: string, el: HTMLElement, ctx: never) => (ctx as { addChild(part: unknown): void }).addChild(new BlockSheet(plugin as never, { resolver, resolverAt: resolver } as never, el, source, ctx, async (_near: string, text: string) => (await vault.create('Moved.md', text), file('Moved.md'))))
	}
	/** The note embedded in another one, and "Edit" pressed there. */
	const embedded = async (kind: Kind) => {
		const containerEl = page.body.appendChild(createDiv())
		const embed = kind.embed(plugin as never, containerEl, file(path))
		await embed.loadFile()
		return { session: await edited(containerEl), goes: () => (embed.onunload(), containerEl.remove()) }
	}
	/** Presses "Edit" on what is drawn in `el`. */
	const edited = async (el: Element) => {
		;(el.querySelector('button') as HTMLButtonElement).click()
		const body = () => shown.get(el.querySelector(bodies)!)
		await until(() => !!body()?.editing)
		return body()!.session
	}
	/**
	 * A block of the note in Reading view, the first unless said: the note changed, it is drawn anew some time after (`drawAnew`),
	 * and what was drawn before goes only then. Until then it says that it stands where it stood.
	 */
	const reading = (kind: Kind, n = 0) => {
		const containerEl = page.body.appendChild(createDiv())
		let drawn: { el: HTMLElement; parts: { onload(): void; onunload(): void }[] } = { el: createDiv(), parts: [] }
		const drawAnew = () => {
			const before = drawn
			const el = createDiv()
			const parts: (typeof drawn)['parts'] = []
			const text = device.fs.text(path)!
			const block = kind.find(text)[n]
			const [lineStart, lineEnd] = [block.from, block.to].map((at) => text.slice(0, at).split('\n').length - 1)
			const ctx = { sourcePath: path, containerEl, getSectionInfo: () => ({ text, lineStart, lineEnd }), addChild: (part: (typeof parts)[number]) => (parts.push(part), part.onload()) }
			processors[kind.language](block.source, el, ctx as never)
			drawn = { el, parts }
			containerEl.append(el)
			for (const part of before.parts) part.onunload()
			before.el.remove()
		}
		drawAnew()
		return {
			edit: () => edited(drawn.el),
			at: () => shown.get(drawn.el.querySelector(bodies)!),
			drawAnew,
			close() {
				for (const part of drawn.parts.splice(0)) part.onunload()
				containerEl.remove()
			}
		}
	}
	const open = async () => {
		const pane = new MarkdownPane({ app } as never, processors as never, bindings.extension())
		panes.push(pane)
		await pane.loadFile(file(path))
		await bindings.refresh()
		await Bun.sleep(5)
		const body = (n: number) => pane.cm.dom.querySelectorAll(bodies)[n]
		return {
			pane,
			text: () => pane.getViewData(),
			/** The block's editor or picture, the first one's unless said. */
			at: (n = 0) => shown.get(body(n)),
			/** Presses "Edit" on a block. */
			edit: (n = 0) => edited(body(n).closest('.cm-embed-block')!),
			/** Types in the note, around the block. */
			type: (at: number, insert: string) => pane.cm.dispatch({ changes: { from: at, insert } }),
			/** The pane switched to Reading view: its editor is hidden, still open, and sync lets go of it. */
			async read() {
				const text = pane.getViewData()
				Object.assign(pane, { getMode: () => 'preview', getViewData: () => text })
				await bindings.refresh()
			},
			/** Another note opened in the pane; sync looks again (`file-open`). */
			async shows(other: string) {
				await pane.loadFile(file(other))
				await bindings.refresh()
			},
			async close() {
				panes.splice(panes.indexOf(pane), 1)
				await pane.close().catch(() => {})
				await bindings.refresh()
			}
		}
	}
	return {
		...(await open()),
		open,
		device,
		held,
		changed,
		file,
		vault,
		quit: () => quitObsidian(panes),
		/** Obsidian has read the note as it is by now, and every block looks at it. */
		async sees() {
			for (const looks of looking) looks()
			await Bun.sleep(80)
		},
		embedded,
		reading,
		/** She gives the note another name, or moves it. */
		rename(to: string) {
			rename(path, to)
			bindings.fileRenamed(path, to)
		},
		remove: () => remove(path)
	}
}

export let world: World
export let people: { his: Awaited<ReturnType<typeof person>>; hers: Awaited<ReturnType<typeof person>> }

/**
 * He and she with `text` open.
 * @param first - done before the note is there
 */
export async function together(text: string, first?: (his: TestDevice, hers: TestDevice) => Promise<unknown>) {
	const arthur = await world.setup('Arthur')
	await online(arthur)
	const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia')
	await online(basia)
	await first?.(arthur, basia)
	arthur.fs.put(path, text)
	await world.settle()
	return (people = { his: await person(arthur), hers: await person(basia) })
}
/** Everything saved and synced. */
export const settled = async () => {
	await Bun.sleep(700)
	await world.settle()
}

/** All of the world is over. */
async function ended(): Promise<void> {
	for (const { pane } of Object.values(people)) pane.cm.destroy()
	await world.stop()
}

/** Another world within one test. */
export async function anotherWorld(): Promise<void> {
	await ended()
	world = new World()
}

/** Each test of the file has a world of its own, and nothing told yet. */
export function inAWorld(): void {
	// (What the console gets are the saves that fail in these tests.)
	const said = spyOn(console, 'error').mockImplementation(() => {})
	beforeEach(() => {
		notices.length = 0
		world = new World()
	})
	afterEach(ended)
	afterAll(() => said.mockRestore())
}
