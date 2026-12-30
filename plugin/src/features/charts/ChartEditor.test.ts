/*
	──────────────────────────────
	   The chart editor's series colours, rendered
	──────────────────────────────
	Mounts the real ChartEditor on happy-dom (compiled for the browser, as `sync/sharing/sharing-view.test.ts`
	does) with an Obsidian menu that keeps its item's element, so what a series' colour button opens can be
	read: the colour tabs where the place holding the chart keeps them, the chart's own swatches where it doesn't.
*/

import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { workHeld } from '../../shared/held-work'
import { Window } from 'happy-dom'
import { compile, compileModule } from 'svelte/compiler'
import type { ColorHost } from '../../shared/color-tabs'
import { fakeColorHost } from '../../shared/color-tabs-fixture'
import type { ChartDefinition } from './definition'

// ── Svelte for the browser ──

const svelteDir = require.resolve('svelte/package.json').replace(/[\\/]package\.json$/, '').replace(/\\/g, '/')
const exportsMap = (await Bun.file(`${svelteDir}/package.json`).json()).exports as Record<string, string | Record<string, string>>
/** A `svelte/...` import, pointed at its browser file. */
function clientPath(spec: string): string | null {
	const key = spec === 'svelte' ? '.' : `./${spec.slice('svelte/'.length)}`
	const entry = exportsMap[key]
	const file = typeof entry === 'string' ? entry : entry && (entry.browser ?? entry.default)
	return file ? `${svelteDir}/${file.replace(/^\.\//, '')}` : null
}
/** Every `svelte/...` import in compiled code, pointed at the browser build. */
const pointAtClient = (code: string) =>
	code.replace(/(from\s+|import\s+)(['"])(svelte(?:\/[\w/-]+)?)\2/g, (all, lead: string, q: string, spec: string) => {
		const path = clientPath(spec)
		return path ? `${lead}${q}${path}${q}` : all
	})

Bun.plugin({
	name: 'svelte-for-the-browser',
	setup(build) {
		const ts = new Bun.Transpiler({ loader: 'ts' })
		build.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
			const js = ts.transformSync(await Bun.file(path).text())
			const out = compileModule(js, { filename: path, generate: 'client' })
			return { contents: pointAtClient(out.js.code), loader: 'js' }
		})
		build.onLoad({ filter: /\.svelte$/ }, async ({ path }) => {
			const out = compile(await Bun.file(path).text(), { filename: path, generate: 'client', css: 'injected' })
			return { contents: pointAtClient(out.js.code), loader: 'ts' }
		})
	}
})

// ── Obsidian's Menu, keeping its item's element (the picker draws its picture there) ──

/** Every menu made, in order. */
const menus: MenuStandIn[] = []

/** An Obsidian menu with one item's element, shown nowhere. */
class MenuStandIn {
	dom: HTMLElement[] = []
	constructor() {
		menus.push(this)
	}
	addItem(build: (item: unknown) => void) {
		const dom = document.createElement('div')
		const item = { dom, setTitle: () => item }
		build(item)
		this.dom.push(dom)
		return this
	}
	register() {}
	onHide() {}
	showAtPosition() {}
}
// (Bun shares module stand-ins between test files: every other name keeps the value it had.)
const standIns = { ...(await import('obsidian')) }
mock.module('obsidian', () => ({ ...standIns, Menu: MenuStandIn, setIcon: () => {} }))

// ── The page ──

const window = new Window({ url: 'https://vault.test/' })
const g = globalThis as Record<string, unknown>
const saved: Record<string, unknown> = {}
const page = window as unknown as Record<string, unknown>
const names = [...Object.getOwnPropertyNames(page)].filter((n) => /^[A-Z]/.test(n) && typeof page[n] === 'function')
for (const name of [...names, 'window', 'document', 'navigator', 'customElements', 'getComputedStyle', 'CSS']) {
	if (name in saved || (g[name] !== undefined && /^[A-Z]/.test(name) && !/^(HTML|SVG|Element|Node|Text|Comment|Document|ShadowRoot|MouseEvent|KeyboardEvent|MutationObserver|CustomElementRegistry)/.test(name))) continue
	saved[name] = g[name]
	g[name] = page[name]
}
g.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 0)
// (Obsidian's: the document of the window with the focus, where a picker menu finds its opener.)
saved.activeDocument = g.activeDocument
g.activeDocument = window.document

