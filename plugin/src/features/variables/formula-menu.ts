/*
	──────────────────────────────
	   A formula's own right-click
	──────────────────────────────
	Right-clicking a formula opens the menu of its answer (`answer-menu.ts`), as right-clicking the answer does,
	and on a formula "Don't calculate" was chosen for, a menu offering "Calculate", which takes it back
	(`dont-calculate.ts`): a formula that isn't calculated shows no answer, so it has no answer to right-click.
	Live Preview's editor menu (a right-click in the text, or the menu key) offers "Calculate" too, for a
	calculation on the cursor's line, as a plain one (`2 + 2 \=`) has no formula of its own.

	→ KEY: a formula is paired with the note's maths region it draws, by where its drawing starts (Live Preview)
	  or in order (Reading view, `reading-view.ts`); its answer is the one whose calculation holds that region.
	→ NOTE: a formula with neither an answer nor a mark to take back keeps whatever its right-click did before
	  (Obsidian's menu, or MathLive's in an open field, which is never interrupted).
	→ NOTE: like the answer menu, it follows the Inline maths setting, and every edit is one undo step, refused
	  when the note changed after the menu opened.
*/

import type { EditorView } from '@codemirror/view'
import { Menu, type Editor } from 'obsidian'
import type OxidianPlugin from '../../main'
import { answerMenuOn, hideAnswerDots, openAnswerMenu, readingSite, readingWriter, refuseStale, type AnswerSite } from './answer-menu'
import { calculateChange } from './dont-calculate'
import type { Answer, Evaluation } from './evaluate'
import { answerClass } from './render'
import type { MathsRegion, Query, Scan } from './scan'

/** A point on the screen, where a menu opens. */
type Point = { x: number; y: number }

/** Where the maths region an answer to maths belongs to starts: its formula's, or a calculation's last formula's. */
export const mathsRegionStart = (query: Query): number => query.maths?.at(-1)?.from ?? query.start

/**
 * @description The answer a formula's menu is for: the one whose calculation holds the formula (`$\frac12$ =`,
 * `1 + $\frac12=$`), with a value to act on, not written already.
 * @param answers - the note's answers
 * @param region - the formula's maths region
 */
export function answerOfFormula(answers: readonly Answer[], region: MathsRegion): Answer | null {
	return answers.find(({ query, result }) => 'value' in result && !query.written && query.start <= region.from && region.to <= query.end) ?? null
}

/**
 * @description Opens a menu holding "Calculate", which makes its edit. Side effect: the menu.
 * @param doc - the document of the window it opens in
 * @param at - where it opens
 * @param calculate - writes "Calculate"'s edit
 */
export function openCalculateMenu(doc: Document, at: Point, calculate: () => void) {
	hideAnswerDots(doc)
	const menu = new Menu()
	menu.addItem((item) => item.setTitle('Calculate').setIcon('lucide-calculator').onClick(calculate))
	menu.showAtPosition(at, doc)
}

/*
	──────────────────────────────
	         Live Preview
	──────────────────────────────
*/

/** What a Live Preview editor gives a formula's right-click. */
export interface FormulaMenuSource {
	/** The Inline maths setting, read as the menu would open. */
	enabled(): boolean
	/** The note as the editor last scanned and evaluated it; null before it was. */
	note(): { doc: EditorView['state']['doc']; scan: Scan; evaluation: Evaluation } | null
	/** The answer menu's place for an answer in the editor (`editorSite`), or null where it shows none now. */
	site(answer: Answer): AnswerSite | null
}

/**
 * @description The maths region whose formula is drawn from `pos`: an inline formula's drawing starts at its `$`; a
 * block's at the start of its first line (the maths editor's) or at its `$$` (Obsidian's).
 * @param doc - the note
 * @param regions - the note's maths regions, in order
 * @param pos - where the drawing starts (`posAtDOM`)
 */
export function regionDrawnAt(doc: EditorView['state']['doc'], regions: readonly MathsRegion[], pos: number): MathsRegion | null {
	return regions.find((region) => region.from === pos) ?? regions.find((region) => region.display && doc.lineAt(region.from).from === pos) ?? null
}

/**
 * @description The listener for a right-click in a Live Preview editor's content, to add in the capture phase: on a
 * formula drawn there (the maths editor's or Obsidian's), its answer's menu, or "Calculate" for one that isn't
 * calculated (see the file note), in place of the right-click's own menu.
 * @param view - the editor
 * @param source - its note and its answers' places
 */
