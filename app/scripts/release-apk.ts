/*
	──────────────────────────────
	   Publishing the free APK
	──────────────────────────────
	Puts a signed release APK on the public releases repository, where the app's updater finds it
	(`update/Updater.kt`): a GitHub release tagged `v<version>`, holding the APK and its SHA256SUMS.

	  bun scripts/release-apk.ts <signed.apk> [--notes <file.md>] [--repo owner/name]          checks, shows the plan
	  bun scripts/release-apk.ts <signed.apk> [--notes <file.md>] [--repo owner/name] --yes    and publishes it

	→ KEY: publishing is the owner's step. Without --yes nothing leaves this computer.
	→ KEY: it refuses an APK the phones can't update to, or that would stop them updating: another
	  package (a `.debug` test build), a version other than tauri.conf.json's, one signed with Android's
	  debug key, or a Google Play build (OXIDIAN_FLAVOR=play, perhaps left in gradle.properties), which
	  has no updater: phones that took it would never update again; or one whose updater checks another
	  repository than the one it's published to (OXIDIAN_UPDATE_REPO left set), read from its manifest.
	→ NOTE: it can't tell Uidini's release key from another non-debug key. The phones refuse a different
	  key (Android, and the app's own check), so such a release only fails to install: sign with the one
	  keystore, always.
	→ Needs `gh` signed in to an account that may create releases there, and Android's build-tools
	  (aapt2, apksigner) under ANDROID_HOME.
*/

import { readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** The app's package: the release build's (a test build adds `.debug`). */
export const PACKAGE = 'com.uidini.oxidian.companion'
/** The releases repository the app checks (build.gradle.kts `UPDATE_REPO`). */
export const DEFAULT_REPO = 'Refzlund/oxidian-companion'

/** The APK's name in every release besides its versioned one, so one link always downloads the newest. */
export const LATEST_NAME = 'oxidian-companion.apk'

/**
 * @description The link that always downloads the newest release's APK (GitHub's `latest/download`), as the
 * repository's README gives it: one tap on a phone starts the download.
 */
export const latestDownload = (repo: string) => `https://github.com/${repo}/releases/latest/download/${LATEST_NAME}`

/** The permission only the free APK declares, for its updater (the Play build lacks it). */
const INSTALL_PERMISSION = 'android.permission.REQUEST_INSTALL_PACKAGES'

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

/** @description The SHA256SUMS line for a file, as `sha256sum` writes it. */
export function sumsLine(sha256: string, name: string): string {
	return `${sha256}  ${name}\n`
}

/** Android's build-tools folder (the newest), or a failure that says what's missing. */
function buildTools(): string {
	const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
	if (!sdk) fail('Set ANDROID_HOME to the Android SDK (aapt2 and apksigner are needed).')
	const versions = readdirSync(join(sdk, 'build-tools')).sort()
	if (!versions.length) fail(`No build-tools in ${sdk}.`)
	return join(sdk, 'build-tools', versions[versions.length - 1])
}

/** Stops with a message for the person (not a stack: these are their mistakes to fix). */
function fail(message: string): never {
	console.error(`\n  Not released: ${message}\n`)
	process.exit(1)
}

/** Reads `--name value` from the arguments. */
function option(args: string[], name: string): string | undefined {
	const at = args.indexOf(name)
	return at >= 0 ? args[at + 1] : undefined
}

async function main(args: string[]): Promise<void> {
	const apk = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--notes' && args[args.indexOf(a) - 1] !== '--repo')
	if (!apk || args.includes('--help')) {
		console.log('\n  bun scripts/release-apk.ts <signed.apk> [--notes <file.md>] [--repo owner/name] [--yes]\n\n  Checks the APK and shows the release; --yes publishes it on GitHub.\n')
		return
	}
	const repo = option(args, '--repo') ?? DEFAULT_REPO
	const notes = option(args, '--notes')
	if (!(await Bun.file(apk).exists())) fail(`${apk} does not exist.`)
	if (notes && !(await Bun.file(notes).exists())) fail(`${notes} does not exist.`)

	const version: string = (await Bun.file(join(import.meta.dir, '..', 'src-tauri', 'tauri.conf.json')).json()).version
	const tools = buildTools()
	const badging = parseBadging(await Bun.$`${join(tools, 'aapt2')} dump badging ${apk}`.quiet().text())
	const signed = await Bun.$`${join(tools, process.platform === 'win32' ? 'apksigner.bat' : 'apksigner')} verify --print-certs ${apk}`.quiet().nothrow()
	if (signed.exitCode !== 0) fail(`apksigner says the APK is not properly signed:\n${signed.stderr.toString().trim()}`)
	const problem = releaseProblem(badging, version, signed.stdout.toString())
	if (problem) fail(problem)
	const manifest = await Bun.$`${join(tools, 'aapt2')} dump xmltree ${apk} --file AndroidManifest.xml`.quiet().text()
	const wrongRepo = repoProblem(updateRepoOf(manifest), repo)
	if (wrongRepo) fail(wrongRepo)

	const name = `oxidian-companion-${version}.apk`
	const dir = join(tmpdir(), `oxidian-release-${version}`)
	await Bun.$`mkdir -p ${dir}`.quiet()
	const bytes = await Bun.file(apk).bytes()
	// The same APK twice: named for its version (what the app's updater takes), and under the fixed name the
	// README's one-tap link downloads from every release (`latestDownload`).
	await Bun.write(join(dir, name), bytes)
	await Bun.write(join(dir, LATEST_NAME), bytes)
	const sha256 = new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
	await Bun.write(join(dir, 'SHA256SUMS'), sumsLine(sha256, name) + sumsLine(sha256, LATEST_NAME))

	console.log(`
  Release v${version} on github.com/${repo}
    ${name.padEnd(34)} ${(bytes.length / 1_000_000).toFixed(1)} MB
    ${LATEST_NAME.padEnd(34)} the same file, for ${latestDownload(repo)}
    ${'SHA256SUMS'.padEnd(34)} ${sha256}
    ${'notes'.padEnd(34)} ${notes ?? '(none)'}
`)
	if (!args.includes('--yes')) {
		console.log('  Checked. Nothing was published: run again with --yes to publish.\n')
		return
	}
	const notesArgs = notes ? ['--notes-file', notes] : ['--notes', '']
	await Bun.$`gh release create ${`v${version}`} ${join(dir, name)} ${join(dir, LATEST_NAME)} ${join(dir, 'SHA256SUMS')} --repo ${repo} --title ${`Oxidian Companion ${version}`} ${notesArgs}`
	console.log(`\n  Published: https://github.com/${repo}/releases/tag/v${version}\n  Download:  ${latestDownload(repo)}\n`)
}

if (import.meta.main) await main(Bun.argv.slice(2))
