import { expect, test } from 'bun:test'
import { registerEmbedHandler } from './embeds'

/** A plugin whose app has Obsidian's embed registry, with a markdown creator that records its calls. */
function fakePlugin() {
	const calls: unknown[] = []
	const embedByExtension: Record<string, (ctx: unknown, file: unknown, subpath: string) => unknown> = {
		md: (_ctx, file) => {
			calls.push(file)
			return 'obsidian'
		}
	}
	const plugin = { app: { embedRegistry: { embedByExtension } }, register: () => {} }
	return { plugin, calls, md: () => embedByExtension.md }
}

test('an embed asked for without a file goes to Obsidian, never to our matchers (they read the file)', () => {
	const { plugin, calls, md } = fakePlugin()
	registerEmbedHandler(plugin as never, { matches: (file) => file.extension === 'md', create: () => 'ours' }, 'Test')
	// (Obsidian's drawings code asks this way for its editor class.)
	expect(md()({ containerEl: {} }, null, '')).toBe('obsidian')
	expect(calls).toEqual([null])
	expect(md()({ containerEl: {} }, { extension: 'md' }, '')).toBe('ours')
})

/** A plugin whose embed registry has an `md` and a `pdf` creator, and which runs its cleanups on `unload`. */
function twoExtensions() {
	const cleanups: (() => void)[] = []
	const obsidianMd = () => 'obsidian md'
	const obsidianPdf = () => 'obsidian pdf'
	const embedByExtension: Record<string, (ctx: unknown, file: unknown, subpath: string) => unknown> = { md: obsidianMd, pdf: obsidianPdf }
	const plugin = { app: { embedRegistry: { embedByExtension } }, register: (cleanup: () => void) => cleanups.push(cleanup) }
	const unload = () => {
		while (cleanups.length) cleanups.pop()!()
	}
	return { plugin, embedByExtension, obsidianMd, obsidianPdf, unload }
}

test('each extension has its own handlers: a PDF handler never sees notes, and note handlers never see PDFs', () => {
	const { plugin, embedByExtension, unload } = twoExtensions()
	const seen: string[] = []
	const drawing = { matches: (file: { path: string }) => (seen.push(`md:${file.path}`), file.path === 'Drawing.md'), create: () => 'drawing' }
	const pdf = { matches: (file: { path: string }) => (seen.push(`pdf:${file.path}`), true), create: (_ctx: unknown, _file: unknown, subpath: string) => `pdf ${subpath}` }
	expect(registerEmbedHandler(plugin as never, drawing as never, 'Drawings')).toBe(true)
	expect(registerEmbedHandler(plugin as never, pdf as never, 'PDFs', 'pdf')).toBe(true)

	expect(embedByExtension.md({}, { path: 'Drawing.md', extension: 'md' }, '')).toBe('drawing')
	expect(embedByExtension.md({}, { path: 'Plain.md', extension: 'md' }, '')).toBe('obsidian md')
	expect(embedByExtension.pdf({}, { path: 'Paper.pdf', extension: 'pdf' }, '#page=3')).toBe('pdf #page=3')
	expect(seen).toEqual(['md:Drawing.md', 'md:Plain.md', 'pdf:Paper.pdf'])
	unload()
})

test('handlers of one extension are asked in order, and the first that matches draws it', () => {
	const { plugin, embedByExtension, unload } = twoExtensions()
	registerEmbedHandler(plugin as never, { matches: () => false, create: () => 'first' }, 'A', 'pdf')
	registerEmbedHandler(plugin as never, { matches: () => true, create: () => 'second' }, 'B', 'pdf')
	registerEmbedHandler(plugin as never, { matches: () => true, create: () => 'third' }, 'C', 'pdf')
	expect(embedByExtension.pdf({}, { path: 'Paper.pdf', extension: 'pdf' }, '')).toBe('second')
	unload()
})

test("unloading gives each extension back Obsidian's own creator", () => {
	const { plugin, embedByExtension, obsidianMd, obsidianPdf, unload } = twoExtensions()
	registerEmbedHandler(plugin as never, { matches: () => true, create: () => 'ours' }, 'Drawings')
	registerEmbedHandler(plugin as never, { matches: () => true, create: () => 'ours' }, 'PDFs', 'pdf')
	expect(embedByExtension.md).not.toBe(obsidianMd)
	expect(embedByExtension.pdf).not.toBe(obsidianPdf)
	unload()
	expect(embedByExtension.md).toBe(obsidianMd)
	expect(embedByExtension.pdf).toBe(obsidianPdf)
	// Registering again after an unload wraps afresh (a plugin reload).
	registerEmbedHandler(plugin as never, { matches: () => true, create: () => 'again' }, 'PDFs', 'pdf')
	expect(embedByExtension.pdf({}, { path: 'Paper.pdf', extension: 'pdf' }, '')).toBe('again')
	unload()
})

test("an extension Obsidian has no creator for is refused, and the others still work", () => {
	const { plugin, embedByExtension, unload } = twoExtensions()
	const warn = console.warn
	const warnings: unknown[] = []
	console.warn = (...args: unknown[]) => void warnings.push(args[0])
	try {
		expect(registerEmbedHandler(plugin as never, { matches: () => true, create: () => 'ours' }, 'Things', 'thing')).toBe(false)
	} finally {
		console.warn = warn
	}
	expect(warnings).toHaveLength(1)
	expect(String(warnings[0])).toContain('.thing')
	expect(registerEmbedHandler(plugin as never, { matches: () => true, create: () => 'ours' }, 'PDFs', 'pdf')).toBe(true)
	expect(embedByExtension.pdf({}, { path: 'Paper.pdf', extension: 'pdf' }, '')).toBe('ours')
	unload()
})
