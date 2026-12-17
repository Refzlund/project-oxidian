/*
	──────────────────────────────
	   Installing a build into a vault
	──────────────────────────────
	After each successful build, checks it (one file; requires only what Obsidian provides; loads without
	throwing, also in an Obsidian older than its `minAppVersion`) and copies `main.js`, `manifest.json` and `styles.css` into
	`<vault>/.obsidian/plugins/<id>/`.

	→ GOTCHA: this runs in `writeBundle`, never `closeBundle`. Rolldown calls `closeBundle` after a
	  FAILED build too (with the error), which installed the previous build's `main.js` and announced
	  it as installed.
	→ GOTCHA: Bun APIs are used only inside the hook: svelte-check loads `vite.config.ts`, and with it
	  this file, under Node.
*/

import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Plugin } from 'vite'
import { unprovidedRequires } from './runtime-modules'
import { strayFiles } from './single-file'

/**
 * @description The vault a folder sits in: the nearest folder at or above it holding `.obsidian/app.json`.
 * Searched rather than a fixed number of levels up, because the project has moved within the vault before
 * and a fixed path then silently installs nowhere.
 * @param dir - the folder to start from (the plugin's folder)
 * @returns the vault's folder, or undefined when no folder above holds a vault (a worktree outside it)
 */
export function vaultAbove(dir: string): string | undefined {
	for (let here = dir; ; here = dirname(here)) {
		if (existsSync(join(here, '.obsidian', 'app.json'))) return here
		if (dirname(here) === here) return undefined
	}
}

/** Where a build comes from and goes to. */
export interface InstallOptions {
	/** The plugin's folder: holds `manifest.json` and `styles.css`. */
	root: string
	/** The build's output folder, holding `main.js`. */
	outDir: string
	/** The vault to install into; when missing or without `.obsidian/app.json`, nothing is installed (with a warning). */
	vaultDir: string | undefined
	/**
	 * From `manifest.json`: the plugin folder's name, the version the message names, and the oldest Obsidian it
	 * runs in; with that, the build is also load-checked in an older Obsidian (`load-check.ts --older`).
	 */
	manifest: { id: string; version: string; minAppVersion?: string }
}

/**
 * @description Vite plugin that installs each successful build into the vault. Fails the build when it
 * wrote anything besides `main.js` or when `main.js` throws while loading; neither is installed.
 * @param options - see `InstallOptions`
 */
export function installIntoVault(options: InstallOptions): Plugin {
	const { root, outDir, vaultDir, manifest } = options
	const mainJs = join(outDir, 'main.js')

	return {
		name: 'oxidian:install-into-vault',
		apply: 'build',
		async writeBundle() {
			// Obsidian installs main.js alone: any other file would be missing at runtime.
			const strays = strayFiles(outDir)
			if (strays.length) {
				this.error(`Not installed: the build must be main.js alone, but it also wrote ${strays.join(', ')}.`)
			}
			// A module left as a `require` that Obsidian doesn't provide fails in Obsidian only ("Cannot find module"):
			// the load check below runs where the workspace's own packages can be found (`runtime-modules.ts`).
			const missing = unprovidedRequires(await Bun.file(mainJs).text())
			if (missing.length) {
				this.error(`Not installed: main.js requires ${missing.join(', ')}, which Obsidian doesn't provide, so the plugin would fail to load. The bundler couldn't find it: run \`bun install\` at the repository's root and build again.`)
			}
			// A plugin that fails to load isn't installed (Obsidian would only say "Failed to load"): not in an Obsidian
			// new enough, and not in one older than its minAppVersion, which Obsidian loads it in all the same.
			const modes = manifest.minAppVersion ? [[], ['--older']] : [[]]
			for (const mode of modes) {
				const check = Bun.spawnSync([process.execPath, join(import.meta.dirname, 'load-check.ts'), mainJs, join(root, 'manifest.json'), ...mode], {
					cwd: root,
					stdout: 'pipe',
					stderr: 'pipe'
				})
				if (check.exitCode !== 0) {
					this.error(`Not installed: the plugin fails to load.\n${check.stderr.toString()}${check.stdout.toString()}`)
				}
			}
			if (!vaultDir) {
				this.warn(`No Obsidian vault found in any folder above ${root}; set OXIDIAN_VAULT to install the plugin.`)
				return
			}
			if (!(await Bun.file(join(vaultDir, '.obsidian', 'app.json')).exists())) {
				this.warn(`No Obsidian vault found at ${vaultDir}; set OXIDIAN_VAULT to install the plugin.`)
				return
			}
			const pluginDir = join(vaultDir, '.obsidian', 'plugins', manifest.id)
			await Promise.all([
				Bun.write(join(pluginDir, 'main.js'), Bun.file(mainJs)),
				Bun.write(join(pluginDir, 'manifest.json'), Bun.file(join(root, 'manifest.json'))),
				Bun.write(join(pluginDir, 'styles.css'), Bun.file(join(root, 'styles.css')))
			])
			console.log(`Installed ${manifest.id} ${manifest.version} into ${pluginDir}`)
		}
	}
}