let mount: (component: unknown, options: { target: Element; props: Record<string, unknown> }) => unknown
let unmount: (component: unknown) => unknown
let flush: () => void
let ChartEditor: unknown
/** The editors mounted, unmounted after: a mounted root stays in Svelte's event delegation, which a later
 * test file's components (sharing the client runtime) would otherwise reach once this page is gone. */
const mounted: unknown[] = []

beforeAll(async () => {
	const svelte = await import(clientPath('svelte')!)
	mount = svelte.mount
	unmount = svelte.unmount
	flush = svelte.flushSync
	ChartEditor = (await import('./ChartEditor.svelte')).default
})

afterAll(() => {
	for (const component of mounted) unmount(component)
	for (const [name, value] of Object.entries(saved)) g[name] = value
})

/** A line chart of typed rows with one series, red at 40%. */
const chart: ChartDefinition = { type: 'line', data: { rows: [['Month', 'Cost'], ['Jan', 1]] }, series: [{ column: 1, color: 'red/40' }] }

/** The editor on `chart`, with the colour tabs' host when given. */
function editor(colors?: ColorHost): HTMLElement {
	const target = document.createElement('div')
	document.body.append(target)
	mounted.push(mount(ChartEditor, { target, props: { definition: chart, onChange: () => {}, columns: ['A: Month', 'B: Cost'], colors } }))
	flush()
	return target
}

describe('a series’ colour in the chart editor', () => {
	// Mutant killed: the editor ignoring the colour host it is given (the chart's own swatches only).
	test('where the colour tabs are kept, a button opens the same tabbed picker as a spreadsheet’s colours', () => {
		const target = editor(fakeColorHost({ tab: 'vibrant' }).host)
		expect(target.querySelector('.oxidian-chart-swatch')).toBeNull()
		const button = target.querySelector<HTMLElement>('.oxidian-chart-color-button')!
		expect(button.getAttribute('aria-label')).toBe('Colour of series 1')
		button.click()
		const picture = menus.at(-1)!.dom[0]
		expect([...picture.querySelectorAll('[role="tab"]')].map((tab) => tab.getAttribute('aria-label'))).toEqual(['Vibrant', 'Faded', 'My Palette'])
		expect(picture.querySelector('[aria-label="Automatic"]')).not.toBeNull()
	})

	test('without them (a drawing’s chart, for now), the chart’s own colours as swatches, as before', () => {
		const target = editor()
		expect(target.querySelector('.oxidian-chart-color-button')).toBeNull()
		expect(target.querySelectorAll('.oxidian-chart-swatch').length).toBeGreaterThan(0)
	})
})

describe('what is held until Done', () => {
	test('typed rows that were set aside for other data; not a chart that is only shown in the editor', () => {
		const target = editor()
		expect(workHeld()).not.toContain('typed rows of a chart, set aside')
		const kinds = [...target.querySelectorAll<HTMLSelectElement>('select')].find((select) => [...select.options].some((option) => option.value === 'rows'))!
		kinds.value = [...kinds.options].map((option) => option.value).find((value) => value !== 'rows')!
		kinds.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('change', { bubbles: true }))
		flush()
		expect(workHeld()).toContain('typed rows of a chart, set aside')
		unmount(mounted.pop())
		flush()
		expect(workHeld()).not.toContain('typed rows of a chart, set aside')
	})

	test('a chart of a spreadsheet, for as long as its panel is there, whatever tab is in front', async () => {
		const ChartPanel = (await import('../sheets/ChartPanel.svelte')).default
		const target = document.createElement('div')
		target.style.display = 'none'
		document.body.append(target)
		const charts = { editing: { chart: 'c1', draft: chart, name: 'Costs' }, session: { spreadsheet: { charts: [] }, path: 'Budget.md', host: {} }, nameProblem: () => null }
		const panel = mount(ChartPanel, { target, props: { charts } })
		flush()
		expect(workHeld()).toContain('a chart of a spreadsheet')
		unmount(panel)
		flush()
		expect(workHeld()).not.toContain('a chart of a spreadsheet')
	})
})
