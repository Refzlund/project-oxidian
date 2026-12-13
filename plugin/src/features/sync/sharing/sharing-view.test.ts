/*
	──────────────────────────────
	   The Sharing view, rendered
	──────────────────────────────
	Mounts the real SharingView on happy-dom with a stand-in for Obsidian's Menu that records what each click
	offers, so the row controls are graded as the person meets them: a menu per control, never a switch that changes
	a setting on a click, and one tooltip per element.

	→ GOTCHA: Bun resolves `svelte` to its server build (no `mount`). The plugin below compiles `.svelte` and
	  `.svelte.ts` files for the browser and points their `svelte` imports at the client build.
*/

import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { compile, compileModule } from 'svelte/compiler'
import type { SharingTree } from '@oxidian/protocol'
import type { DeviceMode } from '@oxidian/sync-client'
import type { SharingPorts } from './model.svelte'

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
/** Every `svelte/...` import in compiled code (`import … from '…'` and side-effect `import '…'`), pointed at the browser build. */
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

// ── Obsidian's Menu, recorded ──

interface Item {
	title: string
	checked: boolean | null
	disabled: boolean
	click: () => void
}
/** The items of the menu each click opened, newest last. */
const menus: Item[][] = []
class RecordingMenu {
	items: Item[] = []
	addItem(fn: (item: unknown) => void) {
		const item: Item = { title: '', checked: null, disabled: false, click: () => {} }
		const api = {
			setTitle: (t: string) => ((item.title = t), api),
			setIcon: () => api,
			setChecked: (c: boolean) => ((item.checked = c), api),
			setDisabled: (d: boolean) => ((item.disabled = d), api),
			onClick: (f: () => void) => ((item.click = f), api),
			setSection: () => api
		}
		fn(api)
		this.items.push(item)
		return this
	}
	addSeparator() {
		return this
	}
	showAtMouseEvent() {
		menus.push(this.items)
	}
	showAtPosition() {
		menus.push(this.items)
	}
}
mock.module('obsidian', () => ({ Menu: RecordingMenu, setIcon: () => {} }))

// ── The page ──

const window = new Window({ url: 'https://vault.test/' })
const g = globalThis as Record<string, unknown>
const saved: Record<string, unknown> = {}
// The page's DOM classes and a few functions, as globals (only those Bun doesn't have itself).
const page = window as unknown as Record<string, unknown>
const names = [...Object.getOwnPropertyNames(page)].filter((n) => /^[A-Z]/.test(n) && typeof page[n] === 'function')
for (const name of [...names, 'window', 'document', 'navigator', 'customElements', 'getComputedStyle', 'CSS']) {
	if (name in saved || (g[name] !== undefined && /^[A-Z]/.test(name) && !/^(HTML|SVG|Element|Node|Text|Comment|Document|ShadowRoot|MouseEvent|KeyboardEvent|MutationObserver|CustomElementRegistry)/.test(name))) continue
	saved[name] = g[name]
	g[name] = page[name]
}
g.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 0)

afterAll(() => {
	for (const [name, value] of Object.entries(saved)) g[name] = value
})

// ── A vault: the reader's shared and private notes, a Private folder, and someone else's note ──

const ME = 'me'
const tree: SharingTree = {
	now: 0,
	settings: [{ kind: 'folder', target: 'Locked', level: 'hidden' }],
	entries: [
		{ path: 'Open.md', fileId: 'f1', owner: ME, level: 'edit', mine: { access: [{ person: 'basia', level: 'edit', pending: false, held: false, loosenAt: null }], settings: [], rules: [], property: false } },
		{ path: 'Secret.md', fileId: 'f2', owner: ME, level: 'edit', mine: { access: [{ person: 'basia', level: 'hidden', pending: false, held: false, loosenAt: null }], settings: [{ kind: 'file', target: 'f2', level: 'hidden' }], rules: [], property: false } },
		{ path: 'Locked/Inside.md', fileId: 'f3', owner: ME, level: 'edit', mine: { access: [{ person: 'basia', level: 'hidden', pending: false, held: false, loosenAt: null }], settings: [{ kind: 'folder', target: 'Locked', level: 'hidden' }], rules: [], property: false } },
		{ path: 'Hers.md', fileId: 'f4', owner: 'basia', level: 'edit' }
	]
} as unknown as SharingTree

const calls: string[] = []
const modes = new Map<string, DeviceMode>([['Secret.md', 'demand']])
const ports: SharingPorts = {
	me: ME,
	configDir: '.obsidian',
	load: async () => ({ tree, people: [{ personId: 'basia', name: 'Basia' }, { personId: ME, name: 'Me' }] as never, rules: [] }),
	setMark: async (kind, target, level) => void calls.push(`mark ${kind} ${target} ${level}`),
	removeProperty: async (path) => void calls.push(`unproperty ${path}`),
	confirm: async () => true,
	notice: () => {},
	release: async () => {},
	open: () => {},
	now: () => 0,
	deviceChoice: (path) => ({ mode: modes.get(path) ?? 'keep', from: modes.has(path) ? path : null }),
	chooseDevice: async (path, mode) => {
		calls.push(`device ${path} ${mode}`)
		if (mode) modes.set(path, mode)
		return true
	},
	demandDays: () => 7,
	placeholders: (path) => (path === 'Secret.md' ? 1 : 0),
	download: async (path) => void calls.push(`download ${path}`)
}

