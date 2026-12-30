import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { layOut, mainFault, plan, RELEASE_FILES, versionFaults, type Asked, type Named } from './plugin-release'

/** Runs before anything is installed (Plugin release's `plan` job), so it may import nothing but these scripts. */
const NEXT = 'refs/heads/next'
/** Many calls of git and bash, which have nothing to wait for but the machine. */
const LIMIT_MS = 60_000

let dir = ''
/** What stands in for GitHub, and a checkout of it. */
let origin = ''
let checkout = ''

beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), 'oxidian-plugin-release-'))
})
afterAll(() => rm(dir, { recursive: true, force: true }))

/** Runs a program; its whole output, or throws with it. */
async function out(cwd: string, ...command: string[]): Promise<string> {
	const child = Bun.spawn(command, { cwd, stdout: 'pipe', stderr: 'pipe' })
	const [text, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
	if (code !== 0) throw new Error(`${command.join(' ')}: ${err}`)
	return text.trim()
}
const git = (cwd: string, ...args: string[]) => out(cwd, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args)

/** The four files that name `version`, as the Version workflow leaves them. */
const named = (version: string): Named => {
	const manifest = { id: 'project-oxidian', version, minAppVersion: '1.14.0' }
	return { package: { version }, manifest, root: { ...manifest }, versions: { '0.1.0': '1.13.0', [version]: '1.14.0' } }
}

/** Commits those files (and `more`) to the stand-in, and answers with the commit. */
async function commit(files: Named, more: Record<string, string> = {}): Promise<string> {
	const texts = {
		'plugin/package.json': JSON.stringify(files.package),
		'plugin/manifest.json': JSON.stringify(files.manifest),
		'plugin/styles.css': '.ox { color: red }\n',
		'manifest.json': JSON.stringify(files.root),
		'versions.json': JSON.stringify(files.versions),
		'.github/workflows/a.yml': 'name: a\n',
		...more
	}
	for (const [path, text] of Object.entries(texts)) await Bun.write(join(origin, path), text)
	await git(origin, 'add', '-A')
	await git(origin, 'commit', '--quiet', '--allow-empty', '-m', files.manifest.version)
	return git(origin, 'rev-parse', 'HEAD')
}

/**
 * What actions/checkout does with `fetch-depth: 0`, in its order: every branch and tag as they are now, and then, if the
 * branch isn't where the run was started any more, its ref set back to that commit by force.
 *
 * @param at - the commit the run was started at; without one, the tip of `next`
 */
async function started(at?: string): Promise<void> {
	const on = 'refs/remotes/origin/next'
	await rm(checkout, { recursive: true, force: true })
	await mkdir(checkout)
	await git(checkout, 'init', '--quiet')
	await git(checkout, 'remote', 'add', 'origin', origin)
	await git(checkout, 'fetch', '--quiet', '--no-tags', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*', '+refs/tags/*:refs/tags/*')
	if (at && (await git(checkout, 'rev-parse', on)) !== at) await git(checkout, 'fetch', '--quiet', '--no-tags', 'origin', `+${at}:${on}`)
	await git(checkout, 'checkout', '--quiet', '-B', 'next', on)
}

const asking = async (over: Partial<Asked> = {}) => plan({ dir: checkout, ref: NEXT, commit: '', tip: await git(checkout, 'rev-parse', 'HEAD'), ...over })

describe('versionFaults', () => {
	test('nothing is wrong with what the Version workflow writes', () => expect(versionFaults(named('0.2.0'))).toEqual([]))

	test('each file that lags behind is named', () => {
		const good = named('0.2.0')
		const old = named('0.1.9')
		expect(versionFaults({ ...good, package: old.package })).toEqual(['plugin/package.json says 0.1.9, plugin/manifest.json 0.2.0.'])
		expect(versionFaults({ ...good, root: old.root })).toEqual(["manifest.json isn't plugin/manifest.json of 0.2.0."])
		expect(versionFaults({ ...good, versions: old.versions })).toEqual(["versions.json doesn't say that 0.2.0 runs from Obsidian 1.14.0 on."])
		expect(versionFaults({ ...good, versions: { '0.2.0': '1.13.0' } })).toHaveLength(1)
	})

	test('something other than a version is refused', () => {
		for (const version of ['', 'v0.2.0', '0.2', '0.2.0-beta.1', '--latest', '0.2.0\nmain=x'])
			expect([version, versionFaults(named(version)).length]).toEqual([version, 1])
	})
})

describe('plan', () => {
	let first = ''
	beforeEach(async () => {
		for (const at of ['origin', 'checkout']) await rm(join(dir, at), { recursive: true, force: true })
		;[origin, checkout] = [join(dir, 'origin'), join(dir, 'checkout')]
		await mkdir(origin)
		await git(origin, 'init', '--quiet', '-b', 'next')
		first = await commit(named('0.2.0'))
		await started()
	}, LIMIT_MS)

	test(
		'the tip of next, when no commit is named',
		async () => {
			const release = await asking()
			const sum = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex')
			expect(release).toEqual({
				commit: first,
				version: '0.2.0',
				title: 'Project Oxidian 0.2.0',
				notes: 'Project Oxidian 0.2.0.',
				manifest: sum(JSON.stringify(named('0.2.0').manifest)),
				styles: sum('.ox { color: red }\n')
			})
		},
		LIMIT_MS
	)

	test(
		'an older commit of next, with what that one holds',
		async () => {
			const { styles } = await asking()
			await commit(named('0.3.0'), { 'plugin/styles.css': '.ox { color: blue }\n' })
			await started()
			expect((await asking()).version).toBe('0.3.0')
			expect(await asking({ commit: first })).toMatchObject({ commit: first, version: '0.2.0', styles })
		},
		LIMIT_MS
	)

	test(
		'a workflow of another branch is refused',
		async () => {
			for (const ref of ['refs/heads/other', 'refs/tags/next', 'refs/pull/1/merge', '']) await expect(asking({ ref })).rejects.toThrow('released from next')
		},
		LIMIT_MS
	)

	test(
		'what is no whole commit id never gets to git',
		async () => {
			for (const commit of [
				'next',
				'HEAD',
				first.slice(0, 39),
				`${first} `,
				`${first}\n`,
				first.toUpperCase().replace(/^\d*/, 'A'),
				'$(id)',
				'`id`',
				'; id',
				'--help'
			])
				await expect(asking({ commit })).rejects.toThrow('all 40 characters')
		},
		LIMIT_MS
	)

	test(
		'a commit of another branch, and one that is nowhere, are refused',
		async () => {
			await git(origin, 'checkout', '--quiet', '-b', 'other')
			const other = await commit(named('0.4.0'))
			await git(origin, 'checkout', '--quiet', 'next')
			await started()
			expect(await git(checkout, 'cat-file', '-t', other)).toBe('commit')
			await expect(asking({ commit: other })).rejects.toThrow('is no commit of next')
			await expect(asking({ commit: 'a'.repeat(40) })).rejects.toThrow('is no commit of next')
		},
		LIMIT_MS
	)

	test(
		'a commit taken back from next after the run was started is refused, named or not; the one it went back to is not',
		async () => {
			const bad = await commit(named('0.3.0'))
			await git(origin, 'reset', '--quiet', '--hard', first)
			await started(bad)
			expect(await git(checkout, 'rev-parse', 'refs/remotes/origin/next')).toBe(bad)
			await expect(asking()).rejects.toThrow(`${bad} is no commit of next`)
			await started(bad)
			await expect(asking({ commit: bad })).rejects.toThrow(`${bad} is no commit of next`)
			expect((await asking({ commit: first })).commit).toBe(first)
		},
		LIMIT_MS
	)

	test(
		'nothing is planned when next cannot be asked for',
		async () => {
			await rm(origin, { recursive: true, force: true })
			await expect(asking()).rejects.toThrow('git fetch')
		},
		LIMIT_MS
	)

	test(
		'a version whose tag is there is refused, though the checkout lacks the tag; a tag like it is not',
		async () => {
			await git(origin, 'tag', '0.2.0-old')
			await git(origin, 'tag', '10.2.0')
			expect((await asking()).version).toBe('0.2.0')
			await git(origin, 'tag', '0.2.0')
			expect(await git(checkout, 'tag')).toBe('')
			await expect(asking()).rejects.toThrow('Plugin 0.2.0 is already released')
		},
		LIMIT_MS
	)

	test(
		'a commit without what the Version workflow writes is refused',
		async () => {
			await commit({ ...named('0.3.0'), root: named('0.2.0').root })
			await started()
			await expect(asking()).rejects.toThrow("manifest.json isn't plugin/manifest.json of 0.3.0. The Version workflow writes these files")
		},
		LIMIT_MS
	)

	test(
		'a commit whose workflows next has otherwise is refused; one that only lacks a newer one is not',
		async () => {
			await commit(named('0.3.0'), { '.github/workflows/b.yml': 'name: b\n' })
			await started()
			expect((await asking({ commit: first })).commit).toBe(first)
			await commit(named('0.4.0'), { '.github/workflows/a.yml': 'name: another\n' })
			await started()
			await expect(asking({ commit: first })).rejects.toThrow('.github/workflows/a.yml')
			expect((await asking()).version).toBe('0.4.0')
		},
		LIMIT_MS
	)
})

