/*
	──────────────────────────────
	      Plugin release: the rules
	──────────────────────────────
	What the "Plugin release" workflow goes by before it publishes, and what plugin/scripts/release.ts shares
	with it: what a release is called, and when there is none.

	  bun scripts/plugin-release.ts plan          which commit is released, as which version. Refuses, with a plain
	                                              sentence, whatever can't be released
	  bun scripts/plugin-release.ts built <dir>   lays the three files of a release into <dir>, once the build is done

	→ KEY: `plan` runs in a job that has installed nothing, so nothing here may import a package. What it answers is
	  what the publishing job holds the built files against.
*/

import { join } from 'node:path'

const repo = join(import.meta.dir, '..')

/** The branch releases are made from, which is also the repository's default branch. */
const BRANCH = 'next'
const WORKFLOWS = '.github/workflows'
const VERSION = /^\d+\.\d+\.\d+$/

/** The files of a release, by name, and where a build leaves each. */
export const RELEASE_FILES = { 'main.js': 'plugin/dist/main.js', 'manifest.json': 'plugin/manifest.json', 'styles.css': 'plugin/styles.css' } as const

export const releaseTitle = (version: string): string => `Project Oxidian ${version}`
export const releaseNotes = (version: string): string => `Project Oxidian ${version}.`
export const alreadyReleased = (version: string): string =>
	`Plugin ${version} is already released: add a changeset for @oxidian/plugin ("bun changeset") first.`

/** What is wrong with a built main.js, or null. */
export const mainFault = (main: string): string | null => (main.length < 1000 ? 'dist/main.js looks empty.' : null)

/** The parsed files that name the plugin's version. */
export interface Named {
	/** plugin/package.json, which Changesets raises. */
	package: { version: string }
	/** plugin/manifest.json, which is released. */
	manifest: { version: string; minAppVersion: string }
	/**
	 * The repository's own manifest.json. For a plugin in Obsidian's own list, Obsidian takes the newest version from here:
	 * were Oxidian in it, a release would be out as soon as it is made, held back or not.
	 */
	root: unknown
	/** versions.json: for each version the oldest Obsidian it runs in. */
	versions: Record<string, string>
}

/**
 * What isn't in step between the files that name the version. The Version workflow writes all of them.
 *
 * @returns a sentence for each fault; none when that commit can be released
 */
export function versionFaults({ package: { version: raised }, manifest, root, versions }: Named): string[] {
	const { version, minAppVersion } = manifest
	if (!VERSION.test(version)) return [`plugin/manifest.json's version is no release's: ${version}.`]
	const faults: string[] = []
	if (raised !== version) faults.push(`plugin/package.json says ${raised}, plugin/manifest.json ${version}.`)
	if (!Bun.deepEquals(root, manifest)) faults.push(`manifest.json isn't plugin/manifest.json of ${version}.`)
	if (versions[version] !== minAppVersion) faults.push(`versions.json doesn't say that ${version} runs from Obsidian ${minAppVersion} on.`)
	return faults
}

/** What the workflow was started with. */
export interface Asked {
	/** The checkout, with the whole of the branch it was started on in it. */
	dir: string
	/** The ref it was started on. */
	ref: string
	/** The commit asked for; empty for the tip of `next`. */
	commit: string
	/** The tip of the ref when it was started. */
	tip: string
}

/** What is to be released. */
export interface Release {
	commit: string
	version: string
	title: string
	notes: string
	/** sha256 of the two files that aren't built, as the commit has them. */
	manifest: string
	styles: string
}

const sha256 = (bytes: Uint8Array): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex')

/**
 * Settles what is released.
 *
 * @throws with the sentence for whoever started it, when that can't be released
 */
