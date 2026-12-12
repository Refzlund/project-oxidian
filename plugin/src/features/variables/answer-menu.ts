/*
	──────────────────────────────
	         The answer menu
	──────────────────────────────
	What maths can do, offered at the moment it's needed: on an answer that came out in the wrong shape.
	Right-click an answer (or the ⋯ that shows while the mouse is over it, or press and hold it on a touch
	screen) for a menu of what applies to it (`answer-actions.ts`): insert it, show it as a fraction or a
	decimal, every solution of its equation, convert its unit, its steps, copy it.

	Every place that draws an answer binds its element here (`bindAnswerMenu`), with how its text is edited:
	Live Preview through its editor, Reading view through the note's file, a drawing's text through the
	drawing (`drawings/text.ts`).

	→ KEY: each edit is one undo step, and is refused when the calculation changed since the menu opened
	  (sync, another pane): writing at stale places would land in the wrong text.
	→ NOTE: the menu follows the Inline maths setting: off, no answer is drawn, and none opens a menu.
	→ NOTE: the ⋯ is one button per window, placed over the answer the mouse is on, not a child of the
	  answer: an answer's element holds exactly its text, which Tab, tests and copies read.
	→ GOTCHA: a touch screen's press and hold is followed by the touch's compatibility mouse events on some
	  systems; Live Preview's answer writes itself on a mouse press, so the press right after a hold is
	  swallowed here, at the answer, before Live Preview's listener sees it.
*/

import type { EditorView } from '@codemirror/view'
import { Component, FuzzySuggestModal, MarkdownRenderer, MarkdownView, Menu, Modal, Notice, type App } from 'obsidian'
import type OxidianPlugin from '../../main'
import { titleWithShortcut } from '../drawings/menu-shortcut'
import { workingCallout } from '../math/steps/print'
import type { Working } from '../math/steps/working'
import { answerActions, type AnswerAction, type AnswerFacts, type AnswerPlace } from './answer-actions'
import { conversionChange, unitName, type TextChange } from './convert-to'
import type { Answer, Evaluation } from './evaluate'
import type { VariablesService } from './service'

/** A place an answer is drawn: what its menu may do there, and how its text is changed. */
export interface AnswerSite extends AnswerFacts {
	/** Applies changes to the place's text as one undo step; refused when the calculation changed meanwhile. */
	apply(changes: TextChange[]): void
	/** Writes the answer as Tab (or Alt-click, `asLatex`) does there; without it, the entry's change is applied. */
	insert?(asLatex: boolean): void
	/** Whether Tab writes the answer there (Live Preview), so the entry names the key. */
	tabInserts: boolean
	/** The note the answer is in, which its steps are drawn for. */
	sourcePath: string
}

/** What the menu needs of the plugin: set while it is loaded (`registerAnswerMenu`). */
interface MenuHost {
	app: App
	service: VariablesService
	/** The Inline maths setting, read when a menu would open. */
	enabled(): boolean
	/** A command's full id, as its hotkey is kept under (`project-oxidian:toggle-exact-answer`). */
	commandId(id: string): string
}

let host: MenuHost | null = null

/**
 * @description Turns the answer menu on for the plugin's life. Side effects: sets the menu's host; on
 * unload, clears it and removes the ⋯ buttons.
 */
export function registerAnswerMenu(plugin: OxidianPlugin, service: VariablesService) {
	host = {
		app: plugin.app,
		service,
		enabled: () => plugin.settings.data.math.enabled,
		commandId: (id) => `${plugin.manifest.id}:${id}`
	}
	plugin.register(() => {
		host = null
		for (const dots of [...allDots]) dots.button.remove()
		allDots.clear()
	})
}

/**
 * @description Sets the host by hand, for tests; null clears it.
 * @param testHost - what the menu needs (`MenuHost`)
 */
export function setAnswerMenuHost(testHost: MenuHost | null) {
	host = testHost
}

/*
	──────────────────────────────
	      Binding an answer
	──────────────────────────────
*/

/** How long a touch is held before the menu opens, in milliseconds (as long a press as the system's own menus take). */
const holdMs = 500
/** How far a held touch may move and still count as held, in pixels: further is a scroll. */
const holdSlop = 10
/** For how long after a hold opened the menu the press that follows is swallowed, in milliseconds. */
const afterHoldMs = 800