test("an empty main.js isn't laid out, a whole one is, beside the two files that aren't built", async () => {
	const [from, to] = [join(dir, 'built'), join(dir, 'laid')]
	for (const path of Object.values(RELEASE_FILES)) await Bun.write(join(from, path), path)
	await expect(layOut(from, to)).rejects.toThrow('looks empty')
	const main = 'x'.repeat(1000)
	expect(mainFault(main)).toBeNull()
	await Bun.write(join(from, RELEASE_FILES['main.js']), main)
	expect(await layOut(from, to)).toBe(new Bun.CryptoHasher('sha256').update(main).digest('hex'))
	expect((await readdir(to)).sort()).toEqual(['main.js', 'manifest.json', 'styles.css'])
	expect(await Bun.file(join(to, 'styles.css')).text()).toBe('plugin/styles.css')
})

/*
	──────────────────────────────
	   The workflow's own steps
	──────────────────────────────
	The shell of the jobs, run with real bash as GitHub runs it, against a stand-in for `gh`; and what the file itself has
	to say, as a slip there shows in no run.
*/

interface Job {
	if?: string
	permissions?: Record<string, string>
	outputs?: Record<string, string>
	steps: { name?: string; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, string> }[]
}
const workflow = Bun.YAML.parse(await Bun.file(join(import.meta.dir, '../.github/workflows/plugin-release.yml')).text()) as {
	on: Record<string, unknown>
	permissions: Record<string, string>
	concurrency: { 'cancel-in-progress': boolean }
	jobs: Record<string, Job>
}
const step = (job: string, name: string) => {
	const found = workflow.jobs[job]!.steps.find((s) => s.name === name)?.run
	if (!found) throw new Error(`plugin-release.yml's ${job} has no step "${name}" any more: update this test`)
	return found
}

