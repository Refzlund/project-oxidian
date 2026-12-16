/*
	──────────────────────────────
	   Publishing the free APK
	──────────────────────────────
	Puts a signed release APK on the public releases repository, where the app's updater finds it
	(`update/Updater.kt`): a GitHub release tagged `v<version>`, holding the APK and its SHA256SUMS.

	  bun scripts/release-apk.ts <signed.apk> [--notes <file.md>] [--repo owner/name]          checks, shows the plan
	  bun scripts/release-apk.ts <signed.apk> [--notes <file.md>] [--repo owner/name] --yes    and publishes it

	→ KEY: publishing is the owner's step. Without --yes nothing is published (the checks only read the
	  repository's list of releases).
	→ KEY: what a release is, is decided in ONE pure function, `decide`: the refusals, the files, SHA256SUMS
	  and the --yes gate. `release` gathers what `decide` needs and carries out its decision; the tests run
	  both, with stand-ins for the tools.
	→ KEY: it refuses an APK the phones can't update to, or that would stop them updating: another
	  package (a `.debug` test build), a version other than tauri.conf.json's, one signed with Android's
	  debug key or any key but Uidini's release key (RELEASE_CERT_SHA256), or a Google Play build
	  (OXIDIAN_FLAVOR=play, perhaps left in gradle.properties), which has no updater: phones that took it
	  would never update again; or one whose updater checks another repository than the one it's
	  published to (OXIDIAN_UPDATE_REPO left set), read from its manifest; or a version that isn't plain
	  numbers, or isn't newer than every release already there.
	→ GOTCHA: a release signed with another key is not just refused by phones that have the app. The
	  README's link would install it on new phones, which could then never take a correctly signed
	  update. That is why the certificate is pinned rather than trusted.
	→ Needs `gh` signed in to an account that may create releases there, and Android's build-tools
	  (aapt2, apksigner) under ANDROID_HOME.
*/

import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** The app's package: the release build's (a test build adds `.debug`). */
export const PACKAGE = 'com.uidini.oxidian.companion'
/** The releases repository the app checks (build.gradle.kts `UPDATE_REPO`). */
export const DEFAULT_REPO = 'Refzlund/oxidian-companion'

/** The APK's name in every release besides its versioned one, so one link always downloads the newest. */
export const LATEST_NAME = 'oxidian-companion.apk'

/** The checksum file every release carries, which the app's updater reads (`Updates.SUMS_NAME`). */
export const SUMS_NAME = 'SHA256SUMS'

/**
 * The SHA-256 of Uidini's release certificate (`CN=Uidini, O=Uidini`), as `apksigner verify --print-certs`
 * prints it for v0.1.0 and v0.1.1. Every release must be signed with it: Android and the app's own check
 * (`Refusal.OTHER_SIGNER`) refuse an update signed with anything else.
 */
export const RELEASE_CERT_SHA256 = 'dcd5c5b5e3f398efd4e64ddaf307d107bf6f2160ac5e242b38854bed7ba9ddf9'

/**
 * @description The link that always downloads the newest release's APK (GitHub's `latest/download`), as the
 * repository's README gives it: one tap on a phone starts the download.
 */
export const latestDownload = (repo: string) => `https://github.com/${repo}/releases/latest/download/${LATEST_NAME}`

/** The permission only the free APK declares, for its updater (the Play build lacks it). */
const INSTALL_PERMISSION = 'android.permission.REQUEST_INSTALL_PACKAGES'

/** How the command is used, printed for `--help` and when no APK is named. */
const USAGE = '\n  bun scripts/release-apk.ts <signed.apk> [--notes <file.md>] [--repo owner/name] [--yes]\n\n  Checks the APK and shows the release; --yes publishes it on GitHub.\n'

/*
	──────────────────────────────
	   Reading the APK
	──────────────────────────────
*/

/** What `aapt2 dump badging` says about an APK, as far as a release cares. */
export interface Badging {
	packageName: string
	versionName: string
	versionCode: number
	/** It declares the install permission: the free APK (`direct`), whose updater can install the next one. */
	updates: boolean
}

/** @description Reads the package line of `aapt2 dump badging`; null when there is none. */
export function parseBadging(text: string): Badging | null {
	const line = text.split('\n').find((l) => l.startsWith('package:'))
	if (!line) return null
	const field = (name: string) => new RegExp(`${name}='([^']*)'`).exec(line)?.[1]
	const packageName = field('name')
	const versionName = field('versionName')
	const versionCode = Number(field('versionCode'))
	const updates = text.split('\n').some((l) => l.startsWith('uses-permission:') && l.includes(`'${INSTALL_PERMISSION}'`))
	return packageName && versionName && Number.isFinite(versionCode) ? { packageName, versionName, versionCode, updates } : null
}

