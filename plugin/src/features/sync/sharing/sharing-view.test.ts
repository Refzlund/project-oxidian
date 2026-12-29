/*
	──────────────────────────────
	   The Sharing view, rendered
	──────────────────────────────
	Mounts the real SharingView on happy-dom with a stand-in for Obsidian's Menu that records what each click
	offers, so the row controls are graded as the person meets them: a menu per control, never a switch that changes
	a setting on a click, and one tooltip per element.

	→ GOTCHA: Bun resolves `svelte` to its server build (no `mount`), and another test file may have loaded the view's
	  model uncompiled before. So both are compiled into a folder of their own (`compileSvelte`).
*/

import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { SyncError, type SharingTree } from '@oxidian/protocol'
import type { DeviceMode } from '@oxidian/sync-client'
import type { SharingPorts } from './model.svelte'
import { Sayings } from './sayings'
import { obsidianStandIns as standIns } from '../../../testing/obsidian-stand-ins'
import { compileSvelte, type CompiledSvelte } from '../../../testing/rune-modules'
import { AGENT_MADE, unclearText } from '../held'
import { ABOUT_COPIES, ABOUT_PRIVATE, notMarkedText, whyNotMarked } from './wording'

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
mock.module('obsidian', () => ({ ...standIns, Menu: RecordingMenu }))
afterAll(() => {
	mock.module('obsidian', () => standIns)
})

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
saved.requestAnimationFrame = g.requestAnimationFrame
g.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 0)

