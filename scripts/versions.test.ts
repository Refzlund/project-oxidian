import { describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { copies, syncVersions } from './versions'

const repo = join(import.meta.dir, '..')
const all = copies(() => '1.14.0')

/** The repository's own files for every copy and source, copied into a fresh folder the test may change. */
async function scratchRepo(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), 'oxidian-versions-'))
	const files = new Set(all.flatMap((copy) => [copy.source, copy.file]))
	for (const file of files) await Bun.write(join(root, file), Bun.file(join(repo, file)))
	return root
}

/** Raises a package.json's version in the scratch repository. */
async function raise(root: string, source: string, version: string): Promise<void> {
	const path = join(root, source)
	const text = await Bun.file(path).text()
	await Bun.write(path, text.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`))
}

describe('version copies', () => {
	test('cover every shipped package except the relay', () => {
		// → A new copy or a dropped one must change this count on purpose.
		expect(all.length).toBe(7)
		expect(new Set(all.map((copy) => copy.source))).toEqual(
			new Set(['app/package.json', 'plugin/package.json', 'server/package.json', 'installer/package.json'])
		)
	})

	test('the repository is in step with its package.json versions', async () => {
		expect(await syncVersions(repo, true)).toEqual([])
	})

	test('a raised version reaches every copy, and nothing else in those files changes', async () => {
		const root = await scratchRepo()
		try {
			const before = new Map<string, string>()
			for (const copy of all) before.set(copy.file, await Bun.file(join(root, copy.file)).text())
			for (const source of new Set(all.map((copy) => copy.source))) await raise(root, source, '9.8.7')

			const drifts = await syncVersions(root, false)
			expect(drifts.map((drift) => drift.file).sort()).toEqual(all.map((copy) => copy.file).sort())
			expect(await syncVersions(root, true)).toEqual([])

			for (const copy of all) {
				const after = await Bun.file(join(root, copy.file)).text()
				expect(copy.read(after)).toBe('9.8.7')
				if (copy.file === 'versions.json') {
					// The new entry carries plugin/manifest.json's minAppVersion, not the version itself.
					const { minAppVersion } = await Bun.file(join(root, 'plugin/manifest.json')).json()
					expect(JSON.parse(after)['9.8.7']).toBe(minAppVersion)
					continue
				}
				// Only the version's characters differ: putting the old version back restores the file exactly.
				expect(copy.write(after, copy.read(before.get(copy.file)!)!)).toBe(before.get(copy.file)!)
			}
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})

	test('check mode reports drift and writes nothing', async () => {
		const root = await scratchRepo()
		try {
			await raise(root, 'server/package.json', '9.0.0')
			const index = join(root, 'packages/protocol/src/index.ts')
			const before = await Bun.file(index).text()

			const drifts = await syncVersions(root, true)
			expect(drifts).toEqual([{ file: 'packages/protocol/src/index.ts', expected: '9.0.0', actual: expect.any(String) }])
			expect(await Bun.file(index).text()).toBe(before)
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})

	test("versions.json keeps its entries and adds the new one with the manifest's minAppVersion", () => {
		const copy = all.find((each) => each.file === 'versions.json')!
		const text = '{\n\t"0.1.0": "1.10.0"\n}\n'
		const written = copy.write(text, '0.2.0')
		expect(JSON.parse(written)).toEqual({ '0.1.0': '1.10.0', '0.2.0': '1.14.0' })
		expect(copy.write(written, '0.2.0')).toBe(written)
	})

	test("Cargo.toml's package version changes, not a dependency's", () => {
		const copy = all.find((each) => each.file === 'installer/Cargo.toml')!
		const text = '[package]\r\nname = "oxidian-setup"\r\nversion = "0.1.0"\r\n\r\n[dependencies]\r\nureq = { version = "3" }\r\n'
		expect(copy.write(text, '0.2.0')).toBe(text.replace('version = "0.1.0"', 'version = "0.2.0"'))
	})

	test("Cargo.lock's oxidian-setup entry changes, not another package's", () => {
		const copy = all.find((each) => each.file === 'installer/Cargo.lock')!
		const text = '[[package]]\nname = "other"\nversion = "0.1.0"\n\n[[package]]\nname = "oxidian-setup"\nversion = "0.1.0"\n'
		expect(copy.write(text, '0.3.0')).toBe(text.replace(/(oxidian-setup"\nversion = ")0\.1\.0/, '$10.3.0'))
	})

	test('a file that lost its version is an error, not a silent skip', async () => {
		const root = await scratchRepo()
		try {
			await Bun.write(join(root, 'app/src-tauri/tauri.conf.json'), '{}\n')
			await expect(syncVersions(root, true)).rejects.toThrow('app/src-tauri/tauri.conf.json')
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})
})