/**
 * @description The SHA-256 digest of each signer's certificate in `apksigner verify --print-certs`' output,
 * lower-case, in signer order; empty when it names none. A signer is `Signer #1`, or, in apksigner versions that
 * print a signer per SDK range, `Signer (minSdkVersion=…, maxSdkVersion=…)`.
 */
export function signerDigests(certificates: string): string[] {
	return [...certificates.matchAll(/^\s*Signer (?:#\d+|\([^)\n]*\)) certificate SHA-256 digest: ([0-9a-f]+)\s*$/gim)].map((match) => match[1].toLowerCase())
}

/**
 * @description Why an APK can't be released as `version`, or null when it can.
 * @param badging - what aapt2 read from it
 * @param certificates - `apksigner verify --print-certs`' output (it verified)
 */
export function releaseProblem(badging: Badging | null, version: string, certificates: string): string | null {
	if (!badging) return 'aapt2 could not read the APK.'
	if (badging.packageName !== PACKAGE) return `It is ${badging.packageName}, not ${PACKAGE} (a test build?). Build a release APK.`
	if (!badging.updates) return 'It is the Google Play build (no updater): phones that installed it would never update again. Build with OXIDIAN_FLAVOR=direct.'
	if (badging.versionName !== version) return `It is version ${badging.versionName}, but tauri.conf.json says ${version}. Build again after setting the version.`
	if (/CN=Android Debug/i.test(certificates)) return 'It is signed with Android’s debug key. Set OXIDIAN_KEYSTORE and its passwords, and build again.'

	const signers = signerDigests(certificates)
	if (signers.length !== 1 || signers[0] !== RELEASE_CERT_SHA256) {
		const found = signers.length ? signers.join(' and ') : 'no certificate apksigner named'
		return `It is signed with ${found}, not Uidini's release key (${RELEASE_CERT_SHA256}). Phones that have the app would refuse it, and new phones that install it could never take a correctly signed update. Sign it with the release keystore. apksigner printed:\n${certificates.trim() || '(nothing)'}`
	}
	return null
}

/**
 * @description The releases repository an APK's updater checks: its manifest's `oxidian.updateRepo`, from
 * `aapt2 dump xmltree <apk> --file AndroidManifest.xml`; null when it has none.
 */
export function updateRepoOf(xmltree: string): string | null {
	const lines = xmltree.split('\n')
	const at = lines.findIndex((l) => l.includes('="oxidian.updateRepo"'))
	if (at < 0) return null
	// The meta-data's value is the next attribute line.
	const value = /:value\(0x[0-9a-f]+\)="([^"]*)"/.exec(lines[at + 1] ?? '')
	return value ? value[1] : null
}

/** @description Why an APK may not be published to `repo`: its updater checks another one (or none). */
export function repoProblem(apkRepo: string | null, repo: string): string | null {
	if (apkRepo === null) return 'It names no releases repository (built before the updater?). Build again.'
	if (apkRepo.toLowerCase() !== repo.toLowerCase()) return `Its updater checks ${apkRepo}, but it would be published to ${repo}: phones that took it would look in the wrong place. Unset OXIDIAN_UPDATE_REPO (or pass --repo ${apkRepo}) and build again.`
	return null
}

/*
	──────────────────────────────
	   Versions
	──────────────────────────────
	Compared exactly as the app's updater compares them (`Updates.isNewer`), since a release only reaches a
	phone when the phone finds it newer.
*/

/** A version's dotted numbers, as `Updates.numbers` reads them: a leading `v` and anything after `-`/`+` dropped, a non-number part 0. */
function versionNumbers(version: string): number[] {
	return version
		.replace(/^v/, '')
		.split(/[-+]/)[0]
		.split('.')
		.map((part) => (/^\d+$/.test(part.trim()) ? Number(part.trim()) : 0))
}

/**
 * @description Orders two versions as the app's updater does: by their dotted numbers in turn, a missing
 * part counting as 0 (`0.10.0` is after `0.9.3`; `0.2.0-beta` is the same as `0.2.0`).
 * @returns negative when `a` is older than `b`, 0 when the app can't tell them apart, positive when newer
 */
export function compareVersions(a: string, b: string): number {
	const x = versionNumbers(a)
	const y = versionNumbers(b)
	for (let i = 0; i < Math.max(x.length, y.length); i++) {
		const difference = (x[i] ?? 0) - (y[i] ?? 0)
		if (difference !== 0) return difference
	}
	return 0
}

/**
 * @description Why `version` may not be published beside the releases already there, or null when it may.
 * @param published - the tags of the repository's published releases (`v0.1.1`)
 */
export function versionProblem(version: string, published: string[]): string | null {
	// The app ignores a suffix, so phones on `0.2.0-beta` would never be offered `0.2.0`.
	if (!/^\d+\.\d+\.\d+$/.test(version)) return `Version ${version} isn't plain numbers (like 0.2.0). The app ignores anything after a "-", so phones on it would never be offered the plain version. Set a plain version in tauri.conf.json.`
	const notOlder = published.find((tag) => compareVersions(version, tag) <= 0)
	if (notOlder) return `${notOlder} is already published, and ${version} isn't newer. Add a changeset for @oxidian/app and let the Version workflow raise it ("bun changeset"): an older release would become the README's download while the phones ignore it.`
	return null
}

/*
	──────────────────────────────
	   The decision
	──────────────────────────────
*/

/** What the command line asks for. */
export interface Request {
	/** The signed APK to release; undefined when none was named. */
	apk?: string
	/** A Markdown file for the release's description. */
	notes?: string
	/** `owner/name` of the releases repository. */
	repo: string
	/** `--yes`: publish, rather than only check and show the release. */
	yes: boolean
	/** `--help`: only show how the command is used. */
	help: boolean
}

/** @description Reads the command line: the first argument that is neither a flag nor a flag's value is the APK. */
export function parseArgs(args: string[]): Request {
	const valued = new Set(['--notes', '--repo'])
	const request: Request = { repo: DEFAULT_REPO, yes: false, help: false }
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]
		if (valued.has(arg)) {
			const value = args[++i]
			if (arg === '--notes') request.notes = value
			else if (value) request.repo = value
		} else if (arg === '--yes') request.yes = true
		else if (arg === '--help') request.help = true
		else if (!arg.startsWith('--')) request.apk ??= arg
	}
	return request
}