export function formulaMenuOpener(view: EditorView, source: FormulaMenuSource): (event: MouseEvent) => void {
	return (event) => {
		const target = event.target as Element | null
		if (!target?.closest || event.defaultPrevented || !source.enabled()) return
		const formula = target.closest<HTMLElement>('.oxidian-maths, .math')
		// An answer drawn in a block opens its own menu; an open field has MathLive's.
		if (!formula || !view.contentDOM.contains(formula) || target.closest(`.${answerClass}, math-field`)) return
		const note = source.note()
		if (!note || note.doc !== view.state.doc) return
		const region = regionDrawnAt(view.state.doc, note.scan.maths ?? [], view.posAtDOM(formula))
		if (!region) return
		const at = { x: event.clientX, y: event.clientY }
		const answer = answerOfFormula(note.evaluation.answers, region)
		const opened = answer ? openAnswerMenu(formula, answer, () => source.site(answer), at) : offerCalculate(view, region, formula.ownerDocument, at)
		if (!opened) return
		event.preventDefault()
		event.stopPropagation()
	}
}

/**
 * @description Opens "Calculate" for a formula in a Live Preview editor that isn't calculated. Side effect: the menu.
 * @returns whether there was anything to take back
 */
function offerCalculate(view: EditorView, region: MathsRegion, doc: Document, at: Point): boolean {
	if (view.state.readOnly) return false
	const text = view.state.doc.toString()
	const change = calculateChange(text, region.from, region.to)
	if (!change) return false
	openCalculateMenu(doc, at, () => calculateInEditor(view, text, change))
	return true
}

/** Writes "Calculate"'s edit in an editor as one undo step, unless the note changed since `text` was read. */
function calculateInEditor(view: EditorView, text: string, change: { from: number; to: number; insert: string }) {
	if (view.state.doc.toString() !== text) return refuseStale()
	// Its own undo step, as the answer menu's edits are (`editorSite`).
	view.dispatch({ changes: change, userEvent: 'input.answer-menu' })
}

/**
 * @description "Calculate" in Live Preview's editor menu, for a calculation on the cursor's line that isn't
 * calculated (`2 + 2 \=`, or a formula's): plain text has no element of its own to right-click. Side effect: the
 * editor-menu event, for the plugin's life.
 * @param plugin - the plugin, whose Inline maths setting it follows
 */
export function registerCalculateInEditorMenu(plugin: OxidianPlugin) {
	plugin.registerEvent(
		plugin.app.workspace.on('editor-menu', (menu, editor) => {
			const view = (editor as Editor & { cm?: EditorView }).cm
			if (!plugin.settings.data.math.enabled || !view || view.state.readOnly) return
			const line = view.state.doc.lineAt(view.state.selection.main.head)
			const text = view.state.doc.toString()
			const change = calculateChange(text, line.from, line.to)
			if (!change) return
			menu.addItem((item) => item.setTitle('Calculate').setIcon('lucide-calculator').onClick(() => calculateInEditor(view, text, change)))
		})
	)
}

/*
	──────────────────────────────
	         Reading view
	──────────────────────────────
*/

/** What a formula drawn in Reading view stands for, as it was last drawn: its region, its section's answers, the note's text. */
interface DrawnFormula {
	region: MathsRegion
	answers: readonly Answer[]
	text: string
}

/** Each Reading view formula given a right-click, and what it stands for now (`bindFormulaMenu`). */
const drawnFormulas = new WeakMap<HTMLElement, DrawnFormula>()

/**
 * @description Gives a formula drawn in Reading view its right-click: its answer's menu (`readingSite`), or
 * "Calculate" written into the note's file, where the note is unchanged since it was drawn (`readingWriter`).
 * Side effect: a listener on `maths`, once: Obsidian draws a section again with the elements of its formulas drawn
 * before (its recycler), and the listener reads what the formula stands for as it was drawn last.
 * @param maths - the drawn formula (`.math`)
 * @param region - the maths region it draws
 * @param answers - the section's answers
 * @param text - the note's text as the section was drawn from it
 */
export function bindFormulaMenu(maths: HTMLElement, region: MathsRegion, answers: readonly Answer[], text: string) {
	const bound = drawnFormulas.has(maths)
	drawnFormulas.set(maths, { region, answers, text })
	if (bound) return
	maths.addEventListener('contextmenu', (event) => {
		const target = event.target as Element | null
		const drawn = drawnFormulas.get(maths)
		if (!drawn || !answerMenuOn() || target?.closest?.(`.${answerClass}`)) return
		if (openFormulaMenu(maths, drawn, { x: event.clientX, y: event.clientY })) {
			event.preventDefault()
			event.stopPropagation()
		}
	})
}

/**
 * @description Opens a Reading view formula's menu: its answer's, or "Calculate" (see `bindFormulaMenu`). Side effect: the menu.
 * @returns whether one opened
 */
function openFormulaMenu(maths: HTMLElement, { region, answers, text }: DrawnFormula, at: Point): boolean {
	const answer = answerOfFormula(answers, region)
	if (answer) return openAnswerMenu(maths, answer, () => readingSite(maths, answer), at)
	const writer = readingWriter(maths, text)
	const change = writer && calculateChange(text, region.from, region.to)
	if (!writer || !change) return false
	openCalculateMenu(maths.ownerDocument, at, () => writer.apply([change]))
	return true
}
