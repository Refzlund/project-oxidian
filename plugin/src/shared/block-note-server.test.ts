import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import type { TFile } from 'obsidian'
import { doc as page } from '../testing/obsidian-dom'
import { online, until, World, type TestDevice } from '../../../server/tests/harness'
import { pluginStandIn } from '../testing/closing-panes'
import { ViewFiles } from '../features/sync/view-files'
import { deviceVault } from '../testing/device-vault'
import { obsidianStandIns } from '../testing/obsidian-stand-ins'
import { heldTimers } from '../testing/throwing-view'
import { TextFileViewStandIn } from '../testing/text-file-view'
import { drawingBlock, findDrawingBlocks, parseDrawing, type ParsedDrawing } from '../features/drawings/format'
import type { DrawingElement } from '../features/drawings/model'
import { parseCell } from '../features/sheets/address'
import { setInput } from '../features/sheets/edit'
import { spreadsheetWith } from '../features/sheets/engine/workbook-fixture'
import { Workbook } from '../features/sheets/engine/workbook'
import { findSheetBlocks, parseSheet, sheetBlock } from '../features/sheets/format'
import type { Spreadsheet } from '../features/sheets/model'

/*
	A drawing or spreadsheet in the middle of a note, edited in place by her while the note changes: through a real editor
	with Live Preview's way of drawing blocks (`testing/markdown-pane.ts`), the real blocks (`BlockDrawing`, `BlockSheet`),
	sync's own `EditorBindings`, the real client and server. Whatever happens to the block, what she did in it is in the note
	afterwards, or offered to her to copy, and what others did stays.
*/

const window = page.defaultView!
Object.assign(globalThis, {
	window,
	document: page,
	navigator: window.navigator,
	MutationObserver: (window as never as typeof globalThis).MutationObserver,
	getComputedStyle: window.getComputedStyle.bind(window),
	requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
	cancelAnimationFrame: clearTimeout
})
// (One clock for all, so a test can hold it.)
Object.assign(window, { setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args), clearTimeout: (timer: never) => globalThis.clearTimeout(timer) })
const { MarkdownPane } = await import('../testing/markdown-pane')
type MarkdownPane = InstanceType<typeof MarkdownPane>

