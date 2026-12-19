import { afterEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import type OxidianPlugin from '../../main'
import { AddedClasses } from './added-classes'
import { baseCssClasses, cssClassesOf, type BaseQuery } from './classes'
import { registerBasesCssClasses } from '.'

/*
	The stand-ins below copy the shape of Obsidian 1.15.1's Bases internals (read in its bundle): the core plugin
	hands out view factories from a class method; a query controller's class method `update()` picks the view and
	asks for its factory when the view type changes; the controller's element holds the toolbar and `.bases-view`.
*/

/** A base as Obsidian parses it: top-level keys it doesn't know in `unrecognizedData`, a view's in its `data`. */
function query(written: { top?: Record<string, unknown>; views: { name: string; type: string; [key: string]: unknown }[] }): BaseQuery & { views: { name: string; type: string }[] } {
	const views = written.views.map(({ name, type, ...data }) => ({ name, type, getAll: () => data }))
	return { unrecognizedData: written.top ?? {}, views, getViewConfig: (name: string) => views.find((view) => view.name === name) ?? null }
}

/** The Bases core plugin's instance: `getViewFactory` on its class, as Obsidian's is. */
class BasesPluginStandIn {
	created: string[] = []
	getViewFactory(type: string) {
		if (type === 'unknown') return null
		return (_controller: unknown, el: HTMLElement) => {
			this.created.push(type)
			el.replaceChildren()
			const item = el.ownerDocument.createElement('div')
			item.className = `bases-${type}-item`
			el.append(item)
			return { type }
		}
	}
}

/** Obsidian's query controller: `update()` on its class, the view created through the plugin's factory. */
class ControllerStandIn {
	query: ReturnType<typeof query> | null = null
	viewName = ''
	viewType = ''
	readonly viewContainerEl: HTMLElement
	constructor(
		readonly bases: BasesPluginStandIn,
		readonly root: HTMLElement
	) {
		root.append(Object.assign(root.ownerDocument.createElement('div'), { className: 'bases-header' }))
		this.viewContainerEl = Object.assign(root.ownerDocument.createElement('div'), { className: 'bases-view' })
		root.append(this.viewContainerEl)
	}
	/** As Obsidian's: a base re-read from its file (or changed in the toolbar). */
	setQuery(next: ReturnType<typeof query>) {
		this.query = next
		this.update()
	}
	selectView(name: string) {
		this.viewName = name
		this.update()
	}
	update() {
		const view = this.query?.views.find((v) => v.name === this.viewName) ?? this.query?.views[0]
		if (!view) return
		this.viewName = view.name
		if (view.type !== this.viewType) {
			this.bases.getViewFactory(view.type)?.(this, this.viewContainerEl)
			this.viewType = view.type
		}
		this.viewContainerEl.dataset.viewName = this.viewName
	}
}

/** Obsidian's `update()`, before any test wraps it. */
const obsidianUpdate = ControllerStandIn.prototype.update
/** Every test's unload, run after it, so no test's wrapper is still live on the shared class in the next. */
const unloadAfterTest: (() => void)[] = []
afterEach(() => unloadAfterTest.splice(0).forEach((unload) => unload()))

/** A page, the Bases plugin, and Oxidian (with only what the feature touches) around them. */
function setup({ enabled = true } = {}) {
	const doc = new Window().document as unknown as Document
	const bases = new BasesPluginStandIn()
	const leaves: { view: unknown }[] = []
	const unloaders: (() => void)[] = []
	const settingsListeners = new Set<() => void>()
	const layoutChange: (() => void)[] = []
	let layoutReady = () => {}
	const settings = {
		data: { integrations: { basesCssClasses: enabled } },
		onChange: (listener: () => void) => {
			settingsListeners.add(listener)
			return () => settingsListeners.delete(listener)
		}
	}
	const plugin = {
		app: {
			internalPlugins: { getEnabledPluginById: (id: string) => (id === 'bases' ? bases : null) },
			workspace: {
				onLayoutReady: (callback: () => void) => (layoutReady = callback),
				getLeavesOfType: (type: string) => (type === 'bases' ? leaves : []),
				on: (name: string, callback: () => void) => {
					if (name === 'layout-change') layoutChange.push(callback)
					return { name }
				}
			}
		},
		settings,
		register: (callback: () => void) => unloaders.push(callback),
		registerEvent: () => {}
	} as unknown as OxidianPlugin
	unloadAfterTest.push(() => unloaders.splice(0).forEach((callback) => callback()))

	/** A `.base` tab: the leaf's `.view-content` is the controller's element. */
	const openTab = (base: ReturnType<typeof query>) => {
		const content = Object.assign(doc.createElement('div'), { className: 'view-content' })
		const leaf = Object.assign(doc.createElement('div'), { className: 'workspace-leaf-content' })
		leaf.dataset.type = 'bases'
		leaf.append(content)
		doc.body.append(leaf)
		const controller = new ControllerStandIn(bases, content)
		leaves.push({ view: { controller } })
		controller.setQuery(base)
		return { controller, content, leaf }
	}

	/** `![[x.base]]`: the embed's element gets Obsidian's `bases-embed` class and is the controller's element. */
	const embed = (base: ReturnType<typeof query>) => {
		const el = Object.assign(doc.createElement('div'), { className: 'bases-embed interactive-child' })
		doc.body.append(el)
		const controller = new ControllerStandIn(bases, el)
		controller.setQuery(base)
		return { controller, el }
	}

	return {
		doc,
		bases,
		settings,
		openTab,
		embed,
		register: () => registerBasesCssClasses(plugin),
		layoutReady: () => layoutReady(),
		layoutChanged: () => layoutChange.forEach((callback) => callback()),
		settingsChanged: () => settingsListeners.forEach((listener) => listener()),
		unload: () => unloaders.splice(0).forEach((callback) => callback())
	}
}

const animeWall = () =>
	query({
		top: { cssclasses: ['anime-wall'] },
		views: [
			{ name: 'Wall', type: 'cards', cssclasses: 'wall-cards', image: 'note.Picture' },
			{ name: 'Table', type: 'table' }
		]
	})

describe('the classes a base asks for', () => {
	test('a list, or a single string, read as Obsidian reads a note\'s cssclasses', () => {
		expect(cssClassesOf({ cssclasses: ['anime-wall', ' padded ', '', 'two words', 3, null] })).toEqual(['anime-wall', 'padded'])
		expect(cssClassesOf({ cssclasses: 'anime-wall' })).toEqual(['anime-wall'])
		expect(cssClassesOf({ CssClasses: ['any-case'] })).toEqual(['any-case'])
	})

	test('nothing when there is no cssclasses key, or it holds something else', () => {
		expect(cssClassesOf({ cssclass: ['old-name'] })).toEqual([])
		expect(cssClassesOf({ cssclasses: { not: 'a list' } })).toEqual([])
		expect(cssClassesOf(null)).toEqual([])
		expect(cssClassesOf(['cssclasses'])).toEqual([])
	})

	test("the base's own classes, then the view on screen's, each once", () => {
		const base = query({ top: { cssclasses: ['a', 'b'] }, views: [{ name: 'One', type: 'cards', cssclasses: ['b', 'c'] }, { name: 'Two', type: 'table' }] })
		expect(baseCssClasses(base, 'One')).toEqual(['a', 'b', 'c'])
		expect(baseCssClasses(base, 'Two')).toEqual(['a', 'b'])
		expect(baseCssClasses(base, 'Missing')).toEqual(['a', 'b'])
		expect(baseCssClasses(null, 'One')).toEqual([])
	})
})

describe('classes added to an element', () => {
	test('a class the element already had is never taken away', () => {
		const el = new Window().document.createElement('div') as unknown as HTMLElement
		el.className = 'bases-embed mine'
		const added = new AddedClasses()

		added.set(el, ['mine', 'new'])
		added.set(el, ['other'])
		expect([...el.classList]).toEqual(['bases-embed', 'mine', 'other'])

		added.clear()
		expect([...el.classList]).toEqual(['bases-embed', 'mine'])
	})

	test('after clearing, a class put back by someone else is theirs', () => {
		const el = new Window().document.createElement('div') as unknown as HTMLElement
		const added = new AddedClasses()
		added.set(el, ['x'])
		added.clear()
		el.classList.add('x')
		added.set(el, ['x'])
		added.set(el, [])
		expect(el.classList.contains('x')).toBe(true)
	})
})

describe('bases on screen', () => {
	test("a .base tab gets its classes on .view-content, where a snippet's `.anime-wall .bases-cards-item` reaches the cards", () => {
		const page = setup()
		page.register()
		const { content, leaf } = page.openTab(animeWall())

		expect([...content.classList]).toEqual(['view-content', 'anime-wall', 'wall-cards'])
		expect(leaf.querySelectorAll('.anime-wall .bases-cards-item').length).toBe(1)
		expect(leaf.querySelectorAll('.wall-cards .bases-cards-item').length).toBe(1)
	})

	test('an embed gets them on its .bases-embed element, keeping Obsidian\'s own classes', () => {
		const page = setup()
		page.register()
		const { el } = page.embed(animeWall())
		expect([...el.classList]).toEqual(['bases-embed', 'interactive-child', 'anime-wall', 'wall-cards'])
	})

	test("switching views swaps the view's own classes and keeps the base's", () => {
		const page = setup()
		page.register()
		const { controller, content } = page.openTab(animeWall())

		controller.selectView('Table')
		expect([...content.classList]).toEqual(['view-content', 'anime-wall'])
		controller.selectView('Wall')
		expect([...content.classList]).toEqual(['view-content', 'anime-wall', 'wall-cards'])
	})

	test('an edited base (re-read from its file or changed in the toolbar) shows its new classes', () => {
		const page = setup()
		page.register()
		const { controller, content } = page.openTab(animeWall())

		controller.setQuery(query({ top: { cssclasses: 'renamed' }, views: [{ name: 'Wall', type: 'cards' }] }))
		expect([...content.classList]).toEqual(['view-content', 'renamed'])
		controller.setQuery(query({ views: [{ name: 'Wall', type: 'cards' }] }))
		expect([...content.classList]).toEqual(['view-content'])
	})

	test('a tab already open before Oxidian started gets its classes once the layout is ready, and follows changes after', () => {
		const page = setup()
		const { controller, content } = page.openTab(animeWall())
		page.register()
		expect([...content.classList]).toEqual(['view-content'])

		page.layoutReady()
		expect([...content.classList]).toEqual(['view-content', 'anime-wall', 'wall-cards'])
		controller.selectView('Table')
		expect([...content.classList]).toEqual(['view-content', 'anime-wall'])
	})

	test('turning the setting off takes the classes away, and on puts them back', () => {
		const page = setup()
		page.register()
		const { content } = page.openTab(animeWall())
		const { el } = page.embed(animeWall())

		page.settings.data.integrations.basesCssClasses = false
		page.settingsChanged()
		expect([...content.classList]).toEqual(['view-content'])
		expect([...el.classList]).toEqual(['bases-embed', 'interactive-child'])

		page.settings.data.integrations.basesCssClasses = true
		page.settingsChanged()
		expect([...content.classList]).toEqual(['view-content', 'anime-wall', 'wall-cards'])
		expect([...el.classList]).toEqual(['bases-embed', 'interactive-child', 'anime-wall', 'wall-cards'])
	})

	test("unloading takes every class away and puts Obsidian's own methods back", () => {
		const page = setup()
		page.register()
		const { controller, content } = page.openTab(animeWall())
		const { el } = page.embed(animeWall())

		page.unload()
		expect([...content.classList]).toEqual(['view-content'])
		expect([...el.classList]).toEqual(['bases-embed', 'interactive-child'])
		expect(Object.hasOwn(page.bases, 'getViewFactory')).toBe(false)
		expect(ControllerStandIn.prototype.update).toBe(obsidianUpdate)

		// After unloading, changes no longer bring classes back.
		controller.selectView('Table')
		controller.selectView('Wall')
		expect([...content.classList]).toEqual(['view-content'])
	})

	test('a base that throws while its classes are read still draws its view', () => {
		const page = setup()
		page.register()
		const broken = animeWall()
		Object.defineProperty(broken, 'unrecognizedData', {
			get() {
				throw new Error('changed internals')
			}
		})
		const errors: unknown[] = []
		const consoleError = console.error
		console.error = (...args: unknown[]) => errors.push(args)
		try {
			const { content } = page.openTab(broken)
			expect(content.querySelectorAll('.bases-cards-item').length).toBe(1)
		} finally {
			console.error = consoleError
		}
		expect(errors.length).toBe(1)
	})
})