/**
 * @description Gives an answer's element its menu: right-click, the ⋯ shown while a mouse is over it, and
 * press and hold on a touch screen. Side effects: listeners on `el`.
 * @param siteOf - where the answer is, asked when the menu opens (so it sees the text as it is then); by
 *   default, Reading view's note that the element is in (`readingSite`)
 */
export function bindAnswerMenu(el: HTMLElement, answer: Answer, siteOf: () => AnswerSite | null = () => readingSite(el, answer)) {
	const open = (at: { x: number; y: number }) => openAnswerMenu(el, answer, siteOf, at)
	let heldAt = 0

	el.addEventListener('contextmenu', (event) => {
		if (!host?.enabled()) return
		event.preventDefault()
		event.stopPropagation()
		// Android sends its own `contextmenu` for the hold that already opened the menu.
		if (Date.now() - heldAt > afterHoldMs) open({ x: event.clientX, y: event.clientY })
	})

	let hold: { timer: number; x: number; y: number } | null = null
	const cancelHold = () => {
		if (hold) window.clearTimeout(hold.timer)
		hold = null
	}
	el.addEventListener('pointerdown', (event) => {
		if (event.pointerType === 'mouse' || !host?.enabled()) return
		cancelHold()
		const { clientX: x, clientY: y } = event
		const timer = window.setTimeout(() => {
			hold = null
			heldAt = Date.now()
			open({ x, y })
		}, holdMs)
		hold = { timer, x, y }
	})
	el.addEventListener('pointermove', (event) => {
		if (hold && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > holdSlop) cancelHold()
	})
	for (const kind of ['pointerup', 'pointercancel'] as const) el.addEventListener(kind, cancelHold)
	// Before Live Preview's own press on the answer, which would write it (see the GOTCHA above).
	for (const kind of ['mousedown', 'click'] as const) {
		el.addEventListener(
			kind,
			(event) => {
				if (Date.now() - heldAt > afterHoldMs) return
				event.preventDefault()
				event.stopImmediatePropagation()
			},
			{ capture: true }
		)
	}

	el.addEventListener('pointerenter', (event) => {
		if (event.pointerType === 'mouse' && host?.enabled()) showDots(el, open)
	})
	el.addEventListener('pointerleave', () => hideDotsSoon(el))
}

/**
 * @description Opens an answer's menu at `at`, with what applies to it there. Side effect: the menu.
 * @returns whether a menu opened (not with the plugin unloaded, Inline maths off, or nothing to offer)
 */
export function openAnswerMenu(el: HTMLElement, answer: Answer, siteOf: () => AnswerSite | null, at: { x: number; y: number }): boolean {
	const current = host
	if (!current?.enabled()) return false
	const site = siteOf()
	const actions = site ? answerActions(answer, site) : []
	if (!site || actions.length === 0) return false
	const menu = new Menu()
	for (const action of actions) {
		menu.addItem((item) =>
			item
				.setTitle(entryTitle(current, site, action))
				.setIcon(entryIcons[action.id])
				.setSection(entrySections[action.id])
				.onClick(() => runAction(current, site, action))
		)
	}
	menu.showAtPosition(at, el.ownerDocument)
	return true
}

/** Each entry's icon (Lucide's names, as Obsidian takes them). */
const entryIcons: Record<AnswerAction['id'], string> = {
	insert: 'lucide-corner-down-left',
	'insert-latex': 'lucide-sigma',
	exact: 'lucide-divide',
	'all-solutions': 'lucide-list',
	convert: 'lucide-ruler',
	'show-steps': 'lucide-list-ordered',
	'write-steps': 'lucide-list-plus',
	copy: 'lucide-copy'
}

/** Which group of the menu each entry is in: writing it, reshaping it, its working, copying it. */
const entrySections: Record<AnswerAction['id'], string> = {
	insert: 'insert',
	'insert-latex': 'insert',
	exact: 'shape',
	'all-solutions': 'shape',
	convert: 'shape',
	'show-steps': 'steps',
	'write-steps': 'steps',
	copy: 'copy'
}

