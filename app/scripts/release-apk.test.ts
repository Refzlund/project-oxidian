import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
	compareVersions,
	decide,
	type Findings,
	LATEST_NAME,
	latestDownload,
	PACKAGE,
	parseArgs,
	parseBadging,
	publishedTags,
	RELEASE_CERT_SHA256,
	type ReleaseIO,
	release,
	releaseProblem,
	repoProblem,
	signerDigests,
	sumsLine,
	updateRepoOf,
	versionProblem
} from './release-apk'

/** `aapt2 dump badging`'s output for an APK of this package and version; `permission` false is the Play build. */
const badging = (name: string, version: string, permission = true) =>
	`package: name='${name}' versionCode='2000' versionName='${version}' platformBuildVersionName='16'\nsdkVersion:'26'\n${permission ? "uses-permission: name='android.permission.REQUEST_INSTALL_PACKAGES'\n" : ''}uses-permission: name='android.permission.INTERNET'\n`

/** Uidini's release certificate's SHA-256, as apksigner printed it for the published v0.1.0 and v0.1.1 APKs. */
const RELEASE_DIGEST = 'dcd5c5b5e3f398efd4e64ddaf307d107bf6f2160ac5e242b38854bed7ba9ddf9'

/** `apksigner verify --print-certs`' output for one signer with this certificate digest. */
const certs = (digest: string, dn = 'CN=Uidini, O=Uidini') => `Signer #1 certificate DN: ${dn}\nSigner #1 certificate SHA-256 digest: ${digest}\nSigner #1 certificate SHA-1 digest: 82fc667addc054780cd83b65190e37567c2dee73\n`
const releaseCert = certs(RELEASE_DIGEST)

/** As aapt2 prints the manifest's `oxidian.updateRepo` meta-data (seen in the real APK). */
const xmltree = (repo: string) =>
	`          E: meta-data (line=40)\n            A: http://schemas.android.com/apk/res/android:name(0x01010003)="oxidian.updateRepo" (Raw: "oxidian.updateRepo")\n            A: http://schemas.android.com/apk/res/android:value(0x01010024)="${repo}" (Raw: "${repo}")\n`

/** How the app's updater finds a file's checksum in SHA256SUMS (`Updates.checksumFor`), so the tests read it as the phones do. */
const checksumFor = (sums: string, name: string) => {
	for (const line of sums.split('\n')) {
		const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line.trim())
		if (match?.[2] === name) return match[1].toLowerCase()
	}
	return null
}

/** Everything about a releasable 0.2.0 APK, for `decide`; `changes` makes it wrong in one way. */
const findings = (changes: Partial<Findings> = {}): Findings => ({
	version: '0.2.0',
	badging: parseBadging(badging(PACKAGE, '0.2.0')),
	signature: { verified: true, output: releaseCert },
	updateRepo: 'Refzlund/oxidian-companion',
	published: ['v0.1.0', 'v0.1.1'],
	sha256: 'a'.repeat(64),
	...changes
})

const dir = join('work', 'release')
const repo = 'Refzlund/oxidian-companion'

