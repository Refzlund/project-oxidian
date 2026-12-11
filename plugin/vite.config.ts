import { svelte } from '@sveltejs/vite-plugin-svelte'
import { builtinModules } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import manifest from './manifest.json' with { type: 'json' }
import { mathWorker } from './scripts/math-worker'
import { strayScripts } from './scripts/single-file'

/** The vault this project lives in: .code/plugin → .code → Oxidian → Projects → vault. */
// node:url rather than Bun.fileURLToPath: svelte-check loads this config under Node.
const vaultDir = resolve(process.env.OXIDIAN_VAULT ?? fileURLToPath(new URL('../../../../', import.meta.url)))
const pluginDir = join(vaultDir, '.obsidian', 'plugins', manifest.id)

/** After each build, installs main.js, manifest.json and styles.css into the vault's plugin folder. */
function installIntoVault(): Plugin {
	return {
		name: 'oxidian:install-into-vault',
		apply: 'build',
		async closeBundle() {
			// Obsidian installs main.js alone: any other script would be missing at runtime.
			const strays = strayScripts(join(import.meta.dirname, 'dist'))
			if (strays.length) {
				this.error(`Not installed: the build must be main.js alone, but it also wrote ${strays.join(', ')}.`)
			}
			// A plugin that throws while loading isn't installed (Obsidian would only say "Failed to load").
			const check = Bun.spawnSync([process.execPath, 'scripts/load-check.ts', 'dist/main.js'], {
				cwd: import.meta.dirname,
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
				Bun.write(join(pluginDir, 'main.js'), Bun.file('dist/main.js')),
				Bun.write(join(pluginDir, 'manifest.json'), Bun.file('manifest.json')),
				Bun.write(join(pluginDir, 'styles.css'), Bun.file('styles.css'))
			])
			console.log(`Installed ${manifest.id} ${manifest.version} into ${pluginDir}`)
		}
	}
}

export default defineConfig(({ mode }) => {
	const dev = mode === 'development'
	return {
		plugins: [svelte({ compilerOptions: { css: 'injected' } }), mathWorker(), installIntoVault()],
		define: { 'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production') },
		build: {
			lib: { entry: 'src/main.ts', formats: ['cjs'], fileName: () => 'main.js' },
			outDir: 'dist',
			emptyOutDir: true,
			target: 'es2022',
			minify: !dev,
			sourcemap: dev ? 'inline' : false,
			rollupOptions: {
				// Provided by Obsidian at runtime.
				external: ['obsidian', 'electron', /^@codemirror\//, /^@lezer\//, ...builtinModules],
				// A dynamic import() is inlined, never written as a second file Obsidian wouldn't install.
				output: { exports: 'default', codeSplitting: false }
			}
		}
	}
})
