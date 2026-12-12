import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'

/*
	The registry sits in import cycles (registry → exactly → … → parse → registry, symbolic → registry, and
	note maths: words → parse → registry → notations → questions → words). They only work because the tables
	are built on first use. A test in the shared suite can't see a break: some earlier file has always loaded
	the registry already. So each module is imported FIRST in a fresh process, then the registry and note
	maths are used.

	→ KEY: the modules are every one under `variables/note-syntax/` and `math/functions/`, found by a glob, so
	  a module added there is covered without anyone listing it (a hand-kept list of five missed `words.ts`).
*/

/** Absolute path of a source file, from this test's folder. */
function source(relative: string): string {
	return fileURLToPath(new URL(relative, import.meta.url))
}

/** Every module (not a test) under a folder, as an absolute path. */
function modulesUnder(relative: string): string[] {
	const folder = source(relative)
	return [...new Bun.Glob('**/*.ts').scanSync({ cwd: folder, absolute: true })].filter((path) => !path.endsWith('.test.ts') && !path.endsWith('.d.ts')).sort()
}

const firstImports = [
	...modulesUnder('../../../variables/note-syntax/'),
	...modulesUnder('../../../math/functions/'),
	source('../../../math/kinds/complex.ts'),
	source('../../../math/units/convert.ts')
]

/** What each fresh process runs after importing `first`: the registry is whole, and a formula and note maths read. */
function script(first: string): string {
	return [
		`await import(${JSON.stringify(first)})`,
		`const { functionDefinitions } = await import(${JSON.stringify(source('./registry.ts'))})`,
		`const { parseFormula } = await import(${JSON.stringify(source('../parse.ts'))})`,
		`const { parseNoteMaths } = await import(${JSON.stringify(source('../../../variables/note-syntax/notations.ts'))})`,
		`const whole = functionDefinitions.has('EXACTLY') && functionDefinitions.has('SUM')`,
		`const reads = parseFormula('=SUM(1, 2)').ok && parseNoteMaths('what is 2 km in m') !== null`,
		`console.log(whole && reads ? 'ok' : 'missing')`
	].join('\n')
}

/** Runs `script(first)` in a fresh process; its output. */
async function run(first: string): Promise<string> {
	const process_ = Bun.spawn([process.execPath, '-e', script(first)], { stdout: 'pipe', stderr: 'pipe' })
	const [out, err] = await Promise.all([new Response(process_.stdout).text(), new Response(process_.stderr).text()])
	await process_.exited
	return `${out}${err}`
}

describe('the function registry and note maths load whichever module a run imports first', () => {
	test('premise: the glob finds the modules, words.ts and the five once listed by hand among them', () => {
		const names = firstImports.map((path) => path.replace(/\\/g, '/'))
		expect(firstImports.length).toBeGreaterThan(30)
		for (const name of ['note-syntax/words.ts', 'note-syntax/notation.ts', 'functions/exactly.ts', 'functions/symbolic.ts', 'kinds/complex.ts', 'units/convert.ts']) {
			expect(names.some((path) => path.endsWith(name))).toBe(true)
		}
	})

	test('importing each first still gives a full registry, and formulas and note maths still read', async () => {
		const outputs = new Map<string, string>()
		// A few processes at a time: each loads most of the maths code.
		const queue = [...firstImports]
		await Promise.all(
			Array.from({ length: 6 }, async () => {
				for (let first = queue.shift(); first !== undefined; first = queue.shift()) outputs.set(first, await run(first))
			})
		)
		const failed = firstImports.filter((first) => !outputs.get(first)?.includes('ok') || outputs.get(first)?.includes('before initialization'))
		expect(failed.map((first) => `${first}: ${outputs.get(first)?.trim().split('\n').slice(-3).join(' | ')}`)).toEqual([])
	}, 180_000)
})