describe('releasing the free APK', () => {
	test('reads the package, version name and code from aapt2', () => {
		expect(parseBadging(badging(PACKAGE, '0.2.0'))).toEqual({ packageName: PACKAGE, versionName: '0.2.0', versionCode: 2000, updates: true })
		expect(parseBadging(badging(PACKAGE, '0.2.0', false))?.updates).toBe(false)
		expect(parseBadging('no package line')).toBeNull()
	})

	test('a release of the version in tauri.conf.json, signed with the release key, can be released', () => {
		expect(releaseProblem(parseBadging(badging(PACKAGE, '0.2.0')), '0.2.0', releaseCert)).toBeNull()
		// As apksigner prints it on Windows.
		expect(releaseProblem(parseBadging(badging(PACKAGE, '0.2.0')), '0.2.0', releaseCert.replaceAll('\n', '\r\n'))).toBeNull()
	})

	test('a test build, another version, or the debug key is refused, saying why', () => {
		expect(releaseProblem(parseBadging(badging(`${PACKAGE}.debug`, '0.2.0')), '0.2.0', releaseCert)).toContain('test build')
		expect(releaseProblem(parseBadging(badging(PACKAGE, '0.1.0')), '0.2.0', releaseCert)).toContain('tauri.conf.json says 0.2.0')
		expect(releaseProblem(parseBadging(badging(PACKAGE, '0.2.0')), '0.2.0', certs('b'.repeat(64), 'C=US, O=Android, CN=Android Debug'))).toContain('debug key')
		expect(releaseProblem(null, '0.2.0', releaseCert)).toContain('could not read')
		// The Play build: same package, version and key, but no updater.
		expect(releaseProblem(parseBadging(badging(PACKAGE, '0.2.0', false)), '0.2.0', releaseCert)).toContain('Google Play build')
	})

	test('only Uidini’s release key may sign a release: another key, a second signer or none is refused', () => {
		const apk = parseBadging(badging(PACKAGE, '0.2.0'))
		// A newly made keystore: a valid signature, but every phone that has the app would refuse it.
		expect(releaseProblem(apk, '0.2.0', certs('9e35debb6e3fc92954f104e0012461a92c38150e9fce852a7310b8bbd4e8439b', 'CN=Uidini, O=Uidini'))).toContain("not Uidini's release key")
		const twoSigners = `${releaseCert}Signer #2 certificate DN: CN=Someone\nSigner #2 certificate SHA-256 digest: ${'c'.repeat(64)}\n`
		expect(releaseProblem(apk, '0.2.0', twoSigners)).toContain("not Uidini's release key")
		expect(releaseProblem(apk, '0.2.0', 'Signer #1 certificate DN: CN=Uidini, O=Uidini\n')).toContain('no certificate')
	})

	test('a refused signature shows what apksigner printed, so a CI log says why', () => {
		const apk = parseBadging(badging(PACKAGE, '0.2.0'))
		expect(releaseProblem(apk, '0.2.0', 'Verified using v2 scheme: true\n')).toContain('apksigner printed:\nVerified using v2 scheme: true')
		expect(releaseProblem(apk, '0.2.0', '')).toContain('apksigner printed:\n(nothing)')
	})

	test('a signer printed per SDK range, as some apksigner versions do, is read too', () => {
		const ranged = `Signer (minSdkVersion=24, maxSdkVersion=2147483647) certificate DN: CN=Uidini, O=Uidini\nSigner (minSdkVersion=24, maxSdkVersion=2147483647) certificate SHA-256 digest: ${RELEASE_CERT_SHA256}\n`
		expect(signerDigests(ranged)).toEqual([RELEASE_CERT_SHA256])
		expect(releaseProblem(parseBadging(badging(PACKAGE, '0.2.0')), '0.2.0', ranged)).toBeNull()
	})

	test("the repository the APK's updater checks is read from its manifest, and must be the one published to", () => {
		expect(updateRepoOf(xmltree('Refzlund/oxidian-companion'))).toBe('Refzlund/oxidian-companion')
		expect(updateRepoOf('E: manifest\n')).toBeNull()
		expect(repoProblem('Refzlund/oxidian-companion', 'refzlund/Oxidian-Companion')).toBeNull()
		expect(repoProblem('someone/test-repo', 'Refzlund/oxidian-companion')).toContain('wrong place')
		expect(repoProblem(null, 'Refzlund/oxidian-companion')).toContain('names no releases repository')
	})

	test('versions compare as the app compares them', () => {
		expect(compareVersions('0.10.0', '0.9.3')).toBeGreaterThan(0)
		expect(compareVersions('v0.1.1', '0.2.0')).toBeLessThan(0)
		// The app ignores a suffix, so these are the same version to a phone.
		expect(compareVersions('0.2.0-beta', '0.2.0')).toBe(0)
		// ...and only the suffix: what comes before it still counts.
		expect(compareVersions('0.2.1-beta', '0.2.0')).toBeGreaterThan(0)
		expect(compareVersions('0.2.1+7', '0.2.0')).toBeGreaterThan(0)
		// The `v` of a tag is dropped, so its first number counts.
		expect(compareVersions('v1.0.0', '0.9.0')).toBeGreaterThan(0)
		// A missing part counts as 0, on either side.
		expect(compareVersions('1.0', '1.0.1')).toBeLessThan(0)
		expect(compareVersions('1.0.1', '1.0')).toBeGreaterThan(0)
		expect(compareVersions('1.0', '1.0.0')).toBe(0)
		// Android's build-tools folders, which are sorted with it: as text, 9 would come after 36.
		expect(['36.0.0', '9.0.0', '35.0.1'].sort(compareVersions)).toEqual(['9.0.0', '35.0.1', '36.0.0'])
	})

	test('only a plain version newer than every published release can be released', () => {
		expect(versionProblem('0.2.0', ['v0.1.0', 'v0.1.1'])).toBeNull()
		expect(versionProblem('0.1.0', [])).toBeNull()
		expect(versionProblem('0.1.1', ['v0.1.0', 'v0.1.1'])).toContain('v0.1.1 is already published')
		// An older version would become the README's download, while the phones ignore it.
		expect(versionProblem('0.1.5', ['v0.1.0', 'v0.2.0'])).toContain('v0.2.0 is already published')
		// Published tags carry a `v`, which must not hide their first number.
		expect(versionProblem('0.9.0', ['v1.0.0'])).toContain('v1.0.0 is already published')
		expect(versionProblem('0.3.0-beta', ['v0.2.0'])).toContain("isn't plain numbers")
	})

	test('reads the APK, the notes, the repository and --yes from the command line', () => {
		expect(parseArgs(['--notes', 'new.md', 'app.apk', '--repo', 'someone/repo', '--yes'])).toEqual({ apk: 'app.apk', notes: 'new.md', repo: 'someone/repo', yes: true, help: false })
		expect(parseArgs(['app.apk'])).toEqual({ apk: 'app.apk', repo: repo, yes: false, help: false })
		expect(parseArgs(['--help']).help).toBe(true)
		expect(parseArgs(['--yes']).apk).toBeUndefined()
	})
})