test('only somebody who starts it by hand, on next, gets there, and only `publish` may write, with nothing of the repository beside it', () => {
	expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch'])
	expect(workflow.permissions).toEqual({ contents: 'read' })
	const { plan, build, publish, ...others } = workflow.jobs
	expect(others).toEqual({})
	expect([plan!.permissions, build!.permissions, publish!.permissions]).toEqual([undefined, undefined, { contents: 'write' }])
	expect(publish!.if).toBe("github.ref == 'refs/heads/next'")
	expect(publish!.steps.flatMap(({ uses }) => uses?.split('@')[0] ?? [])).toEqual(['actions/download-artifact'])
	for (const { uses, run } of Object.values(workflow.jobs).flatMap(({ steps }) => steps)) {
		if (uses) expect(uses).toMatch(/@[0-9a-f]{40}$/)
		// What somebody typed, or a job answered, reaches a script as a variable, never as a part of the script.
		if (run) expect(run).not.toContain('${{')
	}
})

test('no job keeps a token or takes what another run left, `plan` fetches no package, and no install script runs', () => {
	const steps = Object.values(workflow.jobs).flatMap(({ steps }) => steps)
	const using = (action: string) => steps.filter(({ uses }) => uses?.startsWith(`${action}@`))
	expect([using('actions/checkout').length, using('oven-sh/setup-bun').length]).toEqual([2, 2])
	for (const step of using('actions/checkout')) expect(step.with).toMatchObject({ 'persist-credentials': false })
	for (const step of using('oven-sh/setup-bun')) expect(step.with).toEqual({ 'bun-version': expect.stringMatching(/^\d+\.\d+\.\d+$/), 'no-cache': true })
	expect(steps.filter(({ uses }) => uses?.includes('cache'))).toEqual([])

	const lines = steps.flatMap(({ run }) => run?.split('\n').map((line) => line.trim()) ?? [])
	for (const line of step('plan', 'Which commit, as which version').trim().split('\n')) expect(line).toContain('--no-install')
	expect(lines.filter((line) => line.startsWith('bun install'))).toEqual(['bun install --frozen-lockfile --ignore-scripts'])
})