afterAll(() => {
	for (const [name, value] of Object.entries(saved)) {
		if (value === undefined) delete g[name]
		else g[name] = value
	}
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
		{ path: 'Hers.md', fileId: 'f4', owner: 'basia', level: 'edit' },
		{ path: 'Twice.md', fileId: 'f6', owner: ME, level: 'edit', mine: { access: [{ person: 'basia', level: 'hidden', pending: false, held: false, loosenAt: null }], settings: [], rules: [], property: true, unreadable: 'says-private' } },
		{ path: 'Stays.md', fileId: 'f7', owner: ME, level: 'edit', mine: { access: [{ person: 'basia', level: 'hidden', pending: false, held: false, loosenAt: null }], settings: [], rules: [], property: false, unreadable: 'as-it-was' } }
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
	progress: () => () => {},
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
let compiled: CompiledSvelte

beforeAll(async () => {
	compiled = await compileSvelte(import.meta.dir, { components: ['SharingView'], runes: ['model'] })
	const { SharingModel } = await compiled.load<typeof import('./model.svelte')>('model')
	flush = compiled.flush
	model = new SharingModel(ports)
	await model.load()
	target = window.document.createElement('div') as unknown as HTMLElement
	window.document.body.appendChild(target as never)
	compiled.mount('SharingView', target, { model })
})
afterAll(() => compiled.remove())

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

	test("a note that is Private though its properties can't be read says so, and its choices are off", async () => {
		click(row('Twice.md').querySelector('.oxidian-sharing-pill'))
		expect(titles(lastMenu())).toEqual(["Private: its properties can't be read. Put them right to change this. (off)", 'Shared (off)', '✓ Private (off)'])
		lastMenu()[1].click()
		await Bun.sleep(10)
		expect(calls).toEqual([])
		const words = target.querySelector('.oxidian-sharing-details')!.textContent!.replace(/\s+/g, ' ')
		expect(words).toContain("Private: its properties can't be read")
		expect(words).toContain("a line in its properties says Private, and the properties can't be read")
		expect(words).not.toContain('Shared')
	})

	test("a note that stays closed as its properties can't be read says so, and can be made Private", async () => {
		click(row('Stays.md').querySelector('.oxidian-sharing-pill'))
		expect(titles(lastMenu())).toEqual(["Its properties can't be read, so others don't get it yet. (off)", 'Shared (off)', 'Private'])
		const words = target.querySelector('.oxidian-sharing-details')!.textContent!.replace(/\s+/g, ' ')
		expect(words).toContain("Its properties can't be read, so others don't get it yet. Open the note")
		expect(words).toContain('or the second --- is missing')
		expect(words).toContain('To keep it from them, choose Private first.')
		lastMenu()[2].click()
		await Bun.sleep(10)
		expect(calls.splice(0)).toEqual(['mark file f7 hidden'])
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

describe('making something Private', () => {
	/** What the reader was told, in order: `!` what stays until they have seen it, or it's another. */
	const told: string[] = []
	/** What is on the screen, as notices are: until it's taken away. */
	const standing = new Set<string>()
	const sayings = new Sayings((text, stays) => {
		told.push(`${stays ? '! ' : ''}${text}`)
		if (stays) standing.add(text)
		return { hide: () => void standing.delete(text) }
	})
	beforeEach(() => standing.clear())
	const { setMark, load, progress } = ports
	/** The answers the server owes, each to be given or refused. */
	let answer: { give(): void; refuse(why: string): void }
	beforeAll(() => {
		ports.setMark = (_, target) => new Promise((done, failed) => (answer = { give: () => (marked.add(target), done()), refuse: (why) => failed(new Error(why)) }))
		ports.progress = (path, text) => sayings.about(path, text)
		ports.load = async () => ({
			...(await load()),
			tree: {
				...tree,
				settings: [...tree.settings, ...(marked.has('Trips') ? [{ kind: 'folder', target: 'Trips', level: 'hidden' }] : [])],
				entries: [
					...tree.entries.map((e) => (marked.has(e.fileId) ? { ...e, mine: { ...e.mine, settings: [{ kind: 'file', target: e.fileId, level: 'hidden' }], access: [{ person: 'basia', level: 'hidden' }] } } : e)),
					{ path: 'Trips/Plan.md', fileId: 'f5', owner: ME, level: 'edit', mine: { access: [{ person: 'basia', level: marked.has('Trips') ? 'hidden' : 'edit' }], settings: [], rules: [], property: false } }
				]
			} as unknown as SharingTree
		})
	})
	afterAll(() => void Object.assign(ports, { setMark, load, progress }))
	const marked = new Set<string>()
	const label = (name: string) => row(name).querySelector('.oxidian-sharing-pill')?.textContent
	const choosePrivate = async (name: string) => {
		marked.clear()
		await model.load()
		flush()
		told.length = 0
		click(row(name).querySelector('.oxidian-sharing-pill'))
		lastMenu()[1].click()
		await settled()
	}
	const settled = async () => {
		await Bun.sleep(10)
		flush()
	}

	for (const name of ['Trips', 'Open.md'])
		test(`${name} is said not to be Private yet until the server answers, and shown as Private only then`, async () => {
			await choosePrivate(name)
			expect([label(name), row(name).getAttribute('aria-busy')]).toEqual(['Not Private yet…', 'true'])
			expect(told).toEqual([`! Making ${name} Private… It isn’t Private yet: others see it as before until the server has finished.`])
			answer.give()
			await settled()
			expect([label(name), row(name).getAttribute('aria-busy')]).toEqual(['Private', 'false'])
			expect(told.slice(1)).toEqual([`${name} is Private now.`])
		})

	test('when it fails, it is said plainly that it is not Private, and stays shown as Shared', async () => {
		for (const name of ['Trips', 'Open.md']) {
			await choosePrivate(name)
			answer.refuse('the server took too long')
			await settled()
			expect(label(name)).toBe('Shared')
			expect(told.slice(1)).toEqual([`! ${name} is NOT Private: making it Private didn’t work (the server took too long). Others see it as before. Please try again.`])
		}
	})

	test('when only the answer got lost, the server is asked, and what it says holds', async () => {
		await choosePrivate('Trips')
		marked.add('Trips')
		answer.refuse('the connection was lost')
		await settled()
		expect(label('Trips')).toBe('Private')
		expect(told.slice(1)).toEqual(['Trips is Private now.'])
	})

	test('when the server can’t be asked either, it isn’t shown as Private, nor said to be or not to be', async () => {
		await choosePrivate('Trips')
		const asked = ports.load
		ports.load = async () => Promise.reject(new Error('no connection'))
		marked.add('Trips')
		answer.refuse('no connection')
		await settled()
		ports.load = asked
		expect(label('Trips')).toBe('Shared')
		expect(told.slice(1)).toEqual(['! Nobody can say yet whether Trips is Private: it didn’t work or wasn’t confirmed (no connection). Take it that others see it as before, until the Sharing view shows it as Private.'])
	})

	/** Has the server answer with another tree from now on; what it gives back ends that. */
	const showing = (change: (tree: SharingTree) => Partial<SharingTree>) => {
		const asked = ports.load
		ports.load = async () => {
			const answer = await asked()
			return { ...answer, tree: { ...answer.tree, ...change(answer.tree) } }
		}
		return () => void (ports.load = asked)
	}
	/** One file as the server has it, its reader's part changed. */
	const withMine = (tree: SharingTree, path: string, mine: object) => tree.entries.map((e) => (e.path === path ? ({ ...e, mine: { ...e.mine, ...mine } } as typeof e) : e))
	const panel = () => target.querySelector('aside')!.textContent!.replace(/\s+/g, ' ')

	test('a row goes by who gets it, and can be marked once more', async () => {
		await choosePrivate('Trips')
		const mark = { kind: 'folder' as const, target: 'Trips', level: 'hidden' as const }
		const done = showing((tree) => ({ settings: [...tree.settings, mark], entries: withMine(tree, 'Trips/Plan.md', { settings: [mark] }) }))
		answer.refuse('the request failed')
		await settled()
		done()
		expect(told.slice(1)).toEqual([expect.stringContaining('Trips is NOT Private')])

		// The list, the panel beside it and the menu say the same as the notice.
		expect([label('Trips'), row('Trips').querySelector('.oxidian-sharing-pill')!.className]).toEqual(['Shared', expect.not.stringContaining('is-private')])
		expect(panel()).toContain('Shared · 1 shared Others get files of yours in it. Choose Private once more.')
		expect(panel()).not.toMatch(/Private ·|is private/)
		model.reveal('Trips/Plan.md')
		flush()
		expect(panel()).toContain('Others get it. Choose Private once more for folder Trips.')
		expect(panel()).not.toMatch(/from folder|is Private/)

		click(row('Trips').querySelector('.oxidian-sharing-pill'))
		expect(titles(lastMenu())).toEqual(['Shared', 'Private'])
		lastMenu()[1].click()
		await settled()
		expect(label('Trips')).toBe('Not Private yet…')
		answer.give()
		await settled()
		expect(told.at(-1)).toBe('Trips is Private now.')
	})

	test('what was said to stay goes once the same thing is Private after all', async () => {
		await choosePrivate('Trips')
		answer.refuse('the server took too long')
		await settled()
		expect([...standing]).toEqual([expect.stringContaining('Trips is NOT Private')])
		click(row('Trips').querySelector('.oxidian-sharing-pill'))
		lastMenu()[1].click()
		await settled()
		expect([...standing]).toEqual([expect.stringContaining('isn’t Private yet')])
		answer.give()
		await settled()
		expect(label('Trips')).toBe('Private')
		expect([...standing]).toEqual([])
	})

	for (const [who, mine] of [
		['somebody alone in the vault', { access: [] }],
		['somebody whose rule keeps it from everyone', { access: [{ person: 'basia', level: 'hidden' }], rules: ['r1'] }]
	] as const)
		test(`to ${who}, only what the server tells of is said`, async () => {
			for (const [name, path, them] of [['Trips', 'Trips/Plan.md', 'your files there'], ['Open.md', 'Open.md', 'it']]) {
				await choosePrivate(name)
				const done = showing((tree) => ({ entries: withMine(tree, path, mine) }))
				answer.refuse('the request failed')
				await settled()
				done()
				expect(told.slice(1)).toEqual([
					`! ${name} is NOT marked Private: it didn’t work (the request failed). Other people don’t get ${them} as it is, but anybody you invite may, and so may an AI access of yours that doesn’t get Private files. Please try again.`
				])
			}
		})

	test('one that is gone meanwhile is said to be', async () => {
		await choosePrivate('Open.md')
		const done = showing((tree) => ({ entries: tree.entries.filter((e) => e.path !== 'Open.md') }))
		answer.refuse('the request failed')
		await settled()
		done()
		expect(told.slice(1)).toEqual(['! Open.md isn’t there any more, and making it Private didn’t work (the request failed). Please look in the Sharing view where it is now.'])
	})

	test('why it failed is said in words of its own: nothing tries a mark again by itself', () => {
		const codes = ['network', 'rate-limited', 'server-error', 'bad-request', 'forbidden'] as const
		const whys = codes.map((code) => whyNotMarked(new SyncError(code)))
		expect(whys).toEqual([
			'the server couldn’t be reached',
			'the server is over its request limit, which on Cloudflare’s free plan is about 100,000 a day',
			'the server had a problem',
			'the server couldn’t do it',
			'You are not allowed to do that'
		])
		for (const why of whys) expect(notMarkedText('Trips', why)).not.toMatch(/sync|malformed|\.\)/i)
	})

	test('what is said of what is in a folder goes when the folder is Private, and nothing beside it', () => {
		for (const path of ['Trips/A.md', 'trips/In/B.md', 'Trips 2/C.md']) sayings.about(path, 'it goes on')(`${path} isn’t`, true)
		sayings.about('Trips', 'it goes on')('Trips is', false)
		expect([...standing]).toEqual(['Trips 2/C.md isn’t'])
		sayings.about('Trips 2/C.md', 'it goes on')('it is', false)
		expect([...standing]).toEqual([])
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

describe('files an AI made', () => {
	const { load, release, notice, confirm } = ports
	const told: string[] = []
	const asked: string[] = []
	const waiting = new Set<string>()
	const shared: string[] = []
	let lost = false
	let unreachable = false
	const mine = (fileId: string) => ({ access: [{ person: 'basia', level: 'hidden', pending: null, held: waiting.has(fileId), loosenAt: null }], settings: [], rules: [], property: false, ...(waiting.has(fileId) ? (fileId === 'New.png' ? { waiting: true, unclear: true } : { agentMade: true }) : {}) })
	beforeAll(() => {
		ports.load = async () => {
			if (unreachable) throw new SyncError('network')
			const entries = ['Made.md', 'Table.csv', 'New.png'].map((path) => ({ path, fileId: path, owner: ME, level: 'edit', mine: mine(path) }))
			return { ...(await load()), tree: { ...tree, entries: [...tree.entries, ...entries] } as unknown as SharingTree }
		}
		ports.release = async (id) => {
			shared.push(id)
			waiting.delete(id)
			if (lost) throw new SyncError('network')
		}
		ports.notice = (text) => void told.push(text)
		ports.confirm = async (text) => (asked.push(text), true)
	})
	afterAll(async () => {
		Object.assign(ports, { load, release, notice, confirm })
		await model.load()
	})
	beforeEach(async () => {
		told.length = asked.length = shared.length = 0
		lost = unreachable = false
		for (const path of ['Made.md', 'Table.csv', 'New.png']) waiting.add(path)
		await model.load()
	})
	const panel = () => target.querySelector('aside')!.textContent!.replace(/\s+/g, ' ')
	const share = async (path: string) => {
		model.reveal(path)
		flush()
		click([...target.querySelectorAll('aside button')].find((b) => b.textContent === 'Share as it is now'))
		await Bun.sleep(10)
		flush()
	}

	test('what Private is about stands where nothing is picked, and why such a file waits where it is', async () => {
		model.selected = null
		flush()
		expect(panel()).toContain(ABOUT_PRIVATE)
		expect(panel()).toContain(ABOUT_COPIES)
		model.reveal('Made.md')
		flush()
		expect(panel()).toContain(AGENT_MADE)
		await share('Made.md')
		expect([shared, asked, told]).toEqual([['Made.md'], [], []])
		expect(panel()).not.toContain(AGENT_MADE)
	})

	test('a new picture that no note is known of says so, and nothing of a device that is waited for', async () => {
		model.reveal('New.png')
		flush()
		expect(panel()).toContain(unclearText(1))
		expect(panel()).not.toContain('waiting for the device it was made on')
		await share('New.png')
		expect([shared, asked]).toEqual([['New.png'], ["New.png: It isn't a note, so others get it at once."]])
		expect(panel()).not.toContain(unclearText(1))
	})

	test('one that is no note is asked about first: others get it at once', async () => {
		await share('Table.csv')
		expect(asked).toEqual(["Table.csv: It isn't a note, so others get it at once."])
		expect(shared).toEqual(['Table.csv'])
	})

	test('when the answer gets lost, what the server says of it now is said, or that nobody can say', async () => {
		lost = true
		await share('Made.md')
		expect(told).toEqual([expect.stringContaining("Not held back any more, though the server's answer never said so: Made.md.") as unknown as string])
		waiting.add('Made.md')
		await model.load()
		unreachable = true
		await share('Made.md')
		expect(told[1]).toContain('Nobody can say yet whether this was shared: Made.md')
	})

	test('shared, and the view can not be fetched after it: said, as its row still says that others do not see it', async () => {
		unreachable = true
		await share('Made.md')
		expect(panel()).toContain(AGENT_MADE)
		expect(told).toEqual(['Sharing: Made.md is shared as it is now. Others get it after about 30 seconds.'])
	})
})