/** The command an entry does the work of, whose hotkey it names (`exact-toggle.ts`, `steps-command.ts`, `index.ts`). */
const entryCommands: Partial<Record<AnswerAction['id'], string>> = {
	'insert-latex': 'insert-answer-as-latex',
	exact: 'toggle-exact-answer',
	'write-steps': 'write-steps'
}

/** An entry's title, with its key at the right: Tab where Tab writes the answer, else its command's hotkey, if any. */
function entryTitle(current: MenuHost, site: AnswerSite, action: AnswerAction): string | DocumentFragment {
	const command = entryCommands[action.id]
	const keys = action.id === 'insert' && site.tabInserts ? ['Tab'] : command ? commandHotkey(current.app, current.commandId(command)) : null
	return keys ? titleWithShortcut(action.label, keys) : action.label
}

/** A hotkey as Obsidian keeps it. */
interface Hotkey {
	modifiers: string[]
	key: string
}

/**
 * @description The first hotkey a command has, the user's own or else its default, as keys for
 * `titleWithShortcut` (`['Mod', 'Shift', 'E']`); null when it has none.
 * → NOTE: Obsidian's hotkey manager isn't published (checked in 1.15.1); if it moves, entries just show no key.
 */
export function commandHotkey(app: App, commandId: string): string[] | null {
	const manager = (app as unknown as { hotkeyManager?: { getHotkeys?(id: string): Hotkey[] | undefined; getDefaultHotkeys?(id: string): Hotkey[] | undefined } })
		.hotkeyManager
	const [first] = manager?.getHotkeys?.(commandId) ?? manager?.getDefaultHotkeys?.(commandId) ?? []
	if (!first) return null
	return [...first.modifiers, first.key.length === 1 ? first.key.toUpperCase() : first.key]
}

/** Does what an entry says. Side effects: the text, a modal, or the clipboard. */
function runAction(current: MenuHost, site: AnswerSite, action: AnswerAction) {
	switch (action.id) {
		case 'insert':
		case 'insert-latex':
			if (site.insert) site.insert(action.id === 'insert-latex')
			else site.apply([action.change])
			return
		case 'exact':
		case 'all-solutions':
		case 'write-steps':
			site.apply([action.change])
			return
		case 'convert': {
			const query = site.place?.query
			if (!query) return
			new UnitModal(current.app, action.units, (unit) => {
				const change = conversionChange(query, unit)
				if (change) site.apply([change])
			}).open()
			return
		}
		case 'show-steps':
			new StepsModal(current.app, action.working, site.sourcePath).open()
			return
		case 'copy':
			navigator.clipboard.writeText(action.text).then(
				() => new Notice(`Copied ${action.text}`),
				(error: unknown) => new Notice(`Couldn't copy the value: ${error instanceof Error ? error.message : String(error)}`)
			)
	}
}

/*
	──────────────────────────────
	        Where answers are
	──────────────────────────────
*/

/** Whether `now` still holds the calculation where `place` saw it (its maths and its `=`), so its places are good. */
export function placeHolds(now: string, place: AnswerPlace): boolean {
	const { start, answerAt } = place.query
	return now.slice(start, answerAt) === place.text.slice(start, answerAt)
}

/** `changes` made to `text`; they don't overlap, and each is at its place in `text` as given. */
export function applyChanges(text: string, changes: readonly TextChange[]): string {
	let result = text
	for (const { from, to, insert } of [...changes].sort((a, b) => b.from - a.from)) result = result.slice(0, from) + insert + result.slice(to)
	return result
}

/** Says that an edit was refused because the calculation changed meanwhile. */
const refuseStale = () => new Notice('The calculation changed meanwhile, so nothing was written. Open the menu again.')

/** The facts an evaluation gives a place: its assignments, and how it works a calculation out. */
const evaluationFacts = (evaluation: Evaluation | undefined): Pick<AnswerFacts, 'assignments' | 'answerOf'> => ({
	assignments: evaluation?.assignments ?? [],
	answerOf: evaluation ? (query) => evaluation.answer(query) : () => ({ error: 'The note is not evaluated' })
})

/**
 * @description An answer in a Live Preview editor: edits go through the editor, each its own undo step.
 * @param options.evaluation - the note as the editor last drew it
 * @param options.inCode - whether the answer is in code, by the editor's syntax tree
 * @param options.writesLatex - whether Alt-click writes it as LaTeX there
 * @param options.insert - Live Preview's own Tab and click
 */