export async function plan({ dir, ref, commit: asked, tip }: Asked): Promise<Release> {
	const run = async (...args: string[]) => {
		const child = Bun.spawn(['git', ...args], { cwd: dir, stdout: 'pipe', stderr: 'pipe' })
		const [out, err, code] = await Promise.all([new Response(child.stdout).bytes(), new Response(child.stderr).text(), child.exited])
		return { out, err: err.trim(), code }
	}
	const git = async (...args: string[]) => {
		const { out, err, code } = await run(...args)
		if (code !== 0) throw new Error(`git ${args[0]}: ${err}`)
		return out
	}
	const text = async (...args: string[]) => new TextDecoder().decode(await git(...args))

	if (ref !== `refs/heads/${BRANCH}`) throw new Error(`The plugin is released from ${BRANCH}, not from ${ref}.`)

	// Checked before git sees it: nothing but a whole commit id gets there.
	const commit = asked || tip
	if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('That is no commit: give all 40 characters of it, or nothing for the tip of next.')
	const on = `refs/remotes/origin/${BRANCH}`
	// → GOTCHA: fetched anew, by force. actions/checkout sets this ref back to the commit the run was STARTED at, and a run
	//   can wait, or be started again for 30 days: a commit taken back from `next` meanwhile would still seem to be on it.
	await git('fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${BRANCH}:${on}`)
	// Not there at all, or on another branch: git ends with another code for each, and neither is released.
	if ((await run('merge-base', '--is-ancestor', commit, on)).code !== 0) throw new Error(`${commit} is no commit of ${BRANCH}.`)

	const file = (path: string) => git('show', `${commit}:${path}`)
	const json = async (path: string) => JSON.parse(new TextDecoder().decode(await file(path)))
	const [manifest, styles] = [await file(RELEASE_FILES['manifest.json']), await file(RELEASE_FILES['styles.css'])]
	const named: Named = {
		package: await json('plugin/package.json'),
		manifest: await json(RELEASE_FILES['manifest.json']),
		root: await json('manifest.json'),
		versions: await json('versions.json')
	}
	const { version } = named.manifest
	const faults = versionFaults(named)
	if (faults.length > 0)
		throw new Error(`${faults.join(' ')} The Version workflow writes these files: add a changeset ("bun changeset") and let it raise the version.`)

	if ((await text('ls-remote', 'origin', `refs/tags/${version}`)).trim() !== '') throw new Error(alreadyReleased(version))

	// → GOTCHA: GitHub lets no workflow's own token make a release of a commit with a workflow file that the default
	//   branch hasn't, or has otherwise. Its answer is only "Not Found", and only after everything was built.
	const others = (await text('diff', '--name-only', '--no-renames', '--diff-filter=d', on, commit, '--', WORKFLOWS)).trim()
	if (others !== '') {
		throw new Error(
			`GitHub refuses a release of ${commit}, as next has these workflows otherwise by now: ${others.split('\n').join(', ')}. Release a newer commit.`
		)
	}

	return { commit, version, title: releaseTitle(version), notes: releaseNotes(version), manifest: sha256(manifest), styles: sha256(styles) }
}

/**
 * Lays the files of a release into a folder.
 *
 * @param from - the repository, built
 * @param to - the folder
 * @returns the sha256 of its main.js
 * @throws when that build can't be released
 */
export async function layOut(from: string, to: string): Promise<string> {
	const fault = mainFault(await Bun.file(join(from, RELEASE_FILES['main.js'])).text())
	if (fault) throw new Error(fault)
	for (const [name, path] of Object.entries(RELEASE_FILES)) await Bun.write(join(to, name), Bun.file(join(from, path)))
	return sha256(await Bun.file(join(to, 'main.js')).bytes())
}

/** Writes a job's outputs, each on a line of its own. */
async function answer(outputs: Record<string, string>): Promise<void> {
	const file = process.env.GITHUB_OUTPUT
	if (!file) throw new Error("GITHUB_OUTPUT isn't set: this runs in GitHub Actions only.")
	await Bun.write(
		file,
		Object.entries(outputs)
			.map(([name, value]) => `${name}=${value}\n`)
			.join('')
	)
}

if (import.meta.main) {
	const [command, dir] = process.argv.slice(2)
	try {
		if (command === 'plan') {
			const { GITHUB_REF: ref = '', GITHUB_SHA: tip = '', COMMIT: commit = '' } = process.env
			const release = await plan({ dir: repo, ref, commit, tip })
			await answer({ ...release })
			console.log(`::notice title=Plugin ${release.version}::to be built from ${release.commit}.`)
		} else if (command === 'built' && dir) {
			await answer({ main: await layOut(repo, dir) })
		} else throw new Error('usage: bun scripts/plugin-release.ts plan | built <dir>')
	} catch (error) {
		const said = error instanceof Error ? error.message : String(error)
		console.error(`::error::${said.replaceAll('\n', '%0A')}`)
		process.exit(1)
	}
}