let target: HTMLElement
let model: import('./model.svelte').SharingModel
let flush: () => void

beforeAll(async () => {
	const { mount, flushSync } = await import(clientPath('svelte')!)
	const { SharingModel } = await import('./model.svelte')
	const View = (await import('./SharingView.svelte')).default
	flush = flushSync
	model = new SharingModel(ports)
	await model.load()
	target = window.document.createElement('div') as unknown as HTMLElement
	window.document.body.appendChild(target as never)
	mount(View, { target, props: { model } })
	flushSync()
})

const row = (name: string) =>
	[...target.querySelectorAll<HTMLElement>('.oxidian-sharing-row')].find((r) => r.querySelector('.oxidian-sharing-name')?.textContent === name)!
const click = (el: Element | null | undefined) => {
	el!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }) as unknown as Event)
	flush()
}
const lastMenu = () => menus[menus.length - 1]
const titles = (items: Item[]) => items.map((i) => `${i.checked ? '✓ ' : ''}${i.title}${i.disabled ? ' (off)' : ''}`)

describe('row controls', () => {
	test('there are no switches any more', () => {
		expect(target.querySelectorAll('.oxidian-sharing-toggle, [role="switch"]').length).toBe(0)
	})

	test('the Shared label opens a Shared / Private menu, and only the chosen item changes anything', async () => {
		const before = menus.length
		click(row('Open.md').querySelector('.oxidian-sharing-pill'))
		expect(menus.length).toBe(before + 1)
		expect(titles(lastMenu())).toEqual(['✓ Shared', 'Private'])
		expect(calls).toEqual([])
		lastMenu()[1].click()
		await Bun.sleep(10)
		expect(calls).toEqual(['mark file f1 hidden'])
		calls.length = 0
	})

	test('choosing what it already is changes nothing', async () => {
		click(row('Secret.md').querySelector('.oxidian-sharing-pill'))
		expect(titles(lastMenu())).toEqual(['Shared', '✓ Private'])
		lastMenu()[1].click()
		await Bun.sleep(10)
		expect(calls).toEqual([])
	})

	test('a file made Private by its folder says so, and its choices are off', () => {
		click(row('Locked').querySelector('button.oxidian-sharing-chevron'))
		click(row('Inside.md').querySelector('.oxidian-sharing-pill'))
		const items = titles(lastMenu())
		expect(items[0]).toContain('Private, from folder Locked')
		expect(items.slice(1)).toEqual(['Shared (off)', '✓ Private (off)'])
	})

	test("someone else's file has no menu on its label", () => {
		expect(row('Hers.md').querySelector('button.oxidian-sharing-pill')).toBeNull()
	})

	test('the device icon opens the three choices and Download now, and changes nothing by itself', async () => {
		const before = menus.length
		click(row('Secret.md').querySelector('.oxidian-sharing-device'))
		expect(menus.length).toBe(before + 1)
		expect(titles(lastMenu())).toEqual(['Keep on this device', '✓ On demand on this device', "Don't keep on this device", 'Download now'])
		expect(calls).toEqual([])
		lastMenu()[3].click()
		await Bun.sleep(10)
		expect(calls).toEqual(['download Secret.md'])
		calls.length = 0
		click(row('Open.md').querySelector('.oxidian-sharing-device'))
		expect(titles(lastMenu())).toEqual(['✓ Keep on this device', 'On demand on this device', "Don't keep on this device"])
	})

	test('one tooltip per control: no native title next to an Obsidian (aria-label) tooltip', () => {
		const both = [...target.querySelectorAll('[title][aria-label]')]
		expect(both.map((el) => el.outerHTML.slice(0, 80))).toEqual([])
		expect(target.querySelectorAll('.oxidian-sharing-row [title]').length).toBe(0)
	})
})

describe('the filter', () => {
	const files = () =>
		[...target.querySelectorAll('.oxidian-sharing-row')]
			.filter((r) => !r.querySelector('button.oxidian-sharing-chevron'))
			.map((r) => r.querySelector('.oxidian-sharing-name')?.textContent)
	const filterButton = () => target.querySelector('.oxidian-sharing-filter')

	test('a button with a menu of options, nothing shown as filtered at first', () => {
		expect(target.querySelector('.oxidian-sharing-filtering')).toBeNull()
		click(filterButton())
		expect(titles(lastMenu())).toEqual(['✓ Show everything', 'Private', 'Shared', 'Shared with me', 'On this device', 'On demand', 'Not on this device'])
	})

	test('options combine, and the button says what is shown', () => {
		lastMenu()[1].click()
		flush()
		click(filterButton())
		lastMenu()[5].click()
		flush()
		expect(target.querySelector('.oxidian-sharing-filtering')?.textContent).toBe('Private, On demand')
		expect(files()).toEqual(['Secret.md'])
		click(filterButton())
		expect(titles(lastMenu()).filter((t) => t.startsWith('✓'))).toEqual(['✓ Private', '✓ On demand'])
		lastMenu()[0].click()
		flush()
		expect(target.querySelector('.oxidian-sharing-filtering')).toBeNull()
	})
})
