import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { isTestFile, matters, plan, share, sharedOut, type Asking } from './server-tests'
import { copies } from './versions'

/** Runs before anything is installed (Server release's `plan` job), so it may import nothing but these scripts. */
const repo = join(import.meta.dir, '..')
const MIN_APP = '1.14.0'

/** A file of the repository, with LF as git has it. */
const text = async (path: string): Promise<string> => (await Bun.file(join(repo, path)).text()).replaceAll('\r\n', '\n')

/** Whether a repository file matters once `edit` has changed it. */
async function edited(path: string, edit: (text: string) => string): Promise<boolean> {
	const before = await text(path)
	const after = edit(before)
	expect(after).not.toBe(before)
	return matters({ path, before, after }, MIN_APP)
}

describe('what a "Version packages" commit writes', () => {
	test('a raised version matters in none of its copies', async () => {
		for (const copy of copies(() => MIN_APP)) expect([copy.file, await edited(copy.file, (t) => copy.write(t, '9.8.7'))]).toEqual([copy.file, false])
		for (const path of ['server/package.json', 'packages/protocol/package.json']) {
			expect([path, await edited(path, (t) => t.replace(/("version": ")[^"]+/, '$19.8.7'))]).toEqual([path, false])
		}
		expect(await edited('packages/protocol/schema.json', (t) => t.replace(/server [\d.]+\. Generated/, 'server 9.8.7. Generated'))).toBe(false)
		expect(await edited('bun.lock', (t) => t.replaceAll(/^( {6}"version": ")[^"]+/gm, '$19.8.7'))).toBe(false)
	})

	test('change notes and changelogs, added, changed or gone, matter to no test', () => {
		for (const path of ['.changeset/a-note.md', 'server/CHANGELOG.md', 'packages/cli/CHANGELOG.md']) {
			expect(matters({ path, before: 'a', after: null }, MIN_APP)).toBe(false)
			expect(matters({ path, before: null, after: 'a' }, MIN_APP)).toBe(false)
			expect(matters({ path, before: 'a', after: 'b' }, MIN_APP)).toBe(false)
		}
	})
})

describe('anything else matters', () => {
	test('a change beside the version, in the same file', async () => {
		const raise = (t: string) => t.replace(/("version": ")[^"]+/, '$19.8.7')
		expect(await edited('server/package.json', (t) => raise(t).replace('"yjs": "^13', '"yjs": "^14'))).toBe(true)
		expect(await edited('packages/protocol/src/index.ts', (t) => t.replace(/(SERVER_VERSION = ')[^']+/, '$19.8.7') + '\n')).toBe(true)
		expect(await edited('packages/protocol/schema.json', (t) => t.replace('"object"', '"array"'))).toBe(true)
		expect(await edited('packages/protocol/schema.json', (t) => t.replace(/Protocol version \d+/, 'Protocol version 99'))).toBe(true)
	})

	test('a package in bun.lock, or a line more', async () => {
		expect(await edited('bun.lock', (t) => t.replace(/"yjs@[\d.]+"/, '"yjs@99.0.0"'))).toBe(true)
		expect(await edited('bun.lock', (t) => t + '\n')).toBe(true)
	})

	test('a version that is none, and a version in a file that ships none', async () => {
		expect(await edited('server/package.json', (t) => t.replace(/("version": ")[^"]+/, '$1next'))).toBe(true)
		expect(matters({ path: 'server/tests/fixtures/package.json', before: '{"version": "1.0.0"}', after: '{"version": "1.0.1"}' }, MIN_APP)).toBe(true)
	})

	test('source, tests, this workflow, and files that come or go', async () => {
		for (const path of [
			'server/src/core/vault.ts',
			'server/tests/e2e-new.test.ts',
			'.github/workflows/server-release.yml',
			'scripts/server-tests.ts',
			'.changeset/config.json',
			'package.json',
			'patches/x.patch',
			'docs/a.md'
		]) {
			expect([path, matters({ path, before: 'a', after: 'b' }, MIN_APP)]).toEqual([path, true])
		}
		const own = await text('server/package.json')
		expect(matters({ path: 'server/package.json', before: own, after: null }, MIN_APP)).toBe(true)
		expect(matters({ path: 'packages/new/package.json', before: null, after: own }, MIN_APP)).toBe(true)
	})
})

test('files are shared out by time, each to one part, the slowest alone when it takes as long as the rest', () => {
	const files = ['a', 'b', 'c', 'd', 'new']
	const times = { a: 1000, b: 60_000, c: 30_000, d: 20_000 }
	expect(share(files, times, 2)).toEqual([['b'], ['a', 'c', 'd', 'new']])
	expect(share([...files].reverse(), times, 2)).toEqual([['b'], ['new', 'd', 'c', 'a']])
	for (const parts of [1, 3, 8]) expect(sharedOut(files, share(files, times, parts))).toEqual([])
})

