/*
	──────────────────────────────
	   Rune modules in bun tests
	──────────────────────────────
	`*.svelte.ts` modules only run once Svelte's compiler has turned their runes into its runtime's calls.
	This compiles some of them into a temporary folder, their imports pointing at absolute paths (and at
	each other), so a test can use the real classes.

	→ NOTE: `editor-assist.test.ts`, `session.test.ts` and `fill-options.test.ts` each carry their own copy
	  of this; they can move onto it when next touched.
*/

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileModule } from 'svelte/compiler'

/** Compiled rune modules: where they are, and a way to remove them. */
export interface CompiledRunes {
	/** Imports a compiled module by its name (`session` for `session.svelte.ts`). */
	load<T>(name: string): Promise<T>
	/** Deletes the temporary folder. */
	remove(): void
}

/**
 * Compiles `names` (`session` for `session.svelte.ts`) from the folder `here` for bun.
 *
 * @param here - The folder the modules are in (a test's `import.meta.dir`).
 */
export async function compileRunes(here: string, names: readonly string[]): Promise<CompiledRunes> {
	const folder = mkdtempSync(join(tmpdir(), 'oxidian-runes-'))
	for (const name of names) {
		const source = await Bun.file(join(here, `${name}.svelte.ts`)).text()
		const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(source)
		const code = compileModule(javascript, { filename: `${name}.svelte.js`, generate: 'client' }).js.code
		const linked = code.replace(/from\s*["']([^"']+)["']/g, (_, specifier: string) => {
			const rune = names.find((other) => specifier === `./${other}.svelte`)
			if (rune) return `from './${rune}.svelte.js'`
			const path = specifier.startsWith('.') ? join(here, specifier) : Bun.resolveSync(specifier, here)
			return `from ${JSON.stringify(path.replace(/\\/g, '/'))}`
		})
		await Bun.write(join(folder, `${name}.svelte.js`), linked)
	}
	return {
		load: async <T>(name: string) => (await import(join(folder, `${name}.svelte.js`))) as T,
		remove: () => rmSync(folder, { recursive: true, force: true })
	}
}