export function editorSite(
	view: EditorView,
	answer: Answer,
	options: { evaluation: Evaluation | undefined; inCode: boolean; writesLatex: boolean; sourcePath: string; insert: (asLatex: boolean) => void }
): AnswerSite {
	const place: AnswerPlace = { text: view.state.doc.toString(), query: answer.query, inCode: options.inCode }
	return {
		place,
		writesBlocks: true,
		writesLatex: options.writesLatex,
		...evaluationFacts(options.evaluation),
		tabInserts: true,
		sourcePath: options.sourcePath,
		insert: (asLatex) => {
			if (placeHolds(view.state.doc.toString(), place)) options.insert(asLatex)
			else refuseStale()
		},
		apply: (changes) => {
			if (!placeHolds(view.state.doc.toString(), place)) return refuseStale()
			// Its own undo step: history joins only typing and deleting (`input.type`, `delete`) to the step before.
			view.dispatch({ changes, userEvent: 'input.answer-menu' })
		}
	}
}

/**
 * @description An answer in Reading view: edits go into the note's file, which Reading view then draws
 * again. Read-only (copy and steps) where the element is in no note's view, as in a hover preview.
 */
export function readingSite(el: HTMLElement, answer: Answer): AnswerSite | null {
	const current = host
	if (!current) return null
	const view = current.app.workspace
		.getLeavesOfType('markdown')
		.map((leaf) => leaf.view)
		.find((candidate): candidate is MarkdownView => candidate instanceof MarkdownView && candidate.containerEl.contains(el))
	const file = view?.file ?? null
	const readOnly = { place: null, writesBlocks: false, writesLatex: false, assignments: [], answerOf: () => ({ error: '' }), tabInserts: false, apply: () => {} }
	if (!view || !file) return { ...readOnly, sourcePath: '' }
	const text = view.getViewData()
	const place: AnswerPlace = { text, query: answer.query, inCode: !!answer.query.inCode }
	const { service } = current
	return {
		place,
		writesBlocks: true,
		writesLatex: !place.inCode,
		...evaluationFacts(service.evaluate(service.scan(text, file.path), file.path)),
		tabInserts: false,
		sourcePath: file.path,
		apply: (changes) => {
			void current.app.vault.process(file, (now) => {
				if (placeHolds(now, place)) return applyChanges(now, changes)
				refuseStale()
				return now
			})
		}
	}
}

/**
 * @description An answer in a drawing's text: edits go into that text through the drawing, as one step of
 * its undo history; nothing is written where the drawing gives no way to (`edit` missing).
 * @param options.text - the text, as drawn
 * @param options.query - the calculation, placed in that text (the answer's own is placed in the note)
 * @param options.evaluation - the note's evaluation, which the drawing's answers come from
 * @param options.edit - changes the text: takes what to make of it, or null to leave it
 */
export function drawingTextSite(
	answer: Answer,
	options: {
		text: string
		query: AnswerPlace['query']
		evaluation: Evaluation | undefined
		sourcePath: string
		edit: ((change: (text: string) => string | null) => void) | undefined
	}
): AnswerSite {
	const { edit } = options
	const place: AnswerPlace = { text: options.text, query: options.query, inCode: false }
	return {
		place: edit ? place : null,
		writesBlocks: false,
		writesLatex: true,
		...evaluationFacts(options.evaluation),
		tabInserts: false,
		sourcePath: options.sourcePath,
		apply: (changes) =>
			edit?.((now) => {
				if (placeHolds(now, place)) return applyChanges(now, changes)
				refuseStale()
				return null
			})
	}
}

/*
	──────────────────────────────
	      The ⋯ beside an answer
	──────────────────────────────
*/

/** The ⋯ button of one window, and the answer it is shown for. */
interface Dots {
	button: HTMLButtonElement
	answer: HTMLElement | null
	open: ((at: { x: number; y: number }) => void) | null
	hideTimer: number
}

const dotsOf = new WeakMap<Document, Dots>()
/** Every window's button, to remove them all when the plugin unloads. */
const allDots = new Set<Dots>()
/** How long the ⋯ stays after the mouse leaves the answer, in milliseconds: time to reach it. */
const dotsLinger = 300

