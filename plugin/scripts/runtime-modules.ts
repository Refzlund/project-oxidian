/*
	──────────────────────────────
	   Modules Obsidian provides
	──────────────────────────────
	The one list of what `main.js` may `require` at runtime: Obsidian's own modules and Node's built-ins.
	`vite.config.ts` keeps them out of the bundle, and `install-into-vault.ts` refuses a build that requires
	anything else.

	→ GOTCHA: a bundler that can't resolve an import may leave it as a `require` and still report success.
	  On 2026-12-17 a worktree built straight after merging `next` shipped `require("@oxidian/comments/section")`:
	  the build "succeeded" and Obsidian refused to load the plugin ("Cannot find module"). Building again
	  fixed it and the cause was never pinned down, so this checks the result, whatever the cause. Only
	  Obsidian's modules and Node's can be found in Obsidian, so anything else in a `require` is a mistake.
*/

import { builtinModules } from 'node:module'

/** What the bundle leaves to Obsidian (and Node) at runtime, as `rollupOptions.external` takes it. */
export const runtimeModules: (string | RegExp)[] = ['obsidian', 'electron', /^@codemirror\//, /^@lezer\//, ...builtinModules]

/**
 * @description Whether Obsidian (or Node, which it runs on) provides a module, so `main.js` may require it.
 * A Node built-in counts with or without its `node:` prefix.
 * @param id - the module name as written in the `require`
 */
export function isRuntimeModule(id: string): boolean {
	const bare = id.startsWith('node:') ? id.slice('node:'.length) : id
	return runtimeModules.some((module) => (typeof module === 'string' ? module === id || module === bare : module.test(id)))
}

/**
 * @description The modules a built `main.js` requires that Obsidian doesn't provide, each named once, in the
 * order they first appear. Only `require("…")` with a written-out name is read: the bundle names every
 * module it leaves out that way.
 * @param code - the text of the built `main.js`
 * @returns the names; empty when the build loads everything it needs
 * @example unprovidedRequires('require("obsidian");require("@oxidian/comments/section")') // ['@oxidian/comments/section']
 */
export function unprovidedRequires(code: string): string[] {
	const named = [...code.matchAll(/\brequire\(\s*(["'`])([^"'`]+)\1\s*\)/g)].map((match) => match[2])
	return [...new Set(named)].filter((id) => !isRuntimeModule(id))
}