describe('what a release is: `decide`', () => {
	const asked = parseArgs(['app.apk'])

	test('a release uploads the APK under its versioned name and the fixed name, with SHA256SUMS', () => {
		const decision = decide(asked, findings(), dir)
		if (!('plan' in decision)) throw new Error(`refused: ${decision.refusal}`)
		expect(decision.plan.tag).toBe('v0.2.0')
		expect(decision.plan.files.map((file) => file.name)).toEqual(['oxidian-companion-0.2.0.apk', 'oxidian-companion.apk', 'SHA256SUMS'])
		// Both APK files are the APK itself.
		expect(decision.plan.files.slice(0, 2).map((file) => file.text)).toEqual([null, null])
		expect(decision.plan.gh.slice(0, 6)).toEqual(['release', 'create', 'v0.2.0', join(dir, 'oxidian-companion-0.2.0.apk'), join(dir, 'oxidian-companion.apk'), join(dir, 'SHA256SUMS')])
		expect(decision.plan.gh).toContain('Project Oxidian Companion App 0.2.0')
	})

	test('SHA256SUMS lists both names, so the updater finds the versioned one it takes', () => {
		const decision = decide(asked, findings(), dir)
		if (!('plan' in decision)) throw new Error(`refused: ${decision.refusal}`)
		const sums = decision.plan.files.find((file) => file.name === 'SHA256SUMS')?.text ?? ''
		expect(checksumFor(sums, 'oxidian-companion-0.2.0.apk')).toBe('a'.repeat(64))
		expect(checksumFor(sums, 'oxidian-companion.apk')).toBe('a'.repeat(64))
		expect(sums).toBe(`${'a'.repeat(64)}  oxidian-companion-0.2.0.apk\n${'a'.repeat(64)}  oxidian-companion.apk\n`)
	})

	test('it is published only with --yes', () => {
		expect(decide(asked, findings(), dir)).toMatchObject({ publish: false })
		expect(decide(parseArgs(['app.apk', '--yes']), findings(), dir)).toMatchObject({ publish: true })
	})

	test('every check refuses through it, and a refused APK has no release', () => {
		const yes = parseArgs(['app.apk', '--yes'])
		const cases: [Partial<Findings>, string][] = [
			[{ signature: { verified: false, output: 'DOES NOT VERIFY' } }, 'not properly signed:\nDOES NOT VERIFY'],
			[{ badging: parseBadging(badging(`${PACKAGE}.debug`, '0.2.0')) }, 'a test build'],
			[{ signature: { verified: true, output: certs('b'.repeat(64)) } }, `not Uidini's release key (${RELEASE_DIGEST})`],
			[{ updateRepo: 'someone/test-repo' }, 'wrong place'],
			[{ published: ['v0.2.0'] }, 'v0.2.0 is already published']
		]
		for (const [change, why] of cases) {
			const decision = decide(yes, findings(change), dir)
			expect('refusal' in decision ? decision.refusal : 'released').toContain(why)
			expect('plan' in decision).toBe(false)
		}
	})

	test("the README's link always downloads the newest release's APK, by its fixed name", () => {
		// The link in the releases repository's README and its QR code.
		expect(latestDownload(repo)).toBe('https://github.com/Refzlund/oxidian-companion/releases/latest/download/oxidian-companion.apk')
		expect(LATEST_NAME).toBe('oxidian-companion.apk')
		const decision = decide(asked, findings(), dir)
		if (!('plan' in decision)) throw new Error(`refused: ${decision.refusal}`)
		// Every release uploads that name, and is marked latest...
		expect(decision.plan.gh).toContain(join(dir, 'oxidian-companion.apk'))
		expect(decision.plan.gh).toContain('--latest')
		// ...which is only true because nothing older than a published release gets that far.
		expect('refusal' in decide(asked, findings({ published: ['v0.3.0'] }), dir)).toBe(true)
	})

	test('SHA256SUMS is written as sha256sum writes it, which the app reads', () => {
		expect(sumsLine('a'.repeat(64), 'oxidian-companion-0.2.0.apk')).toBe(`${'a'.repeat(64)}  oxidian-companion-0.2.0.apk\n`)
	})
})

