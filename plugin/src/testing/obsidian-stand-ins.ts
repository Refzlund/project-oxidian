/*
	──────────────────────────────
	  Obsidian's module's names
	──────────────────────────────
	Every name of Obsidian's module a test file's stand-in uses, with a harmless value: the preload's
	stand-in (`obsidian-module.ts`), and the base each test file's own spreads under its values. Side
	effects none, so a test file imports it without mocking anything.

	→ GOTCHA: under bun ≥ 1.5 a test file's own `mock.module('obsidian', …)` replaces the whole
	  module: a name its factory doesn't return reads `undefined` (bun's docs, "Getters and Missing
	  Exports"), where 1.4.5 kept the value an earlier stand-in gave it. A module that subclasses one
	  at load (`class UnitModal extends FuzzySuggestModal`, answer-menu.ts) then throws "The superclass
	  is not a constructor". So a file whose factory leaves names out spreads these first:
	  `({ ...obsidianStandIns, … })`.
*/

/** A class that does nothing, for Obsidian classes a test doesn't reach. */
class Inert {}

/**
 * Obsidian's `Component`, as far as a class made from it needs while it's open (nothing is taken back).
 * → GOTCHA: a class keeps the `Component` it was loaded with, whatever a later test file stands in: loaded first by a
 *   file with no stand-in of its own, it has these methods or none.
 */
class ComponentStandIn {
	register() {}
	registerEvent() {}
	registerDomEvent(el: EventTarget, type: string, listener: (e: Event) => void) {
		el.addEventListener(type, listener)
	}
}

/** Obsidian's `EditorSuggest`: just its fields; a test supplies `trigger` the way Obsidian runs it. */
class EditorSuggestStandIn {
	context: unknown = null
	limit = 0
	constructor(public app: unknown) {}
	/** As Obsidian closes a suggestion: it forgets what it was suggesting for. */
	close() {
		this.context = null
	}
}

/** Obsidian's module as the tests stand it in, every name a test file's stand-in uses: see the file notes. */
export const obsidianStandIns: Readonly<Record<string, unknown>> = Object.freeze({
	AbstractInputSuggest: Inert,
	Component: ComponentStandIn,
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
	apiVersion: '1.15.1',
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
})
