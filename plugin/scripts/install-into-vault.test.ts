import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build, type Plugin } from 'vite'
import { installIntoVault, vaultAbove } from './install-into-vault'

/*
	Real Vite builds of a small plugin, so the hook's timing (after a failed build too, or not)
	is Vite's and Rolldown's own, not a stand-in's.
*/

let root = ''
const manifest = { id: 'test-plugin', version: '1.0.0', minAppVersion: '1.14.0' }
const installed = () => join(root, 'vault', '.obsidian', 'plugins', manifest.id, 'main.js')

/**
 * A plugin as `src/main.ts` shapes one: the version check first, then starting (which ends by adding a settings
 * tab). `top` is module code that runs as the bundle loads, before the check.
 */
const gated = (top: string, start: string) => `import { apiVersion, BasesView, Notice, Plugin, requireApiVersion } from 'obsidian'
${top}
export default class TestPlugin extends Plugin {
	async onload() {
		const needed = this.manifest.minAppVersion
		if (!requireApiVersion(needed)) return void new Notice('needs ' + needed + ', this is ' + apiVersion)
		${start}
	}
}
`

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), 'oxidian-install-'))
	await Bun.write(join(root, 'manifest.json'), JSON.stringify(manifest))
	await Bun.write(join(root, 'styles.css'), '')
	await Bun.write(join(root, 'src', 'main.js'), gated('', 'this.addSettingTab({})'))
	// The field report's shape: a class extending Bases' view, built as the bundle loads, which Obsidian 1.7.6 lacks.
	await Bun.write(join(root, 'src', 'eager.js'), gated('class MonthView extends BasesView {}', 'this.addSettingTab(new MonthView())'))
	await Bun.write(join(root, 'vault', '.obsidian', 'app.json'), '{}')
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

beforeEach(() => rmSync(join(root, 'vault', '.obsidian', 'plugins'), { recursive: true, force: true }))

/** Builds the test plugin (`src/<entry>`) with `extra` plugins added before the installer. */
function buildWith(extra: Plugin[] = [], entry = 'main.js') {
	return build({
		configFile: false,
		root,
		logLevel: 'silent',
		plugins: [...extra, installIntoVault({ root, outDir: join(root, 'dist'), vaultDir: join(root, 'vault'), manifest })],
		build: {
			lib: { entry: join(root, 'src', entry), formats: ['cjs'], fileName: () => 'main.js' },
			outDir: join(root, 'dist'),
			emptyOutDir: true,
			// Provided by Obsidian at runtime, as in the real build.
			rollupOptions: { external: ['obsidian'], output: { exports: 'default' } }
		}
	})
}

describe('installIntoVault', () => {
	test('installs a build that succeeds', async () => {
		await buildWith()
		expect(await Bun.file(installed()).exists()).toBe(true)
		expect(await Bun.file(join(root, 'vault', '.obsidian', 'plugins', manifest.id, 'manifest.json')).json()).toEqual(manifest)
	}, 60_000)

	test('installs nothing when the build fails, not even the previous main.js', async () => {
		await buildWith()
		rmSync(join(root, 'vault', '.obsidian', 'plugins'), { recursive: true, force: true })

		const failing: Plugin = {
			name: 'fails',
			renderChunk() {
				throw new Error('planted failure')
			}
		}
		await expect(buildWith([failing])).rejects.toThrow('planted failure')
		expect(await Bun.file(installed()).exists()).toBe(false)
	}, 60_000)

	test('refuses a build that wrote another file besides main.js', async () => {
		const extraFile: Plugin = {
			name: 'extra-file',
			generateBundle() {
				this.emitFile({ type: 'asset', fileName: 'extra.txt', source: 'x' })
			}
		}
		await expect(buildWith([extraFile])).rejects.toThrow('the build must be main.js alone, but it also wrote extra.txt')
		expect(await Bun.file(installed()).exists()).toBe(false)
	}, 60_000)

	test('refuses a build that leaves a module Obsidian lacks as a require, though it loads here (mutant: no check of what main.js requires)', async () => {
		// The 2026-12-17 shape: the bundler couldn't find a workspace package's new subpath (a stale `bun install`)
		// and left it as a require. Here it's only reached later, so loading the build doesn't trip over it.
		await Bun.write(join(root, 'src', 'unresolved.js'), gated('', 'this.addSettingTab({}); this.later = () => require("@oxidian/comments/section")'))
		const leftOut: Plugin = {
			name: 'left-out',
			resolveId: (id) => (id === '@oxidian/comments/section' ? { id, external: true } : null)
		}
		await expect(buildWith([leftOut], 'unresolved.js')).rejects.toThrow('main.js requires @oxidian/comments/section, which Obsidian doesn')
		expect(await Bun.file(installed()).exists()).toBe(false)
	}, 60_000)

	test('refuses a build that fails to load in an Obsidian older than its minAppVersion', async () => {
		await expect(buildWith([], 'eager.js')).rejects.toThrow('throws while loading in Obsidian 1.7.6')
		expect(await Bun.file(installed()).exists()).toBe(false)
	}, 60_000)
})

describe('vaultAbove', () => {
	test('finds the vault several folders up, and the nearest one when vaults nest', () => {
		const deep = join(root, 'vault', 'Him', 'Projects', 'Oxidian', '.code', 'plugin')
		mkdirSync(deep, { recursive: true })
		expect(vaultAbove(deep)).toBe(join(root, 'vault'))
		expect(vaultAbove(join(root, 'vault'))).toBe(join(root, 'vault'))

		mkdirSync(join(root, 'vault', 'Him', '.obsidian'), { recursive: true })
		// A folder with `.obsidian` but no `app.json` is not a vault.
		expect(vaultAbove(deep)).toBe(join(root, 'vault'))
		writeFileSync(join(root, 'vault', 'Him', '.obsidian', 'app.json'), '{}')
		expect(vaultAbove(deep)).toBe(join(root, 'vault', 'Him'))
		rmSync(join(root, 'vault', 'Him'), { recursive: true, force: true })
	})

	test('finds nothing outside any vault', () => {
		expect(vaultAbove(join(root, 'src'))).toBeUndefined()
	})
})