test('a file that no part ran, that two ran, or that nobody expected is told', () => {
	expect(sharedOut(['a', 'b', 'c'], [['a', 'c'], ['b']])).toEqual([])
	expect(sharedOut(['a', 'b', 'new'], [['a'], ['b']])).toEqual(['new: no part ran it'])
	expect(sharedOut(['a', 'b'], [['a', 'b'], ['b']])).toEqual(['b: ran in 2 parts'])
	expect(sharedOut(['a'], [['a', 'gone']])).toEqual(["gone: ran, but isn't one of this round's files"])
	expect(sharedOut(['a'], [])).toEqual(['a: no part ran it'])
})

test('test files are told by the names bun takes for them', () => {
	for (const path of ['tests/a.test.ts', 'tests/a_test.js', 'src/a.spec.tsx', 'a_spec.mts']) expect([path, isTestFile(path)]).toEqual([path, true])
	for (const path of ['tests/harness.ts', 'tests/timings.json', 'tests/a.test.ts.snap', 'latest.ts']) expect([path, isTestFile(path)]).toEqual([path, false])
})

describe('how much a round tests', () => {
	const WORKFLOW = '.github/workflows/server-release.yml'
	const run = (n: number, more: object = {}) => ({ id: n, run_number: n, status: 'completed', path: WORKFLOW, head_sha: `sha${n}`, ...more })
	const passed = (n: number, more: object = {}) => ({
		expired: false,
		workflow_run: { id: n, head_sha: `sha${n}`, repository_id: 1, head_repository_id: 1 },
		...more
	})

	/** Round 10's plan, with these runs and artifacts on GitHub, and these commits differing in the file named (null: in none). */
	function planned(github: { runs?: object[]; artifacts?: object[] }, commits: Record<string, string | null> = {}, more: Partial<Asking> = {}) {
		const runs = [run(10, { status: 'in_progress' }), ...(github.runs ?? [])] as ReturnType<typeof run>[]
		return plan({
			workflow: WORKFLOW,
			branch: 'next',
			runNumber: 10,
			api: async (path) => {
				if (path.startsWith('actions/workflows/server-release.yml/runs?')) return { workflow_runs: runs }
				if (path.startsWith('actions/artifacts?')) return { artifacts: github.artifacts ?? [] }
				return runs.find(({ id }) => path === `actions/runs/${id}`) ?? Promise.reject(new Error(`404: ${path}`))
			},
			differs: async (sha) => {
				if (commits[sha] === undefined) throw new Error('no such commit')
				return commits[sha]
			},
			...more
		})
	}

	test('all of it, unless a full round passed on the same content', async () => {
		expect((await planned({})).round).toBe('full')
		expect(await planned({ runs: [run(9)], artifacts: [passed(9)] }, { sha9: 'server/src/version.ts' })).toMatchObject({
			round: 'full',
			why: expect.stringContaining('server/src/version.ts')
		})
		expect(await planned({ runs: [run(9)], artifacts: [passed(9)] }, { sha9: null })).toMatchObject({
			round: 'quick',
			why: expect.stringContaining('sha9 (round #9)')
		})
	})

	test('an earlier round counts too when a later one can not be compared', async () => {
		expect((await planned({ runs: [run(9), run(8)], artifacts: [passed(9), passed(8)] }, { sha8: null })).round).toBe('quick')
	})

	test('what another workflow, a fork or an expired artifact says counts for nothing', async () => {
		const same = { sha9: null, sha10: null }
		expect((await planned({ runs: [run(9, { path: '.github/workflows/other.yml' })], artifacts: [passed(9)] }, same)).round).toBe('full')
		expect((await planned({ runs: [run(9, { head_sha: 'other' })], artifacts: [passed(9)] }, same)).round).toBe('full')
		expect((await planned({ runs: [run(9)], artifacts: [passed(9, { expired: true })] }, same)).round).toBe('full')
		expect(
			(await planned({ runs: [run(9)], artifacts: [passed(9, { workflow_run: { id: 9, head_sha: 'sha9', repository_id: 1, head_repository_id: 2 } })] }, same))
				.round
		).toBe('full')
	})

	test('nothing when a newer round is on its way, but not when it has ended or this one is the newer', async () => {
		expect((await planned({ runs: [run(11, { status: 'queued' })] })).round).toBe('superseded')
		expect((await planned({ runs: [run(11), run(9, { status: 'in_progress' })] })).round).toBe('full')
	})

	test('all of it when GitHub does not answer', async () => {
		expect((await planned({}, {}, { api: () => Promise.reject(new Error('503')) })).round).toBe('full')
	})
})
