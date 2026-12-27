/*
	──────────────────────────────
	   Rune modules in bun tests
	──────────────────────────────
	`*.svelte.ts` modules only run once Svelte's compiler has turned their runes into its runtime's calls.
	This compiles some of them into a temporary folder, their imports pointing at the paths bun resolves
	them to (and at each other), so a test can use the real classes, sharing every other module with it.
	A component (`compileComponent`) the same way, for a test to mount the real thing on happy-dom.

	→ NOTE: `editor-assist.test.ts`, `session.test.ts` and `fill-options.test.ts` each carry their own copy
	  of this; they can move onto it when next touched.
*/

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { compile, compileModule } from 'svelte/compiler'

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
		// (`from '…'`, and an `import('…')` of what loads on first use.)
		const linked = code.replace(/(from\s*|import\()["']([^"']+)["']/g, (_, lead: string, specifier: string) => {
			const rune = names.find((other) => specifier === `./${other}.svelte`)
			if (rune) return `${lead}'./${rune}.svelte.js'`
			// Obsidian's package has no code for bun to find: left bare, the import gets the test preload's stand-in
			// (`obsidian-module.ts`), as the test file's own imports do.
			if (specifier === 'obsidian') return `${lead}'obsidian'`
			// Svelte's own `untrack`, `tick`… as a browser has them: bun's resolution takes the server's, whose `untrack` is
			// a plain call that never stops the CLIENT runtime (`svelte/internal/client`, which the compiled code runs on)
			// tracking, so an effect untracking its writes here re-ran itself until Svelte gave up.
			if (specifier === 'svelte') return `${lead}${JSON.stringify(Bun.resolveSync(browserPath(specifier, here), here))}`
			// The path exactly as bun resolves it: rewritten (`C:/…`, no extension) it is a SECOND instance of the
			// module on Windows, so module state (RAND's source, the running job watches) set through one is
			// unseen through the other.
			return `${lead}${JSON.stringify(Bun.resolveSync(specifier, here))}`
		})
		await Bun.write(join(folder, `${name}.svelte.js`), linked)
	}
	return {
		load: async <T>(name: string) => (await import(join(folder, `${name}.svelte.js`))) as T,
		remove: () => rmSync(folder, { recursive: true, force: true })
	}
}

/** The `svelte` package's folder and its exports, read once: a component's imports are resolved as a browser does. */
let svelteExports: { folder: string; exports: Record<string, string | Record<string, string>> } | null = null

/**
 * @description Where a component's import is, as a browser resolves it: `svelte` and its subpaths by the
 * package's `browser` export (bun's own resolution takes the server's, whose `onMount` never runs and
 * which has no `mount`), `obsidian` as it is (the tests' stand-in), anything else as bun resolves it.
 * @param specifier - the import, as written
 * @param here - the folder the component is in
 */
export function browserPath(specifier: string, here: string): string {
	// (Obsidian's module has no code to resolve: kept bare, it is the tests' stand-in, `obsidian-module.ts`.)
	if (specifier === 'obsidian') return specifier
	if (specifier !== 'svelte' && !specifier.startsWith('svelte/')) return Bun.resolveSync(specifier, here)
	if (!svelteExports) {
		const manifest = Bun.resolveSync('svelte/package.json', here)
		const folder = join(manifest, '..')
		svelteExports = { folder, exports: JSON.parse(readFileSync(manifest, 'utf8')).exports }
	}
	const entry = svelteExports.exports[specifier === 'svelte' ? '.' : `./${specifier.slice('svelte/'.length)}`]
	const target = typeof entry === 'string' ? entry : (entry?.browser ?? entry?.default)
	if (!target) throw new Error(`no browser export for ${specifier}`)
	return join(svelteExports.folder, target)
}

/** A component compiled for a test, and Svelte's client runtime to mount it with. */
export interface CompiledComponent<Props> {
	/** Mounts it into `target` with `props`, its effects (`onMount`) run: what unmounts it again. */
	mount(target: Element, props: Props): () => void
	/** Deletes the temporary folder. */
	remove(): void
}

/** Components and rune modules compiled together for a test, on one Svelte client runtime. */
export interface CompiledSvelte {
	/** Imports a compiled rune module by its name (`session` for `session.svelte.ts`). */
	load<T>(name: string): Promise<T>
	/** Mounts a compiled component (`CellEditor`) into `target` with `props`, its effects run: what unmounts it. */
	mount(name: string, target: Element, props: Record<string, unknown>): () => void
	/** Runs Svelte's pending updates and effects now. */
	flush(): void
	/** Deletes the temporary folder. */
	remove(): void
}

/**
 * @description Compiles components (`CellEditor` for `CellEditor.svelte`) and rune modules (`session` for
 * `session.svelte.ts`) from the folder `here` for bun, linked to each other and to one Svelte client runtime
 * (`browserPath`); every other import as bun resolves it, so the rest of the plugin's modules are the ones the
 * test loads. Their `<style>` is left out.
 * → GOTCHA: a component this imports must be listed too (an unlisted `./X.svelte` throws), and a plain module
 *   importing a rune module's VALUES gets bun's uncompiled copy: list only trees where those imports are types.
 * @param here - the folder they are in (a test's `import.meta.dir`)
 * @param names - the components and the rune modules to compile
 */