/** Every notice shown, and the text each offers to copy. */
const notices: { message: string; copy?: string }[] = []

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
	commitEdit() {
		this.finishTyping()
	}
	refreshExternal() {}
	showSheet() {}
	usedSize() {
		return { rows: 1, cols: 1 }
	}
}
class DrawingSessionStandIn extends SessionStandIn<ParsedDrawing> {
	drawing: ParsedDrawing = { version: 1, elements: [] }
	add(id: string) {
		this.drawing = { ...this.drawing, elements: [...this.drawing.elements, stroke(id)] }
		this.changed(this.drawing)
	}
	names() {
		return this.drawing.elements.map(({ id }) => id)
	}
	/** Moves a shape. */
	set(id: string, to: string) {
		this.drawing = { ...this.drawing, elements: this.drawing.elements.map((el) => (el.id === id ? { ...el, x: to === 'HERS' ? 111 : 222 } : el)) }
		this.changed(this.drawing)
	}
}
/** The cell each name is typed in, as its value. */
const cells: Record<string, string> = { first: 'A1', n1: 'A2', n2: 'A3', n3: 'A4', n4: 'A5', n5: 'A6', his1: 'B1', his2: 'B2', hers1: 'C1', hers2: 'C2' }
class SheetSessionStandIn extends SessionStandIn<Spreadsheet> {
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
const { againAfter } = await import('./block-note')
const { EditorBindings } = await import('../features/sync/editor-binding')
const { quitObsidian } = await import('../testing/quit')

const stroke = (id: string): DrawingElement => ({ id, type: 'rectangle', x: 0, y: 0, w: 10, h: 10 }) as DrawingElement
const resolver = () => ({ variable: () => undefined, reference: () => null })

/** The two kinds of block, as the tests need them. */
const kinds = [
	{
		what: 'drawing',
		embed: (plugin: never, containerEl: HTMLElement, file: TFile) => new DrawingEmbed(plugin, {} as never, { containerEl }, file, ''),
		block: (...ids: string[]) => drawingBlock({ version: 1, elements: ids.map(stroke) }),
		/** What each block of the text holds, in order. */
		names: (text: string) => findDrawingBlocks(text).map(({ source }) => parseDrawing(source).elements.map(({ id, x }) => id + (x ? '@' + x : '')).sort())
	},
	{
		what: 'spreadsheet',
		embed: (plugin: never, containerEl: HTMLElement, file: TFile) => new SheetEmbed(plugin, { resolver, resolverAt: resolver } as never, { containerEl }, file, ''),
		block: (...ids: string[]) => sheetBlock(spreadsheetWith(Object.fromEntries(ids.map((id) => [cells[id], id])))),
		names: (text: string) => findSheetBlocks(text).map(({ source }) => parseSheet(source).cells.map(({ cell, input }) => (Object.entries(cells).some(([id, at]) => id === input && at === cell) ? '' : cell + '=') + input).sort())
	}
] as const
type Kind = (typeof kinds)[number]

const path = 'Plan.md'

/** One person's Obsidian, with `Plan` open in Live Preview, bound live. */
async function person(device: TestDevice) {
	const panes: MarkdownPane[] = []
	const { vault, file, held, replaces, changed, rename, remove } = deviceVault(device, (saved) => bindings.fileSaved(saved))
	const noEvents = { on: () => ({}), offref() {} }
	const workspace = {
		...noEvents,
		trigger() {},
		getLeavesOfType: (type: string) => (type === 'markdown' ? panes.map((view) => ({ view })) : []),
		iterateAllLeaves: (each: (leaf: unknown) => void) => panes.forEach((view) => each({ view }))
	}
	const app = { vault, workspace, metadataCache: { ...noEvents, getFileCache: () => null, fileToLinktext: () => 'Plan' }, keymap: { pushScope() {}, popScope() {} }, scope: {}, loadLocalStorage: () => null, saveLocalStorage() {} }
	const bindings = new EditorBindings(app as never, () => device.engine, undefined, replaces)
	const plugin = { ...pluginStandIn({ files: new ViewFiles(() => device.engine, replaces) } as never), app }
	const processors = {
		'oxidian-drawing': (source: string, el: HTMLElement, ctx: never) => (ctx as { addChild(part: unknown): void }).addChild(new BlockDrawing(plugin as never, {} as never, el, source, ctx)),
		'oxidian-sheet': (source: string, el: HTMLElement, ctx: never) => (ctx as { addChild(part: unknown): void }).addChild(new BlockSheet(plugin as never, { resolver, resolverAt: resolver } as never, el, source, ctx, async () => file(path)))
	}
	/** The note embedded in another one, and "Edit" pressed there. */
	const embedded = async (kind: Kind) => {
		const containerEl = page.body.appendChild(createDiv())
		const embed = kind.embed(plugin as never, containerEl, file(path))
		await embed.loadFile()
		;(containerEl.querySelector('button') as HTMLButtonElement).click()
		const body = containerEl.querySelector('.oxidian-drawing-inline-body, .oxidian-sheet-inline-body')!
		await until(() => !!shown.get(body)?.editing)
		return { session: shown.get(body)!.session, goes: () => (embed.onunload(), containerEl.remove()) }
	}
	const open = async () => {
		const pane = new MarkdownPane({ app } as never, processors as never, bindings.extension())
		panes.push(pane)
		await pane.loadFile(file(path))
		await bindings.refresh()
		await Bun.sleep(5)
		const body = (n: number) => pane.cm.dom.querySelectorAll('.oxidian-drawing-inline-body, .oxidian-sheet-inline-body')[n]
		return {
			pane,
			text: () => pane.getViewData(),
			/** The block's editor or picture, the first one's unless said. */
			at: (n = 0) => shown.get(body(n)),
			/** Presses "Edit" on a block. */
			async edit(n = 0) {
				;(body(n).parentElement!.querySelector('button') as HTMLButtonElement).click()
				await until(() => !!shown.get(body(n))?.editing)
				return shown.get(body(n))!.session
			},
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
		embedded,
		/** She gives the note another name, or moves it. */
		rename(to: string) {
			rename(path, to)
			bindings.fileRenamed(path, to)
		},
		remove: () => remove(path)
	}
}

let world: World
let people: { his: Awaited<ReturnType<typeof person>>; hers: Awaited<ReturnType<typeof person>> }

/** He and she with `text` open. */
async function together(text: string) {
	const arthur = await world.setup('Arthur')
	await online(arthur)
	const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia')
	await online(basia)
	arthur.fs.put(path, text)
	await world.settle()
	return (people = { his: await person(arthur), hers: await person(basia) })
}
/** Everything saved and synced. */
const settled = async () => {
	await Bun.sleep(700)
	await world.settle()
}

const said = spyOn(console, 'error').mockImplementation(() => {})
beforeEach(() => {
	notices.length = 0
	world = new World()
})
afterEach(async () => {
	for (const one of Object.values(people)) for (const leaf of [one]) leaf.pane.cm.destroy()
	await world.stop()
})
afterAll(() => said.mockRestore())

describe.each([...kinds])('a $what in a note, edited in place', (kind: Kind) => {
	const note = (...ids: string[]) => `# Plan\n\n${kind.block(...ids)}\n\nThe end\n`

	/** What the block holds in each device's file. */
	const inFiles = () => Object.values(people).map(({ device }) => kind.names(device.fs.text(path) ?? '')[0])
	const both = (...ids: string[]) => [ids, ids]

	// Mutants killed: what the block has goes to the file, where Obsidian's last save of the note writes the old block over
	// it; or into another pane's editor.
	test.each([
		['nothing else changed', async () => {}],
		['she typed in the note just before', async ({ hers }: typeof people) => hers.type(0, 'typed ')],
		[
			'his typing had just come in',
			async ({ his, hers }: typeof people) => {
				his.type(0, 'typed ')
				await until(() => hers.text().startsWith('typed '))
			}
		]
	] as const)('she closes the note without Done, %s: what she did is in it, for both', async (_, before) => {
		const { hers } = await together(note('first'))
		const block = await hers.edit()
		block.add('hers1')
		block.typing = 'hers2'
		await before(people)
		await hers.close()
		await settled()
		expect(inFiles()).toEqual(both('first', 'hers1', 'hers2'))
		expect(notices).toEqual([])
	}, 30_000)

	test('the same with the note open in another pane, which stays', async () => {
		const { hers } = await together(note('first'))
		const second = await hers.open()
		const block = await second.edit()
		block.add('hers1')
		second.type(0, 'typed ')
		await second.close()
		await settled()
		expect(inFiles()).toEqual(both('first', 'hers1'))
		expect(kind.names(hers.text())).toEqual([['first', 'hers1']])
	}, 30_000)

	test('the same with the pane switched to Reading view meanwhile', async () => {
		const { hers } = await together(note('first'))
		const block = await hers.edit()
		block.add('hers1')
		await hers.read()
		await hers.close()
		await settled()
		expect(inFiles()).toEqual(both('first', 'hers1'))
	}, 30_000)

	test('she opens another note in the pane: the same', async () => {
		const { hers } = await together(note('first'))
		const block = await hers.edit()
		block.add('hers1')
		hers.type(0, 'typed ')
		hers.device.fs.put('Other.md', 'Other')
		await hers.shows('Other.md')
		await settled()
		expect(inFiles()).toEqual(both('first', 'hers1'))
	}, 30_000)

	test('Obsidian quits while she edits it: it is in her file by the time Obsidian is through', async () => {
		const { hers } = await together(note('first'))
		const block = await hers.edit()
		block.add('hers1')
		block.typing = 'hers2'
		hers.type(0, 'typed ')
		await hers.quit()
		const text = hers.device.fs.text(path)!
		expect([text.slice(0, 6), kind.names(text)]).toEqual(['typed ', [['first', 'hers1', 'hers2']]])
	}, 30_000)

	/** What she is told of a change that went, and what its Copy button gives. */
	const lost = (...ids: string[]) => ({ message: `Oxidian: the ${kind.what} you were editing in “Plan” couldn’t be saved, so your latest changes aren’t in the note. Copy gives the ${kind.what} with them in, to paste into a note.`, copy: kind.block(...ids) })

	// Mutant killed: the note looked for under the name it had when the block was drawn.
	test.each(['Named.md', 'Notes/Plan.md'])('she gives the note its name (%s) while she edits: Done, closing and quitting save it as before', async (name) => {
		const { hers } = await together(note('first'))
		const files = () => [...hers.device.fs.files.keys()].filter((at) => String(at).endsWith('.md')).map((at) => [at, kind.names(hers.device.fs.text(at as string)!)[0]])
		const block = await hers.edit()
		block.add('hers1')
		hers.rename(name)
		await hers.quit()
		expect(files()).toEqual([[name, ['first', 'hers1']]])
		;(await hers.edit()).add('n1')
		hers.at()!.session.host.done()
		await until(() => !hers.at()?.editing)
		await settled()
		expect(files()).toEqual([[name, ['first', 'hers1', 'n1']]])
		;(await hers.edit()).add('n2')
		await hers.close()
		await settled()
		expect(files()).toEqual([[name, ['first', 'hers1', 'n1', 'n2']]])
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: written into the editor of a note that is saved no more, and taken for saved.
	test.each(['he', 'she'])('%s deletes the note while she edits: she is told, with the whole of it to copy, and the note stays deleted', async (who) => {
		const { his, hers } = await together(note('first'))
		const block = await hers.edit()
		block.add('hers1')
		block.typing = 'hers2'
		;(who === 'he' ? his : hers).remove()
		await settled()
		expect(hers.device.fs.text(path)).toBeUndefined()
		await hers.close()
		await settled()
		// (Sync says that the note went.)
		expect(notices.filter(({ message }) => message !== 'Plan.md was deleted.')).toEqual([lost('first', 'hers1', 'hers2')])
		expect(hers.device.fs.text(path)).toBeUndefined()
	}, 30_000)

	// Mutants killed: told that it is kept here, though it is gone; not tried again; told though the second save worked.
	test.each([
		['for a moment: saved a little later, beside what he did meanwhile, and she is told nothing', true],
		['for longer: told once, with it to copy', false]
	])('embedded in another note, which goes away while another program holds the file %s', async (_, released) => {
		const { hers } = await together(note('first'))
		const { session, goes } = await hers.embedded(kind)
		await hers.close()
		const timers = heldTimers(againAfter)
		try {
			hers.held.now = true
			session.add('hers1')
			goes()
			await Bun.sleep(50)
			expect(notices).toEqual([])
			hers.held.now = !released
			if (released) hers.device.fs.put(path, note('first', 'his1'))
			timers.run()
			await Bun.sleep(50)
			expect(kind.names(hers.device.fs.text(path)!)).toEqual([released ? ['first', 'hers1', 'his1'] : ['first']])
			expect(notices).toEqual(released ? [] : [lost('first', 'hers1')])
			expect(timers.run()).toBe(0)
		} finally {
			timers.stop()
		}
	}, 30_000)

	// Mutant killed: the second try goes into the editor of the pane that has closed since.
	test('she opens another note in the pane, the file held for a moment, and closes the pane too: saved a little later', async () => {
		const { hers } = await together(note('first'))
		const block = await hers.edit()
		block.add('hers1')
		hers.device.fs.put('Other.md', 'Other')
		const timers = heldTimers(againAfter)
		try {
			hers.held.now = true
			await hers.shows('Other.md')
			await Bun.sleep(50)
			await hers.close()
			hers.held.now = false
			timers.run()
			await Bun.sleep(50)
			expect(kind.names(hers.device.fs.text(path)!)).toEqual([['first', 'hers1']])
			expect(notices).toEqual([])
		} finally {
			timers.stop()
		}
	}, 30_000)

	// Mutant killed: the first block that reads the same is written, whichever she edits.
	test.each([0, 1])('two blocks just alike, the one at %d edited: that one has it, closing and quitting', async (which) => {
		const two = `# Plan\n\n${kind.block('first')}\n\nbetween\n\n${kind.block('first')}\n\nend\n`
		const wanted = which ? [['first'], ['first', 'hers1']] : [['first', 'hers1'], ['first']]
		const { hers } = await together(two)
		const block = await hers.edit(which)
		block.add('hers1')
		hers.type(0, 'typed ')
		await hers.quit()
		expect(kind.names(hers.device.fs.text(path)!)).toEqual(wanted)
		const again = await hers.edit(which)
		again.add('hers2')
		hers.type(0, 'more ')
		await hers.close()
		await settled()
		expect(kind.names(hers.device.fs.text(path)!)).toEqual(wanted.map((ids) => (ids.length > 1 ? [...ids, 'hers2'] : ids)))
		expect(notices).toEqual([])
	}, 30_000)

	test('she may only read the note: what she did is kept for her beside it, and nobody else has it', async () => {
		const arthur = await world.setup('Arthur')
		await online(arthur)
		const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia')
		await online(basia)
		await arthur.engine.api.setRules([{ id: 'r', filter: 'file.ext == "md"', who: [basia.info.personId], level: 'read' }] as never)
		arthur.fs.put(path, note('first'))
		await world.settle()
		const { hers } = (people = { his: await person(arthur), hers: await person(basia) })
		;(await hers.edit()).add('hers1')
		await hers.close()
		await settled()
		expect(inFiles()).toEqual(both('first'))
		const kept = [...basia.fs.files.keys()].map((at) => basia.fs.text(at as string) ?? '').filter((text) => text.includes(kind.block('first', 'hers1')))
		expect(kept).toHaveLength(1)
	}, 30_000)

	// Mutant killed: a block whose editor is closed asked again as Obsidian quits, for as long as Obsidian runs.
	test('the note open in two panes, Done pressed in the second: written with that one\'s editor, whose undo takes it back', async () => {
		const { hers } = await together(note('first'))
		const second = await hers.open()
		const block = await second.edit()
		block.add('hers1')
		const written: string[] = []
		for (const [name, { pane }] of Object.entries({ hers, second })) {
			const { replaceRange } = pane.editor
			pane.editor.replaceRange = (...change) => (written.push(name), replaceRange(...change))
		}
		block.host.done()
		await settled()
		expect(written).toEqual(['second'])
		expect(inFiles()).toEqual(both('first', 'hers1'))
	}, 30_000)

	test('after Done, Obsidian quitting asks nothing of it', async () => {
		const { hers } = await together(note('first'))
		const block = await hers.edit()
		block.add('hers1')
		block.host.done()
		await until(() => !hers.at()?.editing)
		block.typing = 'hers2'
		await hers.quit()
		expect(kind.names(hers.device.fs.text(path)!)).toEqual([['first', 'hers1']])
	}, 30_000)
})
