import { syntaxTree } from '@codemirror/language'
import { StateField, type EditorState, type Extension, type Transaction } from '@codemirror/state'
import { ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view'
import type OxidianPlugin from '../../main'
import {
	formulasIn,
	formulasLosingBox,
	indexFormulas,
	keepsDecoration,
	type Formula,
	type FormulaIndex,
	type TokenNode
} from './formulas'

/**
 * MathLive (tested with 2.9.0) finds formulas itself instead of using Obsidian's parser: it pairs every
 * unescaped `$` in the whole note with the next one, across lines, paragraphs and headings. A lone `$`
 * (a variable such as `$x`, or `$5`) then pairs with another one further down, and MathLive replaces
 * everything between them with a formula editor.
 *
 * Its formula editors come from one CodeMirror StateField, registered with `registerEditorExtension`, so
 * the field is in `app.workspace.editorExtensions`. This wraps the field's create and update functions
 * (on the field itself, so every editor uses them) and drops each decoration that doesn't cover a formula
 * Obsidian itself shows. MathLive's cursor handling reads the same field, so it follows.
 *
 * MathLive's CSS hides Obsidian's own drawing of formulas in the editor (`mathlive-hide-mathjax-*` on the
 * body), expecting its box on top. A real formula that MathLive had swallowed into a wrong box has no box
 * after this, so its drawing gets the `oxidian-show-mathjax` class, which styles.css shows again.
 *
 * The field is recognised by its source: `create` calls MathLive's `buildDecorations(state, hooks)` and
 * `provide` adds its `keepSelectionOutsideFormulas`. If MathLive changes those, nothing is patched and
 * MathLive works as before.
 */

const originalKey = Symbol.for('project-oxidian.mathlive.original')
const createMarker = /\bbuildDecorations\(\s*state\s*,\s*hooks\s*\)/
const provideMarker = 'keepSelectionOutsideFormulas('
const showClass = 'oxidian-show-mathjax'

/** Per editor state: the formulas that lost their MathLive box (see `formulasLosingBox`). */
const losingBox = new WeakMap<EditorState, Formula[]>()

/** The formulas in `state` that lost their MathLive box. */
export const formulasWithoutBox = (state: EditorState): readonly Formula[] => losingBox.get(state) ?? []

/** Puts `showClass` on Obsidian's drawing of each formula in `losingBox`, and takes it off the others. */
function markDrawings(view: EditorView) {
	const formulas = formulasWithoutBox(view.state)
	for (const el of Array.from(view.contentDOM.querySelectorAll<HTMLElement>('span.math, div.math'))) {
		let show = false
		if (formulas.length) {
			const pos = view.posAtDOM(el)
			show = formulas.some((f) => f.from <= pos && pos < f.to)
		}
		el.classList.toggle(showClass, show)
	}
}

/** Marks drawings after each update, once the editor has redrawn (a plugin's update runs before that). */
const drawingMarker = ViewPlugin.fromClass(
	class {
		constructor(view: EditorView) {
			this.schedule(view)
		}
		update(update: ViewUpdate) {
			this.schedule(update.view)
		}
		schedule(view: EditorView) {
			view.requestMeasure({ key: this, read: () => null, write: () => markDrawings(view) })
		}
	}
)

type Create = (state: EditorState) => DecorationSet
type Update = (value: DecorationSet, tr: Transaction) => DecorationSet

/** CodeMirror's StateField internals (stable since CodeMirror 6.0, and in Obsidian 1.15's copy). */
interface FieldInternals {
	createF: Create
	updateF: Update
	spec?: { provide?: unknown }
	[originalKey]?: { createF: Create; updateF: Update }
}

type Tree = ReturnType<typeof syntaxTree>

interface Workspace {
	editorExtensions?: unknown
	registerEditorExtension?: (extension: Extension) => void
}

export function registerMathLiveCompat(plugin: OxidianPlugin) {
	const { app } = plugin
	const workspace = app.workspace as unknown as Workspace
	const enabled = () => plugin.settings.data.integrations.mathlive
	const patched = new Set<FieldInternals>()
	/** Formulas per syntax tree; a tree only changes when its note does, so cursor moves reuse it. */
	const indexes = new WeakMap<Tree, FormulaIndex>()

	const indexOf = (tree: Tree) => {
		let index = indexes.get(tree)
		if (!index) {
			const nodes: TokenNode[] = []
			tree.iterate({ enter: (n) => void nodes.push({ name: n.name, from: n.from, to: n.to }) })
			index = indexFormulas(formulasIn(nodes))
			indexes.set(tree, index)
		}
		return index
	}

	const filter = (state: EditorState, decorations: DecorationSet): DecorationSet => {
		if (!enabled() || decorations.size === 0) return decorations
		const tree = syntaxTree(state)
		const index = indexOf(tree)
		const dropped: Formula[] = []
		const kept = decorations.update({
			filter: (from, to) => keepsDecoration(from, to, index, tree.length) || (dropped.push({ from, to }), false)
		})
		if (dropped.length) losingBox.set(state, formulasLosingBox(index.formulas, dropped))
		return kept
	}

	const patch = (field: FieldInternals) => {
		if (patched.has(field)) return
		const original = field[originalKey] ?? { createF: field.createF, updateF: field.updateF }
		field[originalKey] = original
		field.createF = (state) => filter(state, original.createF.call(field, state))
		field.updateF = (value, tr) => filter(tr.state, original.updateF.call(field, value, tr))
		patched.add(field)
	}

	const unpatch = () => {
		for (const field of patched) {
			const original = field[originalKey]
			if (!original) continue
			field.createF = original.createF
			field.updateF = original.updateF
			delete field[originalKey]
		}
		patched.clear()
	}

	/** Has every open editor work out MathLive's decorations again (a field updates on any transaction). */
	const editorViews = () =>
		app.workspace
			.getLeavesOfType('markdown')
			.map((leaf) => (leaf.view as unknown as { editor?: { cm?: EditorView } }).editor?.cm)
			.filter((cm): cm is EditorView => !!cm)
	const refresh = () => {
		for (const view of editorViews()) view.dispatch({})
	}

	/** Patches MathLive's field wherever it is in `extension`; true if it was found. */
	const patchIn = (extension: unknown) => {
		const fields = findMathLiveFields(extension)
		for (const field of fields) patch(field)
		return fields.length > 0
	}

	// MathLive may load after this (or be turned off and on again): catch its field as it's registered,
	// before Obsidian hands it to the editors.
	const originalRegister = workspace.registerEditorExtension
	const ownRegister = Object.prototype.hasOwnProperty.call(workspace, 'registerEditorExtension')
	let wrapperActive = typeof originalRegister === 'function'
	const register = function (this: unknown, extension: Extension) {
		if (wrapperActive && enabled()) patchIn(extension)
		return originalRegister!.call(this, extension)
	}
	if (wrapperActive) workspace.registerEditorExtension = register

	const connect = () => {
		if (!enabled()) return
		const extensions = workspace.editorExtensions
		if (!Array.isArray(extensions)) return
		if (patchIn(extensions)) refresh()
		else if (mathLiveLoaded(app)) console.warn('[Oxidian] MathLive changed; its formula editors are left as they are.')
	}

	plugin.registerEditorExtension(drawingMarker)
	app.workspace.onLayoutReady(connect)

	let wasEnabled = enabled()
	plugin.settings.onChange(() => {
		const now = enabled()
		if (now === wasEnabled) return
		wasEnabled = now
		// Turned off, the wrappers stay but pass everything through; they're removed when the plugin unloads.
		if (now) connect()
		else refresh()
	})

	plugin.register(() => {
		if (workspace.registerEditorExtension !== register) {
			wrapperActive = false // Something wrapped it after us; ours just passes through from now on.
		} else if (ownRegister) {
			workspace.registerEditorExtension = originalRegister
		} else {
			delete workspace.registerEditorExtension // Back to Workspace's own method.
		}
		const hadPatches = patched.size > 0
		unpatch()
		for (const view of editorViews()) {
			for (const el of Array.from(view.contentDOM.querySelectorAll(`.${showClass}`))) el.classList.remove(showClass)
		}
		if (hadPatches) refresh()
	})
}

/** MathLive's formula fields in `extension` (a registered extension, or the list of all of them). */
function findMathLiveFields(extension: unknown, depth = 0): FieldInternals[] {
	if (depth > 8) return []
	if (Array.isArray(extension)) return extension.flatMap((e) => findMathLiveFields(e, depth + 1))
	if (!(extension instanceof StateField)) return []
	const field = extension as unknown as FieldInternals
	const create = field[originalKey]?.createF ?? field.createF
	const provide = field.spec?.provide
	if (typeof create !== 'function' || typeof field.updateF !== 'function' || typeof provide !== 'function') return []
	return createMarker.test(String(create)) && String(provide).includes(provideMarker) ? [field] : []
}

function mathLiveLoaded(app: OxidianPlugin['app']): boolean {
	return !!(app as unknown as { plugins?: { plugins?: Record<string, unknown> } }).plugins?.plugins?.mathlive
}
