/*
	──────────────────────────────
	   The maths worker as a string
	──────────────────────────────
	Bundles `src/features/math/worker/main.ts`, with every job file in `engines/jobs/` and the
	libraries they import (mathjs, nerdamer), into one minified browser script, and offers its text to
	the plugin as `import source from 'virtual:math-worker'`. The host starts that text as a Blob-URL
	worker (or on the main thread). So the libraries never load on the main thread, and the plugin
	stays one file: Obsidian installs only `main.js`.

	→ KEY: `math-worker:jobs` is generated here from the files in `engines/jobs/`, so a new job is one
	  new file there; nothing else needs editing.
	→ GOTCHA: Bun APIs are used only inside the functions: svelte-check loads `vite.config.ts`, and
	  with it this file, under Node.
*/

import { join, resolve } from 'node:path'
import type { BunPlugin } from 'bun'
import type { Plugin } from 'vite'

const mathDir = resolve(import.meta.dirname, '../src/features/math')
const entry = join(mathDir, 'worker', 'main.ts')
const jobsDir = join(mathDir, 'engines', 'jobs')

/** The plugin's import name for the worker's text. */
export const mathWorkerId = 'virtual:math-worker'
const resolvedId = `\0${mathWorkerId}`

/**
 * @description The job files the worker build collects: every `.ts` in `engines/jobs/` except tests, sorted.
 * @returns file names relative to `engines/jobs/`
 */
export function jobFiles(): string[] {
	return [...new Bun.Glob('*.ts').scanSync(jobsDir)].filter((name) => !name.endsWith('.test.ts')).sort()
}

/** Resolves `math-worker:jobs` to a module importing every job file and default-exporting their tables. */
function jobsModule(): BunPlugin {
	return {
		name: 'math-worker-jobs',
		setup(build) {
			build.onResolve({ filter: /^math-worker:jobs$/ }, () => ({ path: 'jobs', namespace: 'math-worker-jobs' }))
			build.onLoad({ filter: /.*/, namespace: 'math-worker-jobs' }, () => {
				const files = jobFiles()
				// Absolute paths: Bun ignores `resolveDir` for a module in a plugin's own namespace.
				const imports = files.map((file, i) => `import jobs${i} from ${JSON.stringify(join(jobsDir, file).replaceAll('\\', '/'))}`)
				const list = files.map((_, i) => `jobs${i}`).join(', ')
				return { contents: `${imports.join('\n')}\nexport default [${list}]`, loader: 'ts' }
			})
		}
	}
}

/**
 * @description Bundles the maths worker.
 * @returns the worker's whole code as one minified browser script (an IIFE using `self`)
 * @throws AggregateError (from Bun.build) when the worker doesn't build
 */
export async function buildMathWorker(): Promise<string> {
	const result = await Bun.build({
		entrypoints: [entry],
		target: 'browser',
		format: 'iife',
		minify: true,
		plugins: [jobsModule()]
	})
	const [output] = result.outputs
	if (result.outputs.length !== 1 || !output) {
		throw new Error(`The maths worker should build to one file, not ${result.outputs.length}.`)
	}
	return output.text()
}

/**
 * @description Vite plugin providing `virtual:math-worker`: the worker's text as the module's default export.
 * Side effect: in watch mode, a change to any file under `src/features/math/` rebuilds it.
 */
export function mathWorker(): Plugin {
	return {
		name: 'oxidian:math-worker',
		resolveId(source) {
			return source === mathWorkerId ? resolvedId : null
		},
		async load(id) {
			if (id !== resolvedId) return null
			for (const file of new Bun.Glob('**/*.ts').scanSync(mathDir)) this.addWatchFile(join(mathDir, file))
			return `export default ${JSON.stringify(await buildMathWorker())}`
		}
	}
}