test('what is built is the planned commit, and the files that are not built are held against the job that installs nothing', () => {
	const { build, publish } = workflow.jobs
	expect(build!.steps[0]!.with!.ref).toBe('${{ needs.plan.outputs.commit }}')
	expect(build!.steps.find(({ name }) => name === 'This is the planned commit')!.env).toEqual({ COMMIT: '${{ needs.plan.outputs.commit }}' })
	expect(publish!.steps.find(({ name }) => name === 'The files are what was planned and built')!.env).toEqual({
		MAIN: '${{ needs.build.outputs.main }}',
		MANIFEST: '${{ needs.plan.outputs.manifest }}',
		STYLES: '${{ needs.plan.outputs.styles }}'
	})
	expect(workflow.concurrency['cancel-in-progress']).toBe(false)
})

// Linux alone, as the job itself is: its shell needs GNU's find.
describe.skipIf(process.platform !== 'linux')('publish', () => {
	const COMMIT = 'c'.repeat(40)
	const files = { 'main.js': 'x'.repeat(1000), 'manifest.json': '{"version": "0.2.0"}', 'styles.css': '.ox {}' }
	const sum = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex')
	let work = ''
	let runs = 0

	/** Answers as `gh` does: how the commit stands to next (NEXT), and `tag` holds where the version's tag points, once it is there. `gh` is called with $PWD at the job's folder. */
	const GH = `#!/bin/bash
printf '%s\\n' "$*" >> calls
if [ "$1 $2" = "release create" ]; then echo "\${MADE_AT:-$COMMIT}" > tag; echo https://example.org/made; exit 0; fi
if [[ "$2" == */compare/next...$COMMIT ]]; then
	if [ "$NEXT" = silent ]; then echo '{"message":"Bad Gateway"}'; echo "gh: HTTP 502" >&2; exit 1; fi
	echo "\${NEXT:-behind}"; exit 0
fi
if [ -n "$DOWN" ]; then echo "gh: HTTP 502" >&2; exit 1; fi
if [ ! -f tag ]; then echo '{"message":"Not Found"}'; echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi
cat tag
`
	beforeEach(async () => {
		work = join(dir, `publish-${++runs}`)
		for (const [name, text] of Object.entries(files)) await Bun.write(join(work, 'dist', name), text)
		await Bun.write(join(work, 'bin/gh'), GH)
		await chmod(join(work, 'bin/gh'), 0o755)
	})

	/** Runs a step as GitHub does; its output and how it ended. */
	async function runStep(name: string, cwd: string, env: Record<string, string> = {}, job = 'publish'): Promise<{ code: number; text: string }> {
		await Bun.write(join(work, 'step.sh'), step(job, name))
		const child = Bun.spawn(['bash', '-e', join(work, 'step.sh')], {
			cwd,
			stdout: 'pipe',
			stderr: 'pipe',
			env: {
				PATH: `${join(work, 'bin')}${delimiter}${process.env.PATH}`,
				GITHUB_REPOSITORY: 'o/r',
				GITHUB_STEP_SUMMARY: join(work, 'summary.md'),
				VERSION: '0.2.0',
				COMMIT,
				TITLE: 'Project Oxidian 0.2.0',
				NOTES: 'Project Oxidian 0.2.0.',
				MAIN: sum(files['main.js']),
				MANIFEST: sum(files['manifest.json']),
				STYLES: sum(files['styles.css']),
				...env
			}
		})
		const [text, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
		return { code, text: text + err }
	}
	const check = (env?: Record<string, string>) => runStep('The files are what was planned and built', join(work, 'dist'), env)
	const release = (env?: Record<string, string>) => runStep('Release, held back', work, env)
	const calls = async () => (await Bun.file(join(work, 'calls')).text()).trim().split('\n')

	test(
		'the three files as they were built pass',
		async () => {
			const { code, text } = await check()
			expect(text).toContain(`${sum(files['main.js'])}  main.js`)
			expect(code).toBe(0)
		},
		LIMIT_MS
	)

	test(
		'a file changed, missing, one more, or a link is refused',
		async () => {
			const dist = join(work, 'dist')
			for (const [name, text] of Object.entries(files)) {
				await Bun.write(join(dist, name), text + ' ')
				expect(await check()).toMatchObject({ code: 1, text: expect.stringContaining(`::error::${name} isn't the one`) })
				await Bun.write(join(dist, name), text)
			}
			await Bun.write(join(dist, 'more/x.js'), '')
			expect((await check()).code).toBe(1)
			await rm(join(dist, 'more'), { recursive: true })
			await Bun.write(join(work, 'elsewhere'), files['styles.css'])
			await rm(join(dist, 'styles.css'))
			expect((await check()).code).toBe(1)
			await symlink(join(work, 'elsewhere'), join(dist, 'styles.css'))
			expect((await check()).code).toBe(1)
		},
		LIMIT_MS
	)

	test(
		'sums that never came, and a manifest of another version, are refused',
		async () => {
			expect((await check({ MAIN: '' })).code).toBe(1)
			expect(await check({ VERSION: '0.3.0' })).toMatchObject({ code: 1, text: expect.stringContaining("manifest.json isn't of 0.3.0") })
		},
		LIMIT_MS
	)

	test(
		'a release is made of exactly that commit, never marked latest, and the page says what to do next',
		async () => {
			expect((await release()).code).toBe(0)
			expect((await calls())[2]).toBe(
				`release create 0.2.0 dist/main.js dist/manifest.json dist/styles.css --repo o/r --target ${COMMIT} --latest=false --title Project Oxidian 0.2.0 --notes Project Oxidian 0.2.0.`
			)
			const page = await Bun.file(join(work, 'summary.md')).text()
			for (const said of [COMMIT, ...Object.values(files).map(sum), 'gh release edit 0.2.0 --repo o/r --latest\n']) expect(page).toContain(said)
		},
		LIMIT_MS
	)

	test(
		'nothing is made when the tag is there, or when GitHub gives no answer',
		async () => {
			expect(await release({ DOWN: '1' })).toMatchObject({ code: 1, text: expect.stringContaining("Can't tell") })
			await Bun.write(join(work, 'tag'), COMMIT)
			expect(await release()).toMatchObject({ code: 1, text: expect.stringContaining('already released') })
			expect((await calls()).some((call) => call.startsWith('release'))).toBe(false)
		},
		LIMIT_MS
	)

	test(
		'nothing is made of a commit that is not on next now, as when this job alone is run again',
		async () => {
			for (const NEXT of ['ahead', 'diverged', ' ', 'silent']) {
				expect(await release({ NEXT })).toMatchObject({ code: 1, text: expect.stringContaining("isn't on next any more") })
			}
			expect((await calls()).some((call) => call.startsWith('release'))).toBe(false)
			expect((await release({ NEXT: 'identical' })).code).toBe(0)
		},
		LIMIT_MS
	)

	test(
		'a build of another commit than the planned one is refused',
		async () => {
			await git(work, 'init', '--quiet')
			await git(work, 'commit', '--quiet', '--allow-empty', '-m', 'a')
			const at = (COMMIT: string) => runStep('This is the planned commit', work, { COMMIT }, 'build')
			expect((await at(await git(work, 'rev-parse', 'HEAD'))).code).toBe(0)
			expect(await at(COMMIT)).toMatchObject({ code: 1, text: expect.stringContaining(`not ${COMMIT}`) })
		},
		LIMIT_MS
	)

	test(
		'nothing the build said is a command to the runner',
		async () => {
			await Bun.write(join(work, 'dist', 'x\n::warning::x'), '')
			const odd = await check()
			await rm(join(work, 'dist', 'x\n::warning::x'))
			const { text } = await check({ MAIN: 'x\n::warning::x' })
			for (const said of [odd.text, text]) {
				expect(said).toContain('> ::warning::x')
				expect(said.split('\n').filter((line) => line.startsWith('::') && !line.startsWith('::error::'))).toEqual([])
			}
		},
		LIMIT_MS
	)

	test(
		'a tag that ends up on another commit turns the run red',
		async () => {
			expect(await release({ MADE_AT: 'd'.repeat(40) })).toMatchObject({ code: 1, text: expect.stringContaining("don't mark it latest") })
		},
		LIMIT_MS
	)
})
