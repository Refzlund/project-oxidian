import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { StateField, type Extension } from '@codemirror/state'
import type { ViewPlugin } from '@codemirror/view'
import { Window } from 'happy-dom'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'

/** The note an editor shows, as Obsidian's own field says it. */
const info = StateField.define<{ file: { path: string } }>({
	create: () => ({
		get file() {
			return { path: day }
		}
	}),
	update: (v) => v
})
/** That note's path, now. */
let day = 'Journal/Day.md'
class MarkdownView {
	/** How often it was drawn again. */
	draws = 0
	readonly previewMode: object
	constructor(
		readonly containerEl: HTMLElement,
		readonly mode = 'preview'
	) {
		this.previewMode = { containerEl, rerender: () => void this.draws++ }
	}
	getMode() {
		return this.mode
	}
}
mock.module('obsidian', () => ({
	...obsidianStandIns,
	MarkdownView,
	editorInfoField: info,
	getLinkpath: (link: string) => link.split(/[#|]/)[0].trim(),
	setIcon: (el: HTMLElement, name: string) => el.setAttribute('data-icon', name)
}))

// A real editor needs a page: happy-dom's, as globals, before CodeMirror's view is loaded.
const window = new Window()
Object.assign(globalThis, {
	window,
	Window,
	document: window.document,
	navigator: window.navigator,
	MutationObserver: window.MutationObserver,
	getComputedStyle: window.getComputedStyle.bind(window),
	requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
	cancelAnimationFrame: clearTimeout
})
Object.assign(window, { requestAnimationFrame: (f: () => void) => setTimeout(f, 0) })
const { Decoration, EditorView, WidgetType } = await import('@codemirror/view')
const { EditorState } = await import('@codemirror/state')
const { registerPrivateEmbeds } = await import('./register')
const { MARKED, WORDS } = await import('./decorate')

const document = window.document as unknown as Document
const after = (ms: number) => new Promise((done) => setTimeout(done, ms))
const soon = () => after(30)
/** Once files that came or went have been looked at. */
const looked = () => after(400)

/** The files on this device. */
let here: string[] = []
let engine: object | null = {}
let changed: () => void = () => {}
/** What the vault tells of its files. */
let vaultEvents: Record<string, () => void> = {}
/** What runs as the plugin is unloaded. */
let unloads: (() => void)[] = []
/** The notes, as Obsidian holds them: a note that gets another name is the same object. */
let notes: { path: string }[] = []
let leaves: { view: unknown }[] = []
/** Whether Obsidian has opened its notes already, as Oxidian is loaded. */
let layoutReady = false
/** What was asked of Obsidian: a link's path, and the note it's in. */
let asked: [string, string][] = []
let process: (el: HTMLElement, ctx: { sourcePath: string }) => void
let extension: Extension

beforeEach(() => {
	day = 'Journal/Day.md'
	layoutReady = false
	here = []
	engine = {}
	leaves = []
	asked = []
	vaultEvents = {}
	unloads = []
	notes = []
	load()
})

/** Oxidian is loaded. */
function load() {
	const plugin = {
		app: {
			metadataCache: {
				getFirstLinkpathDest(path: string, from: string) {
					asked.push([path, from])
					return here.includes(path) ? { path } : null
				}
			},
			vault: {
				getFileByPath: (path: string) => notes.find((note) => note.path === path) ?? null,
				on: (name: string, of: () => void) => void (vaultEvents[name] = of)
			},
			workspace: { layoutReady, iterateAllLeaves: (each: (leaf: { view: unknown }) => void) => leaves.forEach(each) }
		},
		register: (of: () => void) => void unloads.push(of),
		registerEvent() {},
		registerMarkdownPostProcessor: (of: typeof process) => void (process = of),
		registerEditorExtension: (of: Extension) => void (extension = of)
	}
	const sync = {
		get engine() {
			return engine
		},
		onChange: (of: () => void) => ((changed = of), () => {})
	}
	registerPrivateEmbeds(plugin as never, sync as never)
}

/** An embed as Obsidian draws one whose file it doesn't find: its own words in it. */
function embed(src: string): HTMLElement {
	const el = document.createElement('span')
	el.className = 'internal-embed'
	el.setAttribute('src', src)
	el.append(src, document.createElement('div'))
	return el
}

function drawn(...srcs: string[]): HTMLElement {
	const root = document.createElement('div')
	root.append(...srcs.map(embed))
	return root
}

/** A note that embeds `src`, and the note Plan with `inPlan` in it; `content` is Plan's part. */
function drawnWithPlan(src: string, inPlan: string) {
	const root = drawn('Plan', ...(src === 'Plan' ? [] : [src]))
	const plan = root.querySelector<HTMLElement>('.internal-embed')!
	plan.classList.add('markdown-embed')
	const content = document.createElement('div')
	content.append(embed(inPlan))
	plan.append(content)
	return { root, content }
}

const marked = (root: HTMLElement) => [...root.querySelectorAll(`.${MARKED}`)].map((el) => el.getAttribute('src'))
const said = (root: HTMLElement) => [...root.querySelectorAll('.oxidian-embed-private-label')].map((el) => el.textContent)

describe('Reading view', () => {
	test('each embed whose file isn’t here says so, with a lock, and one that is here stays as it is', () => {
		here = ['Pictures/here.png']
		const root = drawn('Pictures/one.png', 'Pictures/here.png', 'Plan#Goals')
		process(root, { sourcePath: 'Day.md' })
		expect(marked(root)).toEqual(['Pictures/one.png', 'Plan#Goals'])
		expect(said(root)).toEqual([WORDS, WORDS])
		expect(WORDS).toBe('Embed is private or missing')
		expect(root.querySelectorAll(`.${MARKED} [data-icon="lock"]`).length).toBe(2)
		// What Obsidian drew is still in it (hidden by styles.css).
		expect(root.querySelectorAll(`.${MARKED} > div`).length).toBe(2)
		expect(asked).toContainEqual(['Plan', 'Day.md'])
	})

	test('a file with a colon in its name is looked for like any other', () => {
		here = ['Re: budget.pdf']
		const root = drawn('Note: plan', 'Re: budget.pdf', 'data: notes', 'data:image/png;base64,AAAA', 'app://local/a.png')
		process(root, { sourcePath: 'Day.md' })
		expect(marked(root)).toEqual(['Note: plan', 'data: notes'])
	})

	test('%23 in a Markdown link is a # in the file’s name, or the one before a heading', () => {
		here = ['a#b.png', 'My plan']
		const root = drawn('a%23b.png', 'My%20plan%23Goals', '%23Goals', 'c%23d.png')
		process(root, { sourcePath: 'Day.md' })
		expect(marked(root)).toEqual(['c%23d.png'])
	})

	test('a part of the note itself, a file named with %20 for its spaces, one with a % in its name and a web address aren’t missing', () => {
		here = ['My picture.png', '100% done.png', '50%20off.png']
		const root = drawn('#Goals', 'My%20picture.png', '100% done.png', '50%20off.png', 'https://example.com/a.png')
		process(root, { sourcePath: 'Day.md' })
		expect(marked(root)).toEqual([])
	})

	test('a vault that doesn’t sync keeps Obsidian’s own words', () => {
		engine = null
		const root = drawn('one.png')
		process(root, { sourcePath: 'Day.md' })
		expect(marked(root)).toEqual([])
	})

	test('an embed in an embedded note goes by that note, not by the one around it', () => {
		here = ['Plan']
		const { root, content } = drawnWithPlan('Plan', '../Pictures/map.png')
		process(root, { sourcePath: 'Journal/Day.md' })
		expect(marked(root)).toEqual([])
		// Obsidian gives the post-processors that note's content by itself, with its own path.
		process(content, { sourcePath: 'Projects/Plan.md' })
		expect(marked(root)).toEqual(['../Pictures/map.png'])
		expect(asked).toContainEqual(['../Pictures/map.png', 'Projects/Plan.md'])
		expect(asked).not.toContainEqual(['../Pictures/map.png', 'Journal/Day.md'])
	})

	test('the words stay when Obsidian fills the embed anew, and go once its file is here', async () => {
		const root = drawn('one.png')
		process(root, { sourcePath: 'Day.md' })
		const el = root.querySelector<HTMLElement>('.internal-embed')!
		el.replaceChildren('“one.png” could not be found.')
		await soon()
		expect(said(root)).toEqual([WORDS])
		here = ['one.png']
		el.replaceChildren(document.createElement('img'))
		await soon()
		expect(marked(root)).toEqual([])
		expect(said(root)).toEqual([])
		expect(el.querySelector('img')).not.toBeNull()
	})

	test('a note drawn before sync had started gets the marks as it starts, once, in the notes embedded in it too, wherever it’s shown', () => {
		engine = null
		here = ['Plan']
		// (In no leaf, as a note or a text on a canvas: what is drawn is enough.)
		const { root, content } = drawnWithPlan('one.png', 'map.png')
		process(content, { sourcePath: 'Projects/Plan.md' })
		process(root, { sourcePath: 'Day.md' })
		changed()
		expect(marked(root)).toEqual([])
		engine = {}
		changed()
		expect(marked(root)).toEqual(['map.png', 'one.png'])
		expect(asked).toContainEqual(['map.png', 'Projects/Plan.md'])
		expect(asked).not.toContainEqual(['map.png', 'Day.md'])
		const before = asked.length
		changed()
		expect(asked.length).toBe(before)
	})

	test('a note in Reading view drawn before Oxidian was loaded is drawn again as it’s loaded, and never as sync starts', async () => {
		const views = [new MarkdownView(drawn('two.png')), new MarkdownView(drawn()), new MarkdownView(drawn('two.png'), 'source')]
		leaves = [...views, { containerEl: drawn() }].map((view) => ({ view }))
		const draws = () => views.map((view) => view.draws)
		const starts = async () => {
			for (const each of [null, {}, null, {}]) {
				engine = each
				changed()
				await soon()
			}
		}
		// (At a start of Obsidian.)
		load()
		await starts()
		expect(draws()).toEqual([0, 0, 0])

		layoutReady = true
		load()
		// (Not before every other feature is registered.)
		expect(draws()).toEqual([0, 0, 0])
		await starts()
		expect(draws()).toEqual([1, 0, 0])
	})

	/** A note with a mark in it, to see that all of it goes. */
	const withMark = () => {
		const root = drawn('one.png')
		const as = root.innerHTML
		process(root, { sourcePath: 'Day.md' })
		expect(marked(root)).toEqual(['one.png'])
		const el = root.querySelector<HTMLElement>('.internal-embed')!
		return { root, el, as }
	}

	test('the words go as sync ends, and don’t come back when Obsidian fills the embed anew', async () => {
		changed()
		const { root, el, as } = withMark()
		engine = null
		changed()
		expect(root.innerHTML).toBe(as)
		el.replaceChildren('“one.png” could not be found.')
		await soon()
		expect(said(root)).toEqual([])
	})

	test('the words go as the plugin is unloaded, also with a look still to come', async () => {
		const { root, el, as } = withMark()
		vaultEvents.delete()
		for (const each of unloads) each()
		expect(root.innerHTML).toBe(as)
		el.replaceChildren('“one.png” could not be found.')
		await looked()
		expect(marked(root)).toEqual([])
	})

	test('a file that goes or comes while the note is open: the words come and go, with one look for many files', async () => {
		here = ['one.png', 'two.png']
		const root = drawn('one.png', 'two.png')
		process(root, { sourcePath: 'Day.md' })
		expect(marked(root)).toEqual([])
		asked = []

		// Nothing has the words: a file that comes isn't looked at.
		vaultEvents.create()
		await looked()
		expect(asked).toEqual([])

		here = ['two.png']
		for (let i = 0; i < 100; i++) vaultEvents.delete()
		await looked()
		expect(marked(root)).toEqual(['one.png'])
		expect(said(root)).toEqual([WORDS])
		expect(asked.length).toBe(2)

		// (Out of the page, as Reading view takes a part of a long note that is out of sight.)
		asked = []
		here = ['one.png', 'two.png']
		for (let i = 0; i < 100; i++) vaultEvents.create()
		await looked()
		expect(marked(root)).toEqual([])
		expect(said(root)).toEqual([])
		expect(asked.length).toBe(2)

		here = ['one.png']
		vaultEvents.rename()
		await looked()
		expect(marked(root)).toEqual(['two.png'])
	})

	test('files that come one after the other don’t put the look off', async () => {
		const { root } = withMark()
		here = ['one.png']
		const files = setInterval(() => vaultEvents.create(), 20)
		await looked()
		clearInterval(files)
		expect(marked(root)).toEqual([])
	})

	test('a note that has got another path meanwhile: its embeds are looked for from there', async () => {
		const note = { path: 'A/Day.md' }
		notes = [note]
		process(drawn('./one.png'), { sourcePath: 'A/Day.md' })
		asked = []
		note.path = 'B/Day.md'
		vaultEvents.rename()
		await looked()
		expect(asked).toEqual([['./one.png', 'B/Day.md']])
	})

	test('a click on the words does nothing, and is Obsidian’s again once the file is here', async () => {
		const { el } = withMark()
		const clicks: string[] = []
		for (const type of ['click', 'auxclick']) el.addEventListener(type, () => clicks.push(type))
		const click = (on: Element, type: string) => on.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true }) as unknown as Event)
		for (const type of ['click', 'auxclick']) {
			expect(click(el.firstElementChild!, type)).toBe(false)
			click(el, type)
		}
		expect(clicks).toEqual([])
		here = ['one.png']
		vaultEvents.create()
		await looked()
		click(el, 'click')
		expect(clicks).toEqual(['click'])
	})

	test('a click on the words reaches what is around the embed: a link, a callout', () => {
		const { root, el } = withMark()
		const link = document.createElement('a')
		el.replaceWith(link)
		link.append(el)
		const got: unknown[] = []
		const seen = (e: MouseEvent) => [e.type, e.target === link, e.clientX, e.ctrlKey, e.detail, e.defaultPrevented, e.constructor.name]
		for (const type of ['click', 'auxclick']) {
			for (const on of [link, root]) on.addEventListener(type, (e) => got.push(seen(e as MouseEvent)))
		}
		for (const [Kind, type] of [[window.MouseEvent, 'click'], [window.PointerEvent, 'auxclick']] as const) {
			el.firstElementChild!.dispatchEvent(new Kind(type, { bubbles: true, cancelable: true, clientX: 7, ctrlKey: true, detail: 1 }) as unknown as Event)
		}
		const twice = <T>(one: T) => [one, one]
		expect(got).toEqual([...twice(['click', true, 7, true, 1, false, 'MouseEvent']), ...twice(['auxclick', true, 7, true, 1, false, 'PointerEvent'])])
	})

	describe('copies of a drawn embed, as a spreadsheet’s cells show them', () => {
		/** An embed drawn out of the page and just filled anew, and how to copy it into an open view. */
		const withCopy = () => {
			const { root, el, as } = withMark()
			el.replaceChildren(...drawn('one.png').firstElementChild!.childNodes)
			return { root, as, copied: () => {
				const copy = root.cloneNode(true) as HTMLElement
				leaves = [{ view: { containerEl: drawn() } }, { view: { containerEl: copy } }]
				return copy
			} }
		}

		test('the words go there too, once the file is here', async () => {
			const { root, as, copied } = withCopy()
			// (Copied before the label is back in it, and after.)
			const early = copied()
			await soon()
			const copy = copied()
			expect(said(copy)).toEqual([WORDS])
			leaves.push({ view: { containerEl: early } })
			here = ['one.png']
			vaultEvents.create()
			await looked()
			expect(root.innerHTML).toBe(as)
			expect(copy.innerHTML).toBe(as)
			expect(marked(early)).toEqual([])
		})

		test('the words go there too as sync ends, and as the plugin is unloaded', async () => {
			for (const end of [() => ((engine = null), changed()), () => unloads.forEach((each) => each())]) {
				engine = {}
				changed()
				const { as, copied } = withCopy()
				await soon()
				const copy = copied()
				end()
				expect(copy.innerHTML).toBe(as)
			}
		})

		test('one that is met with the mark on it is like any other: with one label, and none once its file is here', async () => {
			const { root, as } = withMark()
			const [missing, found] = [root.cloneNode(true) as HTMLElement, root.cloneNode(true) as HTMLElement]
			process(missing, { sourcePath: 'Day.md' })
			expect(said(missing)).toEqual([WORDS])
			missing.querySelector('.internal-embed')!.replaceChildren('“one.png” could not be found.')
			await soon()
			expect(said(missing)).toEqual([WORDS])
			here = ['one.png']
			process(found, { sourcePath: 'Day.md' })
			expect(found.innerHTML).toBe(as)
			vaultEvents.create()
			await looked()
			expect(marked(missing)).toEqual([])
		})
	})

	test('embeds whose elements are gone are let go, also while sync never runs', () => {
		const Real = WeakRef
		let isGone = false
		let asks = 0
		globalThis.WeakRef = class {
			constructor(readonly el: object) {}
			deref() {
				asks++
				return isGone ? undefined : this.el
			}
		} as never
		try {
			engine = null
			load()
			for (let i = 0; i < 10; i++) process(drawn(...Array.from({ length: 100 }, (_, n) => `${i}-${n}.png`)), { sourcePath: 'Day.md' })
			// (Nothing is asked for so few.)
			expect(asks).toBe(0)
			isGone = true
			process(drawn('one.png'), { sourcePath: 'Day.md' })
			expect(asks).toBe(1001)
			process(drawn('two.png', 'three.png'), { sourcePath: 'Day.md' })
			asks = 0
			// Two are left to look at, and none after that.
			for (const left of [2, 0]) {
				engine = engine ? null : {}
				changed()
				expect(asks).toBe(left)
				asks = 0
			}
		} finally {
			globalThis.WeakRef = Real
		}
	})

	test('a file that goes in a vault that doesn’t sync starts nothing', () => {
		engine = null
		const timeout = spyOn(window, 'setTimeout')
		vaultEvents.delete()
		expect(timeout).not.toHaveBeenCalled()
		engine = {}
		vaultEvents.delete()
		expect(timeout).toHaveBeenCalledTimes(1)
		timeout.mockRestore()
	})

	test('a note in a window of its own is watched by that window', () => {
		const other = new Window()
		const watch = spyOn(other.MutationObserver.prototype, 'observe')
		const root = other.document.createElement('div') as unknown as HTMLElement
		root.innerHTML = '<span class="internal-embed" src="one.png"></span>'
		process(root, { sourcePath: 'Day.md' })
		expect(marked(root)).toEqual(['one.png'])
		expect(watch).toHaveBeenCalledTimes(1)
	})

	test('a screen reader is told the words alone', () => {
		const { el } = withMark()
		expect(el.getAttribute('role')).toBe('img')
		expect(el.querySelector(`#${el.getAttribute('aria-labelledby')}`)!.textContent).toBe(WORDS)
	})

	test('an error in it is reported and doesn’t reach Obsidian', () => {
		const error = spyOn(console, 'error').mockImplementation(() => {})
		const root = { querySelectorAll: () => { throw new Error('no') } } as unknown as HTMLElement
		expect(() => process(root, { sourcePath: 'Day.md' })).not.toThrow()
		expect(error).toHaveBeenCalledTimes(1)
		error.mockRestore()
	})
})

