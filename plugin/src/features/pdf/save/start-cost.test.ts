import { expect, test } from 'bun:test'
import { dirname, join, resolve } from 'node:path'

/*
	The save tools are wired into the PDF view, which loads with the plugin: none of them may reach the
	writing layer's libraries through a STATIC import (pdf-lib is ~570 KB to evaluate; `write/load.ts`
	loads it itself on first use). Walks the static imports from each entry, type-only ones left out.
*/

const libraries = ['@cantoo/pdf-lib', '@cantoo/fontkit', '@embedpdf/pdfium', 'pdfjs-dist']
const entries = ['save-copy.ts', 'print.ts', 'redact-every-match.ts'].map((name) => join(import.meta.dir, name))

/** The modules a file imports statically, its specifiers as written (type-only imports left out). */
function staticImports(source: string): string[] {
	const found: string[] = []
	for (const match of source.matchAll(/^\s*import\s+(type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm)) {
		if (match[4]) found.push(match[4])
		else if (!match[1] && !/^\{\s*(type\s+[\w$]+\s*,?\s*)+\}$/.test(match[2].trim())) found.push(match[3])
	}
	return found
}

/** A relative specifier as a file on disk, or undefined for a package. */
async function resolveFile(from: string, specifier: string): Promise<string | undefined> {
	if (!specifier.startsWith('.')) return undefined
	const base = resolve(dirname(from), specifier)
	for (const candidate of [base, `${base}.ts`, `${base}.svelte.ts`, `${base}/index.ts`]) if (await Bun.file(candidate).exists() && !candidate.endsWith('/')) return candidate
	return undefined
}

test('no save tool reaches pdf-lib (or another writing library) through a static import', async () => {
	const seen = new Set<string>()
	const reached: string[] = []
	const queue = [...entries]
	while (queue.length) {
		const file = queue.pop()!
		if (seen.has(file)) continue
		seen.add(file)
		let source = await Bun.file(file).text()
		if (file.endsWith('.svelte')) source = [...source.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n')
		for (const specifier of staticImports(source)) {
			if (libraries.some((library) => specifier === library || specifier.startsWith(`${library}/`))) reached.push(`${file} → ${specifier}`)
			const next = await resolveFile(file, specifier)
			if (next) queue.push(next)
		}
	}
	expect(reached).toEqual([])
	// The walk really walked: it got from the entries into the writing layer's light modules.
	expect([...seen].some((file) => file.endsWith(join('write', 'load.ts')))).toBe(true)
})
