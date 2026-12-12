import { afterAll, describe, expect, mock, test } from 'bun:test'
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

// bun has no ResizeObserver; the embed only watches its size with one. Put back after these tests.
const hadResizeObserver = 'ResizeObserver' in globalThis
const ownResizeObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver
;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
	observe() {}
	disconnect() {}
}
afterAll(() => {
	if (hadResizeObserver) (globalThis as { ResizeObserver?: unknown }).ResizeObserver = ownResizeObserver
	else delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver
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
		layersSetting: all,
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
			['Open in the PDF view', null],
			['Highlights', false],
			['Ink', true],
			['Shapes', false],
			['Text and snippets', false],
			['Comments', false],
			['Bookmarks', false],
			['Cleared areas', false]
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