describe('Live Preview', () => {
	class Embed extends WidgetType {
		constructor(readonly src: string) {
			super()
		}
		eq(other: Embed) {
			return other.src === this.src
		}
		toDOM() {
			return embed(this.src)
		}
	}
	/** Every `![[…]]` drawn, as Obsidian's Live Preview does. */
	const embeds = EditorView.decorations.compute(['doc'], (state) =>
		Decoration.set([...state.doc.toString().matchAll(/!\[\[(.+?)\]\]/g)].map((found) => Decoration.replace({ widget: new Embed(found[1]) }).range(found.index, found.index + found[0].length)))
	)
	const views: InstanceType<typeof EditorView>[] = []
	afterAll(() => {
		for (const view of views) view.destroy()
		// (The one name here that no other test's page has.)
		Reflect.deleteProperty(globalThis, 'Window')
	})
	const editor = (doc: string, more: Extension = []) => {
		const view = new EditorView({ state: EditorState.create({ doc, extensions: [info, embeds, extension, more] }), parent: document.body })
		views.push(view)
		return view
	}

	test('marks what is there as the note opens and what is typed later, from the note’s own folder', async () => {
		here = ['here.png']
		const view = editor('A ![[one.png]] and ![[here.png]]')
		await soon()
		expect(marked(view.contentDOM)).toEqual(['one.png'])
		expect(said(view.contentDOM)).toEqual([WORDS])
		view.dispatch({ changes: { from: 0, insert: '![[two.png]] ' } })
		await soon()
		expect(marked(view.contentDOM)).toEqual(['two.png', 'one.png'])
		expect(asked).toContainEqual(['one.png', 'Journal/Day.md'])
		expect(view.state.doc.toString()).toBe('![[two.png]] A ![[one.png]] and ![[here.png]]')
	})

	test('a click on the words does nothing in the text of an editor, and reaches a callout drawn in one', async () => {
		const got: string[] = []
		const view = editor('A ![[one.png]] and ![[two.png]]', EditorView.domEventHandlers({ click: () => void got.push('click'), auxclick: () => void got.push('auxclick') }))
		await soon()
		const [bare, inCallout] = view.contentDOM.querySelectorAll<HTMLElement>('.internal-embed')
		const callout = document.createElement('div')
		callout.contentEditable = 'false'
		inCallout.replaceWith(callout)
		callout.append(inCallout)
		for (const type of ['click', 'auxclick']) callout.addEventListener(type, () => got.push('callout'))
		const press = (el: HTMLElement, type: string) => el.firstElementChild!.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true }) as unknown as Event)
		for (const type of ['click', 'auxclick']) expect(press(bare, type)).toBe(false)
		expect(got).toEqual([])
		for (const type of ['click', 'auxclick']) press(inCallout, type)
		expect(got.filter((each) => each === 'callout')).toHaveLength(2)
	})

	test('a note that gets another path while it’s open: its embeds are looked for from there', async () => {
		editor('A ![[./one.png]]')
		await soon()
		asked = []
		day = 'Trips/Day.md'
		vaultEvents.rename()
		await looked()
		expect(asked).toEqual([['./one.png', 'Trips/Day.md']])
	})

	test('it looks again as the view scrolls or changes its size, too', async () => {
		const view = editor('A ![[one.png]]')
		await soon()
		const plugin = view.plugin(extension as ViewPlugin<{ update(update: object): void }>)!
		for (const what of ['viewportChanged', 'geometryChanged']) {
			for (const files of [['one.png'], []]) {
				here = files
				plugin.update({ [what]: true, view })
				await soon()
				expect(marked(view.contentDOM)).toEqual(files.length ? [] : ['one.png'])
			}
		}
	})

	test('the editor measures its lines again after the words come or go by themselves', async () => {
		here = ['one.png']
		const view = editor('A ![[one.png]]')
		await soon()
		const measure = spyOn(view, 'requestMeasure')
		for (const [files, event] of [[[], 'delete'], [['one.png'], 'create']] as const) {
			here = [...files]
			vaultEvents[event]()
			await looked()
			expect(marked(view.contentDOM)).toEqual(files.length ? [] : ['one.png'])
			expect(measure).toHaveBeenCalled()
			measure.mockClear()
		}
	})
})