describe('the command: `release`', () => {
	const scratch = mkdtempSync(join(tmpdir(), 'release-apk-test-'))
	afterAll(() => rmSync(scratch, { recursive: true, force: true }))
	const contents = 'not really an APK, but bytes to upload'
	const sha256 = new Bun.CryptoHasher('sha256').update(contents).digest('hex')
	const apk = join(scratch, 'app-universal-release.apk')
	const notes = join(scratch, 'notes.md')

	/** A stand-in world for a releasable 0.2.0 APK, recording what `gh` was asked and what was said. */
	const world = async (name: string, changes: Partial<ReleaseIO> = {}) => {
		await Bun.write(apk, contents)
		await Bun.write(notes, 'What is new.\n')
		const ran: string[][] = []
		const errors: string[] = []
		const io: ReleaseIO = {
			version: '0.2.0',
			dir: join(scratch, name),
			badging: async () => badging(PACKAGE, '0.2.0'),
			signature: async () => ({ verified: true, output: releaseCert }),
			manifest: async () => xmltree(repo),
			published: async () => ['v0.1.0', 'v0.1.1'],
			gh: async (args) => {
				ran.push(args)
			},
			log: () => {},
			error: (text) => {
				errors.push(text)
			},
			...changes
		}
		return { io, ran, errors }
	}

	test('with no APK named it fails, even with --yes, rather than passing quietly', async () => {
		const { io, ran, errors } = await world('none')
		expect(await release(['--yes'], io)).toBe(1)
		expect(await release([], io)).toBe(1)
		expect(errors.join('')).toContain('Name the signed APK')
		expect(await release(['--help'], io)).toBe(0)
		expect(ran).toEqual([])
	})

	test('an APK that does not exist fails', async () => {
		const { io, ran } = await world('missing')
		expect(await release([join(scratch, 'nothing.apk'), '--yes'], io)).toBe(1)
		expect(ran).toEqual([])
	})

	test('without --yes it puts the release together and shows it, and publishes nothing', async () => {
		const { io, ran } = await world('dry')
		expect(await release([apk], io)).toBe(0)
		expect(ran).toEqual([])
		expect(await Bun.file(join(io.dir, 'oxidian-companion-0.2.0.apk')).text()).toBe(contents)
		expect(await Bun.file(join(io.dir, 'oxidian-companion.apk')).text()).toBe(contents)
		expect(checksumFor(await Bun.file(join(io.dir, 'SHA256SUMS')).text(), 'oxidian-companion-0.2.0.apk')).toBe(sha256)
	})

	test('with --yes it publishes the three files, already written, with the notes', async () => {
		const written: Record<string, string> = {}
		const { io, ran } = await world('publish', {
			gh: async (args) => {
				ran.push(args)
				// What gh would upload, read when it runs.
				for (const path of args.filter((arg) => arg.startsWith(scratch) && arg !== notes)) written[path] = await Bun.file(path).text()
			}
		})
		expect(await release([apk, '--notes', notes, '--yes'], io)).toBe(0)
		expect(ran).toHaveLength(1)
		expect(ran[0].slice(0, 3)).toEqual(['release', 'create', 'v0.2.0'])
		expect(ran[0]).toContain('--latest')
		expect(ran[0].slice(-2)).toEqual(['--notes-file', notes])
		expect(written).toEqual({
			[join(io.dir, 'oxidian-companion-0.2.0.apk')]: contents,
			[join(io.dir, 'oxidian-companion.apk')]: contents,
			[join(io.dir, 'SHA256SUMS')]: `${sha256}  oxidian-companion-0.2.0.apk\n${sha256}  oxidian-companion.apk\n`
		})
	})

	test('a refused APK is never published, even with --yes', async () => {
		const otherKey = await world('refused', { signature: async () => ({ verified: true, output: certs('b'.repeat(64)) }) })
		expect(await release([apk, '--yes'], otherKey.io)).toBe(1)
		expect(otherKey.ran).toEqual([])
		expect(otherKey.errors.join('')).toContain("not Uidini's release key")
		expect(await Bun.file(join(otherKey.io.dir, 'SHA256SUMS')).exists()).toBe(false)

		const published = await world('again', { published: async () => ['v0.2.0'] })
		expect(await release([apk, '--yes'], published.io)).toBe(1)
		expect(published.ran).toEqual([])
	})

	// The command reads the APK's manifest and badging itself: a refusal `decide` would make must reach it.
	test('what aapt2 reads from the APK decides too: another updater repository, or a test build, is refused', async () => {
		const otherRepo = await world('other-repo', { manifest: async () => xmltree('someone/else') })
		expect(await release([apk, '--yes'], otherRepo.io)).toBe(1)
		expect(otherRepo.ran).toEqual([])
		expect(otherRepo.errors.join('')).toContain('Its updater checks someone/else')

		const testBuild = await world('test-build', { badging: async () => badging(`${PACKAGE}.debug`, '0.2.0') })
		expect(await release([apk, '--yes'], testBuild.io)).toBe(1)
		expect(testBuild.ran).toEqual([])
		expect(testBuild.errors.join('')).toContain('a test build')
	})
})

