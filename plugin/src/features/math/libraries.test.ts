import { expect, test } from 'bun:test'
import { join, relative } from 'node:path'

/*
	mathjs and nerdamer may be imported only by the worker's job files (`engines/jobs/`). Imported
	anywhere else, they'd be bundled into main.js as code and evaluated on the main thread, where a
	long call freezes typing (wave-b-design.md §4–5).
*/

const srcDir = join(import.meta.dirname, '../..')

/** A static, dynamic or CommonJS import of either library (or a path inside it). */
const libraryImport = /\bfrom\s+['"](mathjs|nerdamer)(\/[^'"]*)?['"]|\bimport\(\s*['"](mathjs|nerdamer)\b|\brequire\(\s*['"](mathjs|nerdamer)\b/

/** Every source file importing either library, relative to `src/`. */
async function importers(): Promise<string[]> {
	const found: string[] = []
	for (const file of new Bun.Glob('**/*.{ts,svelte}').scanSync(srcDir)) {
		const path = join(srcDir, file)
		if (libraryImport.test(await Bun.file(path).text())) found.push(relative(srcDir, path).replaceAll('\\', '/'))
	}
	return found.sort()
}

test('only engines/jobs imports mathjs or nerdamer', async () => {
	// The job files are listed rather than skipped, so the check is shown to see an import when there is one.
	expect(await importers()).toEqual(['features/math/engines/jobs/mathjs.ts', 'features/math/engines/jobs/nerdamer.ts'])
})