/** The ⋯ of an element's window, made on first use. */
function dotsFor(doc: Document): Dots {
	const existing = dotsOf.get(doc)
	if (existing) return existing
	const button = doc.createElement('button')
	button.className = 'oxidian-answer-more'
	button.type = 'button'
	button.textContent = '⋯'
	button.setAttribute('aria-label', 'More for this answer')
	const dots: Dots = { button, answer: null, open: null, hideTimer: 0 }
	// Pressing it mustn't take the focus or move the cursor out of the note.
	button.addEventListener('mousedown', (event) => {
		event.preventDefault()
		event.stopPropagation()
	})
	button.addEventListener('click', (event) => {
		event.preventDefault()
		event.stopPropagation()
		const box = button.getBoundingClientRect()
		const open = dots.open
		hideDots(dots)
		open?.({ x: box.left, y: box.bottom })
	})
	button.addEventListener('pointerenter', () => window.clearTimeout(dots.hideTimer))
	button.addEventListener('pointerleave', () => {
		if (dots.answer) hideDotsSoon(dots.answer)
	})
	// Scrolling moves the answer away from where the button was placed.
	doc.addEventListener('scroll', () => hideDots(dots), { capture: true, passive: true })
	doc.body.appendChild(button)
	dotsOf.set(doc, dots)
	allDots.add(dots)
	return dots
}

/** Shows the ⋯ just after an answer, for its menu. */
function showDots(el: HTMLElement, open: (at: { x: number; y: number }) => void) {
	const dots = dotsFor(el.ownerDocument)
	window.clearTimeout(dots.hideTimer)
	dots.answer = el
	dots.open = open
	const box = el.getBoundingClientRect()
	dots.button.style.left = `${box.right + 2}px`
	dots.button.style.top = `${box.top + box.height / 2}px`
	dots.button.classList.add('is-shown')
}

/** Hides the ⋯ of an answer after a moment, unless the mouse reaches the ⋯ or the answer again. */
function hideDotsSoon(el: HTMLElement) {
	const dots = dotsOf.get(el.ownerDocument)
	if (!dots || dots.answer !== el) return
	window.clearTimeout(dots.hideTimer)
	dots.hideTimer = window.setTimeout(() => hideDots(dots), dotsLinger)
}

/** Hides a window's ⋯ now. */
function hideDots(dots: Dots) {
	window.clearTimeout(dots.hideTimer)
	dots.button.classList.remove('is-shown')
	dots.answer = null
	dots.open = null
}

/*
	──────────────────────────────
	      The menu's two modals
	──────────────────────────────
*/

/** "Convert to…": the units a quantity can be written in, searched by symbol or name. */
class UnitModal extends FuzzySuggestModal<string> {
	constructor(
		app: App,
		private readonly units: string[],
		private readonly chosen: (unit: string) => void
	) {
		super(app)
		this.setPlaceholder('Convert to…')
	}

	/** The units of the answer's kind, in the unit table's order. */
	getItems(): string[] {
		return this.units
	}

	/** A unit as searched: its symbol and its full name (`mi mile`). */
	getItemText(unit: string): string {
		const name = unitName(unit)
		return name ? `${unit} ${name}` : unit
	}

	/** Writes ` in <unit>` before the calculation's `=`. */
	onChooseItem(unit: string): void {
		this.chosen(unit)
	}
}

/** "Show the steps": an answer's working, drawn as maths, as it would be written into the note. */
class StepsModal extends Modal {
	readonly #component = new Component()

	constructor(
		app: App,
		private readonly working: Working,
		private readonly sourcePath: string
	) {
		super(app)
	}

	/** Draws the steps: the callout the note would get, unfolded. */
	onOpen(): void {
		this.setTitle('Steps')
		this.#component.load()
		const markdown = workingCallout(this.working)
			.split('\n')
			.slice(1)
			.map((line) => line.replace(/^> ?/, ''))
			.join('\n')
		void MarkdownRenderer.render(this.app, markdown, this.contentEl.createDiv({ cls: 'markdown-rendered' }), this.sourcePath, this.#component)
	}

	/** Lets go of what drawing the steps loaded. */
	onClose(): void {
		this.#component.unload()
		this.contentEl.empty()
	}
}