/** What was found out about the APK and the releases repository: everything `decide` judges. */
export interface Findings {
	/** tauri.conf.json's version: the one being released. */
	version: string
	/** aapt2's reading of the APK; null when it couldn't read it. */
	badging: Badging | null
	/** apksigner's verdict: whether the signature verified, and what it printed (the certificates, or why not). */
	signature: { verified: boolean; output: string }
	/** The repository the APK's updater checks, from its manifest; null when it names none. */
	updateRepo: string | null
	/** The tags of the releases already published in the releases repository. */
	published: string[]
	/** The APK's SHA-256, lower-case hex. */
	sha256: string
}

/** One file of a release: put together in the work folder, then uploaded under its name. */
export interface ReleaseFile {
	/** Its name in the release. */
	name: string
	/** Its contents: this text, or null for the APK's own bytes. */
	text: string | null
}

/** What publishing a release does: the files it uploads, and the `gh` command that uploads them. */
export interface ReleasePlan {
	/** The release's tag, `v<version>`. */
	tag: string
	/** The release's files, in upload order. */
	files: ReleaseFile[]
	/** `gh`'s arguments that create the release from the files in the work folder. */
	gh: string[]
}

/**
 * @description The release of a checked APK. The APK goes up twice: named for its version (what the app's
 * updater takes) and under the fixed name the README's link downloads from every release (`latestDownload`),
 * with a SHA256SUMS naming both. It is marked latest, which `versionProblem` makes true.
 * @param dir - the work folder the files are put together in
 */
export function releasePlan(version: string, sha256: string, repo: string, notes: string | undefined, dir: string): ReleasePlan {
	const tag = `v${version}`
	const apks = [`oxidian-companion-${version}.apk`, LATEST_NAME]
	const files: ReleaseFile[] = [
		...apks.map((name) => ({ name, text: null })),
		{ name: SUMS_NAME, text: apks.map((name) => sumsLine(sha256, name)).join('') }
	]
	const notesArgs = notes ? ['--notes-file', notes] : ['--notes', '']
	const gh = ['release', 'create', tag, ...files.map((file) => join(dir, file.name)), '--repo', repo, '--title', `Project Oxidian Companion App ${version}`, '--latest', ...notesArgs]
	return { tag, files, gh }
}

/** What to do with a checked APK: refuse it, or put its release together, published only when asked. */
export type Decision = { refusal: string } | { plan: ReleasePlan; publish: boolean }

