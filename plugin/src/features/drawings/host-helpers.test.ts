import { describe, expect, test } from 'bun:test'
import { loadView, registerViewStore, saveView } from './camera-store'
import { frameEmbedLink, renameSubpath, unsafeFrameName, updateFrameLinks } from './host-helpers'

const fakeApp = () => {
	const store = new Map<string, unknown>()
	const handlers: Record<string, ((...a: unknown[]) => void)[]> = {}
	return {
		store,
		handlers,
		loadLocalStorage: (k: string) => (store.has(k) ? store.get(k) : null),
		saveLocalStorage: (k: string, v: unknown) => (v === null ? store.delete(k) : store.set(k, v)),
		vault: { on: (name: string, fn: (...a: unknown[]) => void) => ((handlers[name] ??= []).push(fn), { name }) }
	}
}

describe('saved views', () => {
	test('round trip', () => {
		const app = fakeApp()
		saveView(app as never, 'A.md', { cx: 1, cy: 2, zoom: 1.5 })
		expect(loadView(app as never, 'A.md')).toEqual({ cx: 1, cy: 2, zoom: 1.5 })
	})

	test('rejects broken values', () => {
		const app = fakeApp()
		for (const bad of [null, 'x', { cx: 1, cy: 2 }, { cx: Number.NaN, cy: 0, zoom: 1 }, { cx: 0, cy: 0, zoom: 0 }, { cx: 0, cy: 0, zoom: -1 }, { cx: '1', cy: 0, zoom: 1 }]) {
			app.store.set('oxidian-drawing-view:A.md', bad)
			expect(loadView(app as never, 'A.md')).toBeNull()
		}
	})

	test('follow renames and go on delete', () => {
		const app = fakeApp()
		registerViewStore({ app, registerEvent: () => {} } as never)
		saveView(app as never, 'A.md', { cx: 1, cy: 2, zoom: 1 })
		saveView(app as never, 'A.md|inline', { cx: 3, cy: 4, zoom: 2 })
		for (const fn of app.handlers.rename) fn({ path: 'B.md' }, 'A.md')
		expect(loadView(app as never, 'A.md')).toBeNull()
		expect(loadView(app as never, 'B.md')).toEqual({ cx: 1, cy: 2, zoom: 1 })
		expect(loadView(app as never, 'B.md|inline')).toEqual({ cx: 3, cy: 4, zoom: 2 })
		for (const fn of app.handlers.delete) fn({ path: 'B.md' })
		expect(loadView(app as never, 'B.md')).toBeNull()
		expect(loadView(app as never, 'B.md|inline')).toBeNull()
	})
})

describe('frame embed links', () => {
	test('follow the vault’s link format', () => {
		const file = { path: 'D/Plan.md', basename: 'Plan' }
		const wiki = { fileManager: { generateMarkdownLink: (f: typeof file, _s: string, sub: string) => `[[${f.basename}${sub}]]` } }
		const md = { fileManager: { generateMarkdownLink: (f: typeof file, _s: string, sub: string) => `[${f.basename}](${encodeURI(f.path)}${sub.replace(/ /g, '%20')})` } }
		expect(frameEmbedLink(wiki as never, file as never, 'Overview')).toBe('![[Plan#Overview]]')
		expect(frameEmbedLink(md as never, file as never, 'Q 1')).toBe('![Plan](D/Plan.md#Q%201)')
	})

	test('names that would break a link are caught', () => {
		for (const bad of ['Q1 | Q2', 'a#b', 'a^b', 'x]]', '[[y']) expect(unsafeFrameName.test(bad)).toBe(true)
		expect(unsafeFrameName.test('Frame 1 (draft)')).toBe(false)
	})
})

describe('renamed frames', () => {
	test('only the frame name in a link changes', () => {
		expect(renameSubpath('![[Plan#Old]]', 'New one')).toBe('![[Plan#New one]]')
		expect(renameSubpath('[[Plan#Old|the plan]]', 'New')).toBe('[[Plan#New|the plan]]')
		expect(renameSubpath('[x](Plan.md#Old%20name)', 'New name')).toBe('[x](Plan.md#New%20name)')
		expect(renameSubpath('![[Plan]]', 'New')).toBe('![[Plan]]')
		// Inside a table the alias pipe is escaped; the escape stays.
		expect(renameSubpath('[[Plan#Old\\|the plan]]', 'New')).toBe('[[Plan#New\\|the plan]]')
		expect(renameSubpath('![[Plan#Old\\|300]]', 'New')).toBe('![[Plan#New\\|300]]')
		// Markdown links get the whole name encoded.
		expect(renameSubpath('[x](Plan.md#Old)', 'Main % 50 (b)')).toBe('[x](Plan.md#Main%20%25%2050%20%28b%29)')
	})

	test('links to the frame in every note follow; others are left alone', async () => {
		const plan = { path: 'D/Plan.md' }
		const other = { path: 'Other.md' }
		const texts: Record<string, string> = {
			'A.md': 'See ![[Plan#Old]] and [[Plan#old|it]] and [[Plan#Elsewhere]] and [[Other#Old]].'
		}
		const at = (text: string, part: string) => ({ start: { offset: text.indexOf(part) }, end: { offset: text.indexOf(part) + part.length } })
		const t = texts['A.md']
		const refs = [
			{ link: 'Plan#Old', original: '![[Plan#Old]]', position: at(t, '![[Plan#Old]]') },
			{ link: 'Plan#old', original: '[[Plan#old|it]]', position: at(t, '[[Plan#old|it]]') },
			{ link: 'Plan#Elsewhere', original: '[[Plan#Elsewhere]]', position: at(t, '[[Plan#Elsewhere]]') },
			{ link: 'Other#Old', original: '[[Other#Old]]', position: at(t, '[[Other#Old]]') }
		]
		const app = {
			vault: {
				getMarkdownFiles: () => [{ path: 'A.md' }] as never[],
				process: async (f: { path: string }, fn: (s: string) => string) => (texts[f.path] = fn(texts[f.path]))
			},
			metadataCache: {
				getFileCache: () => ({ links: refs.slice(1), embeds: refs.slice(0, 1) }),
				getFirstLinkpathDest: (path: string) => (path === 'Plan' ? plan : path === 'Other' ? other : null) as never
			}
		}
		expect(await updateFrameLinks(app, plan, 'Old', 'New')).toBe(2)
		expect(texts['A.md']).toBe('See ![[Plan#New]] and [[Plan#New|it]] and [[Plan#Elsewhere]] and [[Other#Old]].')
	})
})
