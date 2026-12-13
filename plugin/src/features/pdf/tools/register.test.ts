import { describe, expect, test } from 'bun:test'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { toolIds, toolList, tools } from './catalog'

const here = dirname(fileURLToPath(import.meta.url))

/** What a source file imports STATICALLY (`import` and `export … from`, not their `type` forms, not `import()`): files as paths, and packages. */
async function staticImports(path: string): Promise<{ files: string[]; packages: string[] }> {
	const source = await Bun.file(path).text()
	const files: string[] = []
	const packages: string[] = []
	// Indented too: a Svelte component's imports sit inside its <script>.
	for (const m of source.matchAll(/^\s*(?:import|export)\s+(?!type\b)[^'"]*?from\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm)) {
		const spec = m[1] ?? m[2]
		if (!spec.startsWith('.')) {
			packages.push(spec)
			continue
		}
		const base = resolve(dirname(path), spec)
		const candidates = spec.endsWith('.svelte') ? [base] : [`${base}.ts`, `${base}.svelte.ts`, join(base, 'index.ts')]
		for (const candidate of candidates) if (await Bun.file(candidate).exists()) files.push(candidate)
	}
	return { files, packages }
}

/** Every file and package reached from `entry` by static imports, walking the plugin's own files. */
async function reachable(entry: string): Promise<Set<string>> {
	const seen = new Set<string>()
	const queue = [entry]
	while (queue.length) {
		const path = queue.pop()!
		if (seen.has(path)) continue
		seen.add(path)
		const { files, packages } = await staticImports(path)
		// Packages are noted, not walked; files (Svelte components too) are walked for their imports.
		queue.push(...files)
		for (const name of packages) seen.add(name)
	}
	return seen
}

describe('loading the tools at start-up', () => {
	test('registering them reaches neither pdf-lib nor the writers (but load.ts) nor the dialogs', async () => {
		const files = [...(await reachable(join(here, 'register.ts')))]
		const normal = files.map((file) => file.replace(/\\/g, '/'))
		expect(normal.filter((file) => file === '@cantoo/pdf-lib' || file.startsWith('@cantoo/'))).toEqual([])
		expect(normal.filter((file) => /\/pdf\/write\//.test(file) && !file.endsWith('/write/load.ts'))).toEqual([])
		expect(normal.filter((file) => /\/tools\/dialogs\//.test(file))).toEqual([])
		// The walk did see the modules it should, so an empty result above means something.
		expect(normal.some((file) => file.endsWith('/tools/page.ts'))).toBe(true)
		expect(normal.some((file) => file.endsWith('/tools/ToolsPage.svelte'))).toBe(true)
		expect(normal.some((file) => file.endsWith('/core/companion.ts'))).toBe(true)
		expect(normal.some((file) => file.endsWith('/ocr/place.ts'))).toBe(true)
	})

	test('text recognition (tesseract.js) arrives through import() only, even once a dialog is open', async () => {
		for (const entry of ['register.ts', 'dialogs/open.ts']) {
			const normal = [...(await reachable(join(here, entry)))].map((file) => file.replace(/\\/g, '/'))
			expect(normal.filter((file) => file === 'tesseract.js' || file.endsWith('/ocr/engine.ts'))).toEqual([])
		}
		expect(await Bun.file(join(here, '..', 'ocr', 'engine.ts')).text()).toContain("await import('tesseract.js')")
		expect(await Bun.file(join(here, '..', 'ocr', 'run.ts')).text()).toContain("await import('./engine')")
	})

	test('the dialogs arrive through import()', async () => {
		expect(await Bun.file(join(here, 'register.ts')).text()).toContain("await import('./dialogs/open')")
	})
})

describe('the tools list', () => {
	test('every tool once, in page order, with a name, an icon and a line of description', () => {
		expect(new Set(toolIds).size).toBe(toolIds.length)
		expect(toolList.map((tool) => tool.id)).toEqual([...toolIds])
		for (const tool of toolList) {
			expect(tools[tool.id]).toBe(tool)
			expect(tool.name.length).toBeGreaterThan(2)
			expect(tool.icon).toStartWith('lucide-')
			expect(tool.description).toEndWith('.')
		}
	})

	test('only the page tools change the original; Sign, Redact, Save a copy and Print run in the view', () => {
		expect(toolList.filter((tool) => tool.inPlace).map((tool) => tool.id)).toEqual(['organise', 'crop', 'rotate'])
		expect(toolList.filter((tool) => tool.inView).map((tool) => tool.id)).toEqual(['sign', 'redact', 'save-copy', 'print'])
	})
})