describe('the published releases: `publishedTags`', () => {
	/** A stand-in for GitHub's API: answers page N with `pages[N - 1]`, recording the pages asked for. */
	const github = (pages: { tag_name: string; draft: boolean }[][]) => {
		const asked: string[] = []
		const get = async (url: string) => {
			asked.push(url)
			const page = Number(new URL(url).searchParams.get('page'))
			return new Response(JSON.stringify(pages[page - 1] ?? []))
		}
		return { get, asked }
	}

	test('a draft is not published: the phones never see it, so it does not count', async () => {
		const { get } = github([
			[
				{ tag_name: 'v0.1.0', draft: false },
				{ tag_name: 'v0.3.0', draft: true }
			]
		])
		expect(await publishedTags(repo, get)).toEqual(['v0.1.0'])
	})

	test('every page is read, until one is not full', async () => {
		const full = Array.from({ length: 100 }, (_, i) => ({ tag_name: `v0.0.${i}`, draft: false }))
		const { get, asked } = github([full, [{ tag_name: 'v0.1.0', draft: false }]])
		const tags = await publishedTags(repo, get)
		expect(tags).toHaveLength(101)
		expect(tags.at(-1)).toBe('v0.1.0')
		expect(asked).toEqual([1, 2].map((page) => `https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`))
	})
})