export async function compileSvelte(here: string, names: { components: readonly string[]; runes?: readonly string[] }): Promise<CompiledSvelte> {
	const runes = names.runes ?? []
	const folder = mkdtempSync(join(tmpdir(), 'oxidian-svelte-'))
	const link = (code: string) =>
		code.replace(/(from\s*|import\s+)["']([^"']+)["']/g, (_, lead: string, specifier: string) => {
			const local = /^\.\/(.+)\.svelte$/.exec(specifier)?.[1]
			if (local && runes.includes(local)) return `${lead}'./${local}.svelte.js'`
			if (local && names.components.includes(local)) return `${lead}'./${local}.component.js'`
			if (local) throw new Error(`${specifier} isn't compiled: list it (\`compileSvelte\`)`)
			return `${lead}${JSON.stringify(browserPath(specifier, here))}`
		})
	for (const name of runes) {
		const source = await Bun.file(join(here, `${name}.svelte.ts`)).text()
		const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(source)
		await Bun.write(join(folder, `${name}.svelte.js`), link(compileModule(javascript, { filename: `${name}.svelte.js`, generate: 'client' }).js.code))
	}
	for (const name of names.components) {
		const source = await Bun.file(join(here, `${name}.svelte`)).text()
		await Bun.write(join(folder, `${name}.component.js`), link(compile(source, { filename: `${name}.svelte`, generate: 'client', css: 'external' }).js.code))
	}
	const svelte = await import(browserPath('svelte', here))
	const components = new Map<string, unknown>()
	for (const name of names.components) components.set(name, (await import(join(folder, `${name}.component.js`))).default)
	return {
		load: async <T>(name: string) => (await import(join(folder, `${name}.svelte.js`))) as T,
		mount: (name, target, props) => {
			const mounted = svelte.mount(components.get(name), { target, props })
			svelte.flushSync()
			return () => void svelte.unmount(mounted)
		},
		flush: () => svelte.flushSync(),
		remove: () => rmSync(folder, { recursive: true, force: true })
	}
}

/**
 * @description Where a compiled component's import points: as a browser resolves it (`browserPath`), except
 *   `obsidian`, which has no code to resolve and is left to the tests' stand-in (`obsidian-module.ts`).
 */
function linkTo(specifier: string, from: string): string {
	return specifier === 'obsidian' ? specifier : browserPath(specifier, from)
}

/**
 * An import's (or re-export's) specifier in compiled code, the statement ending its line.
 * → GOTCHA: the line's end is what keeps it out of strings: `label: 'Data from ',` in `ChartEditor.svelte`
 *   otherwise matched as `from '` up to the next quote, lines further on.
 */
const importSpecifier = /(from\s*|import\s+)["']([^"'\n]+)["'](?=\s*;?\s*$)/gm

/**
 * @description Compiles one component (`name`, as `MathCellEditor` for `MathCellEditor.svelte`) from the
 * folder `here` for bun, its imports resolved as a browser does (`browserPath`); its `<style>` is left out.
 * The components it imports by a relative path (`./Pin.svelte`) are compiled with it, the same way.
 * @param here - the folder the component is in (a test's `import.meta.dir`)
 * @param name - the component's file name, without `.svelte`
 */
export async function compileComponent<Props extends Record<string, unknown>>(here: string, name: string): Promise<CompiledComponent<Props>> {
	const folder = mkdtempSync(join(tmpdir(), 'oxidian-component-'))
	const written = new Map<string, string>()
	/** Compiles the component at `path` (and those it imports) into `folder`; returns where it was written. */
	const write = async (path: string): Promise<string> => {
		const known = written.get(path)
		if (known) return known
		const out = join(folder, `${written.size}-${basename(path)}.js`)
		written.set(path, out)
		const from = dirname(path)
		// (`./x.svelte` may name a rune module, `x.svelte.ts`, as `Chart.svelte`'s `./chart-view.svelte` does: it is
		// compiled as one, on the same runtime as the components.)
		const rune = !existsSync(path) && existsSync(`${path}.ts`)
		const code = rune
			? compileModule(new Bun.Transpiler({ loader: 'ts' }).transformSync(await Bun.file(`${path}.ts`).text()), { filename: `${basename(path)}.js`, generate: 'client' }).js.code
			: compile(await Bun.file(path).text(), { filename: basename(path), generate: 'client', css: 'external' }).js.code
		const children = new Map<string, string>()
		for (const [, , specifier] of code.matchAll(importSpecifier)) {
			if (specifier.startsWith('.') && specifier.endsWith('.svelte')) children.set(specifier, await write(join(from, specifier)))
		}
		const linked = code.replace(importSpecifier, (_, lead: string, specifier: string) => `${lead}${JSON.stringify(children.get(specifier) ?? linkTo(specifier, from))}`)
		await Bun.write(out, linked)
		return out
	}
	const component = (await import(await write(join(here, `${name}.svelte`)))).default
	const svelte = await import(browserPath('svelte', here))
	return {
		mount: (target, props) => {
			const mounted = svelte.mount(component, { target, props })
			svelte.flushSync()
			return () => void svelte.unmount(mounted)
		},
		remove: () => rmSync(folder, { recursive: true, force: true })
	}
}