describe('its places outside this folder', () => {
	const read = (path: string) => Bun.file(`${import.meta.dir}/../../../../${path}`).text()

	test('sync registers it', async () => {
		const register = (await read('src/features/sync/index.ts')).match(/\nexport function registerSync\([\s\S]*?\n\}/)![0]
		expect(register).toMatch(/^\tregisterPrivateEmbeds\(plugin, controller\)$/m)
	})

	test('styles.css hides what Obsidian drew in a marked embed, bare text too, and shows the label', async () => {
		const css = (await read('styles.css')).replace(/\r\n/g, '\n')
		const rule = (selector: string) => css.slice(css.indexOf(`\n${selector} {`)).match(/\{([^}]*)\}/)![1]
		expect(rule(`.internal-embed.${MARKED}`)).toContain('font-size: 0;')
		expect(rule(`.internal-embed.${MARKED}`)).toContain('cursor: default;')
		// (One frame, the label's.)
		for (const none of ['padding: 0;', 'background: none;', 'border: none;']) expect(rule(`.internal-embed.${MARKED}`)).toContain(none)
		expect(rule(`.internal-embed.${MARKED} > :not(.oxidian-embed-private-label)`)).toContain('display: none;')
		expect(rule('.oxidian-embed-private-label')).toMatch(/font-size: var\(/)
	})
})
