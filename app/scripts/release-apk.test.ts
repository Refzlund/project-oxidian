import { describe, expect, test } from 'bun:test'
import { LATEST_NAME, latestDownload, PACKAGE, parseBadging, releaseProblem, repoProblem, sumsLine, updateRepoOf } from './release-apk'

const badging = (name: string, version: string, permission = true) =>
	`package: name='${name}' versionCode='2000' versionName='${version}' platformBuildVersionName='16'\nsdkVersion:'26'\n${permission ? "uses-permission: name='android.permission.REQUEST_INSTALL_PACKAGES'\n" : ''}uses-permission: name='android.permission.INTERNET'\n`
const releaseCert = 'Signer #1 certificate DN: CN=Uidini, O=Uidini\nSigner #1 certificate SHA-256 digest: ab'

describe('releasing the free APK', () => {
	test('reads the package, version name and code from aapt2', () => {
		expect(parseBadging(badging(PACKAGE, '0.2.0'))).toEqual({ packageName: PACKAGE, versionName: '0.2.0', versionCode: 2000, updates: true })
		expect(parseBadging(badging(PACKAGE, '0.2.0', false))?.updates).toBe(false)
		expect(parseBadging('no package line')).toBeNull()
	})

	test('a signed release of the version in tauri.conf.json can be released', () => {
		expect(releaseProblem(parseBadging(badging(PACKAGE, '0.2.0')), '0.2.0', releaseCert)).toBeNull()
	})

	test('a test build, another version, or the debug key is refused, saying why', () => {
		expect(releaseProblem(parseBadging(badging(`${PACKAGE}.debug`, '0.2.0')), '0.2.0', releaseCert)).toContain('test build')
		expect(releaseProblem(parseBadging(badging(PACKAGE, '0.1.0')), '0.2.0', releaseCert)).toContain('tauri.conf.json says 0.2.0')
		expect(releaseProblem(parseBadging(badging(PACKAGE, '0.2.0')), '0.2.0', 'Signer #1 certificate DN: C=US, O=Android, CN=Android Debug')).toContain('debug key')
		expect(releaseProblem(null, '0.2.0', releaseCert)).toContain('could not read')
		// The Play build: same package, version and key, but no updater.
		expect(releaseProblem(parseBadging(badging(PACKAGE, '0.2.0', false)), '0.2.0', releaseCert)).toContain('Google Play build')
	})

	test("the repository the APK's updater checks is read from its manifest, and must be the one published to", () => {
		// As aapt2 prints a meta-data (seen in the real APK).
		const xmltree = (repo: string) =>
			`          E: meta-data (line=40)\n            A: http://schemas.android.com/apk/res/android:name(0x01010003)="oxidian.updateRepo" (Raw: "oxidian.updateRepo")\n            A: http://schemas.android.com/apk/res/android:value(0x01010024)="${repo}" (Raw: "${repo}")\n`
		expect(updateRepoOf(xmltree('Refzlund/oxidian-companion'))).toBe('Refzlund/oxidian-companion')
		expect(updateRepoOf('E: manifest\n')).toBeNull()
		expect(repoProblem('Refzlund/oxidian-companion', 'refzlund/Oxidian-Companion')).toBeNull()
		expect(repoProblem('someone/test-repo', 'Refzlund/oxidian-companion')).toContain('wrong place')
		expect(repoProblem(null, 'Refzlund/oxidian-companion')).toContain('names no releases repository')
	})

	test("the README's link always downloads the newest release's APK, by its fixed name", () => {
		expect(latestDownload('Refzlund/oxidian-companion')).toBe('https://github.com/Refzlund/oxidian-companion/releases/latest/download/oxidian-companion.apk')
		expect(LATEST_NAME).toBe('oxidian-companion.apk')
	})

	test('SHA256SUMS is written as sha256sum writes it, which the app reads', () => {
		expect(sumsLine('a'.repeat(64), 'oxidian-companion-0.2.0.apk')).toBe(`${'a'.repeat(64)}  oxidian-companion-0.2.0.apk\n`)
	})
})
