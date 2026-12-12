import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'

/*
	The registry sits in import cycles (registry → exactly → … → parse → registry, symbolic → registry).
	It only works because its table is built on first use. A test in the shared suite can't see a break:
	some earlier file has always loaded the registry already. So each case loads modules in a FRESH
	process, starting from a module inside the cycle rather than from the registry.
*/

/** Absolute path of a source file, from this test's folder. */
function source(relative: string): string {
	return fileURLToPath(new URL(relative, import.meta.url))
}

/** Modules inside the cycle that a run may import before the registry. */
const firstImports = [
	'../../../math/functions/exactly.ts',
	'../../../math/functions/symbolic.ts',
	'../../../math/kinds/complex.ts',
	'../../../math/units/convert.ts',
	'../../../variables/note-syntax/notation.ts'
]

describe('the function registry loads whichever module a run imports first', () => {
	test.each(firstImports)('importing %s first still gives a full registry', async (first) => {
		const script = [
			`await import(${JSON.stringify(source(first))})`,
			`const { functionDefinitions } = await import(${JSON.stringify(source('./registry.ts'))})`,
			`console.log(functionDefinitions.has('EXACTLY') && functionDefinitions.has('SUM') ? 'ok' : 'missing')`
		].join('\n')
		const run = Bun.spawnSync([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' })
		const output = `${run.stdout.toString()}${run.stderr.toString()}`
		expect(output).toContain('ok')
		expect(output).not.toContain('before initialization')
	}, 30_000)
})
