/*
	──────────────────────────────
	      Version sync
	──────────────────────────────
	Each thing that ships takes its version from its package.json, which Changesets raises
	(`bun run version`). This copies that version into the files the builds actually read.

	  bun scripts/versions.ts           writes every copy
	  bun scripts/versions.ts --check   changes nothing; exits 1 naming each copy that disagrees

	→ KEY: never raise a version by hand in a copy below. Add a changeset (`bun changeset`); the
	  `Version` workflow on `next` raises package.json and runs this.
	→ The relay has no copy: it deploys on every push and reports no version.
*/

import { join } from 'node:path'

/** One file that carries a copy of a package's version. */
export interface Copy {
	/** The package.json, relative to the repository, whose version is the source. */
	source: string
	/** The file holding the copy, relative to the repository. */
	file: string
	/** The version the file holds now, or undefined when its pattern isn't found. */
	read(text: string): string | undefined
	/** The file's text with the copy set to `version`; everything else is left byte for byte. */
	write(text: string, version: string): string
}

/**
 * A copy held in the first match of `pattern`, whose group 2 is the version (groups 1 and 3 are kept).
 *
 * @param source - the package.json whose version is copied
 * @param file - the file holding the copy
 * @param pattern - a non-global pattern with three groups: text before, the version, text after
 */
function patterned(source: string, file: string, pattern: RegExp): Copy {
	return {
		source,
		file,
		read: (text) => pattern.exec(text)?.[2],
		write: (text, version) => text.replace(pattern, (_, before: string, _old: string, after: string) => before + version + after)
	}
}

/** A JSON file's top-level `"version": "…"` (the first one, which is the top-level key in these files). */
const jsonVersion = /("version":\s*")([^"]+)(")/

/** A package.json's own version, held as a copy of itself: for whoever compares two of them but for that. */
export const packageVersion = (file: string): Copy => patterned(file, file, jsonVersion)

/**
 * Obsidian's versions.json: maps each plugin version to the oldest Obsidian it runs on. The copy is
 * "the version has an entry"; writing adds one with plugin/manifest.json's `minAppVersion`.
 */
function obsidianVersions(minAppVersion: () => string): Copy {
	return {
		source: 'plugin/package.json',
		file: 'versions.json',
		read: (text) => Object.keys(JSON.parse(text)).at(-1),
		write: (text, version) => {
			const versions = JSON.parse(text) as Record<string, string>
			if (versions[version] !== undefined) return text
			versions[version] = minAppVersion()
			return `${JSON.stringify(versions, null, '\t')}\n`
		}
	}
}

/**
 * Every copy, in the order they're written.
 *
 * @param minAppVersion - plugin/manifest.json's `minAppVersion`, read only when versions.json gains an entry
 */
export function copies(minAppVersion: () => string): Copy[] {
	return [
		patterned('app/package.json', 'app/src-tauri/tauri.conf.json', jsonVersion),
		patterned('plugin/package.json', 'plugin/manifest.json', jsonVersion),
		patterned('plugin/package.json', 'manifest.json', jsonVersion),
		obsidianVersions(minAppVersion),
		patterned('server/package.json', 'packages/protocol/src/index.ts', /(export const SERVER_VERSION = ')([^']+)(')/),
		patterned('installer/package.json', 'installer/Cargo.toml', /(\[package\][^[]*?\r?\nversion = ")([^"]+)(")/),
		patterned('installer/package.json', 'installer/Cargo.lock', /(\r?\nname = "oxidian-setup"\r?\nversion = ")([^"]+)(")/)
	]
}

/** What one copy holds against its source. */
export interface Drift {
	/** The file holding the copy. */
	file: string
	/** The source's version. */
	expected: string
	/** The copy's version; undefined when the file no longer has the pattern. */
	actual: string | undefined
}

/**
 * Brings every copy in `root` up to its package.json, or with `check` only reports the ones that differ.
 *
 * @param root - the repository's folder
 * @param check - true to change nothing
 * @returns the copies that differed before this ran (none when everything was already in step)
 * @throws when a copy's pattern isn't found: the file changed shape and this script needs updating
 */
export async function syncVersions(root: string, check: boolean): Promise<Drift[]> {
	const at = (path: string) => Bun.file(join(root, path))
	const sources = new Map<string, string>()
	const versionOf = async (source: string) => {
		const known = sources.get(source)
		if (known !== undefined) return known
		const { version } = (await at(source).json()) as { version: string }
		sources.set(source, version)
		return version
	}
	const minAppVersion = await at('plugin/manifest.json').json().then((manifest: { minAppVersion: string }) => manifest.minAppVersion)

	const drifts: Drift[] = []
	for (const copy of copies(() => minAppVersion)) {
		const expected = await versionOf(copy.source)
		const text = await at(copy.file).text()
		const actual = copy.read(text)
		if (actual === undefined) throw new Error(`${copy.file}: no version found where scripts/versions.ts looks for it.`)

		const written = copy.write(text, expected)
		if (written === text) continue
		drifts.push({ file: copy.file, expected, actual })
		if (!check) await Bun.write(join(root, copy.file), written)
	}
	return drifts
}

if (import.meta.main) {
	const check = process.argv.includes('--check')
	const drifts = await syncVersions(join(import.meta.dir, '..'), check)
	for (const { file, expected, actual } of drifts) {
		console.log(`${check ? 'out of step' : 'updated'}  ${file.padEnd(34)} ${actual} → ${expected}`)
	}
	if (check && drifts.length > 0) {
		console.error('\nVersions are out of step with package.json. Run `bun scripts/versions.ts`.')
		process.exit(1)
	}
}
