import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { doc } from '../../../testing/obsidian-dom'

/*
	The embed's right-click menu switches a layer by rewriting `annotations=` in its own link in the note:
	found by Reading view's section tag (`register.ts`), only ever that link, and never guessed. Obsidian's
	`Component`, `Menu` and `Notice` are stood in for; the PDF itself is never opened (the menu is used
	before `loadFile`).
*/

/** What the stand-in menu was given, item by item. */
let menuItems: { title: string; checked?: boolean; run?: () => unknown }[] = []
const notices: string[] = []

class MenuItemStandIn {
	constructor(private item: (typeof menuItems)[number]) {}
	setTitle(title: string) {
		this.item.title = title
		return this
	}
	setIcon() {
		return this
	}
	setSection() {
		return this
	}
	setChecked(checked: boolean) {
		this.item.checked = checked
		return this
	}
	onClick(run: () => unknown) {
		this.item.run = run
		return this
	}
}

mock.module('obsidian', () => ({
	Component: class {
		register() {}
		registerEvent() {}
		registerDomEvent(el: HTMLElement, type: string, listener: (e: Event) => void) {
			el.addEventListener(type, listener)
		}
	},
	Menu: class {
		constructor() {
			menuItems = []
		}
		addItem(make: (item: MenuItemStandIn) => void) {
			const item = { title: '' }
			menuItems.push(item)
			make(new MenuItemStandIn(item))
			return this
		}
		showAtMouseEvent() {}
	},
	Notice: class {
		constructor(message: string) {
			notices.push(message)
		}
	},
	setIcon: () => {},
	Platform: { isMobile: false },
	TFile: class {},
	loadPdfJs: async () => null
}))
const { PdfEmbed } = await import('./pdf-embed')

/** The box's resize listeners, called by `resize()` as a size change would. */
const resizeListeners: (() => void)[] = []
/** The scrolling boxes' visibility observers: what they watch, and how to report pages coming near or leaving. */
const observers: { targets: Element[]; report(near: Element[], away: Element[]): void }[] = []

// bun has neither observer, nor `window` (the embed's timers are the window's): stand-ins the tests drive.
// Put back after these tests.
const globals = globalThis as Record<string, unknown>
const before = { ResizeObserver: globals.ResizeObserver, IntersectionObserver: globals.IntersectionObserver, window: globals.window }
globals.window ??= globalThis
globals.ResizeObserver = class {
	constructor(listener: () => void) {
		resizeListeners.push(listener)
	}
	observe() {}
	disconnect() {}
}
globals.IntersectionObserver = class {
	targets: Element[] = []
	constructor(private listener: (entries: { target: Element; isIntersecting: boolean }[]) => void) {
		const self = this
		observers.push({
			targets: this.targets,
			report(near, away) {
				self.listener([...near.map((target) => ({ target, isIntersecting: true })), ...away.map((target) => ({ target, isIntersecting: false }))])
			}
		})
	}
	observe(target: Element) {
		this.targets.push(target)
	}
	disconnect() {}
}
afterAll(() => {
	for (const [name, value] of Object.entries(before)) {
		if (value === undefined) delete globals[name]
		else globals[name] = value
	}
})

