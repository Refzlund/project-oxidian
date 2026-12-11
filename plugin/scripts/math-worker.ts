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
	→ KEY: the plugin also fails the build when main.js's own code takes in a library, a job file or
	  the worker's code (a value import of a job file from plugin code, say), since that code would
	  then be evaluated on the main thread. It reads the modules Rolldown actually bundled, so no
	  spelling of the import can slip past it.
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

/** A module that belongs inside the worker only: either library (Bun's store or a plain node_modules), a job file, the worker's code. */
const workerOnly = /[\\/]node_modules[\\/](?:\.bun[\\/][^\\/]+[\\/]node_modules[\\/])?(?:mathjs|nerdamer)[\\/]|[\\/]features[\\/]math[\\/](?:engines[\\/]jobs|worker)[\\/]/

/**
 * @description Picks the modules of a main.js chunk that must only ever run in the worker.
 * @param moduleIds - the chunk's bundled module ids (Rolldown's `chunk.moduleIds`)
 * @returns the offending ids, in the chunk's order; empty for a sound build
 */
export function workerOnlyModules(moduleIds: readonly string[]): string[] {
	return moduleIds.filter((id) => workerOnly.test(id))
}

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
 * Fails the build when a main.js chunk bundles worker-only code (`workerOnlyModules`).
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
		},
		generateBundle(_, bundle) {
			for (const output of Object.values(bundle)) {
				if (output.type !== 'chunk') continue
				const offenders = workerOnlyModules(output.moduleIds)
				if (!offenders.length) continue
				const more = offenders.length > 10 ? `\n  …and ${offenders.length - 10} more` : ''
				this.error(
					`${output.fileName} would run worker-only code on the main thread (import it only through engines/jobs/):\n  ${offenders.slice(0, 10).join('\n  ')}${more}`
				)
			}
		}
	}
}