/**
 * @description The whole judgement of a release: why the APK is refused, or its release and whether to
 * publish it (only with `--yes`).
 * @param dir - the work folder the release's files are put together in
 */
export function decide(request: Request, findings: Findings, dir: string): Decision {
	const unsigned = findings.signature.verified ? null : `apksigner says the APK is not properly signed:\n${findings.signature.output.trim()}`
	const refusal =
		unsigned ??
		releaseProblem(findings.badging, findings.version, findings.signature.output) ??
		repoProblem(findings.updateRepo, request.repo) ??
		versionProblem(findings.version, findings.published)
	if (refusal) return { refusal }
	return { plan: releasePlan(findings.version, findings.sha256, request.repo, request.notes, dir), publish: request.yes }
}

/** @description The SHA256SUMS line for a file, as `sha256sum` writes it. */
export function sumsLine(sha256: string, name: string): string {
	return `${sha256}  ${name}\n`
}

/*
	──────────────────────────────
	   Carrying it out
	──────────────────────────────
*/

/** The world `release` works in: the version being released, its work folder, and the tools it runs. Tests pass stand-ins. */
export interface ReleaseIO {
	/** tauri.conf.json's version. */
	version: string
	/** The work folder the release's files are put together in. */
	dir: string
	/** `aapt2 dump badging`'s output for the APK ('' when it fails). */
	badging(apk: string): Promise<string>
	/** `apksigner verify --print-certs`: whether it verified, and its output (stderr when it didn't). */
	signature(apk: string): Promise<{ verified: boolean; output: string }>
	/** `aapt2 dump xmltree … --file AndroidManifest.xml`'s output ('' when it fails). */
	manifest(apk: string): Promise<string>
	/** The tags of the repository's published releases. */
	published(repo: string): Promise<string[]>
	/** Runs `gh` with these arguments; throws when it fails. */
	gh(args: string[]): Promise<void>
	/** Prints for the person. */
	log(text: string): void
	/** Prints why nothing was released. */
	error(text: string): void
}

/**
 * @description Checks an APK and shows its release, and publishes it with `--yes`: the command itself.
 * @returns the exit code: 0 when it was shown or published (or for `--help`), 1 when it was refused
 * @example await release(['app.apk', '--notes', 'new.md'], io)
 */
export async function release(args: string[], io: ReleaseIO): Promise<number> {
	const request = parseArgs(args)
	if (request.help) {
		io.log(USAGE)
		return 0
	}
	// No APK is a mistake, not a request for help: a CI step that found none must fail, not pass quietly.
	if (!request.apk) return refuse(io, `Name the signed APK to release.\n${USAGE}`)
	if (!(await Bun.file(request.apk).exists())) return refuse(io, `${request.apk} does not exist.`)
	if (request.notes && !(await Bun.file(request.notes).exists())) return refuse(io, `${request.notes} does not exist.`)

	const bytes = await Bun.file(request.apk).bytes()
	const sha256 = new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
	const decision = decide(request, await findOut(request, request.apk, sha256, io), io.dir)
	if ('refusal' in decision) return refuse(io, decision.refusal)

	await writeFiles(decision.plan, bytes, io.dir)
	io.log(describe(decision.plan, request, bytes.length, sha256))
	if (!decision.publish) {
		io.log('  Checked. Nothing was published: run again with --yes to publish.\n')
		return 0
	}
	await io.gh(decision.plan.gh)
	io.log(`\n  Published: https://github.com/${request.repo}/releases/tag/${decision.plan.tag}\n  Download:  ${latestDownload(request.repo)}\n`)
	return 0
}

/** @description Runs the tools on the APK and asks for the repository's releases: what `decide` needs. */
async function findOut(request: Request, apk: string, sha256: string, io: ReleaseIO): Promise<Findings> {
	return {
		version: io.version,
		badging: parseBadging(await io.badging(apk)),
		signature: await io.signature(apk),
		updateRepo: updateRepoOf(await io.manifest(apk)),
		published: await io.published(request.repo),
		sha256
	}
}

/** @description Puts the release's files together in `dir` (the APK's bytes for each APK file). */
async function writeFiles(plan: ReleasePlan, bytes: Uint8Array, dir: string): Promise<void> {
	mkdirSync(dir, { recursive: true })
	await Promise.all(plan.files.map((file) => Bun.write(join(dir, file.name), file.text ?? bytes)))
}

/**
 * @description The release as the person reads it before anything is published.
 * @param size - the APK's size in bytes
 */