const all = 'highlights,ink,shapes,text,comments,bookmarks,covers'
const MouseEventOfPage = (doc.defaultView as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent

/**
 * An embed of `src` in a note (or a canvas) holding `note`, with its context menu opened.
 * @param tag - Reading view's section tag on the embed (its section's first line, its order there)
 * @returns the menu's items, and `choose`, which picks one and gives the note as it then is
 */
function embedIn(options: { note: string; src: string; sourcePath?: string; tag?: { line: number; ordinal: number } }) {
	let note = options.note
	const sourcePath = options.sourcePath ?? 'Notes/Reading.md'
	const app = {
		vault: {
			getFileByPath: (path: string) => (path === sourcePath ? { path, extension: path.split('.').pop() } : null),
			process: async (_file: unknown, change: (text: string) => string) => (note = change(note))
		},
		workspace: { openLinkText: async () => {} }
	}
	const embeds = {
		app,
		layersSettingFor: () => all,
		look: () => ({ mode: 'original', theme: { dark: false, background: [255, 255, 255], text: [0, 0, 0] }, keepPictures: true }),
		watch: () => () => {},
		onLook: () => () => {}
	}
	const containerEl = doc.createElement('div')
	doc.body.appendChild(containerEl)
	containerEl.setAttribute('src', options.src)
	if (options.tag) {
		containerEl.dataset.oxidianLine = String(options.tag.line)
		containerEl.dataset.oxidianOrdinal = String(options.tag.ordinal)
	}
	const hash = options.src.indexOf('#')
	const embed = new PdfEmbed(embeds as never, { containerEl, sourcePath, linktext: options.src }, { path: 'Paper.pdf' } as never, hash < 0 ? '' : options.src.slice(hash))
	embed.onload()
	notices.length = 0
	containerEl.dispatchEvent(new MouseEventOfPage('contextmenu', { bubbles: true, cancelable: true }))
	return {
		items: menuItems.map((i) => [i.title, i.checked ?? null]),
		async choose(title: string): Promise<string> {
			await menuItems.find((i) => i.title === title)?.run?.()
			await Bun.sleep(0)
			return note
		}
	}
}

describe("an embed's layer menu", () => {
	test('lists opening the PDF, then every layer ticked as the link shows them', () => {
		const { items } = embedIn({ note: '![[Paper.pdf#page=3&annotations=ink]]', src: 'Paper.pdf#page=3&annotations=ink' })
		expect(items).toEqual([
			['Edit here', null],
			['Open in the PDF view', null],
			['Highlights', false],
			['Ink', true],
			['Shapes', false],
			['Text and snippets', false],
			['Comments', false],
			['Bookmarks', false],
			['Cleared areas and moved parts', false]
		])
	})

	test('switching a layer rewrites only `annotations=` of that link', async () => {
		const note = 'Intro\n\n![[Paper.pdf#page=3&rect=1,2,3,4&color=yellow|300]]\n'
		const next = await embedIn({ note, src: 'Paper.pdf#page=3&rect=1,2,3,4&color=yellow', tag: { line: 2, ordinal: 0 } }).choose('Ink')
		expect(next).toBe('Intro\n\n![[Paper.pdf#page=3&rect=1,2,3,4&color=yellow&annotations=highlights,shapes,text,comments,bookmarks,covers|300]]\n')
		expect(notices).toEqual([])
	})

	test('back to the default, the parameter goes', async () => {
		const next = await embedIn({ note: '![[Paper.pdf#page=3&annotations=highlights,shapes,text,comments,bookmarks,covers]]', src: 'Paper.pdf#page=3&annotations=highlights,shapes,text,comments,bookmarks,covers' }).choose('Ink')
		expect(next).toBe('![[Paper.pdf#page=3]]')
	})

	test('of two identical embeds, the one its section tag names', async () => {
		const note = '![[Paper.pdf#page=3]]\n\ntext\n\n![[Paper.pdf#page=3]] and ![[Paper.pdf#page=3]]\n'
		const next = await embedIn({ note, src: 'Paper.pdf#page=3', tag: { line: 4, ordinal: 1 } }).choose('Comments')
		expect(next).toBe('![[Paper.pdf#page=3]]\n\ntext\n\n![[Paper.pdf#page=3]] and ![[Paper.pdf#page=3&annotations=highlights,ink,shapes,text,bookmarks,covers]]\n')
	})

	test('never a guess: identical embeds without a tag are left, and it says so', async () => {
		const note = '![[Paper.pdf#page=3]]\n![[Paper.pdf#page=3]]\n'
		const next = await embedIn({ note, src: 'Paper.pdf#page=3' }).choose('Ink')
		expect(next).toBe(note)
		expect(notices).toHaveLength(1)
	})

	test('in Canvas the layers change for now, and the canvas file is never written', async () => {
		const note = '{"nodes":[]}'
		const next = await embedIn({ note, src: 'Paper.pdf#page=3', sourcePath: 'Board.canvas' }).choose('Ink')
		expect(next).toBe(note)
		expect(notices[0]).toContain('Only an embed in a note can keep them')
	})
})

describe('a scrolling box of pages', () => {
	/** `page.render` calls, by page. */
	let renders: number[] = []
	/** Pages whose reading waits until released (`hold`). */
	let held = new Map<number, () => void>()
	let hold = new Set<number>()
	const page = (n: number) => ({
		pageNumber: n,
		rotate: 0,
		view: [0, 0, 612, 792],
		getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale, convertToViewportRectangle: (r: number[]) => r }),
		render: () => {
			renders.push(n)
			return { promise: Promise.resolve(), cancel() {} }
		}
	})
	const doc10 = {
		numPages: 10,
		getPage: (n: number) => (hold.has(n) ? new Promise((resolve) => held.set(n, () => resolve(page(n)))) : Promise.resolve(page(n)))
	}
	const canvasProto = (doc.defaultView as unknown as { HTMLCanvasElement: { prototype: Record<string, unknown> } }).HTMLCanvasElement.prototype
	const elementProto = (doc.defaultView as unknown as { HTMLElement: { prototype: object } }).HTMLElement.prototype
	const ownGetContext = canvasProto.getContext
	const ownWidth = Object.getOwnPropertyDescriptor(elementProto, 'clientWidth')

	beforeEach(() => {
		renders = []
		held = new Map()
		hold = new Set()
		observers.length = 0
		resizeListeners.length = 0
		// Layout and drawing a page doesn't have: every box 600 wide, every canvas a context.
		canvasProto.getContext = () => ({})
		Object.defineProperty(elementProto, 'clientWidth', { configurable: true, get: () => 600 })
	})
	afterEach(() => {
		canvasProto.getContext = ownGetContext
		if (ownWidth) Object.defineProperty(elementProto, 'clientWidth', ownWidth)
		else delete (elementProto as Record<string, unknown>).clientWidth
	})

	/** `![[Paper.pdf]]`, opened and laid out; its slots and observer. */
	async function scrolling() {
		const containerEl = doc.createElement('div')
		doc.body.appendChild(containerEl)
		const embeds = {
			app: { vault: { getFileByPath: () => null }, workspace: {} },
			layersSettingFor: () => all,
			maxPixels: 16_777_216,
			look: () => ({ mode: 'original', theme: { dark: false, background: [255, 255, 255], text: [0, 0, 0] }, keepPictures: false }),
			watch: () => () => {},
			onLook: () => () => {},
			waitingForDownload: () => false,
			open: async () => ({ lib: { OPS: {} }, doc: doc10, key: 'k', release() {} }),
			annotations: async () => [],
			imageUrl: () => null,
			commentLayer: null
		}
		const embed = new PdfEmbed(embeds as never, { containerEl, sourcePath: 'Note.md', linktext: 'Paper.pdf' }, { path: 'Paper.pdf', basename: 'Paper' } as never, '')
		embed.onload()
		await embed.loadFile()
		await Bun.sleep(0)
		const slots = [...containerEl.querySelectorAll('.oxidian-pdf-embed-slot')]
		return { slots, observer: observers[0] }
	}

	/** Lets the reading and drawing promises settle. */
	const settle = () => Bun.sleep(5)

	test('draws only the pages near its view, and a resize draws only those again', async () => {
		const { slots, observer } = await scrolling()
		expect(slots).toHaveLength(10)
		observer.report(slots.slice(0, 3), slots.slice(3))
		await settle()
		expect(renders.sort((a, b) => a - b)).toEqual([1, 2, 3])

		// Scrolled to the end: the first three give their canvases back, the last three are drawn.
		renders = []
		observer.report(slots.slice(7), slots.slice(0, 3))
		await settle()
		expect(renders.sort((a, b) => a - b)).toEqual([8, 9, 10])

		// A new width (the box resized): only the pages in view are drawn again.
		renders = []
		Object.defineProperty(elementProto, 'clientWidth', { configurable: true, get: () => 900 })
		for (const listener of resizeListeners) listener()
		await Bun.sleep(200)
		expect(renders.sort((a, b) => a - b)).toEqual([8, 9, 10])
	})

	/** An embed of `subpath`, opened, with a stand-in for the editor put in its place (null: none given). */
	async function editable(subpath: string, withEditor = true) {
		const containerEl = doc.createElement('div')
		doc.body.appendChild(containerEl)
		const asked: { el: HTMLElement; file: unknown; embed: { pages: readonly number[]; region: unknown; height: number; done(): void } }[] = []
		let closed = 0
		const opened: string[] = []
		const embeds = {
			app: { vault: { getFileByPath: () => null }, workspace: { openLinkText: async (link: string) => void opened.push(link) } },
			layersSettingFor: () => all,
			maxPixels: 16_777_216,
			look: () => ({ mode: 'original', theme: { dark: false, background: [255, 255, 255], text: [0, 0, 0] }, keepPictures: false }),
			watch: () => () => {},
			onLook: () => () => {},
			waitingForDownload: () => false,
			open: async () => ({ lib: { OPS: {} }, doc: doc10, key: 'k', release() {} }),
			annotations: async () => [],
			imageUrl: () => null,
			commentLayer: null,
			editInPlace: withEditor
				? (el: HTMLElement, file: unknown, embed: (typeof asked)[number]['embed']) => {
						asked.push({ el, file, embed })
						return { close: async () => void closed++ }
					}
				: null
		}
		const file = { path: 'Paper.pdf', basename: 'Paper' }
		const embed = new PdfEmbed(embeds as never, { containerEl, sourcePath: 'Note.md', linktext: `Paper.pdf${subpath}` }, file as never, subpath)
		embed.onload()
		await embed.loadFile()
		await settle()
		const pencil = containerEl.querySelector<HTMLElement>('.oxidian-pdf-embed-actions button')!
		return { containerEl, asked, opened, file, pencil, closed: () => closed, embed }
	}

	test('the pencil puts the editor in the picture’s place, with the embed’s pages; Done brings the picture back', async () => {
		const { containerEl, asked, file, pencil, closed } = await editable('#page=3-5')
		pencil.click()
		expect(asked).toHaveLength(1)
		expect(asked[0].file).toBe(file)
		expect(asked[0].embed.pages).toEqual([3, 4, 5])
		expect(asked[0].embed.region).toBeNull()
		expect(asked[0].embed.height).toBeGreaterThanOrEqual(320)
		expect(containerEl.classList.contains('is-editing')).toBe(true)
		expect(asked[0].el.parentElement).toBe(containerEl)

		// Pressed again while editing: nothing more.
		pencil.click()
		expect(asked).toHaveLength(1)

		asked[0].embed.done()
		await settle()
		expect(closed()).toBe(1)
		expect(asked[0].el.isConnected).toBe(false)
		expect(containerEl.classList.contains('is-editing')).toBe(false)
	})

	test('a region embed gives its page and region', async () => {
		const { asked, pencil } = await editable('#page=2&rect=10,20,110,220')
		pencil.click()
		expect(asked[0].embed.pages).toEqual([2])
		expect(asked[0].embed.region).toEqual({ page: 2, rect: [10, 20, 110, 220] })
	})

	test('an embed going away while edited closes its editor', async () => {
		const { asked, pencil, closed, embed } = await editable('#page=3')
		pencil.click()
		embed.onunload()
		await settle()
		expect(closed()).toBe(1)
		expect(asked[0].el.isConnected).toBe(false)
	})

	test('with no editor to put in its place, the pencil opens the PDF view at the target', async () => {
		const { opened, pencil, containerEl } = await editable('#page=3', false)
		pencil.click()
		expect(opened).toEqual(['Paper.pdf#page=3'])
		expect(containerEl.classList.contains('is-editing')).toBe(false)
	})

	test('a page that leaves while it is being read is not drawn', async () => {
		hold.add(5)
		const { slots, observer } = await scrolling()
		observer.report([slots[4]], [])
		await settle()
		observer.report([], [slots[4]])
		held.get(5)?.()
		await settle()
		expect(renders).toEqual([])
	})
})
