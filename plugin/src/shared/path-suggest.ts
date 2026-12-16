/*
	──────────────────────────────
	   Folder and note suggestions
	──────────────────────────────
	Suggests the vault's folders, or some of its notes, under a settings field that holds a path, as
	Obsidian's own folder settings do (*Default location for new notes*), so a path is picked from a list
	instead of typed and mistyped.

	→ The ranking is `matchPaths`, a pure function; `PathSuggest` only wires it to a field.
*/

import { AbstractInputSuggest, TFolder, type App, type TFile } from 'obsidian'

/**
 * @description The paths to suggest for what was typed: those whose last part starts with it first, then
 * those that hold it anywhere, each group in path order. Capitals are ignored.
 * @param query - what was typed; empty suggests everything
 * @example matchPaths(['Notes', 'Oxidian/Snippets', 'Snippets old'], 'snip') // ['Oxidian/Snippets', 'Snippets old']
 */
export function matchPaths(paths: readonly string[], query: string): string[] {
	const typed = query.trim().toLowerCase()
	const byPath = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })
	if (!typed) return [...paths].sort(byPath)
	const last = (path: string) => path.slice(path.lastIndexOf('/') + 1).toLowerCase()
	const starts = paths.filter((p) => last(p).startsWith(typed)).sort(byPath)
	const holds = paths.filter((p) => !last(p).startsWith(typed) && p.toLowerCase().includes(typed)).sort(byPath)
	return [...starts, ...holds]
}

/** Path suggestions under a text field; what's suggested and what picking does are the caller's. */
export class PathSuggest extends AbstractInputSuggest<string> {
	/**
	 * @param paths - the paths to choose from, asked as the person types
	 * @param pick - called with the picked path (the field then holds it)
	 */
	constructor(
		app: App,
		private readonly input: HTMLInputElement,
		private readonly paths: () => string[],
		private readonly pick: (path: string) => void
	) {
		super(app, input)
		this.limit = 50
	}

	protected getSuggestions(query: string): string[] {
		return matchPaths(this.paths(), query)
	}

	renderSuggestion(path: string, el: HTMLElement): void {
		el.setText(path)
	}

	selectSuggestion(path: string): void {
		this.input.value = path
		this.close()
		this.pick(path)
	}
}

/** Suggests the vault's folders (not its root) under a field; `pick` gets the folder's path. */
export function folderSuggest(app: App, input: HTMLInputElement, pick: (path: string) => void): PathSuggest {
	const folders = () =>
		app.vault
			.getAllLoadedFiles()
			.filter((file): file is TFolder => file instanceof TFolder && !file.isRoot())
			.map((folder) => folder.path)
	return new PathSuggest(app, input, folders, pick)
}

/** Suggests the vault's notes that `keep` lets through under a field; `pick` gets the note's path. */
export function noteSuggest(app: App, input: HTMLInputElement, keep: (file: TFile) => boolean, pick: (path: string) => void): PathSuggest {
	return new PathSuggest(app, input, () => app.vault.getMarkdownFiles().filter(keep).map((file) => file.path), pick)
}