function describe(plan: ReleasePlan, request: Request, size: number, sha256: string): string {
	const rows = plan.files.map((file) => {
		if (file.name === SUMS_NAME) return `    ${file.name.padEnd(34)} ${sha256}`
		if (file.name === LATEST_NAME) return `    ${file.name.padEnd(34)} the same file, for ${latestDownload(request.repo)}`
		return `    ${file.name.padEnd(34)} ${(size / 1_000_000).toFixed(1)} MB`
	})
	return [`\n  Release ${plan.tag} on github.com/${request.repo}`, ...rows, `    ${'notes'.padEnd(34)} ${request.notes ?? '(none)'}`, ''].join('\n')
}

/** @description Says why nothing was released. */
function refuse(io: ReleaseIO, reason: string): number {
	io.error(`\n  Not released: ${reason}\n`)
	return 1
}

/*
	──────────────────────────────
	   The real tools
	──────────────────────────────
*/

/**
 * Android's build-tools folder, or a failure that says what's missing: the version named by `BUILD_TOOLS` when it is
 * installed (the release workflow sets it, and signs with that version), else the newest.
 * → GOTCHA: GitHub's runners come with several build-tools preinstalled; taking the newest there checked the APK
 *   with a different apksigner than the one that signed it (run 48845342117).
 */
function buildTools(): string {
	const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
	if (!sdk) fail('Set ANDROID_HOME to the Android SDK (aapt2 and apksigner are needed).')
	const named = process.env.BUILD_TOOLS
	if (named && existsSync(join(sdk, 'build-tools', named))) return join(sdk, 'build-tools', named)
	const versions = readdirSync(join(sdk, 'build-tools')).sort(compareVersions)
	if (!versions.length) fail(`No build-tools in ${sdk}.`)
	return join(sdk, 'build-tools', versions[versions.length - 1])
}

/** Stops with a message for the person (not a stack: these are their setup to fix). */
function fail(message: string): never {
	console.error(`\n  Not released: ${message}\n`)
	process.exit(1)
}

/**
 * @description The tags of a repository's published (not draft) releases, from GitHub's API as the phones read
 * it, every page of it; with GH_TOKEN when it is set, so CI isn't held to the anonymous rate limit.
 * @param get - how a page is fetched: `fetch`, or a stand-in in the tests
 */
export async function publishedTags(repo: string, get: (url: string, init: RequestInit) => Promise<Response> = fetch): Promise<string[]> {
	const headers: Record<string, string> = { accept: 'application/vnd.github+json' }
	if (process.env.GH_TOKEN) headers.authorization = `Bearer ${process.env.GH_TOKEN}`
	const tags: string[] = []
	for (let page = 1; ; page++) {
		const response = await get(`https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`, { headers })
		if (!response.ok) fail(`GitHub would not list ${repo}'s releases (HTTP ${response.status}), so it can't tell whether this version is newer.`)
		const releases = (await response.json()) as { tag_name: string; draft: boolean }[]
		tags.push(...releases.filter((found) => !found.draft).map((found) => found.tag_name))
		if (releases.length < 100) return tags
	}
}

/** @description The real world: Android's build-tools under ANDROID_HOME, GitHub, and the console. */
function systemIO(version: string): ReleaseIO {
	let tools: string | undefined
	const tool = (name: string) => join((tools ??= buildTools()), name)
	const apksigner = process.platform === 'win32' ? 'apksigner.bat' : 'apksigner'
	return {
		version,
		dir: join(tmpdir(), `oxidian-release-${version}`),
		badging: async (apk) => (await Bun.$`${tool('aapt2')} dump badging ${apk}`.quiet().nothrow()).stdout.toString(),
		signature: async (apk) => {
			const verified = await Bun.$`${tool(apksigner)} verify --print-certs ${apk}`.quiet().nothrow()
			return { verified: verified.exitCode === 0, output: (verified.exitCode === 0 ? verified.stdout : verified.stderr).toString() }
		},
		manifest: async (apk) => (await Bun.$`${tool('aapt2')} dump xmltree ${apk} --file AndroidManifest.xml`.quiet().nothrow()).stdout.toString(),
		published: (repo) => publishedTags(repo),
		gh: async (args) => {
			await Bun.$`gh ${args}`
		},
		log: (text) => console.log(text),
		error: (text) => console.error(text)
	}
}

if (import.meta.main) {
	const version: string = (await Bun.file(join(import.meta.dir, '..', 'src-tauri', 'tauri.conf.json')).json()).version
	process.exitCode = await release(Bun.argv.slice(2), systemIO(version))
}
