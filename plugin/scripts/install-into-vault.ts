/*
	──────────────────────────────
	   Installing a build into a vault
	──────────────────────────────
	After each successful build, checks it (one file; loads without throwing) and copies `main.js`,
	`manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/<id>/`.

	→ GOTCHA: this runs in `writeBundle`, never `closeBundle`. Rolldown calls `closeBundle` after a
	  FAILED build too (with the error), which installed the previous build's `main.js` and announced
	  it as installed.
	→ GOTCHA: Bun APIs are used only inside the hook: svelte-check loads `vite.config.ts`, and with it
	  this file, under Node.
*/

import { join } from 'node:path'
import type { Plugin } from 'vite'
import { strayFiles } from './single-file'

/** Where a build comes from and goes to. */
export interface InstallOptions {
	/** The plugin's folder: holds `manifest.json` and `styles.css`. */
	root: string
	/** The build's output folder, holding `main.js`. */
	outDir: string
	/** The vault to install into; without `.obsidian/app.json` there, nothing is installed (with a warning). */
	vaultDir: string
	/** From `manifest.json`: the plugin folder's name, and the version the message names. */
	manifest: { id: string; version: string }
}

/**
 * @description Vite plugin that installs each successful build into the vault. Fails the build when it
 * wrote anything besides `main.js` or when `main.js` throws while loading; neither is installed.
 * @param options - see `InstallOptions`
 */
export function installIntoVault(options: InstallOptions): Plugin {
	const { root, outDir, vaultDir, manifest } = options
	const pluginDir = join(vaultDir, '.obsidian', 'plugins', manifest.id)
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
			// A plugin that throws while loading isn't installed (Obsidian would only say "Failed to load").
			const check = Bun.spawnSync([process.execPath, join(import.meta.dirname, 'load-check.ts'), mainJs], {
				cwd: root,
				stdout: 'pipe',
				stderr: 'pipe'
			})
			if (check.exitCode !== 0) {
				this.error(`Not installed: the plugin fails to load.\n${check.stderr.toString()}${check.stdout.toString()}`)
			}
			if (!(await Bun.file(join(vaultDir, '.obsidian', 'app.json')).exists())) {
				this.warn(`No Obsidian vault found at ${vaultDir}; set OXIDIAN_VAULT to install the plugin.`)
				return
			}
			await Promise.all([
				Bun.write(join(pluginDir, 'main.js'), Bun.file(mainJs)),
				Bun.write(join(pluginDir, 'manifest.json'), Bun.file(join(root, 'manifest.json'))),
				Bun.write(join(pluginDir, 'styles.css'), Bun.file(join(root, 'styles.css')))
			])
			console.log(`Installed ${manifest.id} ${manifest.version} into ${pluginDir}`)
		}
	}
}
