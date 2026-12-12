import { expect, test } from 'bun:test'
import { join, relative } from 'node:path'
import { workerOnlyModules } from '../../../scripts/math-worker'

/*
	mathjs and nerdamer may be imported only by the worker's job files (`engines/jobs/`), and those
	files and the worker's code only by the worker build. Imported anywhere else by value, they'd be
	bundled into main.js as code and evaluated on the main thread, where a long call freezes typing
	(wave-b-design.md §4–5). The build itself refuses that (`workerOnlyModules`, over the modules
	Rolldown bundled); this test catches it in the source, before a build.
*/

const srcDir = join(import.meta.dirname, '../..')

// → NOTE: both censuses read every source file, so their cost grows with the repo, not with a change. About
// 0.5 s alone, but over the 5 s default under a loaded full-suite run, so they get their own budget.
const censusTimeoutMs = 30_000

/** A static, dynamic or CommonJS import of either library (or a path inside it). */
const libraryImport = /\bfrom\s+['"](mathjs|nerdamer)(\/[^'"]*)?['"]|\bimport\(\s*['"](mathjs|nerdamer)\b|\brequire\(\s*['"](mathjs|nerdamer)\b/

/** A value import (not `import type`) of a job file or of the worker's code, static or dynamic. */
// The import list may span lines but never a quote, so one import can't run on into the next.
const workerCodeImport = /^\s*import\s+(?!type\b)[\w\s{},*$]*?\bfrom\s+['"][^'"]*\/(engines\/jobs|worker)\/(?!protocol['"])[^'"]*['"]|\bimport\(\s*['"][^'"]*\/(engines\/jobs|worker)\//m

/** The source files (tests aside: never bundled) whose text matches `pattern`, relative to `src/`, sorted. */
async function filesMatching(pattern: RegExp): Promise<string[]> {
	const found: string[] = []
	for (const file of new Bun.Glob('**/*.{ts,svelte}').scanSync(srcDir)) {
		if (file.endsWith('.test.ts')) continue
		const path = join(srcDir, file)
		if (pattern.test(await Bun.file(path).text())) found.push(relative(srcDir, path).replaceAll('\\', '/'))
	}
	return found.sort()
}

test('only engines/jobs imports mathjs or nerdamer', async () => {
	// The job files are listed rather than skipped, so the check is shown to see an import when there is one.
	expect(await filesMatching(libraryImport)).toEqual(['features/math/engines/jobs/calculus.ts', 'features/math/engines/jobs/mathjs.ts', 'features/math/engines/jobs/nerdamer-solve.ts', 'features/math/engines/jobs/nerdamer.ts'])
}, censusTimeoutMs)

test('only the worker imports job files or the worker code by value', async () => {
	const importers = await filesMatching(workerCodeImport)
	expect(importers.filter((file) => !/^features\/math\/(worker|engines\/jobs)\//.test(file))).toEqual([])
}, censusTimeoutMs)

test('the source check tells a value import from a type import', () => {
	const fires = (text: string) => workerCodeImport.test(text)
	expect(fires("import jobs from '../math/engines/jobs/mathjs'")).toBe(true)
	expect(fires("import {\n\tjobTable,\n\tserve\n} from './features/math/worker/serve'")).toBe(true)
	expect(fires("const jobs = await import('./math/engines/jobs/nerdamer')")).toBe(true)
	expect(fires("import type { JobTable } from '../../worker/serve'")).toBe(false)
	expect(fires("import { type JobRequest } from '../worker/protocol'")).toBe(false)
	// A value import of something else, then a type import of the worker: the first can't run on into the second.
	expect(fires("import { evaluate } from 'mathjs'\nimport type { JobTable } from '../../worker/serve'")).toBe(false)
})

test('the build guard picks out library, job and worker modules, and nothing else', () => {
	const ids = [
		'C:/x/plugin/src/main.ts',
		'C:/x/node_modules/.bun/mathjs@15.3.0/node_modules/mathjs/lib/esm/entry/pureFunctionsAny.generated.js',
		'/x/node_modules/nerdamer/dist/bundle.js',
		'C:\\x\\plugin\\src\\features\\math\\engines\\jobs\\mathjs.ts',
		'C:/x/plugin/src/features/math/worker/serve.ts',
		'C:/x/plugin/src/features/math/engines/host.ts',
		'C:/x/node_modules/mathjs-like/index.js',
		'\0virtual:math-worker'
	]
	expect(workerOnlyModules(ids)).toEqual(ids.slice(1, 5))
})
