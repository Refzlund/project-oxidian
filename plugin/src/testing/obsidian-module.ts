/*
	──────────────────────────────
	  Obsidian's module, in tests
	──────────────────────────────
	Loaded before every test file (`bunfig.toml` `preload`). The `obsidian` package has no code to
	run, so test files stand in for it with `mock.module('obsidian', …)`. Bun runs all test files in
	one module registry and fixes a module's export NAMES the first time it is imported: a later
	file's stand-in can then only change the values of names an earlier file's had, and a module
	importing any other name fails with "Export named … not found". This first stand-in lists every
	name a test file's stand-in uses, with harmless values; each file still sets the values it needs.

	→ GOTCHA: a new name in a test file's `mock.module('obsidian', …)` must be added here too, or that
	  file fails whenever it doesn't run first.
*/

import { mock } from 'bun:test'

/** A class that does nothing, for Obsidian classes a test doesn't reach. */
class Inert {}

/** Obsidian's `EditorSuggest`: just its fields; a test supplies `trigger` the way Obsidian runs it. */
class EditorSuggestStandIn {
	context: unknown = null
	limit = 0
	constructor(public app: unknown) {}
	close() {
		this.context = null
	}
}

mock.module('obsidian', () => ({
	AbstractInputSuggest: Inert,
	Component: Inert,
	debounce: (fn: () => void) => Object.assign(fn, { cancel() {}, run() {} }),
	displayTooltip: () => {},
	EditorSuggest: EditorSuggestStandIn,
	editorInfoField: {},
	editorLivePreviewField: {},
	finishRenderMath: async () => {},
	FuzzySuggestModal: Inert,
	getFrontMatterInfo: () => ({ exists: false, frontmatter: '', from: 0, to: 0, contentStart: 0 }),
	getIcon: () => null,
	getIconIds: () => [],
	getLinkpath: (linktext: string) => linktext,
	ItemView: Inert,
	Keymap: { isModEvent: () => false },
	loadMathJax: async () => {},
	MarkdownRenderChild: Inert,
	MarkdownRenderer: {},
	MarkdownView: Inert,
	Menu: Inert,
	Modal: Inert,
	normalizePath: (path: string) => path,
	Notice: Inert,
	parseYaml: () => ({}),
	// MathJax's drawing stands in as a `.math` span holding the LaTeX, where the test page's helpers exist.
	renderMath: (source: string, display: boolean) =>
		(globalThis as { createSpan?: (options: { cls: string[]; text: string }) => HTMLElement }).createSpan?.({ cls: ['math', display ? 'math-block' : 'math-inline'], text: source }),
	Platform: {},
	requestUrl: async () => ({ status: 404, json: null, text: '' }),
	requireApiVersion: () => false,
	Scope: Inert,
	Setting: Inert,
	setIcon: () => {},
	stringifyYaml: (value: unknown) => JSON.stringify(value),
	SuggestModal: Inert,
	TextFileView: Inert,
	TFile: Inert,
	TFolder: Inert,
	FileView: Inert,
	loadPdfJs: async () => null,
	WorkspaceLeaf: Inert
}))
await import('obsidian')
