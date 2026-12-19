import { svelte } from '@sveltejs/vite-plugin-svelte'
import { join, resolve } from 'node:path'
import { defineConfig } from 'vite'
import manifest from './manifest.json' with { type: 'json' }
import { mathWorker } from './scripts/math-worker'
import { mathliveCss } from './scripts/mathlive-css'
import { installIntoVault, vaultAbove } from './scripts/install-into-vault'
import { runtimeModules } from './scripts/runtime-modules'
import { thirdPartyNotices } from './scripts/third-party-notices'

/** The vault this project lives in: the nearest folder above the plugin holding a vault, unless OXIDIAN_VAULT names one. */
const vaultDir = process.env.OXIDIAN_VAULT ? resolve(process.env.OXIDIAN_VAULT) : vaultAbove(import.meta.dirname)

export default defineConfig(({ mode }) => {
	const dev = mode === 'development'
	const root = import.meta.dirname
	return {
		plugins: [
			svelte({ compilerOptions: { css: 'injected' } }),
			mathWorker(),
			mathliveCss(root),
			// After each build: one file, loads without throwing, then copied into the vault's plugin folder.
			installIntoVault({ root, outDir: join(root, 'dist'), vaultDir, manifest })
		],
		define: { 'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production') },
		build: {
			lib: { entry: 'src/main.ts', formats: ['cjs'], fileName: () => 'main.js' },
			outDir: 'dist',
			emptyOutDir: true,
			target: 'es2022',
			minify: !dev,
			sourcemap: dev ? 'inline' : false,
			rollupOptions: {
				// Provided by Obsidian at runtime (`runtime-modules.ts`: a build requiring anything else isn't installed).
				external: runtimeModules,
				// A dynamic import() is inlined, never written as a second file Obsidian wouldn't install.
				// The licence notices of code ported into the source, which minifying would drop (`third-party-notices.ts`).
				output: { exports: 'default', codeSplitting: false, postBanner: thirdPartyNotices }
			}
		}
	}
})
